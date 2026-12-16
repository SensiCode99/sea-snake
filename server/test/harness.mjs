'use strict';
/* Sea Snake arena — plain Node harness (no wrangler/miniflare needed).
   Drives the REAL Arena core (src/arena.js) with fake clients whose
   send() just records messages, and asserts the multiplayer contract:
   joins + welcome, state relay, shared-orb eats, death bursts,
   bot backfill after a leave, bot retirement when humans fill the
   room, and abuse guards (teleports, growth hacks, malformed JSON,
   message floods). Run: node test/harness.mjs  (or npm test) */
import { Arena, TARGET_POP, BACKFILL_MS, START_LEN, ORB_HARD_CAP, WORLD, wrap, tdelta } from '../src/arena.js';

let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ FAIL: ' + label); }
}
function fakeClient(arena, name) {
  const inbox = [];
  const id = arena.addClient((raw) => inbox.push(JSON.parse(raw)), name);
  return { id, inbox, msgs(t) { return inbox.filter((m) => m.t === t); }, clear() { inbox.length = 0; } };
}
const send = (arena, c, obj, now) => arena.handleMessage(c.id, JSON.stringify(obj), now);
let now = 100000;

/* ---------- 1. Three humans join; bots fill the room ---------- */
console.log('\n[1] Joins, welcome, bot fill');
const arena = new Arena();
ok(arena.snakes.size === TARGET_POP, 'fresh arena is full of bots (' + arena.snakes.size + ')');
const A = fakeClient(arena, 'Alice');
const B = fakeClient(arena, 'Bob');
const C = fakeClient(arena, '');
ok(A.msgs('welcome').length === 1, 'A got a welcome');
const aw = A.msgs('welcome')[0];
ok(aw.id === A.id && Array.isArray(aw.orbs) && aw.orbs.length >= 300, 'welcome carries id + shared orb field (' + aw.orbs.length + ' orbs)');
ok(aw.roster.length === TARGET_POP, 'roster shows target population ' + TARGET_POP);
ok(arena.humanCount() === 3, 'server counts 3 humans');
ok(arena.snakes.size === TARGET_POP, 'population stays at target — bots retired as humans joined');
ok(C.msgs('welcome')[0].name.indexOf('Guest-') === 0, 'nameless client gets a Guest-#### name (' + C.msgs('welcome')[0].name + ')');
ok(B.msgs('roster').length >= 1, 'existing clients are told about joins (roster broadcast)');

/* ---------- 2. Join the water + state relay ---------- */
console.log('\n[2] State relay between clients');
send(arena, A, { t: 'join' }, now);
ok(A.msgs('joined').length === 1, 'A joined the water');
A.clear(); B.clear(); C.clear();
const aSnake = arena.snakes.get(A.id);
send(arena, A, { t: 'state', x: aSnake.x + 20, y: aSnake.y, a: 0.5, len: START_LEN, score: 32, zone: 0, boost: false, pts: [aSnake.x + 20, aSnake.y, aSnake.x, aSnake.y] }, now + 50);
const bRelay = B.msgs('state').filter((m) => m.id === A.id);
ok(bRelay.length === 1 && bRelay[0].x === Math.round(aSnake.x), 'B received A\u2019s relayed state');
ok(C.msgs('state').filter((m) => m.id === A.id).length === 1, 'C received A\u2019s relayed state');
ok(A.msgs('state').filter((m) => m.id === A.id).length === 0, 'sender does not get its own state back');

/* ---------- 3. Shared orb eat: first claim wins ---------- */
console.log('\n[3] Orb eat events');
const orb = arena.orbList()[0];
/* Put both A and B right on the orb, then both claim it. */
for (const c of [A, B]) {
  const s = arena.snakes.get(c.id);
  s.x = orb.x; s.y = orb.y; s.lastSeen = now;
}
B.clear(); C.clear();
send(arena, A, { t: 'eat', orb: orb.id }, now + 100);
ok(!arena.orbs.has(orb.id), 'orb removed from the shared field');
ok(B.msgs('orbGone').some((m) => m.id === orb.id && m.by === A.id), 'orbGone broadcast names the eater');
ok(B.msgs('orbAdd').length >= 1, 'a replacement orb was broadcast');
const orbCountAfterEat = arena.orbs.size;
send(arena, B, { t: 'eat', orb: orb.id }, now + 110);
ok(arena.orbs.size === orbCountAfterEat, 'second claim on the same orb is a no-op (first claim wins)');
const farOrb = arena.orbList().find((o) => Math.hypot(o.x - aSnake.x, o.y - aSnake.y) > 400);
if (farOrb) {
  const before = arena.orbs.size;
  send(arena, A, { t: 'eat', orb: farOrb.id }, now + 120);
  ok(arena.orbs.size === before && arena.orbs.has(farOrb.id), 'eat claim from across the map is rejected (proximity sanity)');
}

