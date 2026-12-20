const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

const PORT = process.env.PORT || 3000;
const STARTING_BUDGET = 40;
const MAX_SKIPS = 3;
const POOL_FOR_COUNT = { 2: 30, 3: 45, 4: 60 };
const ANILIST_URL = 'https://graphql.anilist.co';

const RANDOM_ANIME_TITLES = [
  'Bleach', 'Naruto', 'One Piece', 'Jujutsu Kaisen', 'Demon Slayer',
  'Attack on Titan', 'Hunter x Hunter', 'Dragon Ball Z', 'Death Note',
  'Fullmetal Alchemist: Brotherhood', 'Solo Leveling', 'Haikyuu!!',
  'My Hero Academia', 'Black Clover', 'Chainsaw Man', 'Vinland Saga', 'One Punch Man'
];

const BUILTIN_BLEACH_60 = [
  'Ichigo Kurosaki','Rukia Kuchiki','Sosuke Aizen','Byakuya Kuchiki','Kenpachi Zaraki',
  'Toshiro Hitsugaya','Kisuke Urahara','Yoruichi Shihoin','Ulquiorra Cifer','Grimmjow Jaegerjaquez',
  'Orihime Inoue','Uryu Ishida','Yasutora Sado','Renji Abarai','Shunsui Kyoraku',
  'Genryusai Shigekuni Yamamoto','Gin Ichimaru','Retsu Unohana','Mayuri Kurotsuchi','Jushiro Ukitake',
  'Shinji Hirako','Coyote Starrk','Baraggan Louisenbairn','Tier Harribel','Nelliel Tu Odelschwanck',
  'Yhwach','Jugram Haschwalth','Askin Nakk Le Vaar','Bambietta Basterbine','Bazz-B',
  'Ichibe Hyosube','Isshin Kurosaki','Ryuken Ishida','Zangetsu','White Ichigo',
  'Kon','Rangiku Matsumoto','Ikkaku Madarame','Yumichika Ayasegawa','Shuhei Hisagi',
  'Izuru Kira','Sajin Komamura','Soi Fon','Nemu Kurotsuchi','Yachiru Kusajishi',
  'Nnoitra Gilga','Szayelaporro Granz','Zommari Rureaux','Aaroniero Arruruerie','Yammy Llargo',
  'Tosen Kaname','Hiyori Sarugaki','Lisa Yadomaru','Kensei Muguruma','Rose Otoribashi',
  'Love Aikawa','Hachigen Ushoda','Mashiro Kuna','Kugo Ginjo','Shukuro Tsukishima'
];

app.use(express.static(path.join(__dirname, 'public')));

// In-memory state (single source of truth)
const rooms = new Map();
const randomQueue = { 2: [], 3: [], 4: [] };

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  do {
    code = '';
    for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  } while (rooms.has(code));
  return code;
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function computePower(rankIdx, total, role, favs) {
  const ratio = 1 - rankIdx / Math.max(1, total - 1);
  let base = 54 + Math.round(Math.pow(ratio, 0.72) * 40);
  if (role === 'MAIN') base += 4;
  if (favs >= 20000) base += 2;
  const jitter = ((rankIdx * 7 + (favs || 13)) % 5) - 2;
  const power = Math.max(50, Math.min(99, base + jitter));
  const tier = power >= 90 ? 'S' : power >= 80 ? 'A' : power >= 68 ? 'B' : 'C';
  return { power, tier };
}

