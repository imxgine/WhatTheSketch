import { randomInt, randomUUID } from 'node:crypto';
import { CORE, EXTENDED, isClose, normalize, parseWords } from './words.js';

export const TIMES = {
  choose: 15_000,      // drawer picks a word
  reveal: 6_000,       // answer shown between turns
  publicStart: 10_000, // countdown in public lobbies
  publicAgain: 15_000, // podium time in public rooms
  drawerGrace: 8_000,  // a disconnected drawer may come back within this
  playerGrace: 30_000, // a disconnected player keeps their seat for this long
  second: 1_000,       // length of one drawing "second" (tests shrink it)
};

const LIMITS = { rounds: [1, 10], drawTime: [20, 240], maxPlayers: [2, 16], hints: [0, 5] };
const MAX_OPS = 1500;
const MAX_COORDS = 150_000;

export class Room {
  constructor({ code, isPublic = false, times = {}, onEmpty = () => {} }) {
    this.code = code;
    this.isPublic = isPublic;
    this.times = { ...TIMES, ...times };
    this.onEmpty = onEmpty;
    this.settings = { rounds: 3, drawTime: 80, maxPlayers: isPublic ? 8 : 12, hints: 2, customOnly: false };
    this.custom = [];
    this.players = new Map(); // id -> player, in join order
    this.kicked = new Set();
    this.hostId = null;
    this.phase = 'lobby'; // lobby | choosing | drawing | reveal | over
    this.used = new Set();
    this.hintTimers = [];
    this.resetTurn();
    this.round = 0;
  }

  // ---------- players ----------

  get connected() { return [...this.players.values()].filter((p) => p.connected); }
  get isFull() { return this.players.size >= this.settings.maxPlayers; }
  findByToken(token) { return [...this.players.values()].find((p) => p.token === token); }

  /** Add a player, or give a returning one their seat back. */
  join({ token, name, avatar, send }) {
    let p = this.findByToken(token);
    if (p) {
      if (p.connected) p.send({ t: 'replaced' });
      clearTimeout(p.graceTimer);
      Object.assign(p, { send, connected: true });
    } else {
      p = { id: randomUUID().slice(0, 8), token, name: this.uniqueName(name), avatar, send,
            score: 0, guessed: false, gain: 0, connected: true, votes: new Set() };
      this.players.set(p.id, p);
      if (!this.isPublic && !this.hostId) this.hostId = p.id;
      this.say(`${p.name} joined`, 'info');
    }
    p.send({ t: 'ops', ops: this.ops });
    this.checkPublicLobby();
    this.sync();
    return p;
  }

  rename(p, name) {
    if (name === p.name) return;
    // Otherwise a name could be used to give away the answer.
    const knows = p.id === this.drawerId ? ['choosing', 'drawing'].includes(this.phase) : this.phase === 'drawing' && p.guessed;
    if (knows) return p.send({ t: 'err', msg: 'You can change your name after this turn.' });
    const old = p.name;
    p.name = this.uniqueName(name, p);
    if (p.name === old) return;
    this.say(`${old} is now ${p.name}`, 'info');
    this.sync();
  }

  uniqueName(name, self) {
    const taken = new Set([...this.players.values()].filter((p) => p !== self).map((p) => p.name.toLowerCase()));
    let out = name;
    for (let n = 2; taken.has(out.toLowerCase()); n++) out = `${name} ${n}`;
    return out;
  }

  disconnect(p) {
    if (!this.players.has(p.id)) return;
    p.connected = false;
    p.graceTimer = setTimeout(() => this.remove(p), this.times.playerGrace);
    if (p.id === this.drawerId && (this.phase === 'choosing' || this.phase === 'drawing')) {
      const turn = this.turn;
      setTimeout(() => {
        if (!p.connected && this.turn === turn) this.drawerGone(p);
      }, this.times.drawerGrace);
    }
    this.checkPublicLobby();
    this.sync();
    this.checkAllGuessed();
  }

