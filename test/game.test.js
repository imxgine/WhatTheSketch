import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { createGameServer } from '../server.js';
import { CORE, EXTENDED, isClose, normalize, parseWords } from '../lib/words.js';
import { Raster, W } from '../public/raster.js';

const FAST = { choose: 1500, reveal: 60, publicStart: 60, publicAgain: 100, drawerGrace: 80, playerGrace: 250, second: 40 };

async function setup(t, times = {}, options = {}) {
  const server = createGameServer({ times: { ...FAST, ...times }, chatLimit: [100, 100], ...options });
  await new Promise((r) => server.http.listen(0, r));
  const clients = [];
  t.after(() => {
    clients.forEach((c) => c.ws.terminate());
    for (const room of server.rooms.values()) room.destroy();
    server.http.closeAllConnections();
    server.http.close();
  });
  const connect = async (name, mode, code, token = `token-${name}-0123456789`) => {
    const ws = new WebSocket(`ws://localhost:${server.http.address().port}/ws`);
    const c = { ws, log: [], state: null, send: (m) => ws.send(JSON.stringify(m)) };
    clients.push(c);
    ws.on('message', (d) => { const m = JSON.parse(d); c.log.push(m); if (m.t === 'state') c.state = m; });
    await new Promise((r) => ws.on('open', r));
    c.send({ t: 'join', name, mode, code, token, avatar: [1, 2, 3] });
    c.until = async (what, test) => {
      for (let i = 0; i < 400; i++) { if (test(c)) return c; await new Promise((r) => setTimeout(r, 10)); }
      assert.fail(`${name}: timed out waiting for ${what}; phase=${c.state?.phase}`);
    };
    c.saw = (type, test = () => true) => c.log.some((m) => m.t === type && test(m));
    await c.until('join', () => c.state || c.saw('err'));
    return c;
  };
  const trio = async () => {
    const a = await connect('Ana', 'create');
    const b = await connect('Bo', 'join', a.state.code);
    const c = await connect('Cy', 'join', a.state.code.toLowerCase());
    return [a, b, c];
  };
  return { server, connect, trio };
}
const phase = (p) => (c) => c.state.phase === p;
async function begin(all) {
  all[0].send({ t: 'start' });
  await Promise.all(all.map((c) => c.until('choosing', phase('choosing'))));
  return pick(all);
}
async function pick(all) {
  const drawer = all.find((c) => c.state.drawerId === c.state.you);
  drawer.send({ t: 'choose', i: 0 });
  await Promise.all(all.map((c) => c.until('drawing', phase('drawing'))));
  return { drawer, guessers: all.filter((c) => c !== drawer), word: drawer.state.word };
}

test('word helpers', () => {
  assert.ok(CORE.length > 900 && EXTENDED.length > 4000);
  assert.deepEqual(parseWords('cat, Cat\n hot  dog ,,!!,'), ['cat', 'hot dog']);
  assert.equal(normalize("Jack-o'-Lantern é"), 'jackolanterne');
  for (const g of ['bananna', 'banan', 'bamana', 'abnana', 'banana1']) assert.ok(isClose(g, 'banana'), g);
  assert.ok(!isClose('banana', 'banana') && !isClose('bandit', 'banana'));
});

