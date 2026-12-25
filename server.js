import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomInt } from 'node:crypto';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Room } from './lib/room.js';

const FILES = new Set(['index.html', 'style.css', 'main.js', 'raster.js', 'sound.js', 'favicon.svg', 'googleb54d7477fb1bff26.html']);
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ'; // no vowels, so codes don't spell things
const MAX_ROOMS = 2000;

export function createGameServer({ times, chatLimit = [6, 1.5] } = {}) {
  const rooms = new Map();

  const http = createServer(async (req, res) => {
    const path = req.url.split('?')[0].slice(1);
    if (path === 'healthz') return res.end('ok');
    const file = path === '' || /^[a-z]{4}$/i.test(path) ? 'index.html' : path;
    if (!FILES.has(file)) return res.writeHead(404).end('Not found');
    try {
      const body = await readFile(new URL(`./public/${file}`, import.meta.url));
      res.writeHead(200, {
        'Content-Type': `${TYPES[extname(file)]}; charset=utf-8`,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(body);
    } catch {
      res.writeHead(500).end('Server error');
    }
  });

  function createRoom(isPublic) {
    if (rooms.size >= MAX_ROOMS) return null;
    let code;
    do code = Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
    while (rooms.has(code));
    const room = new Room({ code, isPublic, times, onEmpty: () => rooms.delete(code) });
    rooms.set(code, room);
    return room;
  }

  function findRoom(msg) {
    if (msg.mode === 'create') return createRoom(false) ?? 'The server is full right now. Try again soon.';
    if (msg.mode === 'quick') {
      const open = [...rooms.values()].filter((r) => r.isPublic && !r.isFull && !r.kicked.has(msg.token));
      open.sort((a, b) => b.players.size - a.players.size);
      return open[0] ?? createRoom(true) ?? 'The server is full right now. Try again soon.';
    }
    const room = rooms.get(String(msg.code).toUpperCase());
    if (!room) return "That room doesn't exist. It may have closed.";
    if (room.kicked.has(msg.token)) return 'You were kicked from that room.';
    if (room.isFull && !room.findByToken(msg.token)) return 'That room is full.';
    return room;
  }

  const wss = new WebSocketServer({ server: http, path: '/ws', maxPayload: 256 * 1024 });
  wss.on('connection', (ws) => {
    let room = null, player = null;
    const allow = limiter(120, 80);     // any message
    const allowChat = limiter(...chatLimit); // chat lines: burst, per second
    const allowRename = limiter(3, 0.2);
    const send = (msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('error', () => {});

    ws.on('message', (data) => {
      if (!allow()) return;
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (!msg || typeof msg !== 'object') return;

      if (!player) {
        if (msg.t !== 'join' || typeof msg.token !== 'string' || !/^[\w-]{16,64}$/.test(msg.token)) return;
        const found = findRoom(msg);
        if (typeof found === 'string') return send({ t: 'err', msg: found, fatal: true });
        room = found;
        player = room.join({ token: msg.token, name: cleanName(msg.name), avatar: cleanAvatar(msg.avatar), send });
        return;
      }
      // Ignore sockets that were replaced by a newer tab, or whose player was removed.
      if (player.send !== send || !room.players.has(player.id)) return;
      switch (msg.t) {
        case 'draw': return room.draw(player, msg.op);
        case 'chat':
          if (allowChat()) return room.chat(player, msg.text ?? '');
          return send({ t: 'chat', kind: 'close', text: 'Slow down a little! That message was not sent.' });
        case 'rename':
          if (allowRename()) return room.rename(player, cleanName(msg.name));
          return send({ t: 'err', msg: 'Too many name changes. Try again in a few seconds.' });
        case 'choose': return room.choose(player, msg.i);
        case 'settings': return room.updateSettings(player, msg.s);
        case 'start': return room.requestStart(player);
        case 'again': return room.requestAgain(player);
        case 'kick': return room.kick(player, msg.id);
        case 'leave': return room.remove(player);
      }
    });

    ws.on('close', () => { if (player && player.send === send) room.disconnect(player); });
  });

  // Drop dead connections, and keep hosting proxies from closing idle ones.
  const beat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, 25_000);
  http.on('close', () => clearInterval(beat));

  return { http, wss, rooms };
}

function limiter(burst, perSecond) {
  let tokens = burst, last = Date.now();
  return () => {
    const now = Date.now();
    tokens = Math.min(burst, tokens + ((now - last) / 1000) * perSecond);
    last = now;
    if (tokens < 1) return false;
    tokens--;
    return true;
  };
}

const cleanName = (n) => String(n ?? '').replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 16) || 'Mystery Artist';
const cleanAvatar = (a) => [0, 1, 2].map((i) => (Number.isInteger(a?.[i]) ? Math.abs(a[i]) % 100 : 0));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = process.env.PORT || 3000;
  createGameServer().http.listen(port, () => console.log(`WhatTheSketch is running at http://localhost:${port}`));
}
