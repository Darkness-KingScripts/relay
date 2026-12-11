const http = require("http");

const PORT = Number(process.env.PORT || 3000);
const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
const GITHUB_OWNER = process.env.GITHUB_OWNER;
const GITHUB_REPO = process.env.GITHUB_REPO;
const GITHUB_FILE = process.env.GITHUB_FILE;
const GITHUB_BRANCH = process.env.GITHUB_BRANCH || "main";
const SCRIPT_KEY = process.env.SCRIPT_KEY;
const CACHE_MS = Math.max(0, Number(process.env.SCRIPT_CACHE_MS || 15000));

let cached = null;
let cachedAt = 0;

function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(body);
}

async function getScript() {
  if (cached && Date.now() - cachedAt < CACHE_MS) return cached;

  const path = GITHUB_FILE.split("/").map(encodeURIComponent).join("/");
  const url = `https://api.github.com/repos/${encodeURIComponent(GITHUB_OWNER)}/${encodeURIComponent(GITHUB_REPO)}/contents/${path}?ref=${encodeURIComponent(GITHUB_BRANCH)}`;

  const response = await fetch(url, {
    headers: {
      "Accept": "application/vnd.github.raw",
      "Authorization": `Bearer ${GITHUB_TOKEN}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "DarknessHub-Relay"
    }
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`GitHub respondeu ${response.status}: ${detail.slice(0, 240)}`);
  }

  const source = await response.text();
  if (!source.trim()) throw new Error("O arquivo no GitHub está vazio.");
  cached = source;
  cachedAt = Date.now();
  return source;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && url.pathname === "/") {
    return send(res, 200, JSON.stringify({
      name: "DarknessHub Relay",
      status: "online",
      endpoint: "/script"
    }));
  }

  if (req.method === "GET" && url.pathname === "/health") {
    return send(res, 200, JSON.stringify({ status: "ok" }));
  }

  if (req.method === "GET" && url.pathname === "/script") {
    if (!SCRIPT_KEY || !GITHUB_TOKEN || !GITHUB_OWNER || !GITHUB_REPO || !GITHUB_FILE) {
      return send(res, 503, JSON.stringify({ error: "Configuração incompleta no Railway." }));
    }

    const supplied = url.searchParams.get("key") || "";
    if (supplied.length !== SCRIPT_KEY.length ||
        !require("crypto").timingSafeEqual(Buffer.from(supplied), Buffer.from(SCRIPT_KEY))) {
      return send(res, 401, JSON.stringify({ error: "bad_key" }));
    }

    try {
      const source = await getScript();
      return send(res, 200, source, "text/plain; charset=utf-8");
    } catch (error) {
      console.error("[GitHub]", error.message);
      return send(res, 502, JSON.stringify({ error: "Não foi possível buscar o script no GitHub." }));
    }
  }

  return send(res, 404, JSON.stringify({ error: "not_found" }));
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`DarknessHub Relay ativo na porta ${PORT}`);
});