/* ---------- 4. Death burst ---------- */
console.log('\n[4] Death + orb burst');
B.clear();
const orbsBefore = arena.orbs.size;
send(arena, A, { t: 'die', burst: [{ x: 2100, y: 2100, v: 12, hue: 168 }, { x: 2110, y: 2105, v: 12, hue: 168 }, { x: 2120, y: 2110, v: 12, hue: 45, big: true }] }, now + 200);
ok(arena.snakes.get(A.id).alive === false, 'A is marked dead');
ok(B.msgs('death').some((m) => m.id === A.id), 'death broadcast to the room');
ok(arena.orbs.size === orbsBefore + 3, 'burst orbs joined the shared field (+3 = ' + arena.orbs.size + ')');
ok(B.msgs('orbAdd').some((m) => m.orbs && m.orbs.length === 3), 'burst broadcast as orbAdd');
send(arena, A, { t: 'join' }, now + 300);
ok(arena.snakes.get(A.id).alive === true && arena.snakes.get(A.id).len === START_LEN, 'A respawns fresh via join');

/* ---------- 5. Leave → bot backfill after delay ---------- */
console.log('\n[5] Bot backfill');
const popBefore = arena.snakes.size;
arena.removeClient(C.id);
ok(arena.snakes.size === popBefore - 1, 'C left — population drops');
arena.tick(now + 400);
ok(arena.snakes.size === popBefore - 1, 'no instant backfill (delay respected)');
for (let i = 0; i < 40 && arena.snakes.size < popBefore; i++) arena.tick(now + 400 + BACKFILL_MS + i * 1100);
ok(arena.snakes.size === popBefore, 'a bot backfilled the seat after the delay');
ok(arena.humanCount() === 2, 'still exactly 2 humans');

/* ---------- 6. Bots swim and broadcast ---------- */
console.log('\n[6] Bot simulation on tick');
A.clear();
for (let i = 0; i < 30; i++) arena.tick(now + 5000 + i * 100);
const botStates = A.msgs('state').filter((m) => String(m.id).indexOf('bot') === 0);
ok(botStates.length > 10, 'bot states are broadcast on tick (' + botStates.length + ' received)');
ok(botStates.every((m) => Array.isArray(m.pts) && m.pts.length >= 2), 'bot states carry body trails for rendering');
ok(arena.orbs.size <= ORB_HARD_CAP, 'orb field stays capped (' + arena.orbs.size + ' <= ' + ORB_HARD_CAP + ')');

/* ---------- 7. Abuse guards ---------- */
console.log('\n[7] Abuse guards');
const aS = arena.snakes.get(A.id);
/* Refresh A's lastSeen with an honest state 50ms before the teleport
   claim, so the speed clamp is judged on a realistic 12 Hz cadence. */
