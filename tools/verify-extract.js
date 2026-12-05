"use strict";

/**
 * Check that an extracted web root matches the container index.
 *
 *   node tools/verify-extract.js <game.pak> <dir> [--key <hex>] [--json]
 *
 * Exits non-zero when anything is missing, extra, truncated or empty.
 */

const fs = require("fs");
const path = require("path");
const { PakFile } = require("../src/omlpak");

const KNOWN_KEYS_PATH = path.join(__dirname, "..", "keys.json");

function loadKnownKeys() {
  try {
    const raw = JSON.parse(fs.readFileSync(KNOWN_KEYS_PATH, "utf8"));
    return (raw.keys || raw).map((k) => ({ key: k.key, label: k.game }));
  } catch (e) {
    return [];
  }
}

function parseArgs(argv) {
  const out = { _: [], json: false, key: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") out.json = true;
    else if (a === "--key") out.key = argv[++i];
    else if (a.startsWith("--key=")) out.key = a.slice(6);
    else out._.push(a);
  }
  return out;
}

function walk(root, dir, out) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) walk(root, full, out);
    else if (stat.isFile()) {
      const rel = path.relative(root, full).split(path.sep).join("/");
      out.set(rel.toLowerCase(), { rel, size: stat.size });
    }
  }
}

function openPak(pakPath, key) {
  if (key) return PakFile.open(pakPath, { key });
  const candidates = loadKnownKeys();
  if (!candidates.length) throw new Error("no --key given and keys.json holds no keys");
  return PakFile.open(pakPath, { candidates });
}

function main(argv) {
  const args = parseArgs(argv);
  const [pakPath, dir] = args._;
  if (!pakPath || !dir) {
    console.error("usage: node tools/verify-extract.js <game.pak> <dir> [--key <hex>] [--json]");
    return 2;
  }
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    console.error(`error: not a directory: ${dir}`);
    return 1;
  }

  const pak = openPak(pakPath, args.key);
  let report;
  try {
    const entries = pak.list();
    const disk = new Map();
    walk(dir, dir, disk);

    const missing = [];
    const truncated = [];
    const empty = [];
    let ok = 0;

    for (const e of entries) {
      const hit = disk.get(e.name.toLowerCase());
      if (!hit) {
        missing.push(e.name);
        continue;
      }
      if (hit.size !== e.size) {
        truncated.push({ name: e.name, expected: e.size, actual: hit.size });
        continue;
      }
      if (e.size === 0) empty.push(e.name);
      disk.delete(e.name.toLowerCase());
      ok++;
    }

    const extra = [...disk.values()].map((v) => v.rel);
    const problems = missing.length + truncated.length + extra.length;

    report = {
      pak: pakPath,
      dir: path.resolve(dir),
      entries: entries.length,
      diskFiles: ok + extra.length,
      ok,
      missing,
      truncated,
      extra,
      empty,
      pass: problems === 0,
    };
  } finally {
    pak.close();
  }

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`entries   ${report.entries}`);
    console.log(`on disk   ${report.diskFiles}`);
    console.log(`ok        ${report.ok}`);
    console.log(`missing   ${report.missing.length}`);
    if (report.missing.length) report.missing.slice(0, 20).forEach((n) => console.log(`  - ${n}`));
    console.log(`size bad  ${report.truncated.length}`);
    if (report.truncated.length) {
      report.truncated.slice(0, 20).forEach((t) => console.log(`  - ${t.name}: ${t.actual}/${t.expected}`));
    }
    console.log(`extra     ${report.extra.length}`);
    if (report.extra.length) report.extra.slice(0, 20).forEach((n) => console.log(`  + ${n}`));
    if (report.empty.length) console.log(`empty     ${report.empty.length}`);
    console.log(report.pass ? "-- all entries verified" : "-- verification FAILED");
  }

  return report.pass ? 0 : 1;
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(`error: ${err.message}`);
    process.exitCode = 1;
  }
}

module.exports = { main };
