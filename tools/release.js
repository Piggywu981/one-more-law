"use strict";

/**
 * Build a portable web release of One More Lawn.
 *
 *   node tools/release.js [--pak <game.pak>] [--from extracted/web]
 *                         [--out dist] [--no-zip]
 *
 * Produces:
 *   dist/oml-web-<gameVersion>/
 *     site/            extracted game (index.html at its root)
 *     serve.js         zero-dependency static server
 *     start.cmd        Windows launcher
 *     start.sh         POSIX launcher
 *     manifest.json    build info + SHA-256 of every file
 *     README.txt
 *   dist/oml-web-<gameVersion>.zip
 *
 * Game assets are copyrighted: the archive is for personal use only.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const zlib = require("zlib");
const { main: verifyMain } = require("./verify-extract");

const ROOT = path.join(__dirname, "..");
const KEYS_PATH = path.join(ROOT, "keys.json");
const PKG_PATH = path.join(ROOT, "package.json");

// Already-compressed payloads: storing them makes the zip much faster to build.
const STORE_EXT = new Set([
  ".mp3", ".mp4", ".m4a", ".wav", ".ogg", ".png", ".jpg", ".jpeg",
  ".webp", ".glb", ".zip", ".gz",
]);

function usage() {
  return `build a portable web release of One More Lawn

Usage:
  node tools/release.js [options]

Options:
  --pak <file>   原版 game.pak，用于对账并在清单中记录 SHA-256（可选）
  --from <dir>   已解包的站点目录（默认 extracted/web）
  --out <dir>    产物目录（默认 dist）
  --no-zip       只生成目录，不生成 .zip
  -h, --help     显示帮助

Example:
  node tools/release.js --pak "D:\\SteamLibrary\\steamapps\\common\\One More Lawn\\resources\\game.pak"
`;
}

function parseArgs(argv) {
  const args = {
    pak: null,
    from: path.join(ROOT, "extracted", "web"),
    out: path.join(ROOT, "dist"),
    zip: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") args.help = true;
    else if (a === "--no-zip") args.zip = false;
    else if (a === "--pak") args.pak = argv[++i];
    else if (a.startsWith("--pak=")) args.pak = a.slice(6);
    else if (a === "--from") args.from = path.resolve(argv[++i]);
    else if (a.startsWith("--from=")) args.from = path.resolve(a.slice(7));
    else if (a === "--out") args.out = path.resolve(argv[++i]);
    else if (a.startsWith("--out=")) args.out = path.resolve(a.slice(7));
  }
  args.from = path.resolve(args.from);
  args.out = path.resolve(args.out);
  return args;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    return fallback;
  }
}

function gameVersionFor(pakPath) {
  const raw = readJson(KEYS_PATH, {});
  const keys = raw.keys || raw;
  const size = pakPath && fs.existsSync(pakPath) ? fs.statSync(pakPath).size : null;
  const hit = (Array.isArray(keys) ? keys : []).find(
    (k) => k.verifiedAgainst && k.verifiedAgainst.size === size
  );
  return hit && hit.version ? hit.version : "unknown";
}

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function sha256FileStreaming(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(file);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function walkFiles(root, dir, out) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) walkFiles(root, full, out);
    else if (stat.isFile()) {
      out.push({
        rel: path.relative(root, full).split(path.sep).join("/"),
        full,
        size: stat.size,
      });
    }
  }
  return out;
}

/* ---------------------------------------------------------------- zip ---- */

let CRC_TABLE = null;

