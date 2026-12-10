"use strict";
// DarknessHub Presence Relay v2 (Node >= 18, sem dependencias).
// Endpoints:
//   GET  /                         -> {ok:true}
//   POST /ping        (x-hub-key)   {v,u,n,d,p,j,hide}        -> {ok:true} | {ok:true,banned:true,reason,by,ago,left,perm}
//   GET  /check?u=ID  (x-hub-key)                              -> {banned:false} | {banned:true,reason,by,ago,left,perm}
//   GET  /list?p=PLACE (x-admin-key)                           -> {users:[{u,n,d,p,j}]}
//   POST /admin/ban   (x-admin-key) {u,n,d,reason,seconds,by}  seconds = 0 -> permanente
//   POST /admin/unban (x-admin-key) {u}
//   GET  /admin/bans  (x-admin-key)                            -> {bans:[{u,n,d,reason,by,ago,left,perm}]}
// Variaveis de ambiente:
//   HUB_KEY         mesma chave de CFG.PresenceKey no hub
//   ADMIN_KEY       chave do dono (>= 16 caracteres). NUNCA coloque no script do hub; cole na aba Admin
//   BANS_FILE       onde guardar os bans (ex.: /data/bans.json com um Volume do Railway montado em /data)
//   OWNER_USER_IDS  opcional, ex.: 123,456 (UserIds que o relay se recusa a banir)
//   PORT            definido pelo Railway
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = Number(process.env.PORT) || 3000;
const HUB_KEY = process.env.HUB_KEY || "";
const ADMIN_KEY = process.env.ADMIN_KEY || "";
const BANS_FILE = process.env.BANS_FILE || path.join(__dirname, "bans.json");
const PROTECTED = new Set(
  String(process.env.OWNER_USER_IDS || "").split(",").map((s) => Number(s.trim())).filter((n) => Number.isSafeInteger(n) && n > 0)
);
const TTL_MS = 45 * 1000;                 // some da lista se nao der ping por 45 s
const MAX_BODY = 8 * 1024;
const MAX_SECONDS = 10 * 365 * 24 * 3600; // teto: 10 anos

if (ADMIN_KEY.length < 16) console.warn("[relay] ADMIN_KEY ausente ou com menos de 16 caracteres: /list e /admin/* ficam desativados");
if (!HUB_KEY) console.warn("[relay] HUB_KEY vazia: /ping e /check aceitam qualquer origem");

function safeEq(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
const hubOk = (req) => !HUB_KEY || safeEq(req.headers["x-hub-key"] || "", HUB_KEY);
const adminOk = (req) => ADMIN_KEY.length >= 16 && safeEq(req.headers["x-admin-key"] || "", ADMIN_KEY);

// limite simples por IP (por minuto)
const hits = new Map();
function limited(ip, max) {
  const now = Date.now();
  let h = hits.get(ip);
  if (!h || now - h.t > 60000) { h = { n: 0, t: now }; hits.set(ip, h); }
  h.n++;
  return h.n > max;
}
setInterval(() => { const now = Date.now(); for (const [k, h] of hits) if (now - h.t > 60000) hits.delete(k); }, 60000).unref();

// ---- estado -------------------------------------------------------------------------------------------------------------
const users = new Map(); // u -> {u,n,d,p,j,t}
const bans = new Map();  // u -> {u,n,d,reason,by,at,until}   until === null => permanente

function loadBans() {
  try {
    const raw = JSON.parse(fs.readFileSync(BANS_FILE, "utf8"));
    for (const b of raw.bans || []) if (Number.isSafeInteger(b.u)) bans.set(b.u, b);
    console.log("[relay] bans carregados:", bans.size);
  } catch (e) {
    if (e.code !== "ENOENT") console.warn("[relay] falha ao ler bans:", e.message);
  }
}
function saveBans() {
  try {
    const tmp = BANS_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify({ bans: [...bans.values()] }));
    fs.renameSync(tmp, BANS_FILE);
  } catch (e) {
    console.warn("[relay] falha ao salvar bans (sem Volume os bans somem no redeploy):", e.message);
  }
}
function activeBan(u) {
  const b = bans.get(u);
  if (!b) return null;
  if (b.until !== null && Date.now() >= b.until) { bans.delete(u); saveBans(); return null; }
  return b;
}
function banView(b) {
  const now = Date.now();
  return {
    u: b.u, n: b.n, d: b.d, reason: b.reason, by: b.by,
    ago: Math.max(0, Math.floor((now - b.at) / 1000)),
    perm: b.until === null,
    left: b.until === null ? 0 : Math.max(0, Math.ceil((b.until - now) / 1000)),
  };
}
loadBans();
setInterval(() => {
  const now = Date.now();
  for (const [u, t] of users) if (now - t.t > TTL_MS) users.delete(u);
  let changed = false;
  for (const [u, b] of bans) if (b.until !== null && now >= b.until) { bans.delete(u); changed = true; }
  if (changed) saveBans();
}, 15000).unref();

