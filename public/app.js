const $ = (id) => document.getElementById(id);
const socket = io();

const MAX_DRIFT = 1; // saat; lebih dari ini, lompat ke kedudukan betul
let roomCode = location.pathname.match(/^\/bilik\/([\w]+)/)?.[1] || null;
let joined = false;
let state = null;
let player = null;
let playerReady = false;
let loadedId = null;
let endedId = null;
let clockOffset = 0; // masa server tolak masa peranti ini
let lastSeek = 0;
let dragging = false;

/* ---------- Jam server ---------- */
// Ambil beberapa sampel dan guna yang paling laju, sebab paling tepat
async function syncClock() {
  let best = Infinity;
  for (let i = 0; i < 5; i++) {
    const start = Date.now();
    try {
      const serverTime = await socket.timeout(3000).emitWithAck('time');
      const rtt = Date.now() - start;
      if (rtt < best) {
        best = rtt;
        clockOffset = serverTime + rtt / 2 - Date.now();
      }
    } catch { /* cuba sampel seterusnya */ }
  }
}

function targetPosition() {
  if (!state?.current) return 0;
  if (!state.playing) return state.position;
  return Math.max(0, state.position + (Date.now() + clockOffset - state.updatedAt) / 1000);
}

/* ---------- Masuk bilik ---------- */
try { $('name').value = localStorage.getItem('nama') || ''; } catch {}
if (roomCode) {
  $('joinBtn').textContent = 'Join';
  $('lobbyText').textContent = `Awak dijemput ke bilik ${roomCode}.`;
}

async function join() {
  const res = await socket.timeout(8000).emitWithAck('join', { code: roomCode, name: $('name').value });
  if (res.error) throw new Error(res.error);
  showChat(res.chat || [], false);
}

$('joinForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('joinBtn').disabled = true;
  $('lobbyMsg').textContent = '';
  try {
    try { localStorage.setItem('nama', $('name').value); } catch {}
    if (!roomCode) {
      roomCode = (await socket.timeout(8000).emitWithAck('create')).code;
      history.replaceState(null, '', `/bilik/${roomCode}`);
    }
    await join();
    joined = true;
    $('lobby').hidden = true;
    $('room').hidden = false;
    $('code').textContent = roomCode;
    loadPlayer();
    syncClock().then(applyState);
  } catch (error) {
    const timedOut = /timed out/.test(error.message);
    $('lobbyMsg').textContent = timedOut ? 'Server tak jawab. Cuba lagi.' : error.message;
    $('home').hidden = timedOut;
    $('joinBtn').disabled = false;
  }
});

socket.on('connect', async () => {
  if (!joined) return;
  try {
    await join();
    message('');
    await syncClock();
    applyState();
  } catch (error) {
    message(`${error.message} Refresh page untuk cuba lagi.`);
  }
});
socket.on('disconnect', () => joined && message('Sambungan putus. Cuba sambung semula...'));

/* ---------- Player YouTube ---------- */
function loadPlayer() {
  const script = document.createElement('script');
  script.src = 'https://www.youtube.com/iframe_api';
  script.onerror = () => message('Player YouTube gagal dimuatkan. Semak internet atau ad blocker.');
  document.head.append(script);
}

window.onYouTubeIframeAPIReady = () => {
  player = new YT.Player('player', {
    width: '100%',
    height: '100%',
    playerVars: { playsinline: 1, controls: 0, disablekb: 1, rel: 0, origin: location.origin },
    events: {
      onReady: () => {
        playerReady = true;
        player.setVolume(Number($('volume').value));
        applyState();
      },
      onStateChange: onPlayerState,
      onError: (event) => {
        const blocked = event.data === 101 || event.data === 150;
        message(blocked
          ? 'Pemilik video tak benarkan main di luar YouTube. Tekan Skip atau cuba video lain.'
          : 'Video ni tak dapat dimainkan. Tekan Skip.');
      },
    },
  });
};