function crc32(buf) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosStamp(date) {
  const time =
    (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day =
    ((Math.max(date.getFullYear(), 1980) - 1980) << 9) |
    ((date.getMonth() + 1) << 5) |
    date.getDate();
  return { time, day };
}

/**
 * Minimal ZIP writer (deflate/store, UTF-8 names, no ZIP64).
 * Returns { bytes, entries }.
 */
function writeZip(rootDir, zipPath, topName, when) {
  const files = walkFiles(rootDir, rootDir, []);
  const fd = fs.openSync(zipPath, "w");
  const { time, day } = dosStamp(when);
  const central = [];
  let offset = 0;

  try {
    for (const f of files) {
      const name = `${topName}/${f.rel}`;
      const nameBuf = Buffer.from(name, "utf8");
      const data = fs.readFileSync(f.full);
      const ext = path.extname(f.rel).toLowerCase();
      const method = STORE_EXT.has(ext) || data.length === 0 ? 0 : 8;
      const payload = method === 0 ? data : zlib.deflateRawSync(data, { level: 6 });
      const crc = crc32(data);

      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0x0800, 6);
      local.writeUInt16LE(method, 8);
      local.writeUInt16LE(time, 10);
      local.writeUInt16LE(day, 12);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(payload.length, 18);
      local.writeUInt32LE(data.length, 22);
      local.writeUInt16LE(nameBuf.length, 26);
      local.writeUInt16LE(0, 28);

      fs.writeSync(fd, local);
      fs.writeSync(fd, nameBuf);
      if (payload.length) fs.writeSync(fd, payload);

      central.push({
        nameBuf,
        method,
        crc,
        compSize: payload.length,
        size: data.length,
        offset,
      });
      offset += 30 + nameBuf.length + payload.length;
    }

    const cdStart = offset;
    for (const c of central) {
      const h = Buffer.alloc(46);
      h.writeUInt32LE(0x02014b50, 0);
      h.writeUInt16LE(20, 4);
      h.writeUInt16LE(20, 6);
      h.writeUInt16LE(0x0800, 8);
      h.writeUInt16LE(c.method, 10);
      h.writeUInt16LE(time, 12);
      h.writeUInt16LE(day, 14);
      h.writeUInt32LE(c.crc, 16);
      h.writeUInt32LE(c.compSize, 20);
      h.writeUInt32LE(c.size, 24);
      h.writeUInt16LE(c.nameBuf.length, 28);
      h.writeUInt16LE(0, 30);
      h.writeUInt16LE(0, 32);
      h.writeUInt16LE(0, 34);
      h.writeUInt16LE(0, 36);
      h.writeUInt32LE(0, 38);
      h.writeUInt32LE(c.offset, 42);
      fs.writeSync(fd, h);
      fs.writeSync(fd, c.nameBuf);
      offset += 46 + c.nameBuf.length;
    }

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(central.length, 8);
    eocd.writeUInt16LE(central.length, 10);
    eocd.writeUInt32LE(offset - cdStart, 12);
    eocd.writeUInt32LE(cdStart, 16);
    eocd.writeUInt16LE(0, 20);
    fs.writeSync(fd, eocd);
    offset += 22;
  } finally {
    fs.closeSync(fd);
  }

  return { bytes: offset, entries: central.length };
}

/* ------------------------------------------------------------ release ---- */

const START_CMD = [
  "@echo off",
  "setlocal",
  'cd /d "%~dp0"',
  "where node >nul 2>nul",
  "if errorlevel 1 (",
  "  echo Node.js 16 or newer is required: https://nodejs.org/",
  "  pause",
  "  exit /b 1",
  ")",
  "echo Serving One More Lawn at http://127.0.0.1:8080/",
  "echo Press Ctrl+C to stop.",
  "node serve.js site --port 8080",
  "pause",
  "",
].join("\r\n");

const START_SH = [
  "#!/bin/sh",
  'cd "$(dirname "$0")" || exit 1',
  'if ! command -v node >/dev/null 2>&1; then',
  '  echo "Node.js 16 or newer is required: https://nodejs.org/" >&2',
  "  exit 1",
  "fi",
  'echo "Serving One More Lawn at http://127.0.0.1:8080/"',
  'exec node serve.js site --port "${PORT:-8080}"',
  "",
].join("\n");

