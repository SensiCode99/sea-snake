'use strict';
/* Sea Snake client smoke test: runs the REAL index.html scripts in a
   vm with stubbed DOM/canvas. Two passes:
   A) SOLO — WebSocket unavailable → game boots, solo bot game runs.
   B) LIVE — fake WebSocket wired to the REAL Arena core → welcome,
      live world (no local AI), shared orbs, bot remotes, state
      streaming, eat claim, death + respawn. */
import fs from 'node:fs';
import vm from 'node:vm';
import { Arena } from '../src/arena.js';

const html = fs.readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
let pass = 0, fail = 0;
const ok = (c, l) => { if (c) { pass++; console.log('  ✓ ' + l); } else { fail++; console.log('  ✗ FAIL: ' + l); } };

function makeCtx() {
  const grad = { addColorStop() {} };
  return new Proxy({}, {
    get(t, k) {
      if (k in t) return t[k];
      if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => grad;
      if (k === 'measureText') return () => ({ width: 10 });
      return () => {};
    },
    set(t, k, v) { t[k] = v; return true; }
  });
}
function makeEl(id) {
  return {
    id, children: [], style: {}, textContent: '', innerHTML: '', value: '',
    listeners: {},
    classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, contains(c) { return this._s.has(c); }, toggle(c) { this._s.has(c) ? this._s.delete(c) : this._s.add(c); } },
    addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); },
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
    removeChild(c) { this.children = this.children.filter((x) => x !== c); },
    getContext() { return makeCtx(); },
    click() { (this.listeners.click || []).forEach((f) => f({ preventDefault() {}, stopPropagation() {} })); }
  };
}
function buildSandbox(opts) {
  const els = new Map();
  const store = new Map(Object.entries(opts.storage || {}));
  let rafCb = null;
  const sandbox = {
    console, Math, JSON, Object, Array, Number, String, Boolean, Date, Promise, Error, TypeError,
    setTimeout, clearTimeout, setInterval, clearInterval, URLSearchParams, Blob: class {},
    innerWidth: 1280, innerHeight: 800, devicePixelRatio: 1,
    location: { search: opts.search || '' },
    navigator: {},
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    fetch: () => new Promise(() => {}),   /* tracker: never resolves, game must not care */
    WebSocket: opts.WebSocket,
    addEventListener() {}, removeEventListener() {},
    requestAnimationFrame(cb) { rafCb = cb; },
    document: {
      body: makeEl('body'), hidden: false,
      getElementById(id) { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); },
      createElement(tag) { return makeEl(tag); },
      addEventListener() {}
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const s of scripts) vm.runInContext(s, sandbox, { filename: 'index.html.js' });
  return { sandbox, els, drive(frames, t0) { let t = t0 || 1000; for (let i = 0; i < frames; i++) { const cb = rafCb; rafCb = null; if (!cb) throw new Error('no rAF callback'); t += 16.7; cb(t); } return t; } };
}

