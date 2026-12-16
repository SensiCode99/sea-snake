'use strict';
/* =====================================================================
   SEA SNAKE — LIVE ARENA CORE (transport-agnostic)
   One arena room ("reef-1"). This module knows nothing about
   Cloudflare: the Durable Object wrapper (index.js) feeds it raw
   WebSocket messages and gives each client a send(string) function.
   That split is deliberate — the whole room logic can be exercised
   by a plain Node harness (server/test/harness.mjs) with fake
   sockets, no wrangler/miniflare required.

   SIM MODEL (v1, deliberately loose):
   - Clients are authoritative over their own snake. They send state
     at ~12 Hz: head pos, angle, length, score, zone, boost, and a
     downsampled body-point trail. The server sanity-clamps claims
     (max swim speed, max growth rate) and relays to everyone else.
   - The server owns the shared orb field: ambient plankton plus
     death-burst orbs. Eats are claimed by orb id; the server
     removes the orb, credits the eater, spawns a replacement, and
     broadcasts both events so every client sees the same food.
   - Bots are simulated HERE, in the room, on a 10 Hz tick, and are
     broadcast exactly like human snakes. Target population is
     TARGET_POP snakes. A human joining past the target retires a
     bot (it bursts into orbs — free lunch); a human leaving is
     backfilled by a fresh bot after BACKFILL_MS.
   - The reef LOOPS (toroidal world): there is no wall and no wall
     death. Swimming off one edge brings a snake back in on the
     opposite side. All positions on the wire are canonical
     (wrapped into [0, WORLD)); internally, bot heads/trails run
     unrolled so a seam crossing is continuous, and every distance
     that matters (speed sanity, eat proximity, bot steering) is
     measured the short way around via tdelta/tdist2.
   ===================================================================== */

const WORLD = 4200;            /* same arena as the client */
const WALL = 26;
const ORB_TARGET = 320;        /* ambient plankton */
const ORB_HARD_CAP = 900;      /* ambient + feast drops */
const TARGET_POP = 8;          /* humans + bots */
const BACKFILL_MS = 3000;      /* delay before a bot replaces a leaver */
const START_LEN = 260;
const MAX_SPEED = 520;         /* units/sec claim cap (real max ~360 boosted in the Abyss) */
const MAX_GROWTH = 160;        /* length units/sec claim cap */
const MAX_SCORE_PER_LEN = 40;  /* loose score sanity */
const MAX_MSG_BYTES = 65536;
const MAX_MSGS_PER_SEC = 60;
const MAX_BURST_ORBS = 80;
const BOT_TICK_POP_PER_TICK = 1;

const BOT_SKINS = [1, 2, 3, 4, 5, 6, 7, 1, 2, 3, 4];
/* The local roster: Jersey Shore / boardwalk rivals (same names the
   solo client uses). The Devil is a separate, special roster entry. */
const BOT_NAMES = ['TRAMCAR', 'BOARDWALK BOB', 'CAPE MAY RAY', 'WILDWOOD WILLY', 'SALTWATER SAM', 'FUNNEL CAKE', 'CURLY FRY', 'THE WATCHER', 'TAFFY', 'PIER PRESSURE', 'SHORE THING'];
const DEVIL_NAME = '👹 Jersey Devil';
const DEVIL_LEN = START_LEN * 5;   /* the biggest thing in the reef */

function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
/* Looping-world helpers: wrap a coordinate into [0, WORLD), take the
   shortest signed delta between two coordinates (in [-WORLD/2, WORLD/2]),
   and measure distance² the short way around the seam. */
