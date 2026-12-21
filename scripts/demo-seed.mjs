import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE;
if (!BASE || !BASE.includes('pit-table-demo')) { console.error('BASE must contain "pit-table-demo"'); process.exit(1); }
const STATE = process.env.STATE || './demo-seed-state.json';
const mode = process.argv[2] || 'seed';

const heroes = JSON.parse(fs.readFileSync(new URL('./heroes.json', import.meta.url), 'utf8'));
const NAMES = ['Mei Lin','Diego Alvarez','Aisha Okoye','Lukas Becker','Priya Nair','Kenji Mori','Sofia Rossi','Tomás Silva','Hannah Cohen','Kwame Mensah','Elena Petrova','Liam Walsh'];
const CHATS = ['gg that last turn','pitching blue','one more game?','nice draw','good luck all','close one!','well played','anyone up for blitz?','that was intense','rematch?'];

function pid() { return 'p' + crypto.randomUUID().replace(/-/g, ''); }
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function shuffle(a) { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; }
function randInt(lo, hi) { return lo + Math.floor(Math.random() * (hi - lo + 1)); }

async function api(method, path_, body, token) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(BASE + path_, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, json };
}

async function seed() {
  const tables = [
    { name: 'Friday Night Classic Constructed', format: 'Classic Constructed', seatLimit: 2, players: 2 },
    { name: 'Blitz practice — all welcome', format: 'Blitz', seatLimit: 3, players: 2 },
    { name: 'UPF league week 6', format: 'Ultimate Pit Fight', seatLimit: 4, players: 4 },
    { name: 'Living Legend testing', format: 'Living Legend', seatLimit: 2, players: 2, mode: 'digital' },
  ];
  const usedNames = new Set();
  const usedHeroes = new Set();
  const games = [];

  for (const t of tables) {
    const hostPid = pid();
    const hostName = pick(NAMES.filter(n => !usedNames.has(n)));
    usedNames.add(hostName);
    const createBody = { format: t.format, language: 'English', visibility: 'public', seatLimit: t.seatLimit, playerName: hostName, pid: hostPid, spectators: true, spectatorChat: true, name: t.name };
    if (t.mode) createBody.mode = t.mode;
    const cr = await api('POST', '/api/games', createBody);
    if (cr.status !== 201) { console.error('Create failed:', cr.status, JSON.stringify(cr.json)); process.exit(1); }
    const gid = cr.json.id;
    const players = [{ pid: hostPid, name: hostName, token: cr.json.token }];

    for (let i = 1; i < t.players; i++) {
      const p = pid();
      const n = pick(NAMES.filter(x => !usedNames.has(x)));
      usedNames.add(n);
      const jr = await api('POST', `/api/games/${gid}/join`, { pid: p, name: n, as: 'player' });
      if (jr.status !== 200) { console.error('Join failed:', jr.status); process.exit(1); }
      players.push({ pid: p, name: n, token: jr.json.token });
    }

    // Assign distinct heroes
    for (const pl of players) {
      let hero;
      do { hero = pick(heroes); } while (usedHeroes.has(hero.id));
      usedHeroes.add(hero.id);
      await api('POST', `/api/games/${gid}/action`, { type: 'hero', card: { id: hero.id, name: hero.name, img: hero.img, life: hero.life }, setLife: true }, pl.token);
    }

    // Random life deltas (2-6 per table)
    const numDeltas = randInt(2, 6);
    for (let i = 0; i < numDeltas; i++) {
      const target = pick(players);
      let delta = randInt(-5, 2);
      if (delta === 0) delta = -1;
      await api('POST', `/api/games/${gid}/action`, { type: 'life', target: target.pid, delta }, pick(players).token);
    }

    // Chat lines (1-3)
    const numChats = randInt(1, 3);
    for (let i = 0; i < numChats; i++) {
      await api('POST', `/api/games/${gid}/action`, { type: 'chat', text: pick(CHATS) }, pick(players).token);
    }

    // Spectators on first two tables
    const spectators = [];
    if (games.length < 2) {
      const sp = pid();
      const sn = pick(NAMES.filter(x => !usedNames.has(x)));
      usedNames.add(sn);
      const sr = await api('POST', `/api/games/${gid}/join`, { pid: sp, name: sn, as: 'spectator' });
      if (sr.status === 200) spectators.push({ pid: sp, name: sn, token: sr.json.token });
    }

    games.push({ id: gid, players, spectators });
    console.log(`Seeded table "${t.name}" (${gid}) with ${players.length} players, ${spectators.length} spectator(s)`);
  }

  const state = { games, createdAt: new Date().toISOString() };
  fs.writeFileSync(STATE, JSON.stringify(state, null, 2));
  console.log(`State saved to ${STATE}`);
}

async function tick() {
  if (!fs.existsSync(STATE)) { console.log('No state file, re-seeding...'); return seed(); }
  const state = JSON.parse(fs.readFileSync(STATE, 'utf8'));
  let expired = false;

  for (const g of state.games) {
    // LIGHT=1: only each table's host heartbeats (keeps Vercel/Turso usage small; one person shows online)
    const allTokens = process.env.LIGHT ? g.players.slice(0, 1) : [...g.players, ...g.spectators];
    for (const p of allTokens) {
      const r = await api('POST', `/api/games/${g.id}/heartbeat`, {}, p.token);
      if (r.status === 404 || r.status === 401) { expired = true; break; }
    }
    if (expired) break;

    // Rare life change per tick (ticks run every few minutes; nightly reset restores life)
    if (Math.random() < 0.04 && g.players.length > 0) {
      const target = pick(g.players);
      const delta = -randInt(1, 3);
      await api('POST', `/api/games/${g.id}/action`, { type: 'life', target: target.pid, delta }, pick(g.players).token);
    }

    // 10% chance chat
    if (Math.random() < 0.1 && g.players.length > 0) {
      await api('POST', `/api/games/${g.id}/action`, { type: 'chat', text: pick(CHATS) }, pick(g.players).token);
    }

    console.log(`Ticked table ${g.id}`);
  }

  if (expired) { console.log('Game expired, re-seeding...'); return seed(); }
}

async function reset() {
  if (fs.existsSync(STATE)) fs.unlinkSync(STATE);
  console.log('State deleted, re-seeding...');
  await seed();
}

if (mode === 'seed') await seed();
else if (mode === 'tick') await tick();
else if (mode === 'reset') await reset();
else { console.error(`Unknown mode: ${mode}`); process.exit(1); }