/* ================= A) SOLO FALLBACK ================= */
console.log('\n[A] Solo fallback (WebSocket throws)');
{
  class DeadWS { constructor() { throw new Error('no server'); } }
  const { sandbox, els, drive } = buildSandbox({ WebSocket: DeadWS });
  drive(10);
  ok(sandbox.state === 'menu', 'boots to menu');
  ok(sandbox.MP.connected === false && sandbox.MP.live === false, 'MP stays solo when the socket cannot open');
  els.get('playBtn').click();
  ok(sandbox.state === 'playing', 'DIVE IN starts the game');
  ok(sandbox.player.skin.body === '#9146FF' && sandbox.player.skin.belly === '#ffd94d' && sandbox.player.skin.sensi === true, 'player wears the signature purple-gold sensi skin');
  ok(sandbox.world.snakes.length === 8, 'solo world has player + 7 local AI (' + sandbox.world.snakes.length + ')');
  const JERSEY_NAMES = ['TRAMCAR', 'BOARDWALK BOB', 'CAPE MAY RAY', 'WILDWOOD WILLY', 'SALTWATER SAM', 'FUNNEL CAKE', 'CURLY FRY', 'THE WATCHER', 'TAFFY', 'PIER PRESSURE', 'SHORE THING'];
  ok(sandbox.world.snakes.some((s) => s.name === 'TRAMCAR') && sandbox.world.snakes.every((s) => s.isPlayer || JERSEY_NAMES.indexOf(s.name) !== -1), 'solo rivals carry Jersey Shore names');
  ok(sandbox.world.orbs.length >= 300, 'solo orb field topped up (' + sandbox.world.orbs.length + ')');
  drive(300);
  ok(sandbox.state === 'playing' && !sandbox.player.dead, 'player alive after ~5s of solo play');
  ok(els.get('hudMp').textContent.indexOf('Solo') !== -1, 'HUD shows Solo status ("' + els.get('hudMp').textContent + '")');
  /* Looping reef: park the player just short of the east edge,
     heading east, with a plankton orb just across the seam. The run
     must continue on the far side — no wall death — and the orb
     across the seam must be edible. Isolated reef (player only),
     same as the Devil mechanic below. Forward clock, per the note
     there about drive() restarts. */
  sandbox.world.snakes = [sandbox.player];
  var wp = sandbox.player.points;
  for (var wi = 0; wi < wp.length; wi++) { wp[wi].x = (sandbox.WORLD - 15) - wi * 4; wp[wi].y = 2100; }
  sandbox.player.angle = 0; sandbox.player.targetAngle = 0;
  var eatenBeforeWrap = sandbox.player.eaten;
  sandbox.world.orbs.push(sandbox.makeOrb(25, 2100, 10, 168, false));
  drive(40, 50000);
  ok(sandbox.state === 'playing' && !sandbox.player.dead, 'player swims off the edge and lives (no wall death)');
  var headNow = sandbox.player.head();
  ok(headNow.x > sandbox.WORLD && sandbox.wrapV(headNow.x) < 200, 'head wrapped to the far side (unrolled ' + Math.round(headNow.x) + ' → canonical ' + Math.round(sandbox.wrapV(headNow.x)) + ')');
  ok(sandbox.player.eaten > eatenBeforeWrap, 'orb across the seam was eaten (' + eatenBeforeWrap + ' → ' + sandbox.player.eaten + ')');
  /* The Jersey Devil: descend to the Abyss, stir it, fell it.
     Restart first if the unattended run already ended, and clear the
     reef to just the player — the mechanic is tested in isolation,
     because a Devil that edge-spawns into a crowded reef can die on
     someone's body the same frame it arrives. */
  if (sandbox.state === 'over') els.get('againBtn').click();
  while (sandbox.zoneIdx < 2) sandbox.advanceZone();
  ok(sandbox.zoneIdx === 2, 'descended to the Abyss (zone 3)');
  sandbox.world.snakes = [sandbox.player];
  sandbox.devilT = 0.01;
  /* NB: this pass's drive() restarts its clock at t=1000 per call, so a
     plain drive(30) here would open with a ~-5s dt frame that pushes
     devilT back up. Driving from a forward clock keeps dt sane. */
  drive(30, 100000);
  const devil = sandbox.world.snakes.find((s) => s.devil);
  ok(!!devil && devil.skin.name.indexOf('Jersey Devil') !== -1, 'the Jersey Devil stirs in the Abyss');
  ok(devil && devil.len >= 1000, 'Devil is oversized (' + (devil ? Math.round(devil.len) : 0) + 'u)');
  const orbsBeforeDevilDeath = sandbox.world.orbs.length;
  sandbox.killSnake(devil, sandbox.player);
  ok(sandbox.world.orbs.length > orbsBeforeDevilDeath, 'felling the Devil drops a feast (' + orbsBeforeDevilDeath + ' → ' + sandbox.world.orbs.length + ' orbs)');
  ok(sandbox.respawnQueue.every((q) => q.skinIdx >= 0), 'Devil does not join the normal respawn queue');
}