test('full game: secrecy, scoring, turn order, podium, play again', async (t) => {
  const { trio } = await setup(t, { second: 200 });
  const all = await trio();
  all[1].send({ t: 'settings', s: { rounds: 9 } }); // not the host: ignored
  all[0].send({ t: 'settings', s: { rounds: 2, hints: 0 } });
  await all[2].until('settings', (c) => c.state.settings.rounds === 2);
  let { drawer, guessers, word } = await begin(all);
  const order = [];
  for (let turn = 0; turn < 6; turn++) {
    if (turn) {
      await Promise.all(all.map((c) => c.until('next turn', phase('choosing'))));
      ({ drawer, guessers, word } = await pick(all));
    }
    order.push(drawer.state.you);
    for (const g of guessers) assert.equal(g.state.word, null);
    const [g1, g2] = guessers;
    g1.log.length = g2.log.length = 0;
    g1.send({ t: 'chat', text: word.toUpperCase() });
    await g1.until('correct', (c) => c.state.word === word);
    g1.send({ t: 'chat', text: `psst ${word}` }); // must not reach g2
    await g1.until('own whisper', (c) => c.saw('chat', (m) => m.kind === 'knows'));
    assert.ok(!JSON.stringify(g2.log).includes(JSON.stringify(word).slice(1, -1) + '"'), 'word leaked');
    g2.send({ t: 'chat', text: word });
    await g2.until('reveal', phase('reveal'));
    const gain = (c) => g2.state.players.find((p) => p.id === c.state.you).gain;
    assert.ok(gain(g1) >= gain(g2) && gain(g2) > 50 && gain(drawer) > 0);
  }
  assert.equal(new Set(order.slice(0, 3)).size, 3);
  assert.deepEqual(order.slice(3), order.slice(0, 3));
  await all[0].until('game over', phase('over'));
  assert.ok(all[0].state.players.every((p) => p.score > 0));
  all[0].send({ t: 'again' });
  await all[1].until('lobby', phase('lobby'));
  assert.ok(all[1].state.players.every((p) => p.score === 0));
});

test('hints reveal letters gradually, then time runs out', async (t) => {
  const { trio } = await setup(t);
  const all = await trio();
  all[0].send({ t: 'settings', s: { customWords: 'hot-air balloon', customOnly: true, hints: 2, drawTime: 20 } });
  const { guessers: [g] } = await begin(all);
  assert.deepEqual(g.state.mask.filter(Boolean), ['-', ' ']);
  await g.until('time up', phase('reveal'));
  const counts = new Set(g.log.filter((m) => m.phase === 'drawing').map((m) => m.mask.filter(Boolean).length));
  assert.deepEqual([...counts], [2, 3, 4]);
  assert.equal(g.state.result.word, 'hot-air balloon');
});

test('drawing is relayed, replayed to late joiners, and only from the artist', async (t) => {
  const { trio, connect } = await setup(t, { second: 200 });
  const all = await trio();
  const { drawer, guessers } = await begin(all);
  const draw = (c, op) => c.send({ t: 'draw', op });
  draw(guessers[0], { k: 'clear' });
  draw(drawer, { k: 'stroke', c: '#ff0000', w: 10, p: [10, 10] });
  draw(drawer, { k: 'more', p: [50, 50, 60, 60] });
  draw(drawer, { k: 'fill', c: 'url(x)', p: [1, 1] });
  draw(drawer, { k: 'fill', c: '#00ff00', p: [300, 300] });
  draw(drawer, { k: 'undo' });
  await guessers[1].until('ops', (c) => c.saw('draw', (m) => m.op.k === 'undo'));
  assert.deepEqual(guessers[1].log.filter((m) => m.t === 'draw').map((m) => m.op.k), ['stroke', 'more', 'fill', 'undo']);
  const late = await connect('Di', 'join', drawer.state.code);
  assert.deepEqual(late.log.find((m) => m.t === 'ops').ops, [{ k: 'stroke', c: '#ff0000', w: 10, p: [10, 10, 50, 50, 60, 60] }]);
});

test('refresh keeps your seat; a vanished artist ends the turn', async (t) => {
  const { trio, connect } = await setup(t, { second: 200 });
  const all = await trio();
  const { drawer, guessers, word } = await begin(all);
  const name = drawer === all[0] ? 'Ana' : drawer === all[1] ? 'Bo' : 'Cy';
  drawer.ws.close();
  await guessers[0].until('away', (c) => c.state.players.some((p) => !p.connected));
  const back = await connect(name, 'join', drawer.state.code);
  assert.equal(back.state.you, drawer.state.you);
  assert.equal(back.state.word, word);
  back.ws.close();
  await guessers[0].until('turn end', (c) => c.state.result?.reason === 'The artist left');
  await guessers[0].until('seat removed', (c) => c.state.players.length === 2);
});

