// DarknessHub relay v2 (Node 18+, sem dependencias): Players Using (/ping, /list) + Chat All (/chat, /chat/send).
// Substitui o relay antigo: as rotas /ping e /list continuam iguais. Rodar: node server.js
// Variaveis de ambiente (todas opcionais):
//   PORT              porta HTTP (Render/Railway/Fly ja definem)
//   HUB_KEY           mesma chave de CFG.PresenceKey no hub (header x-hub-key); vazio = aberto
//   HUB_OWNER_TOKEN   segredo do dono: so quem manda esse token em CFG.OwnerToken aparece com destaque de Owner no chat
//   HUB_BAN           ids de usuario separados por virgula que nao podem enviar mensagens no chat
"use strict";
const http = require("http");

const PORT = Number(process.env.PORT) || 3000;
const HUB_KEY = process.env.HUB_KEY || "";
const OWNER_TOKEN = process.env.HUB_OWNER_TOKEN || "";
const BANNED = new Set((process.env.HUB_BAN || "").split(",").map(s => s.trim()).filter(Boolean));
const EPOCH = Date.now();
const PRESENCE_TTL = 45000;      // presenca some se o cliente ficar 45 s sem enviar /ping
const CHAT_ACTIVE_TTL = 35000;   // "online" no chat = quem consultou /chat nos ultimos 35 s
const MAX_MSGS = 200;            // historico por jogo
const MAX_LEN = 200;             // caracteres por mensagem
const MIN_GAP_MS = 900;          // intervalo minimo entre mensagens do mesmo usuario
const MAX_WAIT_S = 25;           // teto do long-poll

const presence = new Map();      // userId -> { u, n, d, p, j, t }
const rooms = new Map();         // gameId -> { msgs, next, waiters, active }
const lastSend = new Map();      // userId -> ms da ultima mensagem