/* ================= B) LIVE via real Arena ================= */
console.log('\n[B] LIVE mode against the real Arena core');
{
  const arena = new Arena();
  let nowMs = 500000;
  const sockets = [];
  class FakeWS {
    constructor(url) {
      this.url = url; this.readyState = 0; sockets.push(this);
      this._q = []; this._onmessage = null;
      const name = decodeURIComponent((url.split('name=')[1] || ''));
      /* The Arena fires its welcome the moment a client registers —
         queue it until the client attaches onmessage, exactly like a
         real network stack delivering after the constructor returns. */
      this.arenaId = arena.addClient((raw) => { if (this._onmessage) this._onmessage({ data: raw }); else this._q.push(raw); }, name);
    }
    set onmessage(fn) { this._onmessage = fn; const q = this._q.splice(0); for (const raw of q) fn({ data: raw }); }
    get onmessage() { return this._onmessage; }
    send(data) { arena.handleMessage(this.arenaId, data, nowMs); }
    close() { this.readyState = 3; arena.removeClient(this.arenaId); if (this.onclose) this.onclose(); }
  }
  const { sandbox, els, drive } = buildSandbox({
    WebSocket: FakeWS, search: '?server=ws://local.test/ws',
    storage: { sensicode99_username: 'RichTest' }
  });
  const ws = sockets[0];
  ok(!!ws, 'client opened a WebSocket to the ?server= override URL');
  ws.readyState = 1; ws.onopen();
  ok(sandbox.MP.connected === true, 'welcome received → MP connected');
  ok(arena.snakes.get(ws.arenaId).skin === 'sensi', 'server stored the sensi skin from hello');
  ok(sandbox.MP.name === 'RichTest', 'player name comes from sensicode99_username');
  ok(arena.snakes.get(ws.arenaId).name === 'RichTest', 'server roster carries the claimed name');
  els.get('playBtn').click();
  ok(sandbox.MP.live === true, 'dive-in is LIVE');
  ok(sandbox.world.snakes.length === 1, 'live world holds ONLY the local player (no local AI)');
  ok(sandbox.world.orbs.length >= 300, 'shared orb field applied from server snapshot (' + sandbox.world.orbs.length + ' orbs)');
  ok(arena.snakes.get(ws.arenaId).alive === true, 'server marked the player alive on join');
  /* Swim ~4s while the arena ticks at 10 Hz: bot states should
     stream in and become rendered remotes; our state should stream out. */
  let t = 1000;
  for (let i = 0; i < 24; i++) { nowMs += 100; arena.tick(nowMs); t = drive(10, t); }
  const remoteCount = Object.keys(sandbox.MP.remotes).length;
  ok(remoteCount >= 5, 'server bots arrived as remotes (' + remoteCount + ')');
  const JERSEY = ['TRAMCAR', 'BOARDWALK BOB', 'CAPE MAY RAY', 'WILDWOOD WILLY', 'SALTWATER SAM', 'FUNNEL CAKE', 'CURLY FRY', 'THE WATCHER', 'TAFFY', 'PIER PRESSURE', 'SHORE THING'];
  ok(Object.values(sandbox.MP.remotes).some((r) => JERSEY.indexOf(r.skin.name) !== -1), 'live rivals carry Jersey Shore names');
  const devilRemote = Object.values(sandbox.MP.remotes).find((r) => r.skin.devil);
  ok(!!devilRemote && devilRemote.skin.body === '#a51226' && devilRemote.skin.name.indexOf('Jersey Devil') !== -1, 'the Jersey Devil swims the live reef as a dark-red remote');
  const aRemote = sandbox.MP.remotes[Object.keys(sandbox.MP.remotes)[0]];
  ok(aRemote && aRemote.points.length > 3, 'remote has an interpolated body trail (' + (aRemote ? aRemote.points.length : 0) + ' pts)');
  /* Looping reef: a remote whose trail target jumps across the seam
     must glide THROUGH the edge (points step the short way), never
     sweep backwards across the whole map. */
  aRemote.points = [{ x: sandbox.WORLD - 20, y: 2100 }];
  aRemote.ptsT = [{ x: 20, y: 2100 }];
  sandbox.MP.update(0.05);
  ok(aRemote.points[0].x > sandbox.WORLD - 20, 'remote interpolation crosses the seam the short way (x=' + Math.round(aRemote.points[0].x) + ' and rising, not sweeping back)');
  ok(arena.snakes.get(ws.arenaId).pts.length > 0, 'our state (with body trail) is streaming to the server');
  ok(els.get('hudMp').textContent.indexOf('LIVE') !== -1, 'HUD shows LIVE status ("' + els.get('hudMp').textContent + '")');
  /* Eat: park the head on the NEAREST shared orb (the server's
     proximity sanity rightly rejects claims from across the map),
     and keep real time flowing so state updates land first. */
  const head = sandbox.player.points[0];
  let orb = null, bestD = Infinity;
  for (const o of sandbox.world.orbs) { const d = (o.x - head.x) ** 2 + (o.y - head.y) ** 2; if (d < bestD) { bestD = d; orb = o; } }
  const orbId = orb.id;
  ok(orbId !== undefined && arena.orbs.has(orbId), 'local orb is a real server orb (id ' + orbId + ', ' + Math.sqrt(bestD).toFixed(0) + 'u away)');
  const eatenBefore = sandbox.player.eaten;
  for (const p of sandbox.player.points) { p.x = orb.x; p.y = orb.y; }
  for (let i = 0; i < 8; i++) { nowMs += 100; arena.tick(nowMs); t = drive(6, t); }
  ok(sandbox.player.eaten > eatenBefore, 'player ate the orb locally');
  ok(!arena.orbs.has(orbId), 'eat claim reached the server — orb removed from the shared field');
  ok(!sandbox.world.orbs.some((o) => o.id === orbId), 'orb also gone locally (claim + orbGone agree)');
  /* Death + respawn. */
  sandbox.killSnake(sandbox.player, null);
  ok(sandbox.state === 'over', 'death ends the run locally');
  ok(arena.snakes.get(ws.arenaId).alive === false, 'server marked us dead (burst sent)');
  els.get('againBtn').click();
  ok(sandbox.state === 'playing' && arena.snakes.get(ws.arenaId).alive === true, 'SWIM AGAIN rejoins the live reef');
  /* Socket drops mid-run → seamless solo fallback. */
  ws.close();
  ok(sandbox.MP.live === false, 'socket drop leaves LIVE mode');
  ok(sandbox.world.snakes.length > 1, 'local bots backfilled the world (' + sandbox.world.snakes.length + ' snakes)');
  drive(120, t);
  ok(sandbox.state === 'playing', 'run continues solo after the drop');
}

console.log('\n==================================');
console.log('CLIENT SMOKE: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