  remove(p, why = 'left') {
    if (!this.players.delete(p.id)) return;
    clearTimeout(p.graceTimer);
    for (const other of this.players.values()) other.votes.delete(p.id);
    if (!this.players.size) {
      this.destroy();
      return this.onEmpty(this);
    }
    this.say(`${p.name} ${why}`, 'info');
    if (this.hostId === p.id) {
      const next = this.connected[0] ?? this.players.values().next().value;
      this.hostId = next.id;
      this.say(`${next.name} is now the host`, 'info');
    }
    const playing = ['choosing', 'drawing', 'reveal'].includes(this.phase);
    if (playing && this.players.size < 2) this.gameOver();
    else if (p.id === this.drawerId) this.drawerGone(p);
    this.checkPublicLobby();
    this.sync();
    this.checkAllGuessed();
  }

  drawerGone(p) {
    if (this.phase === 'choosing') {
      this.say(`${p.name} was skipped`, 'info');
      this.nextTurn();
    } else if (this.phase === 'drawing') this.endTurn('The artist left');
  }

  kick(by, targetId) {
    const target = this.players.get(targetId);
    if (!target || target === by) return;
    if (by.id !== this.hostId) {
      target.votes.add(by.id);
      const need = Math.max(2, Math.floor(this.connected.length / 2) + 1);
      if (target.votes.size < need) {
        return this.say(`${by.name} voted to kick ${target.name} (${target.votes.size}/${need})`, 'info');
      }
    }
    this.kicked.add(target.token);
    target.send({ t: 'kicked' });
    this.remove(target, 'was kicked');
  }

  // ---------- settings ----------

  updateSettings(by, s) {
    if (by.id !== this.hostId || this.phase !== 'lobby' || !s || typeof s !== 'object') return;
    for (const [key, [lo, hi]] of Object.entries(LIMITS)) {
      if (Number.isFinite(s[key])) this.settings[key] = Math.min(hi, Math.max(lo, Math.round(s[key])));
    }
    if (typeof s.customOnly === 'boolean') this.settings.customOnly = s.customOnly;
    if (typeof s.customWords === 'string') this.custom = parseWords(s.customWords);
    this.sync();
  }

  // ---------- game flow ----------

  setPhase(phase, ms, next) {
    clearTimeout(this.timer);
    this.phase = phase;
    this.total = ms ?? 0;
    this.endsAt = ms ? Date.now() + ms : 0;
    if (ms) this.timer = setTimeout(next, ms);
  }

  checkPublicLobby() {
    if (!this.isPublic || this.phase !== 'lobby') return;
    const ready = this.connected.length >= 2;
    if (ready && !this.endsAt) this.setPhase('lobby', this.times.publicStart, () => this.start());
    if (!ready && this.endsAt) this.setPhase('lobby');
  }

  requestStart(by) {
    if (by.id !== this.hostId || this.phase !== 'lobby') return;
    if (this.connected.length < 2) return by.send({ t: 'err', msg: 'You need at least 2 players to start.' });
    this.start();
  }

  requestAgain(by) {
    if (by.id === this.hostId && this.phase === 'over') this.toLobby();
  }

  toLobby() {
    this.setPhase('lobby');
    this.resetTurn();
    this.wipe();
    this.round = 0;
    for (const p of this.players.values()) p.score = 0;
    this.checkPublicLobby();
    this.sync();
  }

  start() {
    this.round = 1;
    this.drawn = new Set();
    for (const p of this.players.values()) p.score = 0;
    this.nextTurn();
  }

  resetTurn() {
    this.turn = (this.turn ?? 0) + 1;
    this.hintTimers.forEach(clearTimeout);
    this.hintTimers = [];
    this.drawerId = null;
    this.word = null;
    this.mask = null;
    this.choices = [];
    this.result = null;
    this.ops = [];
    this.coords = 0;
    this.openStroke = null;
    for (const p of this.players?.values() ?? []) Object.assign(p, { guessed: false, gain: 0 });
  }

  wipe() { this.broadcast({ t: 'ops', ops: [] }); }