send(arena, A, { t: 'state', x: aS.x, y: aS.y, a: 0, len: aS.len, score: aS.score, zone: 0, pts: [] }, now + 5950);
const sx = aS.x, sy = aS.y;
send(arena, A, { t: 'state', x: sx + 3000, y: sy + 3000, a: 0, len: START_LEN, score: 0, zone: 0, pts: [] }, now + 6000);
const moved = Math.hypot(aS.x - sx, aS.y - sy);
ok(moved < 200, 'teleport claim clamped to a reachable point (moved ' + moved.toFixed(0) + 'u)');
const lenBefore = aS.len;
send(arena, A, { t: 'state', x: aS.x, y: aS.y, a: 0, len: 99999, score: 0, zone: 0, pts: [] }, now + 6100);
ok(aS.len < lenBefore + 500, 'absurd length claim clamped (' + aS.len + ')');
let threw = false;
try {
  arena.handleMessage(A.id, 'this is not json', now + 6200);
  arena.handleMessage(A.id, '{"t":"state"', now + 6201);
  arena.handleMessage(A.id, JSON.stringify({ t: 'nope' }), now + 6202);
  arena.handleMessage(A.id, 'x'.repeat(70000), now + 6203);
  arena.handleMessage('nobody', JSON.stringify({ t: 'ping' }), now + 6204);
} catch (e) { threw = true; }
ok(!threw, 'malformed / oversize / unknown messages never throw');
A.clear();
for (let i = 0; i < 200; i++) send(arena, A, { t: 'ping' }, now + 7000);
ok(A.msgs('pong').length <= 60, 'message flood rate-limited (' + A.msgs('pong').length + ' pongs for 200 pings in 1s)');

/* ---------- 8. Humans fill the room → bots all retire ---------- */
console.log('\n[8] Full human room');
const arena2 = new Arena();
const humans = [];
for (let i = 0; i < TARGET_POP; i++) humans.push(fakeClient(arena2, 'Human' + i));
ok(arena2.humanCount() === TARGET_POP, TARGET_POP + ' humans in');
ok(Array.from(arena2.snakes.values()).every((s) => !s.bot), 'every bot retired — room is all humans');
const extra = fakeClient(arena2, 'Extra');
ok(arena2.snakes.size === TARGET_POP + 1, 'extra human still admitted (no hard cap on people)');
arena2.removeClient(extra.id);
ok(arena2.snakes.size === TARGET_POP, 'extra leaves cleanly');

/* ---------- 9. Identity: signature skin relay + the Jersey Devil ---------- */
console.log('\n[9] Identity — sensi skin + Jersey Devil');
const arena3 = new Arena();
const bots3 = Array.from(arena3.snakes.values()).filter((s) => s.bot);
const devil3 = bots3.find((s) => s.devil);
ok(!!devil3, 'the reef has a Jersey Devil bot');
ok(devil3 && devil3.name === '👹 Jersey Devil' && devil3.skin === 'devil', 'Devil carries its name + devil skin id');
ok(devil3 && bots3.every((s) => s === devil3 || s.len < devil3.len), 'Devil is the biggest snake in the room (' + (devil3 ? Math.round(devil3.len) : 0) + 'u)');
const JERSEY_NAMES = ['TRAMCAR', 'BOARDWALK BOB', 'CAPE MAY RAY', 'WILDWOOD WILLY', 'SALTWATER SAM', 'FUNNEL CAKE', 'CURLY FRY', 'THE WATCHER', 'TAFFY', 'PIER PRESSURE', 'SHORE THING'];
ok(bots3.some((s) => s.name === 'TRAMCAR') && bots3.every((s) => s.devil || JERSEY_NAMES.indexOf(s.name) !== -1), 'bot roster swims under Jersey Shore names');
const D = fakeClient(arena3, 'Dave');
const E = fakeClient(arena3, 'Erin');
send(arena3, D, { t: 'hello', name: 'Dave', skin: 'sensi' }, now);
ok(arena3.snakes.get(D.id).skin === 'sensi', 'hello skin:sensi is stored on the roster record');
ok(E.msgs('roster').some((m) => (m.players || []).some((p) => p.id === D.id && p.skin === 'sensi')), 'roster broadcast carries the sensi skin');
send(arena3, D, { t: 'join' }, now);
E.clear();
const dS = arena3.snakes.get(D.id);
send(arena3, D, { t: 'state', x: dS.x + 10, y: dS.y, a: 0.2, len: START_LEN, score: 30, zone: 0, boost: false, skin: 'sensi', pts: [dS.x + 10, dS.y] }, now + 50);
const dRelay = E.msgs('state').filter((m) => m.id === D.id);
ok(dRelay.length === 1 && dRelay[0].skin === 'sensi', 'relayed state carries skin:sensi to other players');
E.clear();
for (let i = 0; i < 5; i++) arena3.tick(now + 1000 + i * 100);
const devilState = E.msgs('state').find((m) => m.skin === 'devil');
ok(!!devilState && devilState.name === '👹 Jersey Devil', 'Devil bot state broadcasts carry name + devil skin');

