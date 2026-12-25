import { Raster, W, H } from '/raster.js';
import { isMuted, play, toggleMute } from '/sound.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};

// ---------- avatars ----------
const SKINS = ['#ffc93c', '#f48ba0', '#7cc6fe', '#8fd694', '#c3a6ff', '#ff9f5a', '#5ed3c4', '#e6e0cf'];
const EYES = [
  '<circle cx="14" cy="18" r="2.5"/><circle cx="26" cy="18" r="2.5"/>',
  '<path d="M11 19q3-5 6 0M23 19q3-5 6 0" fill="none"/>',
  '<circle cx="14" cy="17" r="4.5" fill="#fff"/><circle cx="26" cy="17" r="4.5" fill="#fff"/><circle cx="15" cy="18" r="1.5"/><circle cx="25" cy="18" r="1.5"/>',
  '<path d="M11 15l5 5m0-5l-5 5M24 15l5 5m0-5l-5 5" fill="none"/>',
  '<path d="M9 15h9v3q-4 5-9 0zM22 15h9v3q-4 5-9 0zM18 16h4"/>',
  '<circle cx="20" cy="16" r="6" fill="#fff"/><circle cx="20" cy="17" r="2.5"/>',
];
const MOUTHS = [
  '<path d="M13 26q7 7 14 0" fill="none"/>', '<path d="M12 25h16q-8 11-16 0z" fill="#fff"/>',
  '<circle cx="20" cy="28" r="3"/>', '<path d="M13 28h14" fill="none"/>',
  '<path d="M12 28q2-4 4 0t4 0 4 0 4 0" fill="none"/>', '<path d="M13 26q7 5 14 0" fill="none"/><path d="M20 28.5v5h5v-6z" fill="#e4576f"/>',
];
function face([a, b, c]) {
  // Only built from the constants above, never from user text.
  const node = el('div', { className: 'avatar' });
  node.innerHTML = `<svg viewBox="0 0 40 40" aria-hidden="true" stroke="#1d2430" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M20 3C31 2 38 9 37 20S31 38 20 37 2 31 3 19 10 3 20 3z" fill="${SKINS[a % SKINS.length]}"/>${EYES[b % EYES.length]}${MOUTHS[c % MOUTHS.length]}</svg>`;
  return node;
}

// ---------- saved identity ----------
const store = (area, key, make) => {
  try {
    let v = JSON.parse(area.getItem(key));
    if (v == null) area.setItem(key, JSON.stringify((v = make())));
    return v;
  } catch { return make(); }
};
const save = (area, key, v) => { try { area.setItem(key, JSON.stringify(v)); } catch { /* private mode */ } };
const randomFace = () => [SKINS, EYES, MOUTHS].map((l) => Math.floor(Math.random() * l.length));
const randomToken = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
let avatar = store(localStorage, 'wts-face', randomFace);
const token = store(sessionStorage, 'wts-token', randomToken); // per tab; lets a refresh keep your seat
$('name').value = store(localStorage, 'wts-name', () => '');

// ---------- connection ----------
let ws = null, state = null, joinMsg = null, retries = 0, deadline = 0;
const send = (msg) => { if (ws?.readyState === 1) ws.send(JSON.stringify(msg)); };

function connect(mode, code) {
  const name = $('name').value.trim();
  save(localStorage, 'wts-name', name);
  joinMsg = { t: 'join', mode, code, token, name, avatar };
  $('home-error').textContent = '';
  open();
}