  nextTurn() {
    this.resetTurn();
    this.wipe();
    if (this.players.size < 2) return this.gameOver();
    if (!this.connected.length) {
      this.setPhase('reveal', this.times.reveal, () => this.nextTurn());
      return;
    }
    let drawer = this.connected.find((p) => !this.drawn.has(p.id));
    if (!drawer) {
      if (this.round >= this.settings.rounds) return this.gameOver();
      this.round++;
      this.drawn.clear();
      drawer = this.connected[0];
    }
    this.drawn.add(drawer.id);
    this.drawerId = drawer.id;
    this.choices = this.pickChoices();
    this.setPhase('choosing', this.times.choose, () => this.choose(drawer, randomInt(this.choices.length)));
    this.sync();
  }

  pickChoices() {
    // Two well-known words plus one wildcard; a custom word replaces the first when provided.
    let pools = [CORE, CORE, EXTENDED];
    if (this.custom.length) pools = this.settings.customOnly ? Array(3).fill(this.custom) : [this.custom, CORE, EXTENDED];
    const out = [];
    for (const pool of pools) {
      let free = pool.filter((w) => !this.used.has(normalize(w)) && !out.includes(w));
      if (!free.length) {
        // Everything has been offered: recycle this pool.
        for (const w of pool) this.used.delete(normalize(w));
        free = pool.filter((w) => !out.includes(w));
      }
      if (free.length) out.push(free[randomInt(free.length)]);
    }
    return out;
  }

  choose(by, index) {
    if (this.phase !== 'choosing' || by.id !== this.drawerId || !this.choices[index]) return;
    this.word = this.choices[index];
    this.used.add(normalize(this.word));
    this.choices = [];
    const chars = Array.from(this.word);
    this.mask = chars.map((c) => (/[\p{L}\p{N}]/u.test(c) ? null : c));
    const ms = this.settings.drawTime * this.times.second;
    this.setPhase('drawing', ms, () => this.endTurn("Time's up"));

    // Reveal letters between 45% and 85% of the turn, never more than half the word.
    const letters = this.mask.filter((c) => c === null).length;
    const hints = Math.min(this.settings.hints, Math.floor(letters / 2));
    for (let i = 0; i < hints; i++) {
      const at = hints === 1 ? 0.65 : 0.45 + (0.4 * i) / (hints - 1);
      this.hintTimers.push(setTimeout(() => {
        const hidden = this.mask.flatMap((c, j) => (c === null ? [j] : []));
        const j = hidden[randomInt(hidden.length)];
        this.mask[j] = chars[j];
        this.sync();
      }, ms * at));
    }
    this.sync();
  }

  checkAllGuessed() {
    if (this.phase !== 'drawing') return;
    const guessers = this.connected.filter((p) => p.id !== this.drawerId);
    if (guessers.length && guessers.every((p) => p.guessed)) this.endTurn('Everyone got it');
  }

  endTurn(reason) {
    if (this.phase !== 'drawing') return;
    this.hintTimers.forEach(clearTimeout);
    this.openStroke = null;
    const drawer = this.players.get(this.drawerId);
    const guessers = [...this.players.values()].filter((p) => p !== drawer && (p.connected || p.guessed));
    if (drawer && guessers.length) {
      // The artist earns 60% of the average guesser's points, so clear drawings pay off.
      const sum = guessers.reduce((n, p) => n + p.gain, 0);
      drawer.gain = Math.round((0.6 * sum) / guessers.length);
      drawer.score += drawer.gain;
    }
    this.result = { reason, word: this.word };
    this.setPhase('reveal', this.times.reveal, () => this.nextTurn());
    this.sync();
  }

  gameOver() {
    this.resetTurn();
    this.wipe();
    if (this.isPublic) this.setPhase('over', this.times.publicAgain, () => this.toLobby());
    else this.setPhase('over');
    this.sync();
  }

  // ---------- chat & guesses ----------

  chat(p, raw) {
    const text = String(raw).replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!text) return;
    const msg = { t: 'chat', from: p.name, id: p.id, text };
    if (this.phase !== 'drawing') return this.broadcast(msg);

