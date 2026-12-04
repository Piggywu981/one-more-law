"use strict";

const fs = require("fs");
const path = require("path");
const { PakFile, HEADER_SIZE, IV_SIZE } = require("./omlpak");
const { buildPak, collectFiles } = require("./pakbuild");

const KNOWN_KEYS_PATH = path.join(__dirname, "..", "keys.json");

function loadKnownKeys() {
  try {
    const raw = JSON.parse(fs.readFileSync(KNOWN_KEYS_PATH, "utf8"));
    return (raw.keys || raw).map((k) => ({
      key: k.key,
      label: [k.game, k.version].filter(Boolean).join(" ") + (k.appid ? ` (appid ${k.appid})` : ""),
    }));
  } catch (e) {
    return [];
  }
}

function humanSize(n) {
  const units = ["B", "KB", "MB", "GB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function usage() {
  return `omlpak — unpacker for One More Lawn "OMLP" containers

Usage:
  omlpak info    <pak>                      容器信息（版本 / 索引大小 / 条目数 / 密钥）
  omlpak list    <pak> [--filter <regex>] [--json]
  omlpak extract <pak> <outDir> [--filter <regex>] [--flat] [--overwrite]
  omlpak cat     <pak> <entry>              把单个条目输出到 stdout
  omlpak pack    <dir> <out.pak>            用给定密钥重新打包（测试/自建用）

Options:
  --key <hex>     直接指定 32 字节密钥（64 位十六进制）
  --filter <re>   只处理路径匹配该正则的条目
  --flat          解包时不保留目录层级（重名自动加序号）
  --json          以 JSON 输出列表
  -h, --help      显示本帮助

密钥解析顺序：--key > 环境变量 OMLPAK_KEY > keys.json 里登记过的密钥（自动试解索引）。

Examples:
  omlpak info   "C:/Program Files (x86)/Steam/steamapps/common/One More Lawn/resources/game.pak"
  omlpak list   game.pak --filter "assets/radio/.*\\.mp3$"
  omlpak extract game.pak ./out --filter "assets/radio/"
  omlpak cat    game.pak assets/radio/canciones.json
`;
}

function parseArgs(argv) {
  const args = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") args.flags.help = true;
    else if (a === "--json") args.flags.json = true;
    else if (a === "--flat") args.flags.flat = true;
    else if (a === "--overwrite") args.flags.overwrite = true;
    else if (a === "--key") args.flags.key = argv[++i];
    else if (a === "--filter") args.flags.filter = argv[++i];
    else if (a.startsWith("--key=")) args.flags.key = a.slice(6);
    else if (a.startsWith("--filter=")) args.flags.filter = a.slice(9);
    else args._.push(a);
  }
  return args;
}

function openPak(pakPath, flags) {
  const key = flags.key || process.env.OMLPAK_KEY;
  if (key) return PakFile.open(pakPath, { key });
  const candidates = loadKnownKeys();
  if (!candidates.length) {
    throw new Error("no --key given and keys.json holds no keys");
  }
  return PakFile.open(pakPath, { candidates });
}

function compileFilter(flags) {
  if (!flags.filter) return null;
  const re = new RegExp(flags.filter);
  return (name) => re.test(name);
}

