"use strict";

/**
 * Export the extracted game as a standalone GitHub Pages repository.
 *
 *   node tools/export-pages.js --out ../oml-web --repo oml-web [--from extracted/web]
 *                             [--pak <game.pak>] [--force]
 *
 * The only change to the game is one injected <base href="/<repo>/"> line in
 * index.html / editor.html, so document-relative `assets/...` lookups resolve
 * correctly under a project page sub-path.
 */

const fs = require("fs");
const path = require("path");
const { main: verifyMain } = require("./verify-extract");

const ROOT = path.join(__dirname, "..");

function usage() {
  return `export a standalone GitHub Pages repository

Usage:
  node tools/export-pages.js --out <dir> --repo <name> [options]

Options:
  --out <dir>    目标仓库目录（必须不存在或为空，除非 --force）
  --repo <name>  GitHub 仓库名，同时作为子路径（/name/）
  --from <dir>   已解包的站点目录（默认 extracted/web）
  --pak <file>   原版 game.pak，用于导出前对账（可选）
  --relay <h>    联机中继地址（host 或 host:port），写入默认值并把 https 页面切到 wss://
  --wss          只把 ws:// 改成按页面协议自动选择，不写默认中继（用 ?relay= 指定）
  --force        允许写入非空目录
  -h, --help     显示帮助

Example:
  node tools/export-pages.js --out ../oml-web --repo oml-web
`;
}

function parseArgs(argv) {
  const args = {
    out: null,
    repo: null,
    from: path.join(ROOT, "extracted", "web"),
    pak: null,
    relay: null,
    wss: false,
    force: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") args.help = true;
    else if (a === "--force") args.force = true;
    else if (a === "--out") args.out = path.resolve(argv[++i]);
    else if (a.startsWith("--out=")) args.out = path.resolve(a.slice(6));
    else if (a === "--repo") args.repo = argv[++i];
    else if (a.startsWith("--repo=")) args.repo = a.slice(7);
    else if (a === "--from") args.from = path.resolve(argv[++i]);
    else if (a.startsWith("--from=")) args.from = path.resolve(a.slice(7));
    else if (a === "--pak") args.pak = argv[++i];
    else if (a.startsWith("--pak=")) args.pak = a.slice(6);
    else if (a === "--relay") args.relay = argv[++i];
    else if (a.startsWith("--relay=")) args.relay = a.slice(8);
    else if (a === "--wss") args.wss = true;
  }
  return args;
}

function patchRelay(siteDir, relayHost) {
  const file = path.join(siteDir, "src", "net", "transport-ws.js");
  const src = fs.readFileSync(file, "utf8");
  const needle = '"ws://"+(p.get("relay")||"127.0.0.1:8778")';
  if (!src.includes(needle)) {
    throw new Error("transport-ws.js changed; cannot patch the relay scheme");
  }
  const replacement = `(location.protocol==="https:"?"wss://":"ws://")+(p.get("relay")||"${relayHost}")`;
  fs.writeFileSync(file, src.replace(needle, replacement), "utf8");
}

function injectBase(html, base) {
  if (/<base\s/i.test(html)) throw new Error("page already contains a <base> tag");
  return html.replace(/<head>/i, `<head>\n  <base href="${base}">`);
}

// The co-op sheet is the only UI drawn with fixed px; everything else follows
// #ui's clamp() scale. Mirror the game's own popup rule (.lvl-pop) so the sheet
// shrinks with small windows instead of swallowing the screen.
const NET_SCALE = `<style id="oml-net-scale">.net-sheet{zoom:var(--oml-net-zoom,1)}</style>
<script id="oml-net-scale-js">(()=>{const set=()=>{const p=Math.max(11,Math.min(16,innerWidth*.009375,innerHeight*.016667));const k=Math.max(.65,Math.min(1.25,p/16));document.documentElement.style.setProperty("--oml-net-zoom",k.toFixed(3))};addEventListener("resize",set);set()})();</script>`;

function injectNetScale(html) {
  if (html.includes("oml-net-scale")) return html;
  return html.replace("</head>", `${NET_SCALE}\n</head>`);
}

