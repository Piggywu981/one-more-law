"use strict";

/**
 * Zero-dependency static server for the extracted "One More Lawn" web build.
 *
 *   node tools/serve.js [root=extracted/web] [--port 8080] [--host 127.0.0.1]
 *                       [--no-cache] [--quiet]
 *
 * The game is served unchanged: same HTML, same relative asset paths, same
 * ES modules. This server only supplies what Electron used to: HTTP, correct
 * module MIME types, byte ranges for media, and a root-mounted site.
 */

const fs = require("fs");
const path = require("path");
const http = require("http");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
};

const DEFAULTS = {
  root: path.resolve(__dirname, "..", "extracted", "web"),
  port: 8080,
  host: "127.0.0.1",
  base: "",
  noCache: false,
  quiet: false,
};

function usage() {
  return `oml web server — serve an extracted One More Lawn build

Usage:
  node tools/serve.js [root] [--port 8080] [--host 127.0.0.1] [--base /oml-web]
                      [--no-cache] [--quiet]

Options:
  --port <n>     监听端口（默认 8080，0 表示随机）
  --host <addr>  监听地址（默认 127.0.0.1，仅本机）
  --base <path>  把站点挂在子路径下（例如 /oml-web，模拟 GitHub Pages 项目页）
  --no-cache     所有响应加 Cache-Control: no-store
  --quiet        关闭访问日志
  -h, --help     显示帮助

Examples:
  node tools/serve.js
  node tools/serve.js extracted/web --port 9000
  node tools/serve.js . --base /oml-web
`;
}

function parseArgs(argv) {
  const cfg = { ...DEFAULTS, root: null };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") cfg.help = true;
    else if (a === "--no-cache") cfg.noCache = true;
    else if (a === "--quiet") cfg.quiet = true;
    else if (a === "--port") cfg.port = Number(argv[++i]);
    else if (a.startsWith("--port=")) cfg.port = Number(a.slice(7));
    else if (a === "--host") cfg.host = argv[++i];
    else if (a.startsWith("--host=")) cfg.host = a.slice(7);
    else if (a === "--base") cfg.base = normalizeBase(argv[++i]);
    else if (a.startsWith("--base=")) cfg.base = normalizeBase(a.slice(7));
    else positional.push(a);
  }
  cfg.root = path.resolve(positional[0] || DEFAULTS.root);
  return cfg;
}

/** "" or "/prefix" (no trailing slash). */
function normalizeBase(value) {
  let base = String(value || "").trim();
  if (!base || base === "/") return "";
  if (!base.startsWith("/")) base = "/" + base;
  return base.replace(/\/+$/, "");
}

/**
 * Parse a single-range `Range` header.
 * @returns {{start:number,end:number}|null|"invalid"} null = ignore header
 */