function cmdInfo(args, flags) {
  const pakPath = args[0];
  if (!pakPath) throw new Error("missing <pak>");
  const stat = fs.statSync(pakPath);
  const header = PakFile.readHeader(pakPath);
  const pak = openPak(pakPath, flags);
  try {
    const entries = pak.list();
    const payload = pak.payloadSize;
    const byExt = new Map();
    for (const e of entries) {
      const ext = path.extname(e.name).toLowerCase() || "(none)";
      byExt.set(ext, (byExt.get(ext) || 0) + 1);
    }
    console.log(`file         ${pakPath}`);
    console.log(`size         ${stat.size} bytes (${humanSize(stat.size)})`);
    console.log(`magic        ${header.magic}`);
    console.log(`version      ${header.version}`);
    console.log(`header       ${HEADER_SIZE} bytes, iv=${header.indexIv.toString("hex")}`);
    console.log(`index        ${header.indexSize} bytes (${humanSize(header.indexSize)})`);
    console.log(`payload      starts at ${pak.dataStart}, ${payload} bytes (${humanSize(payload)})`);
    console.log(`entries      ${entries.length}`);
    if (pak.keyLabel) console.log(`key          known key: ${pak.keyLabel}`);
    console.log(`key (hex)    ${pak.key.toString("hex")}`);
    const top = [...byExt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
    console.log(`by ext       ${top.map(([e, c]) => `${e}:${c}`).join("  ")}`);
  } finally {
    pak.close();
  }
}

function cmdList(args, flags) {
  const pakPath = args[0];
  if (!pakPath) throw new Error("missing <pak>");
  const pak = openPak(pakPath, flags);
  try {
    const match = compileFilter(flags);
    const rows = pak.list().filter((e) => !match || match(e.name));
    if (flags.json) {
      console.log(JSON.stringify(rows.map(({ name, offset, size }) => ({ name, offset, size })), null, 2));
      return;
    }
    for (const e of rows) {
      console.log(`${String(e.size).padStart(10)}  ${e.offset.toString(16).padStart(8, "0")}  ${e.name}`);
    }
    console.error(`-- ${rows.length} entries`);
  } finally {
    pak.close();
  }
}

function safeJoin(root, name, flat, used) {
  let rel = flat ? path.basename(name) : name;
  rel = rel.replace(/\\/g, "/").replace(/^\/+/, "");
  const parts = rel.split("/").filter((p) => p && p !== "." && p !== "..");
  rel = parts.join(path.sep);
  if (!rel) rel = "_unnamed";
  let dest = path.join(root, rel);
  if (used.has(dest.toLowerCase())) {
    const ext = path.extname(dest);
    const base = dest.slice(0, dest.length - ext.length);
    let i = 2;
    while (used.has(`${base}_${i}${ext}`.toLowerCase())) i++;
    dest = `${base}_${i}${ext}`;
    rel = path.relative(root, dest);
  }
  used.add(dest.toLowerCase());
  return { dest, rel };
}

function cmdExtract(args, flags) {
  const pakPath = args[0];
  const outDir = args[1];
  if (!pakPath || !outDir) throw new Error("usage: extract <pak> <outDir>");
  const pak = openPak(pakPath, flags);
  try {
    const match = compileFilter(flags);
    const entries = pak.list().filter((e) => !match || match(e.name));
    fs.mkdirSync(outDir, { recursive: true });
    const used = new Set();
    let written = 0;
    let bytes = 0;
    for (const e of entries) {
      const { dest, rel } = safeJoin(outDir, e.name, flags.flat, used);
      if (!flags.overwrite && fs.existsSync(dest)) {
        console.error(`skip (exists) ${rel}`);
        continue;
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const data = pak.read(e.name);
      fs.writeFileSync(dest, data);
      written++;
      bytes += data.length;
      console.log(`${String(data.length).padStart(9)}  ${rel}`);
    }
    console.error(`-- wrote ${written} files (${humanSize(bytes)}) to ${outDir}`);
  } finally {
    pak.close();
  }
}

function cmdCat(args, flags) {
  const [pakPath, entry] = args;
  if (!pakPath || !entry) throw new Error("usage: cat <pak> <entry>");
  const pak = openPak(pakPath, flags);
  try {
    process.stdout.write(pak.read(entry));
  } finally {
    pak.close();
  }
}

function cmdPack(args, flags) {
  const [dir, out] = args;
  if (!dir || !out) throw new Error("usage: pack <dir> <out.pak> --key <hex>");
  const keyHex = flags.key || process.env.OMLPAK_KEY;
  if (!keyHex) throw new Error("pack needs --key <hex>");
  const key = Buffer.from(keyHex, "hex");
  const files = collectFiles(dir);
  const buf = buildPak(files, key);
  fs.writeFileSync(out, buf);
  console.error(`-- packed ${files.length} files, ${buf.length} bytes -> ${out}`);
}

function main(argv) {
  const { _, flags } = parseArgs(argv);
  const cmd = _[0];
  const rest = _.slice(1);
  if (!cmd || flags.help) {
    process.stdout.write(usage());
    return 0;
  }
  try {
    switch (cmd) {
      case "info": return cmdInfo(rest, flags), 0;
      case "list": return cmdList(rest, flags), 0;
      case "extract": return cmdExtract(rest, flags), 0;
      case "cat": return cmdCat(rest, flags), 0;
      case "pack": return cmdPack(rest, flags), 0;
      default:
        console.error(`unknown command: ${cmd}\n`);
        process.stdout.write(usage());
        return 2;
    }
  } catch (err) {
    console.error(`error: ${err.message}`);
    return 1;
  }
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = { main };