test('kicking, bad codes and full rooms', async (t) => {
  const { trio, connect } = await setup(t);
  const [a, b, c] = await trio();
  b.send({ t: 'kick', id: c.state.you }); // a vote, not enough alone
  await a.until('vote', () => a.saw('chat', (m) => /1\/2/.test(m.text)));
  a.send({ t: 'kick', id: c.state.you });
  await c.until('kicked', () => c.saw('kicked'));
  assert.ok((await connect('Cy', 'join', a.state.code)).saw('err'));
  assert.ok((await connect('Ed', 'join', 'ZZZZ')).saw('err'));
  a.send({ t: 'settings', s: { maxPlayers: 2 } });
  await a.until('limit', () => a.state.settings.maxPlayers === 2);
  assert.ok((await connect('Fi', 'join', a.state.code)).saw('err', (m) => /full/.test(m.msg)));
});

test('public games match strangers and start by themselves', async (t) => {
  const { connect, server } = await setup(t);
  const a = await connect('Ana', 'quick');
  const b = await connect('Bo', 'quick');
  assert.equal(a.state.code, b.state.code);
  await b.until('auto start', phase('choosing'));
  a.send({ t: 'leave' });
  await b.until('game over', phase('over'));
  await b.until('back to lobby', phase('lobby'));
  b.send({ t: 'leave' });
  for (let i = 0; i < 100 && server.rooms.size; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(server.rooms.size, 0);
});

test('chat spam is limited, and the sender is told', async (t) => {
  const { trio } = await setup(t, {}, { chatLimit: [6, 1.5] });
  const [a, b] = await trio();
  for (let i = 0; i < 12; i++) a.send({ t: 'chat', text: `spam ${i}` });
  await a.until('warning', () => a.saw('chat', (m) => /Slow down/.test(m.text)));
  assert.equal(b.log.filter((m) => /^spam/.test(m.text)).length, 6);
});

test('renaming works, stays unique, and cannot leak the word', async (t) => {
  const { trio } = await setup(t, { second: 200 });
  const all = await trio();
  const nameOf = (c) => all[1].state.players.find((p) => p.id === c.state.you).name;
  all[0].send({ t: 'rename', name: '  Zed  ' });
  await all[1].until('rename', () => nameOf(all[0]) === 'Zed');
  all[2].send({ t: 'rename', name: 'zed' });
  await all[1].until('unique rename', () => nameOf(all[2]) === 'zed 2');
  const { drawer, guessers, word } = await begin(all);
  const before = nameOf(drawer);
  drawer.send({ t: 'rename', name: word });
  await drawer.until('refusal', (c) => c.saw('err', (m) => /after this turn/.test(m.msg)));
  assert.equal(nameOf(drawer), before);
  guessers[0].send({ t: 'rename', name: 'Guesser' });
  await all[1].until('guesser rename', () => nameOf(guessers[0]) === 'Guesser');
});

test('garbage input does not crash the server', async (t) => {
  const { trio } = await setup(t);
  const [a, b] = await trio();
  for (const junk of ['{', 'null', '[]', '1', '{"t":"draw"}', '{"t":"draw","op":{"k":"stroke","c":"#000000","p":[null]}}',
    '{"t":"settings","s":{"rounds":"x","hints":1e99}}', '{"t":"chat","text":{}}', '{"t":"kick","id":[]}', '{"t":"choose","i":"__proto__"}']) a.ws.send(junk);
  a.send({ t: 'chat', text: 'still here' });
  await b.until('chat', () => b.saw('chat', (m) => m.text === 'still here'));
});

test('raster: bucket stays inside outlines, undo restores', () => {
  const r = new Raster(), at = (x, y) => r.px[y * W + x];
  r.apply({ k: 'stroke', c: '#000000', w: 4, p: [100, 100] });
  r.apply({ k: 'more', p: [200, 100, 200, 200, 100, 200, 100, 100] });
  r.apply({ k: 'fill', c: '#ff0000', p: [150, 150] });
  assert.equal(at(150, 150), 0xff0000ff);
  assert.equal(at(50, 50), 0xffffffff);
  const live = r.px.slice();
  r.load(r.ops);
  assert.deepEqual(r.px, live);
  r.apply({ k: 'undo' });
  assert.equal(at(150, 150), 0xffffffff);
  assert.equal(at(150, 100), 0xff000000);
});