function isJunkCharacter(raw) {
  const n = (raw || '').toLowerCase().trim();
  if (!n) return true;
  if (/\bnarrator\b|\bnarration\b|\bannouncer\b|\bcommentator\b|\bcommentary\b/.test(n)) return true;
  if (/\b(background|extra|unknown|unnamed|crowd|mob|bystander|passerby)\b/.test(n)) return true;
  if (/^(man|woman|boy|girl|old man|old woman|child|kid|student|teacher|soldier|guard|villager|citizen|reporter|police|officer|doctor|nurse|referee|host|operator|driver|clerk|waiter|waitress|thug|bandit|pirate|ninja|shinobi|hollow)(\s+[a-z0-9#]+)?$/.test(n)) return true;
  return false;
}

function fallbackBleachRoster() {
  return BUILTIN_BLEACH_60.map((name, i) => {
    const role = i < 12 ? 'MAIN' : 'SUPPORTING';
    const favourites = Math.max(50, Math.round(45000 * Math.pow(0.92, i)));
    return { name, image: '', role, favourites, ...computePower(i, 60, role, favourites) };
  });
}

async function fetchAniList(query, variables) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(ANILIST_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables }),
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function getAnimeCast({ search, mediaId, needed = 60 }) {
  try {
    const gql = mediaId
      ? `query ($id: Int) { Media(id: $id, type: ANIME) { title { english romaji } c1: characters(page:1,perPage:25,sort:[FAVOURITES_DESC,ROLE]){edges{role node{name{full} image{large medium} favourites}}} c2: characters(page:2,perPage:25,sort:[FAVOURITES_DESC,ROLE]){edges{role node{name{full} image{large medium} favourites}}} c3: characters(page:3,perPage:25,sort:[FAVOURITES_DESC,ROLE]){edges{role node{name{full} image{large medium} favourites}}} c4: characters(page:4,perPage:25,sort:[FAVOURITES_DESC,ROLE]){edges{role node{name{full} image{large medium} favourites}}} } }`
      : `query ($search: String) { Media(search: $search, type: ANIME, sort: POPULARITY_DESC) { title { english romaji } c1: characters(page:1,perPage:25,sort:[FAVOURITES_DESC,ROLE]){edges{role node{name{full} image{large medium} favourites}}} c2: characters(page:2,perPage:25,sort:[FAVOURITES_DESC,ROLE]){edges{role node{name{full} image{large medium} favourites}}} c3: characters(page:3,perPage:25,sort:[FAVOURITES_DESC,ROLE]){edges{role node{name{full} image{large medium} favourites}}} c4: characters(page:4,perPage:25,sort:[FAVOURITES_DESC,ROLE]){edges{role node{name{full} image{large medium} favourites}}} } }`;
    const json = await fetchAniList(gql, mediaId ? { id: Number(mediaId) } : { search });
    const media = json?.data?.Media;
    if (!media) throw new Error('Anime not found');

    const title = media.title?.english || media.title?.romaji || search || 'Anime';
    const edges = [
      ...(media.c1?.edges || []),
      ...(media.c2?.edges || []),
      ...(media.c3?.edges || []),
      ...(media.c4?.edges || [])
    ];
    const seen = new Set();
    const chars = [];
    for (const e of edges) {
      const name = (e?.node?.name?.full || '').trim();
      if (!name || isJunkCharacter(name) || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      chars.push({
        name,
        image: e?.node?.image?.large || e?.node?.image?.medium || '',
        role: e?.role || 'SUPPORTING',
        favourites: e?.node?.favourites || 0
      });
      if (chars.length >= 60) break;
    }
    while (chars.length < needed) {
      chars.push({ name: `${title} Extra #${chars.length + 1}`, image: '', role: 'SUPPORTING', favourites: 10 });
    }
    const roster = chars.map((c, i) => ({ ...c, ...computePower(i, chars.length, c.role, c.favourites) }));
    return { title, roster, source: 'anilist' };
  } catch {
    return { title: 'Bleach', roster: fallbackBleachRoster(), source: 'fallback' };
  }
}

// REST endpoint for live search autocomplete
app.get('/api/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json({ results: [] });
  try {
    const gql = `query ($search: String) { Page(page:1, perPage:7) { media(search:$search, type:ANIME, sort:POPULARITY_DESC) { id title{english romaji} coverImage{medium} seasonYear episodes format } } }`;
    const json = await fetchAniList(gql, { search: q });
    const results = (json?.data?.Page?.media || []).map(m => ({
      id: m.id,
      title: m.title?.english || m.title?.romaji || 'Unknown',
      image: m.coverImage?.medium || '',
      year: m.seasonYear || null,
      episodes: m.episodes || null,
      format: m.format || ''
    }));
    res.json({ results });
  } catch {
    res.json({ results: [] });
  }
});

// Room helpers
function publicRoom(room) {
  return {
    code: room.code,
    view: room.view,
    playerCount: room.playerCount,
    showPowerInAuction: room.showPowerInAuction,
    animeTitle: room.animeTitle,
    animeSource: room.animeSource,
    rosterCount: room.roster.length,
    players: room.players.map((p, i) => ({
      seat: i,
      name: p.name,
      isBot: p.isBot,
      isEmpty: p.isEmpty,
      budget: p.budget,
      skipsLeft: p.skipsLeft,
      squad: p.squad,
      connected: p.connected
    })),
    board: room.view === 'lobby' ? [] : room.board.map(t => ({
      num: t.num,
      status: t.status,
      ownerIdx: t.ownerIdx,
      price: t.price,
      char: t.status === 'hidden' ? null : t.char
    })),
    turnIdx: room.turnIdx,
    phase: room.phase,
    activeTileNum: room.activeTileNum,
    currentBid: room.currentBid,
    highBidderIdx: room.highBidderIdx,
    biddingTurnIdx: room.biddingTurnIdx,
    isRandomMatch: room.isRandomMatch
  };
}

function broadcast(room) {
  io.to(room.code).emit('room_state', publicRoom(room));
}

function nextEligibleBidder(room, fromIdx, excludeSet) {
  const n = room.players.length;
  for (let step = 1; step <= n; step++) {
    const idx = (fromIdx + step) % n;
    const p = room.players[idx];
    if (!p || excludeSet.has(idx) || room.highBidderIdx === idx || p.budget < room.currentBid + 1) continue;
    return idx;
  }
  return null;
}

function getActiveTile(room) {
  return room.activeTileNum == null ? null : room.board.find(t => t.num === room.activeTileNum) || null;
}

function finalizeSale(room, winnerIdx, price) {
  const tile = getActiveTile(room);
  if (!tile) return;
  const winner = room.players[winnerIdx];
  winner.budget -= price;
  winner.squad.push({ ...tile.char, num: tile.num, price });
  tile.status = 'sold';
  tile.ownerIdx = winnerIdx;
  tile.price = price;
  advanceTurn(room);
}

function resolveNoTakers(room) {
  const tile = getActiveTile(room);
  if (!tile) return;
  const pickerIdx = room.turnIdx;
  const picker = room.players[pickerIdx];
  if (picker.skipsLeft > 0) {
    picker.skipsLeft -= 1;
    tile.status = 'skipped';
    advanceTurn(room);
  } else if (picker.budget >= 1) {
    finalizeSale(room, pickerIdx, 1);
  } else {
    tile.status = 'skipped';
    advanceTurn(room);
  }
}

function advanceTurn(room) {
  room.activeTileNum = null;
  room.currentBid = 0;
  room.highBidderIdx = null;
  room.biddingTurnIdx = null;
  room.passedPlayers = [];
  const hiddenLeft = room.board.filter(t => t.status === 'hidden').length;
  const anyoneCanBid = room.players.some(p => p.budget >= 1);
  if (hiddenLeft === 0 || !anyoneCanBid) {
    room.view = 'results';
    room.phase = 'done';
    broadcast(room);
    return;
  }
  room.turnIdx = (room.turnIdx + 1) % room.players.length;
  room.phase = 'pick';
  broadcast(room);
  scheduleBot(room);
}

function startAuctionNow(room) {
  const poolSize = POOL_FOR_COUNT[room.playerCount];
  const pool = room.roster.slice(0, poolSize);
  room.players.forEach(p => {
    p.budget = STARTING_BUDGET;
    p.skipsLeft = MAX_SKIPS;
    p.squad = [];
  });
  room.board = shuffle(pool).map((ch, i) => ({
    num: i + 1,
    char: ch,
    status: 'hidden',
    ownerIdx: null,
    price: 0
  }));
  room.turnIdx = 0;
  room.phase = 'pick';
  room.activeTileNum = null;
  room.currentBid = 0;
  room.highBidderIdx = null;
  room.biddingTurnIdx = null;
  room.passedPlayers = [];
  room.view = 'game';
  // Remove from random queue if it was waiting
  const q = randomQueue[room.playerCount];
  if (q) randomQueue[room.playerCount] = q.filter(c => c !== room.code);
  broadcast(room);
  scheduleBot(room);
}

function scheduleBot(room) {
  if (room.botTimer) { clearTimeout(room.botTimer); room.botTimer = null; }
  if (room.view !== 'game') return;
  const actorIdx = (room.phase === 'pick' || room.phase === 'picker_decision') ? room.turnIdx : room.biddingTurnIdx;
  const actor = room.players[actorIdx];
  if (!actor || !actor.isBot) return;

  room.botTimer = setTimeout(() => {
    if (room.phase === 'pick') {
      const hidden = room.board.filter(t => t.status === 'hidden');
      if (hidden.length > 0) handlePick(room, actorIdx, hidden[Math.floor(Math.random() * hidden.length)].num);
      return;
    }
    const tile = getActiveTile(room);
    if (!tile) return;
    const pwr = tile.char.power;
    const left = room.board.filter(t => t.status === 'hidden').length + 1;
    const perPlayer = Math.max(1, left / room.players.length);
    const mult = pwr >= 92 ? 3.2 : pwr >= 84 ? 2.2 : pwr >= 74 ? 1.4 : 0.7;
    const maxBid = Math.min(actor.budget, Math.max(1, Math.round((actor.budget / perPlayer) * mult)));

    if (room.phase === 'picker_decision') {
      if (actor.budget >= 1 && (pwr >= 75 || actor.skipsLeft === 0 || Math.random() < 0.35)) handlePickerBid(room, actorIdx, 1);
      else handlePickerSkip(room, actorIdx);
    } else if (room.phase === 'takeover') {
      if (actor.budget >= 1 && (pwr >= 76 || (pwr >= 66 && Math.random() < 0.45))) handleTakeoverBid(room, actorIdx, 1);
      else handleTakeoverPass(room, actorIdx);
    } else if (room.phase === 'bidding') {
      if (room.currentBid + 1 <= maxBid && Math.random() < 0.78) handleRaise(room, actorIdx, 1);
      else handlePassBid(room, actorIdx);
    }
  }, 650);
}

function handlePick(room, seat, num) {
  if (room.view !== 'game' || room.phase !== 'pick' || room.turnIdx !== seat) return;
  const tile = room.board.find(t => t.num === num && t.status === 'hidden');
  if (!tile) return;
  tile.status = 'active';
  room.activeTileNum = num;
  room.currentBid = 0;
  room.highBidderIdx = null;
  room.biddingTurnIdx = null;
  room.passedPlayers = [];
  room.phase = 'picker_decision';
  broadcast(room);
  scheduleBot(room);
}

function handlePickerBid(room, seat, amt) {
  if (room.phase !== 'picker_decision' || room.turnIdx !== seat) return;
  const p = room.players[seat];
  if (!p || p.budget < amt) return;
  room.currentBid = amt;
  room.highBidderIdx = seat;
  room.passedPlayers = [];
  room.phase = 'bidding';
  const next = nextEligibleBidder(room, seat, new Set());
  if (next === null) return finalizeSale(room, seat, amt);
  room.biddingTurnIdx = next;
  broadcast(room);
  scheduleBot(room);
}

function handlePickerSkip(room, seat) {
  if (room.phase !== 'picker_decision' || room.turnIdx !== seat) return;
  room.passedPlayers = [seat];
  room.currentBid = 0;
  room.highBidderIdx = null;
  const next = nextEligibleBidder(room, seat, new Set([seat]));
  if (next === null) return resolveNoTakers(room);
  room.phase = 'takeover';
  room.biddingTurnIdx = next;
  broadcast(room);
  scheduleBot(room);
}

function handleTakeoverBid(room, seat, amt) {
  if (room.phase !== 'takeover' || room.biddingTurnIdx !== seat) return;
  const p = room.players[seat];
  if (!p || p.budget < amt) return;
  room.currentBid = amt;
  room.highBidderIdx = seat;
  room.phase = 'bidding';
  const next = nextEligibleBidder(room, seat, new Set(room.passedPlayers));
  if (next === null) return finalizeSale(room, seat, amt);
  room.biddingTurnIdx = next;
  broadcast(room);
  scheduleBot(room);
}

function handleTakeoverPass(room, seat) {
  if (room.phase !== 'takeover' || room.biddingTurnIdx !== seat) return;
  if (!room.passedPlayers.includes(seat)) room.passedPlayers.push(seat);
  const next = nextEligibleBidder(room, seat, new Set(room.passedPlayers));
  if (next === null) return resolveNoTakers(room);
  room.biddingTurnIdx = next;
  broadcast(room);
  scheduleBot(room);
}

function handleRaise(room, seat, inc) {
  if (room.phase !== 'bidding' || room.biddingTurnIdx !== seat) return;
  const p = room.players[seat];
  const nextBid = room.currentBid + inc;
  if (!p || p.budget < nextBid) return;
  room.currentBid = nextBid;
  room.highBidderIdx = seat;
  const next = nextEligibleBidder(room, seat, new Set(room.passedPlayers));
  if (next === null) return finalizeSale(room, seat, nextBid);
  room.biddingTurnIdx = next;
  broadcast(room);
  scheduleBot(room);
}

function handlePassBid(room, seat) {
  if (room.phase !== 'bidding' || room.biddingTurnIdx !== seat) return;
  if (!room.passedPlayers.includes(seat)) room.passedPlayers.push(seat);
  const next = nextEligibleBidder(room, seat, new Set(room.passedPlayers));
  if (next === null) return finalizeSale(room, room.highBidderIdx, room.currentBid);
  room.biddingTurnIdx = next;
  broadcast(room);
  scheduleBot(room);
}

function createRoomObject({ playerCount, hostName, hostClientId, socketId, isRandomMatch = false }) {
  const code = makeCode();
  const count = [2, 3, 4].includes(Number(playerCount)) ? Number(playerCount) : 2;
  const players = [];
  for (let i = 0; i < count; i++) {
    players.push({
      seat: i,
      name: i === 0 ? (hostName || 'Player 1').slice(0, 16) : '',
      clientId: i === 0 ? hostClientId : null,
      socketId: i === 0 ? socketId : null,
      isBot: false,
      isEmpty: i !== 0,
      connected: i === 0,
      budget: STARTING_BUDGET,
      skipsLeft: MAX_SKIPS,
      squad: []
    });
  }
  const room = {
    code,
    view: 'lobby',
    playerCount: count,
    showPowerInAuction: true,
    animeTitle: 'Bleach',
    animeSource: 'fallback',
    roster: fallbackBleachRoster(),
    players,
    board: [],
    turnIdx: 0,
    phase: 'pick',
    activeTileNum: null,
    currentBid: 0,
    highBidderIdx: null,
    biddingTurnIdx: null,
    passedPlayers: [],
    isRandomMatch,
    botTimer: null,
    createdAt: Date.now()
  };
  rooms.set(code, room);
  return room;
}

// Cleanup stale rooms every 30 min
setInterval(() => {
  const cutoff = Date.now() - 3 * 60 * 60 * 1000;
  for (const [code, room] of rooms.entries()) {
    if (room.createdAt < cutoff && !room.players.some(p => p.connected)) {
      if (room.botTimer) clearTimeout(room.botTimer);
      rooms.delete(code);
    }
  }
}, 30 * 60 * 1000);

io.on('connection', (socket) => {
  let currentCode = null;
  let currentSeat = null;

  function leaveCurrent() {
    if (!currentCode) return;
    const room = rooms.get(currentCode);
    socket.leave(currentCode);
    if (room && currentSeat != null && room.players[currentSeat]) {
      room.players[currentSeat].connected = false;
      room.players[currentSeat].socketId = null;
      broadcast(room);
    }
    currentCode = null;
    currentSeat = null;
  }

  socket.on('create_room', async ({ name, playerCount, clientId }) => {
    leaveCurrent();
    const room = createRoomObject({ playerCount, hostName: name, hostClientId: clientId, socketId: socket.id });
    currentCode = room.code;
    currentSeat = 0;
    socket.join(room.code);
    socket.emit('joined', { seat: 0, room: publicRoom(room) });
    const data = await getAnimeCast({ search: 'Bleach', needed: POOL_FOR_COUNT[room.playerCount] });
    room.animeTitle = data.title;
    room.roster = data.roster;
    room.animeSource = data.source;
    broadcast(room);
  });

  socket.on('join_room', ({ code, name, clientId }) => {
    const clean = String(code || '').trim().toUpperCase();
    const room = rooms.get(clean);
    if (!room) return socket.emit('err', 'Room not found.');

    leaveCurrent();
    let seat = room.players.findIndex(p => p.clientId && p.clientId === clientId);
    if (seat === -1) {
      seat = room.players.findIndex(p => p.isEmpty || !p.name);
      if (seat === -1) return socket.emit('err', 'Room is full.');
      room.players[seat].name = (name || `Player ${seat + 1}`).slice(0, 16);
      room.players[seat].clientId = clientId;
      room.players[seat].isBot = false;
      room.players[seat].isEmpty = false;
    }
    room.players[seat].connected = true;
    room.players[seat].socketId = socket.id;
    currentCode = room.code;
    currentSeat = seat;
    socket.join(room.code);
    socket.emit('joined', { seat, room: publicRoom(room) });
    broadcast(room);
  });

  socket.on('find_random_match', async ({ name, playerCount, clientId }) => {
    const count = [2, 3, 4].includes(Number(playerCount)) ? Number(playerCount) : 2;
    leaveCurrent();

    // Look for an open human waiting room of the same size
    const queue = randomQueue[count] || [];
    while (queue.length > 0) {
      const code = queue[0];
      const room = rooms.get(code);
      if (!room || room.view !== 'lobby') {
        queue.shift();
        continue;
      }
      const seat = room.players.findIndex(p => p.isEmpty || !p.name);
      if (seat === -1) {
        queue.shift();
        continue;
      }
      room.players[seat].name = (name || `Player ${seat + 1}`).slice(0, 16);
      room.players[seat].clientId = clientId;
      room.players[seat].isBot = false;
      room.players[seat].isEmpty = false;
      room.players[seat].connected = true;
      room.players[seat].socketId = socket.id;
      currentCode = room.code;
      currentSeat = seat;
      socket.join(room.code);
      socket.emit('joined', { seat, room: publicRoom(room) });

      // Auto-start when room fills with real humans!
      if (!room.players.some(p => p.isEmpty || !p.name)) {
        queue.shift();
        startAuctionNow(room);
      } else {
        broadcast(room);
      }
      return;
    }

    // No waiting humans — host a new queue room with a surprise anime!
    const room = createRoomObject({ playerCount: count, hostName: name, hostClientId: clientId, socketId: socket.id, isRandomMatch: true });
    randomQueue[count].push(room.code);
    currentCode = room.code;
    currentSeat = 0;
    socket.join(room.code);
    socket.emit('joined', { seat: 0, room: publicRoom(room) });
    const pickTitle = RANDOM_ANIME_TITLES[Math.floor(Math.random() * RANDOM_ANIME_TITLES.length)];
    const data = await getAnimeCast({ search: pickTitle, needed: POOL_FOR_COUNT[count] });
    room.animeTitle = data.title;
    room.roster = data.roster;
    room.animeSource = data.source;
    broadcast(room);
  });

  socket.on('set_anime', async ({ search, mediaId }) => {
    const room = rooms.get(currentCode);
    if (!room || currentSeat !== 0 || room.view !== 'lobby') return;
    const data = await getAnimeCast({ search, mediaId, needed: POOL_FOR_COUNT[room.playerCount] });
    room.animeTitle = data.title;
    room.roster = data.roster;
    room.animeSource = data.source;
    broadcast(room);
  });

  socket.on('toggle_power', ({ show }) => {
    const room = rooms.get(currentCode);
    if (!room || currentSeat !== 0 || room.view !== 'lobby') return;
    room.showPowerInAuction = Boolean(show);
    broadcast(room);
  });

  socket.on('fill_bots', () => {
    const room = rooms.get(currentCode);
    if (!room || currentSeat !== 0 || room.view !== 'lobby') return;
    room.players.forEach((p, i) => {
      if (p.isEmpty || !p.name) {
        p.name = `Bot ${i + 1}`;
        p.isBot = true;
        p.isEmpty = false;
        p.connected = true;
      }
    });
    broadcast(room);
  });

  socket.on('start_auction', () => {
    const room = rooms.get(currentCode);
    if (!room || currentSeat !== 0 || room.view !== 'lobby') return;
    if (room.players.some(p => p.isEmpty || !p.name)) return socket.emit('err', 'Fill all seats first.');
    startAuctionNow(room);
  });

  socket.on('pick_tile', ({ num }) => {
    const room = rooms.get(currentCode);
    if (room && currentSeat != null) handlePick(room, currentSeat, Number(num));
  });
  socket.on('picker_bid', ({ amount }) => {
    const room = rooms.get(currentCode);
    if (room && currentSeat != null) handlePickerBid(room, currentSeat, Number(amount) || 1);
  });
  socket.on('picker_skip', () => {
    const room = rooms.get(currentCode);
    if (room && currentSeat != null) handlePickerSkip(room, currentSeat);
  });
  socket.on('takeover_bid', ({ amount }) => {
    const room = rooms.get(currentCode);
    if (room && currentSeat != null) handleTakeoverBid(room, currentSeat, Number(amount) || 1);
  });
  socket.on('takeover_pass', () => {
    const room = rooms.get(currentCode);
    if (room && currentSeat != null) handleTakeoverPass(room, currentSeat);
  });
  socket.on('raise_bid', ({ amount }) => {
    const room = rooms.get(currentCode);
    if (room && currentSeat != null) handleRaise(room, currentSeat, Number(amount) || 1);
  });
  socket.on('pass_bid', () => {
    const room = rooms.get(currentCode);
    if (room && currentSeat != null) handlePassBid(room, currentSeat);
  });
  socket.on('finish_early', () => {
    const room = rooms.get(currentCode);
    if (!room || currentSeat !== 0 || room.view !== 'game') return;
    room.view = 'results';
    room.phase = 'done';
    broadcast(room);
  });
  socket.on('play_again', () => {
    const room = rooms.get(currentCode);
    if (!room || currentSeat !== 0) return;
    room.view = 'lobby';
    room.board = [];
    broadcast(room);
  });
  socket.on('leave_room', leaveCurrent);
  socket.on('disconnect', leaveCurrent);
});

server.listen(PORT, () => {
  console.log(`Anime Auction v2 running on http://localhost:${PORT}`);
});
