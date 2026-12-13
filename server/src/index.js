'use strict';
/* =====================================================================
   SEA SNAKE — LIVE ROOM (Cloudflare Worker + Durable Object)
   The Worker routes WebSocket upgrades to a single Durable Object
   named "reef-1" — one arena for everyone (v1 scale). All game
   logic lives in arena.js; this file is only the Cloudflare shell:
   sockets in, strings out, a 10 Hz tick while the room is awake.

   Routes:
     GET /        → tiny status page (text)
     GET /health  → { ok:true, room:"reef-1", players, orbs }
     GET /ws      → WebSocket upgrade into the reef-1 room
   ===================================================================== */
import { Arena } from './arena.js';

const ROOM_NAME = 'reef-1';

export class ReefRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.arena = new Arena();
    this.sessions = new Map();   /* clientId -> WebSocket */
    this.tickTimer = null;
  }

  _ensureTick() {
    if (this.tickTimer !== null) return;
    this.tickTimer = setInterval(() => {
      try { this.arena.tick(Date.now()); } catch (e) { /* never let a tick kill the room */ }
    }, 100);
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/health') {
      return Response.json({
        ok: true, room: ROOM_NAME,
        players: this.arena.snakes.size,
        humans: this.arena.humanCount(),
        orbs: this.arena.orbs.size
      });
    }
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Sea Snake live room — connect a WebSocket here.', { status: 426 });
    }
    const pair = new WebSocketPair();
    const client = pair[0], server = pair[1];
    server.accept();

    const name = url.searchParams.get('name') || '';
    const id = this.arena.addClient((raw) => {
      try { server.send(raw); } catch (e) { /* socket closing */ }
    }, name);
    this.sessions.set(id, server);
    server.serializeAttachment({ id });
    this._ensureTick();

    server.addEventListener('message', (event) => {
      try {
        const att = server.deserializeAttachment() || {};
        if (att.id) this.arena.handleMessage(att.id, typeof event.data === 'string' ? event.data : '', Date.now());
      } catch (e) { /* malformed input must never crash the room */ }
    });
    const cleanup = () => {
      const att = (() => { try { return server.deserializeAttachment() || {}; } catch (e) { return {}; } })();
      if (att.id && this.sessions.get(att.id) === server) {
        this.sessions.delete(att.id);
        this.arena.removeClient(att.id);
      }
      if (this.sessions.size === 0 && this.tickTimer !== null) {
        clearInterval(this.tickTimer);
        this.tickTimer = null;
      }
    };
    server.addEventListener('close', cleanup);
    server.addEventListener('error', cleanup);

    return new Response(null, { status: 101, webSocket: client });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/' ) {
      return new Response('🐍 Sea Snake — live reef is up. Play at games.sensicode99.com/sea-snake/', {
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    }
    if (url.pathname === '/ws' || url.pathname === '/health') {
      const stub = env.ARENA.get(env.ARENA.idFromName(ROOM_NAME));
      return stub.fetch(request);
    }
    return new Response('Not found', { status: 404 });
  }
};