function room(g) {
  let r = rooms.get(g);
  if (!r) { r = { msgs: [], next: 1, waiters: new Set(), active: new Map() }; rooms.set(g, r); }
  return r;
}
function reply(res, code, obj) {
  if (res.writableEnded) return;
  const body = JSON.stringify(obj);
  res.writeHead(code, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), "Cache-Control": "no-store" });
  res.end(body);
}
function readBody(req, limit = 4096) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", c => {
      size += c.length;
      if (size > limit) { reject(new Error("body too large")); req.destroy(); } else chunks.push(c);
    });
    req.on("end", () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); }
      catch (e) { reject(new Error("bad json")); }
    });
    req.on("error", reject);
  });
}
const str = (v, max) => String(v == null ? "" : v).slice(0, max);
const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
function cleanText(t) {
  const s = String(t == null ? "" : t)
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ").trim();
  return Array.from(s).slice(0, MAX_LEN).join("");
}
function stats(r) {
  const now = Date.now();
  const users = new Set(), jobs = new Set();
  for (const [k, a] of r.active) {
    if (now - a.t > CHAT_ACTIVE_TTL) r.active.delete(k);
    else { users.add(a.u); jobs.add(a.j); }
  }
  return { online: users.size, servers: jobs.size };
}
// job id nunca sai do relay: o cliente recebe apenas h=1 quando a mensagem e do proprio servidor dele
function view(r, q, msgs) {
  const s = stats(r);
  return {
    msgs: msgs.map(m => ({ id: m.id, u: m.u, n: m.n, d: m.d, t: m.t, ts: m.ts, o: m.o ? 1 : 0, h: (q.j && m.j === q.j) ? 1 : 0 })),
    last: r.next - 1, online: s.online, servers: s.servers, epoch: EPOCH,
  };
}
function flush(r) {
  for (const w of r.waiters) {
    const fresh = r.msgs.filter(m => m.id > w.after);
    if (fresh.length) {
      clearTimeout(w.timer);
      r.waiters.delete(w);
      reply(w.res, 200, view(r, w.q, fresh));
    }
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://relay");
    const path = url.pathname;
    if (path === "/health") return reply(res, 200, { ok: true });
    if (HUB_KEY && req.headers["x-hub-key"] !== HUB_KEY) return reply(res, 401, { error: "unauthorized" });

    // ---- Players Using ------------------------------------------------------------------------------------------------
    if (req.method === "POST" && path === "/ping") {
      const b = await readBody(req);
      const u = num(b.u);
      if (!u) return reply(res, 400, { error: "bad user" });
      if (b.hide) presence.delete(u);
      else presence.set(u, { u, n: str(b.n, 40), d: str(b.d, 60), p: num(b.p), j: str(b.j, 80), t: Date.now() });
      return reply(res, 200, { ok: true });
    }
    if (req.method === "GET" && path === "/list") {
      const p = num(url.searchParams.get("p"));
      const now = Date.now();
      const users = [];
      for (const e of presence.values()) {
        if (now - e.t <= PRESENCE_TTL && (!p || e.p === p)) users.push({ u: e.u, n: e.n, d: e.d, p: e.p, j: e.j });
      }
      return reply(res, 200, { users });
    }

    // ---- Chat All -----------------------------------------------------------------------------------------------------
    if (req.method === "POST" && path === "/chat/send") {
      const b = await readBody(req);
      const u = num(b.u);
      const g = str(b.g, 20) || "0";
      if (!u) return reply(res, 400, { error: "bad user" });
      if (BANNED.has(String(u))) return reply(res, 403, { error: "you are banned from the chat" });
      const now = Date.now();
      if (now - (lastSend.get(u) || 0) < MIN_GAP_MS) return reply(res, 429, { error: "slow down" });
      const text = cleanText(b.t);
      if (!text) return reply(res, 400, { error: "empty message" });
      lastSend.set(u, now);
      const r = room(g);
      const m = {
        id: r.next++, u, n: str(b.n, 40), d: str(b.d, 60), t: text, ts: Math.floor(now / 1000), j: str(b.j, 80),
        o: !!OWNER_TOKEN && b.k === OWNER_TOKEN,
      };
      r.msgs.push(m);
      while (r.msgs.length > MAX_MSGS) r.msgs.shift();
      flush(r);
      return reply(res, 200, { ok: true, id: m.id });
    }
    if (req.method === "GET" && path === "/chat") {
      const g = str(url.searchParams.get("g"), 20) || "0";
      const q = { u: num(url.searchParams.get("u")), j: str(url.searchParams.get("j"), 80) };
      const afterRaw = url.searchParams.get("after");
      let after = afterRaw === null ? -1 : Math.floor(num(afterRaw));
      const limit = Math.min(100, Math.max(1, Math.floor(num(url.searchParams.get("limit"))) || 40));
      const wait = Math.min(MAX_WAIT_S, Math.max(0, num(url.searchParams.get("wait"))));
      const r = room(g);
      if (q.u) r.active.set(q.u + ":" + q.j, { u: q.u, j: q.j, t: Date.now() });
      // after < 0 = primeira carga (historico); after > ultimo id = relay reiniciou (tambem manda historico)
      if (after < 0 || after > r.next - 1) return reply(res, 200, view(r, q, r.msgs.slice(-limit)));
      const fresh = r.msgs.filter(m => m.id > after);
      if (fresh.length || wait <= 0) return reply(res, 200, view(r, q, fresh));
      const w = { res, q, after, timer: null };
      w.timer = setTimeout(() => { r.waiters.delete(w); reply(res, 200, view(r, q, [])); }, wait * 1000);
      r.waiters.add(w);
      req.on("close", () => { clearTimeout(w.timer); r.waiters.delete(w); });
      return;
    }
    reply(res, 404, { error: "not found" });
  } catch (e) {
    reply(res, 400, { error: e.message || "bad request" });
  }
});

setInterval(() => {
  const now = Date.now();
  for (const [k, e] of presence) if (now - e.t > PRESENCE_TTL * 2) presence.delete(k);
  for (const [k, t] of lastSend) if (now - t > 60000) lastSend.delete(k);
  for (const [g, r] of rooms) {
    stats(r);
    const lastMsg = r.msgs.length ? r.msgs[r.msgs.length - 1].ts * 1000 : 0;
    if (!r.waiters.size && !r.active.size && now - lastMsg > 6 * 3600 * 1000) rooms.delete(g);
  }
}, 30000).unref();

server.listen(PORT, "0.0.0.0", () => console.log("DarknessHub relay on :" + PORT));
