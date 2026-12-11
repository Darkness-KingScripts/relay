
const http = require("node:http");
const crypto = require("node:crypto");

const PORT = process.env.PORT || 3000;

const OWNER = process.env.GITHUB_OWNER;
const REPO = process.env.GITHUB_REPO;
const BRANCH = process.env.GITHUB_BRANCH || "main";
const TOKEN = process.env.GITHUB_TOKEN;
// Use HUB_KEY for both script loading and presence. SCRIPT_KEY remains as a fallback
// so the existing Railway variable keeps working until you rename it if desired.
const HUB_KEY = process.env.HUB_KEY || process.env.SCRIPT_KEY;
console.log("HUB_KEY carregada:", Boolean(HUB_KEY));
const CACHE_MS = Number(process.env.SCRIPT_CACHE_MS || 15000);

const ALLOWED_FILES = ["Test", "Hub"];
const cache = new Map();

function send(res, status, body, type = "application/json") {
  res.writeHead(status, {
    "Content-Type": type + "; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(body);
}

async function getScript(file) {
  const cached = cache.get(file);

  if (cached && Date.now() - cached.time < CACHE_MS) {
    return cached.content;
  }

  const path = file.split("/").map(encodeURIComponent).join("/");
  const url = `https://api.github.com/repos/${encodeURIComponent(OWNER)}/${encodeURIComponent(REPO)}/contents/${path}?ref=${encodeURIComponent(BRANCH)}`;

  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Accept: "application/vnd.github.raw",
      "X-GitHub-Api-Version": "2022-11-28"
    }
  });

  if (!response.ok) {
    throw new Error(`GitHub HTTP ${response.status}`);
  }

  const content = await response.text();

  cache.set(file, {
    content,
    time: Date.now()
  });

  return content;
}

// Shared opt-in presence. Entries expire if a client stops sending heartbeats.
const onlineUsers = new Map();
const PRESENCE_TTL_MS = 75 * 1000;

function authorized(req, url) {
  const suppliedValue =
    url.searchParams.get("key") ||
    req.headers["x-hub-key"] ||
    (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const supplied = Buffer.from(String(suppliedValue || ""));
  const expected = Buffer.from(HUB_KEY || "");

  return Boolean(
    expected.length &&
    supplied.length === expected.length &&
    crypto.timingSafeEqual(supplied, expected)
  );
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", chunk => {
      raw += chunk;
      if (raw.length > 16 * 1024) {
        reject(new Error("body too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("invalid json"));
      }
    });
    req.on("error", reject);
  });
}

function cleanExpiredUsers() {
  const now = Date.now();
  for (const [id, user] of onlineUsers) {
    if (now - user.lastSeen > PRESENCE_TTL_MS) onlineUsers.delete(id);
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Hub-Key"
    });
    return res.end();
  }

  if (url.pathname === "/" || url.pathname === "/health") {
    return send(res, 200, JSON.stringify({ ok: true }));
  }

  // Existing GitHub script loader: kept compatible with the old /script?key=... URL.
  if (url.pathname === "/script") {
    if (!authorized(req, url)) {
      return send(res, 401, JSON.stringify({ error: "bad key" }));
    }

    const file = url.searchParams.get("file") || "Hub";
    if (!ALLOWED_FILES.includes(file)) {
      return send(res, 400, JSON.stringify({ error: "invalid file" }));
    }

    try {
      const content = await getScript(file);
      return send(res, 200, content, "text/plain");
    } catch (error) {
      console.error("GitHub error:", error.message);
      return send(res, 502, JSON.stringify({ error: "github fetch failed" }));
    }
  }

  // Presence endpoints use the same HUB_KEY as /script.
  if (
    url.pathname === "/presence/heartbeat" ||
    url.pathname === "/presence/list" ||
    url.pathname === "/presence/leave"
  ) {
    if (!authorized(req, url)) {
      return send(res, 401, JSON.stringify({ error: "bad key" }));
    }

    cleanExpiredUsers();

    if (url.pathname === "/presence/list" && req.method === "GET") {
      return send(res, 200, JSON.stringify({
        ok: true,
        users: Array.from(onlineUsers.values()).map(({ lastSeen, ...user }) => user)
      }));
    }

    if (req.method !== "POST") {
      return send(res, 405, JSON.stringify({ error: "method not allowed" }));
    }

    let body;
    try {
      body = await readJson(req);
    } catch (error) {
      return send(res, 400, JSON.stringify({ error: error.message }));
    }

    const userId = String(body.userId || body.id || "");
    if (!userId || userId.length > 32) {
      return send(res, 400, JSON.stringify({ error: "invalid userId" }));
    }

    if (url.pathname === "/presence/leave") {
      onlineUsers.delete(userId);
      return send(res, 200, JSON.stringify({ ok: true }));
    }

    const username = String(body.username || body.name || "").slice(0, 32);
    const placeId = String(body.placeId || "");
    const jobId = String(body.jobId || "");
    if (!username || !placeId || !jobId) {
      return send(res, 400, JSON.stringify({
        error: "username, placeId and jobId are required"
      }));
    }

    onlineUsers.set(userId, {
      userId,
      username,
      placeId,
      jobId,
      avatar: String(body.avatar || ""),
      lastSeen: Date.now()
    });
    return send(res, 200, JSON.stringify({ ok: true }));
  }

  return send(res, 404, JSON.stringify({ error: "not found" }));
});
server.listen(PORT, "0.0.0.0", () => {
  console.log(`DarknessHub Relay running on port ${PORT}`);
});