function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m) return null;
  const [, a, b] = m;
  if (a === "" && b === "") return "invalid";
  if (size === 0) return "invalid";
  let start;
  let end;
  if (a === "") {
    const suffix = Number(b);
    if (!suffix) return "invalid";
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(a);
    end = b === "" ? size - 1 : Math.min(Number(b), size - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "invalid";
  if (start >= size || start > end) return "invalid";
  return { start, end };
}

function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function cacheHeader(filePath, cfg) {
  if (cfg.noCache) return "no-store";
  const rel = path.relative(cfg.root, filePath).split(path.sep).join("/");
  return rel.startsWith("assets/") ? "public, max-age=3600" : "no-cache";
}

function log(cfg, line) {
  if (!cfg.quiet) console.log(line);
}

function sendText(res, status, text) {
  const body = Buffer.from(text + "\n", "utf8");
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": body.length,
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function serveFile(req, res, filePath, size, cfg) {
  const ext = path.extname(filePath).toLowerCase();
  const headers = {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
    "Cache-Control": cacheHeader(filePath, cfg),
  };

  let status = 200;
  let start = 0;
  let end = size > 0 ? size - 1 : 0;

  const rangeHeader = req.headers.range;
  if (rangeHeader) {
    const range = parseRange(rangeHeader, size);
    if (range === "invalid") {
      headers["Content-Range"] = `bytes */${size}`;
      headers["Content-Length"] = "0";
      res.writeHead(416, headers);
      res.end();
      return 416;
    }
    if (range) {
      status = 206;
      start = range.start;
      end = range.end;
      headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
    }
  }

  const length = size === 0 ? 0 : end - start + 1;
  headers["Content-Length"] = String(length);
  res.writeHead(status, headers);

  if (req.method === "HEAD" || size === 0) {
    res.end();
    return status;
  }

  const stream = fs.createReadStream(filePath, { start, end });
  stream.on("error", () => res.destroy());
  res.on("close", () => stream.destroy());
  stream.pipe(res);
  return status;
}

function handler(req, res, cfg) {
  const started = process.hrtime.bigint();
  let status = 500;
  let pathname = "/";
  res.on("finish", () => {
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    log(cfg, `${req.method} ${pathname} ${status} ${ms.toFixed(1)}ms`);
  });

  if (req.method !== "GET" && req.method !== "HEAD") {
    status = 405;
    res.setHeader("Allow", "GET, HEAD");
    sendText(res, status, "method not allowed");
    return;
  }

  let rawPath;
  try {
    rawPath = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  } catch (e) {
    status = 400;
    sendText(res, status, "bad request");
    return;
  }
  pathname = rawPath;

  if (rawPath.includes("\0")) {
    status = 400;
    sendText(res, status, "bad request");
    return;
  }

  // Mount under a sub-path (GitHub Pages project sites serve at /<repo>/).
  let servePath = rawPath;
  if (cfg.base) {
    if (rawPath === "/") {
      res.writeHead(302, { Location: `${cfg.base}/`, "Content-Length": "0" });
      res.end();
      status = 302;
      return;
    }
    if (rawPath === cfg.base) {
      servePath = "/";
    } else if (rawPath.startsWith(`${cfg.base}/`)) {
      servePath = rawPath.slice(cfg.base.length);
    } else {
      status = 404;
      sendText(res, status, "not found");
      return;
    }
  }

  const segments = servePath.split("/").filter(Boolean);
  if (segments.some((s) => s.startsWith("."))) {
    status = 404;
    sendText(res, status, "not found");
    return;
  }

  let filePath = path.resolve(cfg.root, segments.join(path.sep));
  if (!isInside(cfg.root, filePath)) {
    status = 403;
    sendText(res, status, "forbidden");
    return;
  }

  // Never expose the key table or the original containers through the web root.
  const base = path.basename(filePath).toLowerCase();
  if (base === "keys.json" || base.endsWith(".pak") || base.endsWith(".asar")) {
    status = 404;
    sendText(res, status, "not found");
    return;
  }

  let stat;
  try {
    stat = fs.statSync(filePath);
    if (stat.isDirectory()) {
      filePath = path.join(filePath, "index.html");
      stat = fs.statSync(filePath);
    }
  } catch (e) {
    status = 404;
    sendText(res, status, "not found");
    return;
  }

  if (!stat.isFile()) {
    status = 404;
    sendText(res, status, "not found");
    return;
  }

  // Re-check after following the real path (symlinks / junctions).
  try {
    if (!isInside(fs.realpathSync(cfg.root), fs.realpathSync(filePath))) {
      status = 403;
      sendText(res, status, "forbidden");
      return;
    }
  } catch (e) {
    status = 404;
    sendText(res, status, "not found");
    return;
  }

  status = serveFile(req, res, filePath, stat.size, cfg);
}

function createServer(cfg) {
  const server = http.createServer((req, res) => {
    try {
      handler(req, res, cfg);
    } catch (err) {
      console.error(`error: ${err && err.stack ? err.stack : err}`);
      try {
        sendText(res, 500, "internal error");
      } catch (e) {
        res.destroy();
      }
    }
  });

  // Reserved for a future WebSocket relay (tools/relay.js). The game itself
  // silently falls back to single player when the relay is unreachable.
  server.on("upgrade", (req, socket) => {
    socket.destroy();
  });

  return server;
}

function main(argv) {
  const cfg = parseArgs(argv);
  if (cfg.help) {
    process.stdout.write(usage());
    return 0;
  }
  if (!cfg.root || !fs.existsSync(cfg.root) || !fs.statSync(cfg.root).isDirectory()) {
    console.error(`error: web root not found: ${cfg.root}`);
    console.error("Extract it first: node src/cli.js extract <game.pak> extracted/web --overwrite");
    return 1;
  }
  if (!Number.isInteger(cfg.port) || cfg.port < 0 || cfg.port > 65535) {
    console.error("error: --port must be 0..65535");
    return 1;
  }

  const server = createServer(cfg);

  server.on("error", (err) => {
    if (err && err.code === "EADDRINUSE") {
      console.error(`error: port ${cfg.port} is already in use`);
    } else {
      console.error(`error: ${err && err.message ? err.message : err}`);
    }
    process.exitCode = 1;
  });

  server.listen(cfg.port, cfg.host, () => {
    const addr = server.address();
    const shownHost = cfg.host === "0.0.0.0" ? "127.0.0.1" : cfg.host;
    console.log(`serving ${cfg.root}`);
    console.log(`listening on http://${shownHost}:${addr.port}${cfg.base}/`);
    if (cfg.host === "0.0.0.0") {
      console.log("warning: bound to all interfaces; anyone on your network can reach the game files");
    }
  });

  return null;
}

if (require.main === module) {
  const code = main(process.argv.slice(2));
  if (typeof code === "number") process.exitCode = code;
}

module.exports = { main, createServer, parseRange, isInside, MIME };
