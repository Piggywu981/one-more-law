#!/usr/bin/env node
"use strict";

/**
 * find-key — recover the AES key an Electron game uses to decrypt its asset
 * containers, without editing any file shipped with the game.
 *
 * Why a runtime hook
 * ------------------
 * The container key is derived while the game starts (build hash, its own
 * sources, a Steam ticket, …), so there is nothing static to grep for. We run
 * the game's own main process under a matching Electron build with
 * `--inspect-brk`, patch `crypto.createDecipheriv` through the Node inspector,
 * and let the game report every (key, iv, payload) triple it uses. Then we try
 * those keys against the container index and keep the one that turns it into
 * JSON.
 *
 * `process.getBuiltinModule()` (Node 22+, Electron 31+) lets us grab `crypto`
 * from the global context, so no breakpoint juggling is needed on modern
 * builds. For older ones we fall back to pausing on script start and using the
 * module-scoped `require`.
 *
 * Nothing inside the game directory is written or replaced: we only load the
 * existing app.asar with a stock Electron binary.
 *
 * Usage
 * -----
 *   node tools/find-key.js \
 *     --asar "C:/.../resources/app.asar" \
 *     --electron "C:/.../electron/dist/electron.exe" \
 *     --pak "C:/.../resources/game.pak" \
 *     --steam-appid 5378110 --timeout 30
 */

const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const crypto = require("crypto");

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith("--")) {
    const eq = a.indexOf("=");
    if (eq > 0) args[a.slice(2, eq)] = a.slice(eq + 1);
    else {
      const next = process.argv[i + 1];
      if (next && !next.startsWith("--")) { args[a.slice(2)] = next; i++; }
      else args[a.slice(2)] = true;
    }
  }
}

if (args.help || !args.asar || !args.electron) {
  console.log(`find-key — hook crypto.createDecipheriv inside an Electron game and report container keys

  --asar <path>          path to the game's app.asar (read only)
  --electron <path>      path to an electron executable of a matching version
  --pak <path>           optional: container to verify the recovered keys against
  --steam-appid <id>     optional: set SteamAppId/SteamGameId/SteamClientLaunch
  --port <n>             inspector port (default 9229)
  --timeout <s>          how long to let the game run (default 30)
  --out <file>           optional: write every captured key to this JSON file
  --help

Example:
  node tools/find-key.js --asar "C:/GAME/resources/app.asar" \\
    --electron "C:/electron/dist/electron.exe" --pak "C:/GAME/resources/game.pak" --steam-appid 5378110
`);
  process.exit(args.help ? 0 : 2);
}

const PORT = Number(args.port) || 9229;
const RUN_MS = (Number(args.timeout) || 30) * 1000;
const ASAR = path.resolve(args.asar);
const ELECTRON = path.resolve(args.electron);
const PAK = args.pak ? path.resolve(args.pak) : null;

if (!fs.existsSync(ASAR)) die(`app.asar not found: ${ASAR}`);
if (!fs.existsSync(ELECTRON)) die(`electron not found: ${ELECTRON}`);

const LOG_FILE = path.join(os.tmpdir(), `omlpak-find-key-${process.pid}.jsonl`);
try { fs.unlinkSync(LOG_FILE); } catch (e) {}

function die(msg) {
  console.error(`\nerror: ${msg}`);
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The hook, evaluated inside the game's main process. It only uses globals:
 * `process` is always there, and `process.getBuiltinModule` avoids needing a
 * module-scoped `require`. `require` is used as a fallback when the frame we
 * are paused in happens to expose it.
 */
function hookSource(mode) {
  const logPath = LOG_FILE.replace(/\\/g, "\\\\");
  const acquire = mode === "builtin"
    ? "const crypto = process.getBuiltinModule('node:crypto'); const fs = process.getBuiltinModule('node:fs');"
    : "const crypto = require('crypto'); const fs = require('fs');";
  return `(() => {
  if (globalThis.__omlpakHooked) return 'already';
  ${acquire}
  const LOG = '${logPath}';
  const write = (o) => { try { fs.appendFileSync(LOG, JSON.stringify(o) + '\\n'); } catch (e) {} };
  write({ t: 'install', pid: process.pid, electron: process.versions.electron, v8: process.versions.v8 });
  const orig = crypto.createDecipheriv;
  crypto.createDecipheriv = function (alg, k, iv, o) {
    const d = orig.call(this, alg, k, iv, o);
    try {
      let rec = null;
      const keyHex = Buffer.from(k).toString('hex');
      const ivHex = iv ? Buffer.from(iv).toString('hex') : '';
      const up = d.update;
      d.update = function (data, e1, e2) {
        const out = up.call(this, data, e1, e2);
        try {
          if (!rec) {
            rec = { t: 'call', alg: alg, key: keyHex, iv: ivHex,
                    inLen: data ? data.length : 0, outLen: out ? out.length : 0,
                    head: out ? out.slice(0, 16).toString('hex') : '' };
            write(rec);
          }
        } catch (e) {}
        return out;
      };
    } catch (e) {}
    return d;
  };
  globalThis.__omlpakHooked = true;
  return 'hooked';
})()`;
}

function httpGet(p) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port: PORT, path: p }, (res) => {
      let d = "";
      res.on("data", (c) => (d += c));
      res.on("end", () => resolve(d));
    });
    req.on("error", reject);
    req.setTimeout(2000, () => req.destroy(new Error("timeout")));
  });
}