// ---- util ---------------------------------------------------------------------------------------------------------------
const str = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max) : "");
const uid = (v) => (Number.isSafeInteger(v) && v > 0 ? v : null);
function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error("too large"), { code: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
      catch { reject(Object.assign(new Error("bad json"), { code: 400 })); }
    });
    req.on("error", reject);
  });
}

// ---- rotas --------------------------------------------------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  try {
    const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket.remoteAddress || "?";
    const url = new URL(req.url, "http://relay");
    const route = req.method + " " + url.pathname;

    if (route === "GET /") return send(res, 200, { ok: true });

    if (route === "POST /ping") {
      if (!hubOk(req)) return send(res, 401, { error: "unauthorized" });
      if (limited(ip, 120)) return send(res, 429, { error: "rate limited" });
      const b = await readBody(req);
      const u = uid(b.u);
      if (!u) return send(res, 400, { error: "bad u" });
      const ban = activeBan(u);
      if (ban) { users.delete(u); return send(res, 200, Object.assign({ ok: true, banned: true }, banView(ban))); }
      if (b.hide === true) { users.delete(u); return send(res, 200, { ok: true }); }
      users.set(u, {
        u, n: str(b.n, 50), d: str(b.d, 80),
        p: Number.isSafeInteger(b.p) ? b.p : 0, j: str(b.j, 100), t: Date.now(),
      });
      return send(res, 200, { ok: true });
    }

    if (route === "GET /check") {
      if (!hubOk(req)) return send(res, 401, { error: "unauthorized" });
      if (limited(ip, 120)) return send(res, 429, { error: "rate limited" });
      const u = uid(Number(url.searchParams.get("u")));
      if (!u) return send(res, 400, { error: "bad u" });
      const ban = activeBan(u);
      return send(res, 200, ban ? Object.assign({ banned: true }, banView(ban)) : { banned: false });
    }

    if (route === "GET /list") {
      if (!adminOk(req)) return send(res, 401, { error: "unauthorized" });
      if (limited(ip, 300)) return send(res, 429, { error: "rate limited" });
      const p = Number(url.searchParams.get("p"));
      const now = Date.now();
      const out = [];
      for (const e of users.values()) {
        if (now - e.t > TTL_MS || activeBan(e.u)) continue;
        if (Number.isSafeInteger(p) && p > 0 && e.p !== p) continue;
        out.push({ u: e.u, n: e.n, d: e.d, p: e.p, j: e.j });
      }
      return send(res, 200, { users: out });
    }

    if (route === "POST /admin/ban") {
      if (!adminOk(req)) return send(res, 401, { error: "unauthorized" });
      if (limited(ip, 300)) return send(res, 429, { error: "rate limited" });
      const b = await readBody(req);
      const u = uid(b.u);
      if (!u) return send(res, 400, { error: "bad u" });
      if (PROTECTED.has(u)) return send(res, 403, { error: "protected user" });
      let seconds = Number(b.seconds);
      if (!Number.isFinite(seconds) || seconds < 0) return send(res, 400, { error: "bad seconds" });
      seconds = Math.min(Math.floor(seconds), MAX_SECONDS);
      const now = Date.now();
      const entry = {
        u, n: str(b.n, 50), d: str(b.d, 80),
        reason: str(b.reason, 200) || "No reason given",
        by: str(b.by, 50) || "admin",
        at: now, until: seconds === 0 ? null : now + seconds * 1000,
      };
      bans.set(u, entry);
      users.delete(u);
      saveBans();
      return send(res, 200, { ok: true, ban: banView(entry) });
    }

    if (route === "POST /admin/unban") {
      if (!adminOk(req)) return send(res, 401, { error: "unauthorized" });
      if (limited(ip, 300)) return send(res, 429, { error: "rate limited" });
      const b = await readBody(req);
      const u = uid(b.u);
      if (!u) return send(res, 400, { error: "bad u" });
      const removed = bans.delete(u);
      if (removed) saveBans();
      return send(res, 200, { ok: true, removed });
    }

    if (route === "GET /admin/bans") {
      if (!adminOk(req)) return send(res, 401, { error: "unauthorized" });
      if (limited(ip, 300)) return send(res, 429, { error: "rate limited" });
      const list = [];
      for (const u of [...bans.keys()]) { const b = activeBan(u); if (b) list.push(b); }
      list.sort((a, b) => b.at - a.at);
      return send(res, 200, { bans: list.map(banView) });
    }

    return send(res, 404, { error: "not found" });
  } catch (e) {
    const code = e && (e.code === 413 || e.code === 400) ? e.code : 500;
    if (code === 500) console.warn("[relay] erro:", e && e.message);
    if (!res.headersSent) send(res, code, { error: code === 500 ? "server error" : e.message });
  }
});

server.listen(PORT, "0.0.0.0", () => console.log("[relay] ouvindo na porta", PORT));
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => { saveBans(); process.exit(0); });
