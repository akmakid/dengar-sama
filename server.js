const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const MAX_QUEUE = 100;
const EMPTY_ROOM_TTL = 30 * 60 * 1000; // bilik kosong dipadam selepas 30 minit
const MAX_CHAT = 100; // mesej terakhir yang disimpan untuk orang yang baru masuk
const MAX_CHAT_LENGTH = 300;
const CHAT_BURST = 5; // paling banyak 5 mesej...
const CHAT_WINDOW = 5000; // ...dalam 5 saat, setiap orang

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 10_000 });

app.use(express.static(path.join(__dirname, 'public')));
app.get('/bilik/:code', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Semua bilik disimpan dalam memori. Restart server = bilik hilang.
const rooms = new Map();

function newCode() {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  let code;
  do {
    code = Array.from({ length: 6 }, () => chars[crypto.randomInt(chars.length)]).join('');
  } while (rooms.has(code));
  return code;
}

// Kedudukan lagu sekarang, dalam saat
function positionOf(room) {
  return room.playing ? room.position + (Date.now() - room.updatedAt) / 1000 : room.position;
}

function setPlayback(room, playing, position) {
  room.playing = playing;
  room.position = Math.max(0, position);
  room.updatedAt = Date.now();
}

function nextTrack(room) {
  room.current = room.queue.shift() || null;
  setPlayback(room, Boolean(room.current), 0);
}

function broadcast(code) {
  const room = rooms.get(code);
  if (!room) return;
  io.to(code).emit('state', {
    current: room.current,
    queue: room.queue,
    playing: room.playing,
    position: room.position,
    updatedAt: room.updatedAt,
    members: [...room.members.values()],
  });
}

function parseVideoId(input) {
  const text = String(input || '').trim();
  const valid = (id) => (/^[\w-]{11}$/.test(id || '') ? id : null);
  if (valid(text)) return text;
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    const host = url.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
    if (host === 'youtu.be') return valid(url.pathname.split('/')[1]);
    if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      const [, kind, id] = url.pathname.split('/');
      if (kind === 'watch') return valid(url.searchParams.get('v'));
      if (['embed', 'shorts', 'live'].includes(kind)) return valid(id);
    }
  } catch {
    // bukan URL
  }
  return null;
}

async function fetchTitle(videoId) {
  try {
    const target = encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`);
    const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${target}`, {
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return String(data.title || '').slice(0, 200) || null;
  } catch {
    return null;
  }
}

io.on('connection', (socket) => {
  let code = null;
  const reply = (ack, data) => typeof ack === 'function' && ack(data);
  const myRoom = () => (code ? rooms.get(code) : undefined);

  socket.on('time', (ack) => reply(ack, Date.now()));

  socket.on('create', (ack) => {
    const fresh = newCode();
    rooms.set(fresh, {
      current: null,
      queue: [],
      playing: false,
      position: 0,
      updatedAt: Date.now(),
      members: new Map(),
      chat: [],
      emptySince: Date.now(),
    });
    reply(ack, { code: fresh });
  });

  socket.on('join', (data, ack) => {
    const wanted = String(data?.code || '').toLowerCase();
    const room = rooms.get(wanted);
    if (!room) return reply(ack, { error: 'Bilik tak jumpa. Mungkin dah tamat.' });
    if (code) return reply(ack, { error: 'Dah ada dalam bilik.' });
    code = wanted;
    const name = String(data?.name || '').trim().slice(0, 24) || 'Tetamu';
    room.members.set(socket.id, name);
    room.emptySince = null;
    socket.join(code);
    reply(ack, { ok: true, chat: room.chat });
    broadcast(code);
  });

  const chatTimes = [];
  socket.on('chat', (text, ack) => {
    const room = myRoom();
    if (!room || !room.members.has(socket.id)) return reply(ack, { error: 'Tak ada dalam bilik.' });
    if (typeof text !== 'string') return reply(ack, { error: 'Mesej tak sah.' });
    const body = text.replace(/\s+/g, ' ').trim().slice(0, MAX_CHAT_LENGTH);
    if (!body) return reply(ack, { error: 'Mesej kosong.' });
    const now = Date.now();
    while (chatTimes.length && now - chatTimes[0] > CHAT_WINDOW) chatTimes.shift();
    if (chatTimes.length >= CHAT_BURST) return reply(ack, { error: 'Terlalu laju. Tunggu sekejap.' });
    chatTimes.push(now);
    const msg = { id: crypto.randomUUID(), name: room.members.get(socket.id), text: body, at: now };
    room.chat.push(msg);
    if (room.chat.length > MAX_CHAT) room.chat.shift();
    reply(ack, { ok: true });
    // Penghantar dapat tanda "mine" supaya mesej sendiri nampak lain
    socket.emit('chat', { ...msg, mine: true });
    socket.to(code).emit('chat', msg);
  });

  socket.on('add', async (link, ack) => {
    if (!myRoom()) return reply(ack, { error: 'Tak ada dalam bilik.' });
    const videoId = parseVideoId(link);
    if (!videoId) return reply(ack, { error: 'Link YouTube tak sah.' });
    const title = await fetchTitle(videoId);
    const room = myRoom();
    if (!room || !room.members.has(socket.id)) return reply(ack, { error: 'Tak ada dalam bilik.' });
    if (room.queue.length >= MAX_QUEUE) return reply(ack, { error: 'Queue dah penuh.' });
    room.queue.push({
      id: crypto.randomUUID(),
      videoId,
      title: title || `Video ${videoId}`,
      addedBy: room.members.get(socket.id),
    });
    if (!room.current) nextTrack(room);
    reply(ack, { ok: true });
    broadcast(code);
  });

  socket.on('remove', (id) => {
    const room = myRoom();
    if (!room) return;
    room.queue = room.queue.filter((track) => track.id !== id);
    broadcast(code);
  });

  socket.on('play', () => {
    const room = myRoom();
    if (!room?.current || room.playing) return;
    setPlayback(room, true, room.position);
    broadcast(code);
  });

  socket.on('pause', () => {
    const room = myRoom();
    if (!room?.current || !room.playing) return;
    setPlayback(room, false, positionOf(room));
    broadcast(code);
  });

  socket.on('seek', (seconds) => {
    const room = myRoom();
    if (!room?.current || !Number.isFinite(seconds)) return;
    setPlayback(room, room.playing, seconds);
    broadcast(code);
  });

  // Skip dan tamat hantar id lagu, supaya dua orang serentak tak melangkau dua lagu
  socket.on('next', (id) => {
    const room = myRoom();
    if (!room?.current || room.current.id !== id) return;
    nextTrack(room);
    broadcast(code);
  });

  socket.on('disconnect', () => {
    const room = myRoom();
    if (!room) return;
    room.members.delete(socket.id);
    if (room.members.size === 0) {
      if (room.playing) setPlayback(room, false, positionOf(room));
      room.emptySince = Date.now();
    }
    broadcast(code);
  });
});

setInterval(() => {
  for (const [code, room] of rooms) {
    if (room.emptySince && Date.now() - room.emptySince > EMPTY_ROOM_TTL) rooms.delete(code);
  }
}, 60_000).unref();

server.listen(PORT, () => console.log(`Dengar Sama: http://localhost:${PORT}`));
