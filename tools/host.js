"use strict";

/**
 * One-process host for co-op: serves the game and runs the relay.
 *
 *   node tools/host.js [--port 8080] [--relay-port 8778] [--root extracted/web]
 *
 * The host is authoritative (the game already works that way): guests join the
 * host's room code, and when this process or the host's tab goes away, the
 * relay closes the room and every guest is dropped.
 */

const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { createServer } = require("./serve");
const { createRelay } = require("./relay");

function parseArgs(argv) {
  const args = {
    root: path.resolve(__dirname, "..", "extracted", "web"),
    port: 8080,
    relayPort: 8778,
    host: "0.0.0.0",
    open: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") args.help = true;
    else if (a === "--no-open") args.open = false;
    else if (a === "--root") args.root = path.resolve(argv[++i]);
    else if (a.startsWith("--root=")) args.root = path.resolve(a.slice(7));
    else if (a === "--port") args.port = Number(argv[++i]);
    else if (a.startsWith("--port=")) args.port = Number(a.slice(7));
    else if (a === "--relay-port") args.relayPort = Number(argv[++i]);
    else if (a.startsWith("--relay-port=")) args.relayPort = Number(a.slice(12));
    else if (a === "--host") args.host = argv[++i];
    else if (a.startsWith("--host=")) args.host = a.slice(7);
  }
  return args;
}

function usage() {
  return `oml host — serve the game and relay in one process (host is the server)

Usage:
  node tools/host.js [--port 8080] [--relay-port 8778] [--root extracted/web]
                     [--no-open]

Options:
  --port <n>        游戏网页端口（默认 8080）
  --relay-port <n>  联机中继端口（默认 8778，游戏默认值）
  --root <dir>      站点目录（默认 extracted/web）
  --no-open         不自动打开浏览器
  -h, --help        显示帮助

关闭本进程（或房主关掉游戏页面）会让房间里所有人一起下线。
`;
}

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) {
      if (item.family === "IPv4" && !item.internal) out.push(item.address);
    }
  }
  return out;
}

function openBrowser(url) {
  const platform = process.platform;
  const cmd = platform === "win32" ? "cmd" : platform === "darwin" ? "open" : "xdg-open";
  const argv = platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(cmd, argv, { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
  } catch (e) {
    /* opening the browser is best effort */
  }
}

function main(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(usage());
    return 0;
  }
  if (!Number.isInteger(args.port) || !Number.isInteger(args.relayPort)) {
    console.error("error: ports must be integers");
    return 1;
  }

  const web = createServer({ root: args.root, port: args.port, host: args.host, base: "", noCache: false, quiet: true });
  const relay = createRelay({ host: args.host, port: args.relayPort, quiet: true });

  let failed = false;
  web.on("error", (err) => {
    failed = true;
    console.error(`error: web port ${args.port}: ${err.code === "EADDRINUSE" ? "already in use" : err.message}`);
    shutdown(1);
  });
  relay.on("error", (err) => {
    failed = true;
    console.error(`error: relay port ${args.relayPort}: ${err.code === "EADDRINUSE" ? "already in use" : err.message}`);
    shutdown(1);
  });

  web.listen(args.port, args.host, () => {
    relay.listen(args.relayPort, args.host, () => {
      if (failed) return;
      const local = `http://127.0.0.1:${args.port}/?relay=127.0.0.1:${args.relayPort}`;
      console.log(`site   ${path.resolve(args.root)}`);
      console.log(`local  ${local}`);
      for (const ip of lanAddresses()) {
        console.log(`lan    http://${ip}:${args.port}/?relay=${ip}:${args.relayPort}`);
      }
      console.log("");
      console.log("host: open the game, click 和朋友一起玩 → 开一局, send the 6-digit code.");
      console.log("closing this window, or the host tab, drops everyone.");
      if (args.open) openBrowser(local);
    });
  });

  function shutdown(code) {
    try {
      web.close();
    } catch (e) {
      /* ignore */
    }
    try {
      relay.close();
    } catch (e) {
      /* ignore */
    }
    process.exitCode = code || 0;
  }

  process.on("SIGINT", () => {
    console.log("\nshutting down, everyone in the room is disconnected");
    shutdown(0);
    setTimeout(() => process.exit(0), 100);
  });

  return null;
}

if (require.main === module) {
  const code = main(process.argv.slice(2));
  if (typeof code === "number") process.exitCode = code;
}

module.exports = { main };