    const knows = (q) => q.guessed || q.id === this.drawerId;
    // People who know the word talk among themselves so they can't spoil it.
    if (knows(p)) return this.connected.filter(knows).forEach((q) => q.send({ ...msg, kind: 'knows' }));

    const guess = normalize(text), answer = normalize(this.word);
    if (guess === answer) {
      const left = Math.max(0, this.endsAt - Date.now()) / this.total;
      p.guessed = true;
      p.gain = Math.round(50 + 450 * left);
      p.score += p.gain;
      this.say(`${p.name} guessed the word!`, 'correct');
      this.sync();
      return this.checkAllGuessed();
    }
    this.broadcast(msg);
    if (isClose(guess, answer)) p.send({ t: 'chat', kind: 'close', text: `"${text}" is really close!` });
  }

  // ---------- drawing ----------

  draw(p, op) {
    if (this.phase !== 'drawing' || p.id !== this.drawerId || !op || typeof op !== 'object') return;
    const clean = this.applyOp(op);
    if (clean) this.connected.forEach((q) => q !== p && q.send({ t: 'draw', op: clean }));
  }

  /** Validate an op, record it, and return the sanitized version (or null). */
  applyOp(op) {
    if (op.k === 'undo') {
      this.openStroke = null;
      return this.ops.pop() ? { k: 'undo' } : null;
    }
    if (op.k === 'more') {
      const pts = cleanPoints(op.p);
      if (!this.openStroke || !pts || this.coords + pts.length > MAX_COORDS) return null;
      this.coords += pts.length;
      for (const n of pts) this.openStroke.p.push(n);
      return { k: 'more', p: pts };
    }
    if (this.ops.length >= MAX_OPS) return null;
    let clean = null;
    if (op.k === 'clear') clean = { k: 'clear' };
    else if (/^#[0-9a-f]{6}$/.test(op.c)) {
      const pts = cleanPoints(op.p);
      if (!pts) return null;
      if (op.k === 'fill') clean = { k: 'fill', c: op.c, p: pts.slice(0, 2) };
      if (op.k === 'stroke' && Number.isFinite(op.w) && this.coords + pts.length <= MAX_COORDS) {
        this.coords += pts.length;
        clean = { k: 'stroke', c: op.c, w: Math.min(80, Math.max(1, Math.round(op.w))), p: pts };
      }
    }
    if (!clean) return null;
    this.ops.push(clean);
    this.openStroke = clean.k === 'stroke' ? clean : null;
    // Copy the points: "more" keeps growing the stored stroke.
    return clean.p ? { ...clean, p: [...clean.p] } : clean;
  }

  // ---------- output ----------

  broadcast(msg) { this.connected.forEach((p) => p.send(msg)); }
  say(text, kind) { this.broadcast({ t: 'chat', kind, text }); }

  /** Everyone gets their own view: only people allowed to know the word receive it. */
  sync() {
    const base = {
      t: 'state', code: this.code, isPublic: this.isPublic, phase: this.phase, round: this.round,
      settings: this.settings, customCount: this.custom.length, hostId: this.hostId, drawerId: this.drawerId,
      left: this.endsAt ? Math.max(0, this.endsAt - Date.now()) : 0, total: this.total ?? 0,
      mask: this.mask, result: this.result,
      players: [...this.players.values()].map(({ id, name, avatar, score, guessed, gain, connected }) =>
        ({ id, name, avatar, score, guessed, gain, connected })),
    };
    for (const p of this.connected) {
      const drawing = p.id === this.drawerId;
      p.send({ ...base, you: p.id, word: drawing || p.guessed ? this.word : null, choices: drawing ? this.choices : [] });
    }
  }

  destroy() {
    clearTimeout(this.timer);
    this.hintTimers.forEach(clearTimeout);
  }
}

function cleanPoints(p) {
  if (!Array.isArray(p) || p.length < 2 || p.length % 2 || p.length > 2000) return null;
  if (!p.every(Number.isFinite)) return null;
  return p.map((n) => Math.min(1000, Math.max(-200, Math.round(n))));
}