function onPlayerState({ data }) {
  if (data === YT.PlayerState.ENDED && state?.current && loadedId === state.current.id && endedId !== loadedId) {
    // Isyarat lama boleh sampai selepas lagu bertukar, jadi sahkan dulu
    const id = loadedId;
    setTimeout(() => {
      if (loadedId !== id || endedId === id || player.getPlayerState() !== YT.PlayerState.ENDED) return;
      endedId = id;
      socket.emit('next', id);
    }, 500);
  }
  if (data === YT.PlayerState.PLAYING) {
    message('');
    if (state && !state.playing) player.pauseVideo();
    else correctDrift();
  }
}

function applyState() {
  if (!playerReady || !state) return;
  if (!state.current) {
    if (loadedId) player.stopVideo();
    loadedId = null;
    return;
  }
  const at = targetPosition();
  if (loadedId !== state.current.id) {
    loadedId = state.current.id;
    message('');
    const video = { videoId: state.current.videoId, startSeconds: at };
    if (state.playing) player.loadVideoById(video);
    else player.cueVideoById(video);
    lastSeek = Date.now();
  } else if (state.playing) {
    if (Math.abs(player.getCurrentTime() - at) > MAX_DRIFT) player.seekTo(at, true);
    player.playVideo();
  } else {
    player.pauseVideo();
    if (Math.abs(player.getCurrentTime() - at) > 0.3) player.seekTo(at, true);
  }
}

function correctDrift() {
  if (!playerReady || !state?.current || !state.playing) return;
  if (player.getPlayerState() !== YT.PlayerState.PLAYING) return;
  if (Date.now() - lastSeek < 4000) return; // beri masa untuk buffer
  const at = targetPosition();
  const duration = player.getDuration();
  if (duration && at > duration) return;
  if (Math.abs(player.getCurrentTime() - at) > MAX_DRIFT) {
    lastSeek = Date.now();
    player.seekTo(at, true);
  }
}

/* ---------- Main di latar ---------- */
// Phone hentikan YouTube bila skrin terkunci, jadi elak skrin terkunci sendiri semasa lagu main
let wakeLock = null;
let wakePending = false;

const wantAwake = () => Boolean(joined && state?.current && state.playing && !document.hidden);

async function keepAwake() {
  if (!navigator.wakeLock || wakePending) return;
  wakePending = true;
  try {
    if (wantAwake() && (!wakeLock || wakeLock.released)) wakeLock = await navigator.wakeLock.request('screen');
    // Keadaan boleh berubah semasa menunggu, jadi semak semula
    if (!wantAwake() && wakeLock) {
      const lock = wakeLock;
      wakeLock = null;
      await lock.release();
    }
  } catch { /* ditolak, contohnya bateri lemah; lagu tetap main */ }
  finally { wakePending = false; }
}

// Bila kembali ke page, sambung lagu di kedudukan semasa bilik
document.addEventListener('visibilitychange', () => {
  keepAwake();
  if (document.hidden || !playerReady || !state?.playing) return;
  if (player.getPlayerState() === YT.PlayerState.PAUSED) applyState();
});

/* ---------- Paparan ---------- */
function message(text) { $('msg').textContent = text; }