function open() {
  const sock = (ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`));
  sock.onopen = () => send(joinMsg);
  sock.onmessage = (e) => sock === ws && receive(JSON.parse(e.data));
  sock.onclose = () => {
    if (sock !== ws || !joinMsg) return;
    if (!state) return goHome("Couldn't reach the server. Try again.");
    if (++retries > 10) return goHome('Lost connection to the server.');
    toast('Connection lost. Reconnecting…', 4000);
    setTimeout(() => { if (joinMsg && sock === ws) open(); }, Math.min(5000, 500 * retries));
  };
}

function goHome(message = '') {
  const old = ws;
  ws = joinMsg = state = null;
  old?.close();
  retries = 0;
  stroke = null;
  renaming = false;
  try { sessionStorage.removeItem('wts-room'); } catch { /* private mode */ }
  history.replaceState(null, '', '/');
  showInvite('');
  $('game').hidden = true;
  $('home').hidden = false;
  $('home-error').textContent = message;
}

function receive(msg) {
  if (msg.t === 'state') return onState(msg);
  if (msg.t === 'draw') { art.apply(msg.op); drawSound(msg.op); return repaint(); }
  if (msg.t === 'ops') { stroke = null; art.load(msg.ops); return repaint(); }
  if (msg.t === 'chat') return addChat(msg);
  if (msg.t === 'kicked') return goHome('You were kicked from the room.');
  if (msg.t === 'replaced') return goHome('You opened this game in another tab.');
  if (msg.t === 'err') return msg.fatal ? goHome(msg.msg) : toast(msg.msg);
}

// ---------- rendering state ----------
const me = () => state.players.find((p) => p.id === state.you);
const isDrawing = () => state?.phase === 'drawing' && state.drawerId === state.you;
const isHost = () => state.hostId === state.you;
const ranked = () => [...state.players].sort((a, b) => b.score - a.score);
const place = (p) => 1 + state.players.filter((q) => q.score > p.score).length;

function onState(next) {
  const prev = state, first = !state, before = state?.phase;
  state = next;
  retries = 0;
  deadline = next.left ? performance.now() + next.left : 0;
  if (first) {
    $('home').hidden = true;
    $('game').hidden = false;
    $('log').replaceChildren();
    $('custom').value = '';
    // From now on reconnects go to this exact room.
    joinMsg = { ...joinMsg, mode: 'join', code: next.code };
    save(sessionStorage, 'wts-room', next.code);
    history.replaceState(null, '', `/${next.code}`);
  }
  if (before !== next.phase && next.phase === 'drawing' && isDrawing()) setTool('brush');
  if (!isDrawing()) { stroke = null; $('cursor').hidden = true; }
  renderHeader();
  renderPlayers();
  renderStage();
  tick();
  if (prev) stateSounds(prev, next);
}

function stateSounds(prev, next) {
  const mine = next.drawerId === next.you;
  if (prev.phase !== next.phase) {
    if (next.phase === 'choosing' && mine) play('yourTurn');
    if (next.phase === 'drawing') play('start');
    if (next.phase === 'over') play('win');
    if (next.phase === 'reveal' && next.result) play(next.result.reason === 'Everyone got it' ? 'allGuessed' : 'timeUp');
    return;
  }
  const newlyRight = next.players.filter((p) => p.guessed && !prev.players.find((q) => q.id === p.id)?.guessed);
  if (newlyRight.length) return play(newlyRight.some((p) => p.id === next.you) ? 'correct' : 'otherCorrect');
  const shown = (s) => s.mask?.filter(Boolean).length ?? 0;
  if (shown(next) > shown(prev)) play('hint');
  if (next.players.length > prev.players.length) play('join');
  if (next.players.length < prev.players.length) play('leave');
}
const drawSound = (op) => { if (op.k === 'fill' || op.k === 'clear') play(op.k); };

function renderHeader() {
  const { phase, round, settings, word, mask, code } = state;
  $('round').textContent = ['lobby', 'over'].includes(phase) ? '' : `Round ${round} of ${settings.rounds}`;
  $('copy-link').textContent = `Invite: ${code}`;
  const box = $('word');
  box.replaceChildren();
  if (phase === 'reveal' && state.result) box.append(state.result.word);
  else if (word) box.append(isDrawing() ? `Draw: ${word}` : word);
  else if (mask) {
    const sizes = mask.map((c) => (c === ' ' ? ' ' : 'x')).join('').split(' ').map((s) => s.length).join(' ');
    const blanks = el('span', { className: 'blanks' }, ...mask.map((c) => el('i', { className: c === ' ' ? 'gap' : '', textContent: c ?? '' })));
    blanks.append(el('small', { textContent: `(${sizes})` }));
    box.append(blanks);
  } else box.append({ lobby: 'WhatTheSketch', over: 'Final scores' }[phase] ?? '');
}

function renderPlayers() {
  if (renaming) return; // don't wipe the box while someone is typing in it
  $('players').replaceChildren(...ranked().map((p) => {
    const role = p.id === state.drawerId ? 'drawing' : p.id === state.hostId ? 'host' : '';
    const li = el('li', { className: `${p.guessed ? 'guessed' : ''} ${p.connected ? '' : 'away'}` },
      face(p.avatar),
      el('div', { className: 'info' },
        p.id === state.you
          ? el('button', { className: 'name me', textContent: p.name, title: 'Change your name', ariaLabel: `${p.name} (you). Change your name`, onclick: startRename })
          : el('div', { className: 'name', textContent: p.name, title: p.name }),
        el('small', { textContent: [`${p.score} pts`, p.connected ? role : 'reconnecting'].filter(Boolean).join(', ') })));
    if (p.id !== state.you) {
      li.append(el('button', { textContent: 'Kick', ariaLabel: `Kick ${p.name}`, onclick: () => {
        if (!isHost() || confirm(`Kick ${p.name}?`)) send({ t: 'kick', id: p.id });
      } }));
    }
    return li;
  }));
}

let renaming = false;
function startRename(e) {
  const old = me().name;
  const box = el('input', { value: old, maxLength: 16, ariaLabel: 'Your new name', autocomplete: 'off' });
  const finish = (keep) => {
    if (!renaming) return;
    renaming = false;
    const name = box.value.trim();
    if (keep && name && name !== old) {
      send({ t: 'rename', name });
      save(localStorage, 'wts-name', name);
      if (joinMsg) joinMsg.name = name;
      $('name').value = name;
    }
    if (state) renderPlayers();
  };
  box.onkeydown = (k) => {
    if (k.isComposing) return;
    if (k.key === 'Enter') finish(true);
    if (k.key === 'Escape') finish(false);
  };
  box.onblur = () => finish(true);
  renaming = true;
  e.currentTarget.replaceWith(box);
  box.focus();
  box.select();
}

function renderStage() {
  const { phase } = state, lobby = phase === 'lobby';
  $('lobby').hidden = !lobby;
  $('board').hidden = lobby;
  $('board').classList.toggle('mine', isDrawing());
  $('tools').hidden = !isDrawing();
  $('chat-input').placeholder = phase === 'drawing' && !isDrawing() && !me().guessed ? 'Type your guess' : 'Say something';
  if (lobby) renderLobby();
  const content = { choosing: choosingView, reveal: revealView, over: overView }[phase]?.() ?? [];
  $('overlay').replaceChildren(...content);
  $('overlay').hidden = !content.length;
}

function renderLobby() {
  const { settings, isPublic, code, players, customCount } = state;
  $('lobby-title').replaceChildren(...(isPublic ? ['Online game'] : ['Room code ', el('b', { textContent: code })]));
  $('lobby-note').textContent = isPublic
    ? (players.length < 2 ? 'Waiting for one more player. You can also invite a friend with the link above.' : 'Starting in a few seconds.')
    : isHost() ? 'Share the invite link, then start when everyone is here.' : 'Waiting for the host to start.';
  $('settings').hidden = isPublic;
  $('settings').disabled = !isHost();
  $('start').hidden = !isHost();
  $('start').disabled = players.filter((p) => p.connected).length < 2;
  $('start').textContent = $('start').disabled ? 'Need at least 2 players' : 'Start game';
  $('custom-label').hidden = !isHost();
  for (const s of document.querySelectorAll('#settings select')) if (s !== document.activeElement) s.value = settings[s.dataset.key];
  $('custom-only').checked = settings.customOnly;
  $('custom-count').textContent = customCount ? `${customCount} custom word${customCount === 1 ? '' : 's'} added` : '';
}

function choosingView() {
  if (state.drawerId === state.you) {
    return [el('h2', { textContent: 'Pick a word to draw' }),
      el('div', { className: 'choices' }, ...state.choices.map((w, i) => el('button', { textContent: w, onclick: () => send({ t: 'choose', i }) })))];
  }
  const drawer = state.players.find((p) => p.id === state.drawerId);
  return drawer ? [face(drawer.avatar), el('h2', { textContent: `${drawer.name} is picking a word` })] : [];
}

function revealView() {
  if (!state.result) return [];
  const rows = [...state.players].sort((a, b) => b.gain - a.gain).map((p) =>
    el('li', {}, el('span', { textContent: p.name }), el('span', { className: p.gain ? 'up' : '', textContent: p.gain ? `+${p.gain}` : '0' })));
  return [el('p', { textContent: state.result.reason }), el('h2', { textContent: `The word was "${state.result.word}"` }),
    el('ul', { className: 'gains' }, ...rows)];
}

function overView() {
  const top = ranked(), winners = top.filter((p) => p.score === top[0].score);
  const step = (p, i) => p && el('div', { className: `p${i + 1}` }, face(p.avatar), el('b', { textContent: p.name }),
    el('small', { textContent: `${p.score} pts` }), el('div', { className: 'step', textContent: place(p) }));
  const podium = el('div', { className: 'podium' }, ...[step(top[1], 1), step(top[0], 0), step(top[2], 2)].filter(Boolean));
  const rest = el('ul', { className: 'gains' }, ...top.slice(3).map((p) =>
    el('li', {}, el('span', { textContent: `${place(p)}. ${p.name}` }), el('span', { textContent: `${p.score} pts` }))));
  const title = winners.length > 1 ? `It's a tie: ${winners.map((p) => p.name).join(' and ')}` : `${top[0].name} wins!`;
  const next = state.isPublic ? el('p', { textContent: 'The next game starts soon.' })
    : isHost() ? el('button', { className: 'primary', textContent: 'Play again', onclick: () => send({ t: 'again' }) })
      : el('p', { textContent: 'Waiting for the host to start another game.' });
  return [el('h2', { textContent: title }), podium, ...(top.length > 3 ? [rest] : []), next];
}

function tick() {
  if (!state) return;
  const shown = $('timer').textContent;
  const left = deadline ? Math.max(0, Math.ceil((deadline - performance.now()) / 1000)) : null;
  $('timer').hidden = left === null;
  $('timer').textContent = left ?? '';
  $('timer').classList.toggle('low', state.phase === 'drawing' && left !== null && left <= 10);
  if (state.phase === 'drawing' && left > 0 && left <= 10 && String(left) !== shown) play('tick');
}
setInterval(tick, 250);

// ---------- chat ----------
function addChat({ kind, from, text }) {
  if (kind === 'close') play('close');
  const log = $('log'), stick = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  const line = el('p', { className: kind ?? '' });
  if (from) line.append(el('b', { textContent: `${from}: ` }));
  line.append(text);
  log.append(line);
  while (log.childElementCount > 200) log.firstChild.remove();
  if (stick) log.scrollTop = log.scrollHeight;
}
$('chat-form').onsubmit = (e) => {
  e.preventDefault();
  const text = $('chat-input').value.trim();
  if (text) send({ t: 'chat', text });
  $('chat-input').value = '';
};

// ---------- drawing ----------
const art = new Raster();
const ctx = $('canvas').getContext('2d');
const image = new ImageData(new Uint8ClampedArray(art.px.buffer), W, H);
let painting = false;
function repaint() {
  if (painting) return;
  painting = true;
  requestAnimationFrame(() => { painting = false; ctx.putImageData(image, 0, 0); });
}
repaint();

const COLORS = [
  '#000000', '#5f6368', '#8b4513', '#c1121f', '#f26419', '#ffd60a', '#2d9d3a', '#0a9396', '#1d6fe0', '#1b2a80', '#7b2cbf', '#e0479e', '#c98b5e',
  '#ffffff', '#c4c7cc', '#5a2d0c', '#ff6b6b', '#ffb26b', '#fff3a0', '#9be36d', '#7de2d1', '#8ecbff', '#5c6fd6', '#c9a0ff', '#ffb3d9', '#ffdbb8',
];
const SIZES = [4, 10, 20, 36, 60];
let tool = 'brush', color = COLORS[0], size = SIZES[1], stroke = null, pending = [];

for (const c of COLORS) {
  const b = el('button', { title: c, ariaLabel: `Color ${c}`, onclick: () => { color = c; setTool(tool === 'eraser' ? 'brush' : tool); } });
  b.style.background = b.dataset.color = c;
  $('colors').append(b);
}
for (const s of SIZES) {
  const dot = el('i'), b = el('button', { ariaLabel: `Brush size ${s}`, onclick: () => { size = s; setTool(tool); } }, dot);
  dot.style.width = dot.style.height = `${4 + s * 0.4}px`;
  b.dataset.size = s;
  $('sizes').append(b);
}
function setTool(t) {
  tool = t;
  const press = (sel, test) => document.querySelectorAll(sel).forEach((b) => b.setAttribute('aria-pressed', test(b)));
  press('#modes [data-tool]', (b) => b.dataset.tool === tool);
  press('#colors button', (b) => b.dataset.color === color);
  press('#sizes button', (b) => +b.dataset.size === size);
  if (tool === 'fill') $('cursor').hidden = true;
}
for (const b of document.querySelectorAll('[data-tool]')) b.onclick = () => setTool(b.dataset.tool);
setTool('brush');

const act = (op) => { art.apply(op); drawSound(op); repaint(); send({ t: 'draw', op }); };
const undo = () => { if (isDrawing() && !stroke && art.ops.length) act({ k: 'undo' }); };
$('undo').onclick = undo;
$('clear').onclick = () => { if (isDrawing() && !stroke && art.ops.length) act({ k: 'clear' }); }; // undo brings it back

const point = (e) => {
  const r = $('canvas').getBoundingClientRect();
  return [Math.round(((e.clientX - r.left) / r.width) * W), Math.round(((e.clientY - r.top) / r.height) * H)];
};
const flush = () => {
  if (pending.length && stroke !== null) send({ t: 'draw', op: { k: 'more', p: pending } });
  pending = [];
};
setInterval(flush, 40);

const canvas = $('canvas');
canvas.onpointerdown = (e) => {
  if (!isDrawing() || e.button !== 0 || stroke !== null) return;
  e.preventDefault();
  document.activeElement?.blur?.();
  const p = point(e);
  if (tool === 'fill') return act({ k: 'fill', c: color, p });
  try { canvas.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
  stroke = e.pointerId;
  pending = [];
  act({ k: 'stroke', c: tool === 'eraser' ? '#ffffff' : color, w: size, p });
};
canvas.onpointermove = (e) => {
  moveCursor(e);
  if (e.pointerId !== stroke) return;
  const events = e.getCoalescedEvents?.() ?? [];
  const pts = (events.length ? events : [e]).flatMap(point);
  art.apply({ k: 'more', p: pts });
  pending.push(...pts);
  repaint();
};
canvas.onpointerup = canvas.onpointercancel = (e) => {
  if (e.pointerId !== stroke) return;
  flush();
  stroke = null;
};
canvas.onpointerleave = () => { $('cursor').hidden = true; };
function moveCursor(e) {
  const c = $('cursor');
  c.hidden = !isDrawing() || tool === 'fill' || e.pointerType === 'touch';
  if (c.hidden) return;
  const r = canvas.getBoundingClientRect();
  c.style.width = c.style.height = `${(size * r.width) / W}px`;
  c.style.left = `${e.clientX - r.left}px`;
  c.style.top = `${e.clientY - r.top}px`;
}
addEventListener('keydown', (e) => {
  if (!isDrawing() || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); return undo(); }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const t = { b: 'brush', f: 'fill', e: 'eraser' }[e.key.toLowerCase()];
  if (t) setTool(t);
});

// ---------- lobby & home controls ----------
const OPTIONS = { rounds: [1, 2, 3, 4, 5, 6, 8, 10], drawTime: [30, 45, 60, 80, 100, 120, 150, 180, 240], maxPlayers: [2, 3, 4, 5, 6, 8, 10, 12, 16], hints: [0, 1, 2, 3, 4, 5] };
for (const s of document.querySelectorAll('#settings select')) {
  const key = s.dataset.key;
  s.append(...OPTIONS[key].map((v) => el('option', { value: v, textContent: key === 'drawTime' ? `${v} seconds` : v })));
  s.onchange = () => send({ t: 'settings', s: { [key]: +s.value } });
}
let customTimer;
const sendCustom = () => { clearTimeout(customTimer); customTimer = null; send({ t: 'settings', s: { customWords: $('custom').value } }); };
$('custom').oninput = () => { clearTimeout(customTimer); customTimer = setTimeout(sendCustom, 400); };
$('custom-only').onchange = (e) => send({ t: 'settings', s: { customOnly: e.target.checked } });
$('lobby').onsubmit = (e) => {
  e.preventDefault();
  if (customTimer) sendCustom();
  send({ t: 'start' });
};

let inviteCode = '';
function showInvite(code) {
  inviteCode = code;
  $('invite').hidden = !code;
  $('invite-code').textContent = code;
  $('main-btn').textContent = code ? 'Join room' : 'Play online';
}
$('join-form').onsubmit = (e) => {
  e.preventDefault();
  if ($('code').value.trim() && document.activeElement === $('code')) return joinCode();
  connect(inviteCode ? 'join' : 'quick', inviteCode);
};
$('create-btn').onclick = () => connect('create');
const joinCode = () => {
  const code = $('code').value.trim().toUpperCase();
  if (/^[A-Z]{4}$/.test(code)) connect('join', code);
  else $('home-error').textContent = 'Room codes are 4 letters.';
};
$('code-btn').onclick = joinCode;
$('avatar').onclick = () => { avatar = randomFace(); save(localStorage, 'wts-face', avatar); showFace(); };
const showFace = () => $('avatar').replaceChildren(face(avatar).firstChild);
showFace();
const showMute = () => {
  $('mute').textContent = isMuted() ? '🔇' : '🔊';
  $('mute').title = $('mute').ariaLabel = isMuted() ? 'Turn sound on' : 'Turn sound off';
};
$('mute').onclick = () => { toggleMute(); showMute(); play('join'); };
showMute();
$('leave').onclick = () => { send({ t: 'leave' }); goHome(); };
$('copy-link').onclick = async () => {
  const link = `${location.origin}/${state.code}`;
  try { await navigator.clipboard.writeText(link); toast('Invite link copied'); } catch { prompt('Copy this link:', link); }
};
let toastTimer;
function toast(text, ms = 2500) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, ms);
}

// An invite link shows the join screen; a refresh drops you straight back in.
const linked = location.pathname.slice(1).toUpperCase();
if (/^[A-Z]{4}$/.test(linked)) {
  let last = null;
  try { last = JSON.parse(sessionStorage.getItem('wts-room')); } catch { /* ignore */ }
  showInvite(linked);
  if (last === linked) connect('join', linked);
}