function readme(repo, version, relayHost, wss) {
  const url = `https://piggywu981.github.io/${repo}/`;
  const multiplayer = relayHost || wss;
  const relay = relayHost
    ? `## 联机

默认中继：\`${relayHost}\`（页面为 https 时自动使用 \`wss://\`）。
也可以在地址后加 \`?relay=其他中继:端口\` 覆盖。中继需要是已部署的 WebSocket 服务，
可用本仓库同源的 \`tools/relay.js\` 以 \`wss\` 暴露到公网。

`
    : wss
      ? `## 联机

页面会按自身协议自动选择 \`ws://\` / \`wss://\`，用 \`?relay=中继地址\` 指定中继。
本构建没有内置默认中继地址；中继可用 \`tools/relay.js\` 自行部署。

`
      : "";
  return `# One More Lawn — Web

浏览器版 One More Lawn（Steam appid 5378110，游戏版本 ${version}）。

- 在线游玩：${url}
- 本地预览：\`node serve.js . --base /${repo} --port 8080\`
  然后打开 http://127.0.0.1:8080/${repo}/

## 说明

站点是游戏的静态解包产物，没有修改任何游戏逻辑。唯一的改动是在 \`index.html\` /
\`editor.html\` 注入了一行 \`<base href="/${repo}/">\`，让使用文档相对路径的
\`assets/…\` 在项目页子路径下也能正确解析。\`index.html\` 另注入了一段联机面板缩放适配：
游戏里只有这个面板用固定 px，其余 UI 都跟随 \`#ui\` 字号缩放，小窗口下会显得过大；
注入的规则让它使用与游戏卡片相同的缩放公式。${
    multiplayer
      ? "\n另外把 `src/net/transport-ws.js` 里的 \`ws://\` 改成按页面协议选择 \`ws://\` / \`wss://\`，\n使 https 页面能连公网中继。"
      : ""
  }

支持：单机、音效与电台音乐、本地存档（IndexedDB）、地图编辑器（\`editor.html\`）。

不支持：Steam 成就同步、云存档、创意工坊 / mod、自定义皮肤、方向盘力反馈。
联机走 WebSocket 中继${relayHost ? "" : "（当前构建未内置中继地址）"}。

${relay}## 部署

仓库根目录就是站点根，已放置 \`.nojekyll\` 跳过 Jekyll。在仓库
Settings → Pages 选择 “Deploy from a branch”、分支 \`main\`、目录 \`/\` 即可。

## 版权

游戏内容版权归原作者所有。本仓库由所有者确认已获发行授权后部署；
如权利人要求，请通过 Issue 联系下线。
`;
}

async function main(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(usage());
    return 0;
  }
  if (!args.out || !args.repo) {
    console.error("error: --out and --repo are required");
    process.stderr.write(usage());
    return 2;
  }
  if (!/^[A-Za-z0-9._-]+$/.test(args.repo)) {
    console.error("error: --repo must contain only letters, digits, dot, dash or underscore");
    return 2;
  }
  if (args.relay && !/^[A-Za-z0-9.\-:[\]]+$/.test(args.relay)) {
    console.error("error: --relay must look like relay.example.com or host:port");
    return 2;
  }
  if (!fs.existsSync(path.join(args.from, "index.html"))) {
    console.error(`error: ${args.from} has no index.html; extract the pak first`);
    return 1;
  }

  if (fs.existsSync(args.out)) {
    const entries = fs.readdirSync(args.out);
    if (entries.length && !args.force) {
      console.error(`error: ${args.out} is not empty (use --force to overwrite)`);
      return 1;
    }
  }

  if (args.pak) {
    console.log(`verifying ${args.from} against ${args.pak}`);
    const code = verifyMain([args.pak, args.from]);
    if (code !== 0) {
      console.error("error: extracted site does not match the container index");
      return code;
    }
  }

  const base = `/${args.repo}/`;
  console.log(`copying ${args.from} -> ${args.out}`);
  fs.mkdirSync(args.out, { recursive: true });
  fs.cpSync(args.from, args.out, { recursive: true });

  for (const page of ["index.html", "editor.html"]) {
    const file = path.join(args.out, page);
    if (!fs.existsSync(file)) continue;
    const html = fs.readFileSync(file, "utf8");
    let out = injectBase(html, base);
    if (page === "index.html") out = injectNetScale(out);
    fs.writeFileSync(file, out, "utf8");
    console.log(`injected <base href="${base}"> into ${page}`);
  }

  const version = args.pak ? gameVersion(args.pak) : gameVersion(null);
  if (args.relay || args.wss) {
    patchRelay(args.out, args.relay || "127.0.0.1:8778");
    console.log(
      args.relay
        ? `relay default -> ${args.relay} (wss on https)`
        : "relay scheme -> ws/wss (no default host, use ?relay=)"
    );
  }
  fs.writeFileSync(path.join(args.out, ".nojekyll"), "", "utf8");
  fs.writeFileSync(path.join(args.out, ".gitattributes"), "* -text\n", "utf8");
  fs.writeFileSync(path.join(args.out, "README.md"), readme(args.repo, version, args.relay, args.wss), "utf8");
  fs.copyFileSync(path.join(__dirname, "serve.js"), path.join(args.out, "serve.js"));

  const files = countFiles(args.out);
  console.log(`done: ${args.out} (${files} files)`);
  console.log(`preview: node serve.js . --base ${base.replace(/\/$/, "")}`);
  return 0;
}

function gameVersion(pakPath) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(ROOT, "keys.json"), "utf8"));
    const keys = raw.keys || raw;
    const size = pakPath && fs.existsSync(pakPath) ? fs.statSync(pakPath).size : null;
    const hit = (Array.isArray(keys) ? keys : []).find(
      (k) => k.verifiedAgainst && k.verifiedAgainst.size === size
    );
    return hit && hit.version ? hit.version : "unknown";
  } catch (e) {
    return "unknown";
  }
}

function countFiles(root) {
  let n = 0;
  for (const name of fs.readdirSync(root)) {
    const full = path.join(root, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) n += countFiles(full);
    else n++;
  }
  return n;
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