/* ---------- 10. Looping world: the reef wraps, nothing dies on an edge ---------- */
console.log('\n[10] Looping (toroidal) world');
ok(wrap(-30) === WORLD - 30 && wrap(WORLD + 25) === 25 && wrap(100) === 100, 'wrap() folds coordinates into [0, WORLD)');
ok(tdelta(25, WORLD - 25) === 50 && tdelta(WORLD - 25, 25) === -50, 'tdelta() measures the short way across the seam');
const arena4 = new Arena();
const F = fakeClient(arena4, 'Fran');
send(arena4, F, { t: 'join' }, now);
const fS = arena4.snakes.get(F.id);
/* Honest seam crossing: head sits 20u short of the east edge, then a
   state lands 30u past it — 50u of real travel. The speed sanity must
   read that as 50u (toroidal), not a 4,150u teleport to clamp. */
fS.x = WORLD - 20; fS.y = 2100; fS.lastSeen = now;
send(arena4, F, { t: 'state', x: 30, y: 2100, a: 0, len: START_LEN, score: 32, zone: 0, boost: false, pts: [30, 2100] }, now + 100);
ok(fS.x === 30 && fS.y === 2100, 'human seam crossing accepted at face value (head now at x=' + fS.x + ', not clamped back)');
ok(fS.alive === true, 'crossing the edge does not kill the human');
/* Cross-seam eat: an orb just over the west edge is a legal claim for
   a head just short of it (15u of toroidal distance, 4,170u raw). */
fS.x = WORLD - 15; fS.y = 2100; fS.lastSeen = now + 200;
const seamOrb = arena4.spawnOrb(15, 2100, 10, 168, false);
const eatenBefore4 = fS.eaten;
send(arena4, F, { t: 'eat', orb: seamOrb.id }, now + 200);
ok(!arena4.orbs.has(seamOrb.id) && fS.eaten === eatenBefore4 + 1, 'eat claim across the seam succeeds');
/* Bot steering: with the only food just across the east seam, a bot
   just short of the edge must aim EAST (through the seam), not west
   all the way around the map. */
arena4.orbs.clear();
const bot4 = Array.from(arena4.snakes.values()).find((s) => s.bot && !s.devil) || Array.from(arena4.snakes.values()).find((s) => s.bot);
bot4.x = WORLD - 40; bot4.y = 2100; bot4.angle = Math.PI; bot4.thinkT = 0;
arena4.spawnOrb(30, 2100, 10, 168, false);
arena4.thinkBot(bot4, 0.1);
let angD = (bot4.targetAngle - 0) % (Math.PI * 2);
if (angD > Math.PI) angD -= Math.PI * 2;
if (angD < -Math.PI) angD += Math.PI * 2;
ok(Math.abs(angD) < 0.2, 'bot steers through the seam toward food (targetAngle ' + bot4.targetAngle.toFixed(2) + ' ≈ 0/east)');
/* Bot swim-through: drive the bot east across the edge on the real
   tick path. It must survive (no wall death), and its broadcast state
   must be canonical — wrapped head, wrapped trail points. */
bot4.x = WORLD - 25; bot4.y = 2100; bot4.angle = 0; bot4.targetAngle = 0; bot4.boost = false;
F.clear();
for (let i = 0; i < 12; i++) {
  bot4.targetAngle = 0; bot4.angle = 0;   /* hold the course east; thinkBot may hunger-steer */
  arena4.tick(now + 1000 + i * 100);
}
ok(arena4.snakes.has(bot4.id) && bot4.alive, 'bot swims through the edge and lives (no wall death)');
ok(F.msgs('death').every((m) => m.id !== bot4.id), 'no death broadcast for the seam-crossing bot');
const botWire = F.msgs('state').filter((m) => m.id === bot4.id).pop();
ok(!!botWire && botWire.x >= 0 && botWire.x < 300, 'bot broadcast head is wrapped onto the far side (x=' + (botWire && botWire.x) + ')');
ok(!!botWire && botWire.pts.every((p) => p[0] >= 0 && p[0] < WORLD && p[1] >= 0 && p[1] < WORLD), 'bot broadcast trail points are all canonical [0, WORLD)');

console.log('\n==================================');
console.log('ARENA HARNESS: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