function readmeText(version, counts) {
  return [
    "One More Lawn — Web build",
    "========================",
    "",
    `Game:    One More Lawn (Steam appid 5378110), version ${version}`,
    `Files:   ${counts.files}`,
    `Size:    ${(counts.bytes / 1024 / 1024).toFixed(1)} MB (unpacked)`,
    "",
    "Requirements",
    "------------",
    "Node.js 16 or newer. Nothing else: the server has no dependencies.",
    "The game itself needs a browser with WebGL2 (Chrome, Edge, Firefox).",
    "",
    "Run",
    "---",
    "Windows:        double-click start.cmd",
    "macOS / Linux:  sh start.sh",
    "Manual:         node serve.js site --port 8080",
    "Then open:      http://127.0.0.1:8080/",
    "",
    "Serve the 'site' folder at the server root. Some assets use paths relative",
    "to the document, so hosting it under a sub-path will break asset loading.",
    "",
    "What works",
    "----------",
    "Single player, audio, local save (IndexedDB), and the map editor (editor.html).",
    "",
    "What does not",
    "-------------",
    "Steam achievements, cloud saves, Workshop mods, custom skins, wheel force",
    "feedback and Steam multiplayer. The game detects their absence and degrades",
    "silently instead of crashing. Multiplayer would need an external WebSocket relay.",
    "",
    "Legal",
    "-----",
    "This archive contains assets extracted from a game you own. Keep it for your",
    "own use; do not redistribute or publish it.",
    "",
  ].join("\n");
}

async function main(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(usage());
    return 0;
  }
  if (!fs.existsSync(args.from) || !fs.statSync(args.from).isDirectory()) {
    console.error(`error: site directory not found: ${args.from}`);
    console.error("Extract it first: node src/cli.js extract <game.pak> extracted/web --overwrite");
    return 1;
  }
  if (!fs.existsSync(path.join(args.from, "index.html"))) {
    console.error(`error: ${args.from} has no index.html; is it the extracted pak root?`);
    return 1;
  }

  const pkg = readJson(PKG_PATH, {});
  const version = args.pak ? gameVersionFor(args.pak) : gameVersionFor(null);
  const name = `oml-web-${version}`;
  const stage = path.join(args.out, name);
  const site = path.join(stage, "site");

  if (args.pak) {
    console.log(`verifying ${args.from} against ${args.pak}`);
    const code = verifyMain([args.pak, args.from]);
    if (code !== 0) {
      console.error("error: extracted site does not match the container index");
      return code;
    }
  }

  console.log(`staging ${stage}`);
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  fs.cpSync(args.from, site, { recursive: true });
  fs.copyFileSync(path.join(__dirname, "serve.js"), path.join(stage, "serve.js"));
  fs.writeFileSync(path.join(stage, "start.cmd"), START_CMD, "utf8");
  fs.writeFileSync(path.join(stage, "start.sh"), START_SH, "utf8");
  try {
    fs.chmodSync(path.join(stage, "start.sh"), 0o755);
  } catch (e) {
    /* not supported on every filesystem */
  }

  console.log("hashing site files");
  const files = walkFiles(site, site, []);
  const entries = [];
  let bytes = 0;
  for (const f of files) {
    const data = fs.readFileSync(f.full);
    bytes += data.length;
    entries.push({ path: f.rel, bytes: data.length, sha256: sha256(data) });
  }
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const builtAt = new Date();
  const manifest = {
    name: "one-more-lawn-web",
    game: "One More Lawn",
    appid: 5378110,
    gameVersion: version,
    toolVersion: pkg.version || null,
    builtAt: builtAt.toISOString(),
    entry: "site/index.html",
    runtime: "Node.js >= 16",
    counts: { files: entries.length, bytes },
    pak: null,
    files: entries,
  };

  if (args.pak) {
    const stat = fs.statSync(args.pak);
    manifest.pak = {
      file: path.basename(args.pak),
      bytes: stat.size,
      sha256: await sha256FileStreaming(args.pak),
    };
  }

  fs.writeFileSync(path.join(stage, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  fs.writeFileSync(path.join(stage, "README.txt"), readmeText(version, manifest.counts), "utf8");

  console.log(`site files ${entries.length}, ${(bytes / 1024 / 1024).toFixed(1)} MB`);

  let zipPath = null;
  if (args.zip) {
    zipPath = path.join(args.out, `${name}.zip`);
    fs.rmSync(zipPath, { force: true });
    console.log(`packing ${zipPath}`);
    const z = writeZip(stage, zipPath, name, builtAt);
    console.log(`zip ${z.entries} entries, ${(z.bytes / 1024 / 1024).toFixed(1)} MB`);
  }

  console.log(`done: ${stage}`);
  if (zipPath) console.log(`      ${zipPath}`);
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(`error: ${err && err.stack ? err.stack : err}`);
      process.exitCode = 1;
    }
  );
}

module.exports = { main };