function wrap(v) { return ((v % WORLD) + WORLD) % WORLD; }
function tdelta(a, b) { let d = (a - b) % WORLD; if (d > WORLD / 2) d -= WORLD; if (d < -WORLD / 2) d += WORLD; return d; }
function tdist2(ax, ay, bx, by) { const dx = tdelta(ax, bx), dy = tdelta(ay, by); return dx * dx + dy * dy; }
function angDiff(a, b) { let d = (a - b) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return d; }
function isNum(n) { return typeof n === 'number' && isFinite(n); }
function cleanName(name) {
  if (typeof name !== 'string') return '';
  return name.replace(/[^\w \-'.]/g, '').trim().slice(0, 16);
}

class Arena {
  constructor() {
    this.snakes = new Map();   /* id -> snake record (humans + bots) */
    this.clients = new Map();  /* id -> { send, msgs, windowStart } */
    this.orbs = new Map();     /* orbId -> {id,x,y,v,hue,big} */
    this.nextOrbId = 1;
    this.nextClientId = 1;
    this.botSeq = 0;
    this.lastLeaveAt = 0;
    this.lastBotSpawnAt = 0;
    this.now = 0;              /* ms, advanced by tick() / message stamps */
    for (let i = 0; i < ORB_TARGET; i++) this.spawnOrb();
    for (let i = 0; i < TARGET_POP - 1; i++) this.spawnBot();
    this.spawnBot({ devil: true });   /* the reef always has its Devil */
  }

  /* ---------------- orbs ---------------- */
  spawnOrb(x, y, v, hue, big) {
    if (this.orbs.size >= ORB_HARD_CAP) return null;
    const id = this.nextOrbId++;
    const orb = {
      id,
      x: isNum(x) ? wrap(x) : WALL + 40 + Math.random() * (WORLD - 2 * (WALL + 40)),
      y: isNum(y) ? wrap(y) : WALL + 40 + Math.random() * (WORLD - 2 * (WALL + 40)),
      v: isNum(v) ? clamp(v, 1, 40) : 6 + Math.random() * 5,
      hue: isNum(hue) ? hue : [168, 195, 320, 45, 120][Math.floor(Math.random() * 5)],
      big: !!big
    };
    this.orbs.set(id, orb);
    return orb;
  }
  orbList() { return Array.from(this.orbs.values()); }

  /* ---------------- roster / broadcast ---------------- */
  roster() {
    const out = [];
    for (const s of this.snakes.values()) {
      out.push({ id: s.id, name: s.name, bot: !!s.bot, skin: s.skin, alive: s.alive });
    }
    return out;
  }
  humanCount() { let n = 0; for (const s of this.snakes.values()) if (!s.bot) n++; return n; }
  broadcast(obj, exceptId) {
    const raw = JSON.stringify(obj);
    for (const [id, c] of this.clients) {
      if (id === exceptId) continue;
      try { c.send(raw); } catch (e) { /* dead socket — close handler cleans up */ }
    }
  }
  broadcastRoster() { this.broadcast({ t: 'roster', players: this.roster(), count: this.snakes.size }); }
  sendTo(id, obj) {
    const c = this.clients.get(id);
    if (c) { try { c.send(JSON.stringify(obj)); } catch (e) {} }
  }

  /* ---------------- clients ---------------- */
  addClient(send, name) {
    const id = 'p' + (this.nextClientId++);
    const display = cleanName(name) || ('Guest-' + String(1000 + Math.floor(Math.random() * 9000)));
    this.clients.set(id, { send, msgs: 0, windowStart: this.now });
    const s = {
      id, bot: false, name: display, skin: 0, alive: false,
      x: WORLD / 2, y: WORLD / 2, angle: -Math.PI / 2,
      len: START_LEN, score: 0, zone: 0, boost: false, pts: [],
      eaten: 0, lastSeen: this.now, lastLen: START_LEN, lastLenAt: this.now
    };
    this.snakes.set(id, s);
    /* Over target? Retire a bot (it bursts — dinner for the room). */
    if (this.snakes.size > TARGET_POP) this.retireBot();
    this.sendTo(id, {
      t: 'welcome', id, name: display,
      orbs: this.orbList(),
      roster: this.roster(), count: this.snakes.size,
      world: WORLD, wall: WALL
    });
    this.broadcastRoster();
    return id;
  }

  removeClient(id) {
    if (!this.clients.has(id)) return;
    this.clients.delete(id);
    this.snakes.delete(id);
    this.lastLeaveAt = this.now;
    this.broadcastRoster();
  }

  /* ---------------- bots ---------------- */
  devilAlive() {
    for (const s of this.snakes.values()) if (s.bot && s.devil) return true;
    return false;
  }

  spawnBot(opts) {
    const devil = !!(opts && opts.devil);
    const seq = this.botSeq++;
    const id = 'bot' + seq;
    const m = 260;
    const atEdge = seq >= TARGET_POP;
    const x = atEdge ? (Math.random() < 0.5 ? m : WORLD - m) : m + Math.random() * (WORLD - 2 * m);
    const y = m + Math.random() * (WORLD - 2 * m);
    const angle = Math.atan2(WORLD / 2 - y, WORLD / 2 - x) + (Math.random() - 0.5);
    const len = devil ? DEVIL_LEN : START_LEN * (0.8 + Math.random() * 1.7);
    const pts = [];
    for (let d = 0; d <= len; d += 8) pts.push([Math.round(x - Math.cos(angle) * d), Math.round(y - Math.sin(angle) * d)]);
    this.snakes.set(id, {
      id, bot: true, devil, name: devil ? DEVIL_NAME : BOT_NAMES[seq % BOT_NAMES.length],
      skin: devil ? 'devil' : BOT_SKINS[seq % BOT_SKINS.length],
      alive: true, x, y, angle, targetAngle: angle, len, targetLen: len,
      score: Math.floor(len / 8), zone: devil ? 2 : 0, boost: false, pts,
      eaten: 0, thinkT: Math.random() * 0.15, food: null, lastFoodD: 0,
      aggression: devil ? 0.9 : 0.25 + Math.random() * 0.6, wanderT: 0, wanderA: angle, boostDropT: 0
    });
    return id;
  }

  retireBot() {
    /* Prefer retiring a regular bot — the Devil is the room's star.
       Only the Devil gives up its seat when it's the last bot left. */
    for (const pass of [0, 1]) {
      for (const s of this.snakes.values()) {
        if (s.bot && (pass === 1 || !s.devil)) {
          this.snakes.delete(s.id);
          const burst = this.burstOrbsFor(s);
          this.broadcast({ t: 'death', id: s.id, name: s.name, bot: true, retired: true });
          if (burst.length) this.broadcast({ t: 'orbAdd', orbs: burst });
          return true;
        }
      }
    }
    return false;
  }

  burstOrbsFor(s) {
    /* Feast orbs along a (claimed or simulated) body trail. */
    const added = [];
    const pts = s.pts && s.pts.length ? s.pts : [[s.x, s.y]];
    const step = Math.max(1, Math.floor(pts.length / 48));
    for (let i = 0; i < pts.length; i += step) {
      const p = pts[i];
      if (!Array.isArray(p) || !isNum(p[0]) || !isNum(p[1])) continue;
      const orb = this.spawnOrb(p[0] + (Math.random() - 0.5) * 14, p[1] + (Math.random() - 0.5) * 14,
        9 + Math.random() * 6, s.bot ? 45 : 168, Math.random() < 0.12);
      if (orb) added.push(orb);
      if (added.length >= MAX_BURST_ORBS) break;
    }
    return added;
  }

  /* ---------------- message handling ---------------- */
  /* Returns nothing; all output goes through client send functions.
     Never throws on bad input — malformed messages are dropped. */
  handleMessage(id, raw, nowMs) {
    if (isNum(nowMs)) this.now = nowMs;
    const client = this.clients.get(id);
    const snake = this.snakes.get(id);
    if (!client || !snake) return;
    if (typeof raw !== 'string' || raw.length > MAX_MSG_BYTES) return;
    /* Rate sanity: drop floods, don't kill the room. */
    if (this.now - client.windowStart >= 1000) { client.windowStart = this.now; client.msgs = 0; }
    if (++client.msgs > MAX_MSGS_PER_SEC) return;
    let msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }
    if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;

    switch (msg.t) {
      case 'hello': {
        const n = cleanName(msg.name);
        let changed = false;
        if (n && n !== snake.name) { snake.name = n; changed = true; }
        if (msg.skin === 'sensi' && snake.skin !== 'sensi') { snake.skin = 'sensi'; changed = true; }
        if (changed) this.broadcastRoster();
        break;
      }
      case 'join': {   /* (re)enter the water — fresh snake */
        snake.alive = true;
        snake.len = START_LEN; snake.lastLen = START_LEN; snake.lastLenAt = this.now;
        snake.score = 0; snake.eaten = 0; snake.zone = 0;
        snake.x = WORLD / 2 + (Math.random() - 0.5) * 600;
        snake.y = WORLD / 2 + (Math.random() - 0.5) * 600;
        snake.pts = [];
        this.sendTo(id, { t: 'joined', id, orbs: this.orbList(), roster: this.roster(), count: this.snakes.size });
        this.broadcastRoster();
        break;
      }
      case 'state': {
        if (!isNum(msg.x) || !isNum(msg.y) || !isNum(msg.a)) return;
        const dt = Math.max(0.001, (this.now - snake.lastSeen) / 1000);
        /* Speed sanity: clamp the claimed head to a reachable point.
           The displacement is measured the short way around the seam,
           so an honest edge crossing (head wraps from x≈WORLD to x≈0)
           is a few units of travel, not a 4,200-unit "teleport". */
        const maxD = MAX_SPEED * dt + 40;
        const dx = tdelta(msg.x, snake.x), dy = tdelta(msg.y, snake.y);
        const d = Math.hypot(dx, dy);
        if (d > maxD && d > 0) { msg.x = snake.x + dx / d * maxD; msg.y = snake.y + dy / d * maxD; }
        snake.x = wrap(msg.x); snake.y = wrap(msg.y);
        snake.angle = msg.a;
        /* Growth sanity: length can only grow so fast. */
        if (isNum(msg.len)) {
          const maxLen = snake.lastLen + MAX_GROWTH * Math.max(0.05, (this.now - snake.lastLenAt) / 1000) + 30;
          snake.len = clamp(msg.len, 60, Math.max(START_LEN, maxLen));
          if (msg.len <= maxLen) { snake.lastLen = snake.len; snake.lastLenAt = this.now; }
        }
        if (isNum(msg.score)) snake.score = clamp(Math.floor(msg.score), 0, Math.floor(snake.len / 8) + snake.eaten + MAX_SCORE_PER_LEN * 10);
        if (isNum(msg.zone)) snake.zone = clamp(Math.floor(msg.zone), 0, 2);
        snake.boost = !!msg.boost;
        if (msg.skin === 'sensi') snake.skin = 'sensi';   /* signature skin, relayed with the state */
        if (Array.isArray(msg.pts)) {
          const pts = [];
          for (let i = 0; i < msg.pts.length && pts.length < 130; i += 2) {
            const px = msg.pts[i], py = msg.pts[i + 1];
            if (isNum(px) && isNum(py)) pts.push([Math.round(wrap(px)), Math.round(wrap(py))]);
          }
          if (pts.length) snake.pts = pts;
        }
        snake.alive = true;
        snake.lastSeen = this.now;
        this.broadcast({
          t: 'state', id, name: snake.name, skin: snake.skin,
          x: Math.round(snake.x), y: Math.round(snake.y), a: snake.angle,
          len: Math.round(snake.len), score: snake.score, zone: snake.zone,
          boost: snake.boost, pts: snake.pts
        }, id);
        break;
      }
      case 'eat': {
        if (!isNum(msg.orb)) return;
        const orb = this.orbs.get(msg.orb);
        if (!orb) return;   /* already eaten by someone else — first claim wins */
        /* Loose proximity sanity: the head should be near the orb —
           measured across the seam too, so an orb just over the edge
           is a legal eat for a head just short of it. */
        if (tdist2(snake.x, snake.y, orb.x, orb.y) > 260 * 260) return;
        this.orbs.delete(orb.id);
        snake.eaten++;
        this.broadcast({ t: 'orbGone', id: orb.id, by: id });
        const repl = this.spawnOrb();
        if (repl) this.broadcast({ t: 'orbAdd', orbs: [repl] });
        break;
      }
      case 'die': {
        if (!snake.alive) return;
        snake.alive = false;
        let burst = [];
        if (Array.isArray(msg.burst)) {
          for (const b of msg.burst.slice(0, MAX_BURST_ORBS)) {
            if (b && isNum(b.x) && isNum(b.y)) {
              const orb = this.spawnOrb(b.x, b.y, isNum(b.v) ? b.v : 11, isNum(b.hue) ? b.hue : 168, !!b.big);
              if (orb) burst.push(orb);
            }
          }
        }
        if (!burst.length) burst = this.burstOrbsFor(snake);
        this.broadcast({ t: 'death', id, name: snake.name, by: (typeof msg.by === 'string' ? msg.by : null) }, id);
        if (burst.length) this.broadcast({ t: 'orbAdd', orbs: burst });
        this.broadcastRoster();
        break;
      }
      case 'ping': {
        this.sendTo(id, { t: 'pong', now: this.now });
        break;
      }
      default: break;   /* unknown message — ignore */
    }
  }

  /* ---------------- bot simulation (10 Hz tick) ---------------- */
  tick(nowMs) {
    if (isNum(nowMs)) this.now = nowMs;
    const dt = 0.1;
    /* Backfill: a leaver's seat becomes a bot after a short delay.
       If the Devil is gone, the backfill IS the Devil — it always
       finds its way back to the reef. */
    if (this.snakes.size < TARGET_POP && this.now - this.lastLeaveAt >= BACKFILL_MS &&
        this.now - this.lastBotSpawnAt >= 1000) {
      this.lastBotSpawnAt = this.now;
      this.spawnBot({ devil: !this.devilAlive() });
      this.broadcastRoster();
    }
    for (const s of Array.from(this.snakes.values())) {
      if (!s.bot || !s.alive) continue;
      this.thinkBot(s, dt);
      this.stepBot(s, dt);
      this.botEat(s);
      /* No wall death — the reef loops. Bot heads/trails run unrolled
         internally; the wire format stays canonical, so wrap on the
         way out. */
      this.broadcast({
        t: 'state', id: s.id, name: s.name, skin: s.skin,
        x: Math.round(wrap(s.x)), y: Math.round(wrap(s.y)), a: s.angle,
        len: Math.round(s.len), score: s.score, zone: s.zone, boost: s.boost,
        pts: s.pts.map((p) => [Math.round(wrap(p[0])), Math.round(wrap(p[1]))])
      });
    }
    /* Ambient top-up (eats already spawn replacements; bursts recycle). */
    if (this.orbs.size < ORB_TARGET) {
      const add = this.spawnOrb();
      if (add) this.broadcast({ t: 'orbAdd', orbs: [add] });
    }
  }

  thinkBot(s, dt) {
    s.thinkT -= dt;
    if (s.thinkT <= 0) {
      s.thinkT = 0.12 + Math.random() * 0.08;
      let best = null, bestD = 700 * 700;
      for (const o of this.orbs.values()) {
        const dd = tdist2(s.x, s.y, o.x, o.y);
        if (dd < bestD) { bestD = dd; best = o; }
      }
      s.food = best; s.lastFoodD = bestD;
    }
    /* Steer the short way around: food just across the seam is a
       straight line through the edge, not a trip across the map.
       There is no wall to avoid anymore — the reef loops. */
    let want;
    if (s.food) {
      want = Math.atan2(tdelta(s.food.y, s.y), tdelta(s.food.x, s.x));
    } else {
      s.wanderT -= dt;
      if (s.wanderT <= 0) { s.wanderT = 2 + Math.random() * 3; s.wanderA = Math.random() * Math.PI * 2; }
      want = s.wanderA;
    }
    s.targetAngle = want;
    s.boost = s.targetLen > 220 && s.food && s.lastFoodD > 380 * 380 && Math.random() < 0.3;
  }

  stepBot(s, dt) {
    const turnRate = 5.1 - Math.min(1.6, s.len / 2400);
    const d = angDiff(s.targetAngle, s.angle);
    s.angle += clamp(d, -turnRate * dt, turnRate * dt);
    if (s.boost && s.targetLen > 120) {
      s.targetLen = Math.max(120, s.targetLen - 34 * dt);
      s.boostDropT -= dt;
      if (s.boostDropT <= 0) {
        s.boostDropT = 0.16;
        const tail = s.pts[s.pts.length - 1] || [s.x, s.y];
        const orb = this.spawnOrb(tail[0], tail[1], 3, 168, false);
        if (orb) this.broadcast({ t: 'orbAdd', orbs: [orb] });
      }
    } else if (s.boost) s.boost = false;
    s.len += (s.targetLen - s.len) * Math.min(1, dt * 3.2);
    const base = 150 - Math.min(38, s.len / 90);
    const sp = (s.boost ? base * 1.85 : base);
    s.x += Math.cos(s.angle) * sp * dt;
    s.y += Math.sin(s.angle) * sp * dt;
    /* Trail: unshift head every ~8 units of travel, trim to length. */
    const head = s.pts[0];
    if (!head || Math.hypot(s.x - head[0], s.y - head[1]) >= 8) {
      s.pts.unshift([Math.round(s.x), Math.round(s.y)]);
      let total = 0;
      for (let i = 1; i < s.pts.length; i++) {
        total += Math.hypot(s.pts[i][0] - s.pts[i - 1][0], s.pts[i][1] - s.pts[i - 1][1]);
        if (total > s.len) { s.pts.length = i + 1; break; }
      }
      if (s.pts.length > 220) s.pts.length = 220;
    } else if (head) { head[0] = Math.round(s.x); head[1] = Math.round(s.y); }
    s.score = Math.floor(s.len / 8) + s.eaten;
  }

  botEat(s) {
    const rr = 26;
    for (const o of Array.from(this.orbs.values())) {
      if (Math.abs(tdelta(o.x, s.x)) > rr + 8 || Math.abs(tdelta(o.y, s.y)) > rr + 8) continue;
      if (tdist2(s.x, s.y, o.x, o.y) < (rr + 8) * (rr + 8)) {
        this.orbs.delete(o.id);
        s.targetLen += o.v; s.eaten++;
        this.broadcast({ t: 'orbGone', id: o.id, by: s.id });
        const repl = this.spawnOrb();
        if (repl) this.broadcast({ t: 'orbAdd', orbs: [repl] });
      }
    }
  }
}

export { Arena, WORLD, WALL, ORB_TARGET, ORB_HARD_CAP, TARGET_POP, BACKFILL_MS, START_LEN, MAX_SPEED, MAX_GROWTH, wrap, tdelta, tdist2 };