function clock(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function render() {
  const { current, queue, playing, members } = state;
  $('empty').hidden = Boolean(current);
  $('title').textContent = current ? current.title : '';
  updateTitle();
  $('toggle').textContent = playing ? 'Pause' : 'Main';
  for (const id of ['toggle', 'skip', 'seek']) $(id).disabled = !current;
  $('members').textContent = members.join(', ');

  const items = queue.map((track) => {
    const li = document.createElement('li');
    const info = document.createElement('div');
    const by = document.createElement('div');
    by.className = 'dim';
    by.textContent = `Ditambah oleh ${track.addedBy}`;
    info.append(track.title, by);
    const remove = document.createElement('button');
    remove.textContent = 'Buang';
    remove.setAttribute('aria-label', `Buang ${track.title}`);
    remove.onclick = () => socket.emit('remove', track.id);
    li.append(info, remove);
    return li;
  });
  if (!items.length) {
    const li = document.createElement('li');
    li.className = 'dim';
    li.textContent = 'Queue kosong.';
    items.push(li);
  }
  $('queue').replaceChildren(...items);
}

function updateTitle() {
  const base = state?.current ? `${state.current.title} · Music Jam` : 'Music Jam';
  document.title = unread ? `(${unread}) ${base}` : base;
}

/* ---------- Chat ---------- */
const myChatIds = new Set();
const chatTime = new Intl.DateTimeFormat('ms-MY', { hour: '2-digit', minute: '2-digit' });
let unread = 0; // mesej baru semasa tab tak dibuka

function chatLine(msg) {
  if (msg.mine) myChatIds.add(msg.id);
  const line = document.createElement('p');
  line.className = myChatIds.has(msg.id) ? 'chat-line mine' : 'chat-line';
  const name = document.createElement('b');
  name.textContent = msg.name;
  const time = document.createElement('time');
  time.className = 'dim';
  time.dateTime = new Date(msg.at).toISOString();
  time.textContent = chatTime.format(msg.at);
  line.append(name, ' ', time, document.createElement('br'), msg.text);
  return line;
}

function showChat(messages, append) {
  const log = $('chatLog');
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  const lines = messages.map(chatLine);
  if (append) log.append(...lines);
  else log.replaceChildren(...lines);
  // Jangan tarik ke bawah kalau orang sedang baca mesej lama
  if (!append || atBottom) log.scrollTop = log.scrollHeight;
}

socket.on('chat', (msg) => {
  showChat([msg], true);
  if (!msg.mine && document.hidden) {
    unread += 1;
    updateTitle();
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden || !unread) return;
  unread = 0;
  updateTitle();
});

socket.on('state', (next) => {
  state = next;
  render();
  applyState();
  keepAwake();
});

setInterval(() => {
  if (!playerReady || !state) return;
  const duration = state.current ? player.getDuration() || 0 : 0;
  const now = duration ? Math.min(targetPosition(), duration) : 0;
  $('seek').max = Math.max(1, Math.floor(duration));
  if (!dragging) $('seek').value = now;
  $('time').textContent = `${clock(dragging ? $('seek').value : now)} / ${clock(duration)}`;
  // Browser block autoplay, atau orang pause terus pada video
  const status = player.getPlayerState();
  const stopped = [YT.PlayerState.PAUSED, YT.PlayerState.CUED, -1].includes(status);
  $('resync').hidden = !(state.current && state.playing && stopped);
  correctDrift();
}, 500);
setInterval(() => joined && socket.connected && syncClock(), 60_000);

/* ---------- Butang ---------- */
$('toggle').onclick = () => socket.emit(state.playing ? 'pause' : 'play');
$('skip').onclick = () => state.current && socket.emit('next', state.current.id);
$('resync').onclick = () => { player.seekTo(targetPosition(), true); player.playVideo(); };
$('volume').oninput = (event) => playerReady && player.setVolume(Number(event.target.value));
$('seek').oninput = () => { dragging = true; };
$('seek').onchange = (event) => {
  dragging = false;
  socket.emit('seek', Number(event.target.value));
};
$('share').onclick = async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    $('share').textContent = 'Dah disalin';
    setTimeout(() => { $('share').textContent = 'Salin link'; }, 2000);
  } catch {
    prompt('Salin link ni:', location.href);
  }
};
$('addForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('addBtn').disabled = true;
  try {
    const res = await socket.timeout(8000).emitWithAck('add', $('link').value);
    message(res.error || '');
    if (!res.error) $('link').value = '';
  } catch {
    message('Server tak jawab. Cuba lagi.');
  } finally {
    $('addBtn').disabled = false;
  }
});
$('chatForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!$('chatText').value.trim()) return;
  $('chatSend').disabled = true;
  try {
    const res = await socket.timeout(8000).emitWithAck('chat', $('chatText').value);
    $('chatMsg').textContent = res.error || '';
    if (!res.error) $('chatText').value = '';
  } catch {
    $('chatMsg').textContent = 'Server tak jawab. Cuba lagi.';
  } finally {
    $('chatSend').disabled = false;
    $('chatText').focus();
  }
});