function indexDecrypts(pakPath, keyHex) {
  try {
    const fd = fs.openSync(pakPath, "r");
    const head = Buffer.alloc(28);
    fs.readSync(fd, head, 0, 28, 0);
    if (head.slice(0, 4).toString("latin1") !== "OMLP") { fs.closeSync(fd); return false; }
    const indexSize = head.readUInt32LE(8);
    const iv = head.slice(12, 28);
    const buf = Buffer.alloc(indexSize);
    fs.readSync(fd, buf, 0, indexSize, 28);
    fs.closeSync(fd);
    const d = crypto.createDecipheriv("aes-256-ctr", Buffer.from(keyHex, "hex"), iv);
    const plain = Buffer.concat([d.update(buf), d.final()]);
    if (plain[0] !== 0x7b) return false;
    const obj = JSON.parse(plain.toString("utf8"));
    return obj && typeof obj === "object" && !Array.isArray(obj);
  } catch (e) {
    return false;
  }
}

function readLog() {
  try {
    return fs.readFileSync(LOG_FILE, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch (e) {
    return [];
  }
}

async function main() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (args["steam-appid"]) {
    env.SteamAppId = String(args["steam-appid"]);
    env.SteamGameId = String(args["steam-appid"]);
    env.SteamClientLaunch = "1";
  }

  console.log(`> ${path.basename(ELECTRON)} --inspect-brk=${PORT} ${ASAR}`);
  const child = spawn(ELECTRON, [`--inspect-brk=${PORT}`, ASAR], { stdio: "ignore", env });
  let childAlive = true;
  child.on("exit", () => { childAlive = false; });

  let target = null;
  for (let i = 0; i < 120; i++) {
    await sleep(500);
    try {
      const list = JSON.parse(await httpGet("/json/list"));
      if (list.length) { target = list.find((t) => t.webSocketDebuggerUrl) || list[0]; break; }
    } catch (e) {}
    if (!childAlive) die("the game exited before the inspector came up (mismatched Electron version?)");
  }
  if (!target) { try { child.kill(); } catch (e) {} die("no inspector target"); }
  console.log("> attached to the game's main process");

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let msgId = 0;
  const pending = new Map();
  const send = (method, params) =>
    new Promise((resolve) => {
      const id = ++msgId;
      pending.set(id, resolve);
      try { ws.send(JSON.stringify({ id, method, params })); } catch (e) { resolve({}); }
    });

  let hooked = false;

  ws.onmessage = async (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method !== "Debugger.paused") return;
    // Never leave the main thread parked once the hook is in place.
    if (hooked) { send("Debugger.resume", {}); return; }
    const frame = m.params.callFrames[0];
    for (const mode of ["require"]) {
      const probe = await send("Debugger.evaluateOnCallFrame", {
        callFrameId: frame.callFrameId,
        expression: mode === "builtin"
          ? "typeof process.getBuiltinModule === 'function'"
          : "typeof require === 'function'",
        returnByValue: true,
      });
      if (!(probe.result && probe.result.result && probe.result.result.value === true)) continue;
      const r = await send("Debugger.evaluateOnCallFrame", {
        callFrameId: frame.callFrameId,
        expression: hookSource(mode),
        returnByValue: true,
      });
      const v = r.result && r.result.result && r.result.result.value;
      if (v === "hooked" || v === "already") {
        hooked = true;
        console.log(`> crypto.createDecipheriv patched (${mode}) — letting the game run`);
        await send("Debugger.setSkipAllPauses", { skip: true });
        break;
      }
    }
    await send("Debugger.resume", {});
  };

  ws.onopen = async () => {
    await send("Runtime.enable");
    await send("Debugger.enable");
    await send("Runtime.runIfWaitingForDebugger");

    // `process.getBuiltinModule()` hands out a *different* crypto instance in
    // Electron, so the hook must be installed from a frame that owns `require`.
    // We therefore pause on script start and wait for the game's own module.
    console.log("> waiting for a frame that owns `require`…");
    await send("Debugger.setInstrumentationBreakpoint", { instrumentation: "beforeScriptExecution" });
    await send("Debugger.resume", {});
  };

  await sleep(RUN_MS);
  try { child.kill(); } catch (e) {}
  await sleep(400);

  const entries = readLog();
  const calls = entries.filter((e) => e.t === "call");
  if (!calls.length) {
    die("no createDecipheriv calls captured. Check the Electron version and that the game actually started.");
  }

  const seen = new Set();
  const distinct = [];
  for (const c of calls) if (!seen.has(c.key)) { seen.add(c.key); distinct.push(c); }

  console.log(`\n> ${calls.length} decipher calls, ${distinct.length} distinct keys\n`);
  let winner = null;
  for (const k of distinct) {
    const ok = PAK ? indexDecrypts(PAK, k.key) : false;
    if (ok && !winner) winner = k;
    const flag = ok ? "   <== decrypts the container index" : "";
    console.log(`  ${k.key}  iv=${k.iv}  ${k.alg}  in=${k.inLen} out=${k.outLen}${flag}`);
  }

  if (args.out) {
    fs.writeFileSync(path.resolve(args.out), JSON.stringify({ captured: calls, distinct }, null, 2));
    console.log(`\n> wrote ${args.out}`);
  }

  if (winner) {
    console.log(`\nkey: ${winner.key}`);
    if (PAK) console.log(`\nnode src/cli.js extract "${PAK}" out --key ${winner.key}`);
  } else if (PAK) {
    die("none of the captured keys decrypts the given container");
  }
}

process.on("SIGINT", () => process.exit(130));
main().catch((e) => die(e.stack || e.message));
