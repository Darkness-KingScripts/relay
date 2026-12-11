
const http = require("node:http");
const crypto = require("node:crypto");

const PORT = process.env.PORT || 3000;

const OWNER = process.env.GITHUB_OWNER;
const REPO = process.env.GITHUB_REPO;
const BRANCH = process.env.GITHUB_BRANCH || "main";
const TOKEN = process.env.GITHUB_TOKEN;
const SCRIPT_KEY = process.env.SCRIPT_KEY;
console.log("SCRIPT_KEY carregada:", Boolean(SCRIPT_KEY), "Tamanho:", SCRIPT_KEY?.length);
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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === "/" || url.pathname === "/health") {
    return send(res, 200, JSON.stringify({ ok: true }));
  }

  if (url.pathname !== "/script") {
    return send(res, 404, JSON.stringify({ error: "not found" }));
  }

  const supplied = Buffer.from(url.searchParams.get("key") || "");
  const expected = Buffer.from(SCRIPT_KEY || "");

  if (
    !expected.length ||
    supplied.length !== expected.length ||
    !crypto.timingSafeEqual(supplied, expected)
  ) {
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
    return send(res, 502, JSON.stringify({
      error: "github fetch failed"
    }));
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`DarknessHub Relay running on port ${PORT}`);
});
