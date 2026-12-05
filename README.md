# omlpak

解包 **One More Lawn**（Steam appid `5378110`，Electron 游戏）的 `resources/game.pak`
容器，把里面的 MP3 / WAV / JS / 贴图 / JSON 原样导出来。

零依赖，只要 Node 16+。同格式的 `skin.pak` 也能读。

```bash
node src/cli.js info    game.pak                 # 版本 / 索引 / 条目数 / 扩展名分布 / 密钥
node src/cli.js list    game.pak --filter "assets/radio/.*\.mp3$"
node src/cli.js extract game.pak ./out --filter "assets/radio/"
node src/cli.js cat     game.pak assets/radio/canciones.json
```

典型输出：

```
file         …\resources\game.pak
size         323158376 bytes (308.2 MB)
magic        OMLP
version      1
header       28 bytes, iv=553ad0f6916dbd8c3610077ad39c1fdd
index        78726 bytes (76.9 KB)
payload      starts at 78754, 323079622 bytes (308.1 MB)
entries      955
key          known key: One More Lawn 1.0.6 (appid 5378110)
key (hex)    a80f2e82e80c256e56ee62560b6604201a004a799444e49c9727edfd5cd9d99b
by ext       .js:561  .wav:331  .mp3:40  .json:10  .txt:4  .jpg:2  .mp4:2  .html:2
```

## 安装

仓库里直接跑：

```bash
git clone https://github.com/Piggywu981/one-more-law.git && cd one-more-law
node src/cli.js info /path/to/game.pak
```

装成全局命令（可选）：

```bash
npm link          # 之后直接 omlpak info game.pak
```

## 容器格式

`game.pak` 是自定义容器，头部明文，索引和数据都是 AES-256-CTR：

| 偏移 | 类型 | 内容 |
|---:|---|---|
| 0 | `char[4]` | magic `"OMLP"` |
| 4 | `u32 LE` | 版本（当前 `1`） |
| 8 | `u32 LE` | 索引字节数 |
| 12 | `byte[16]` | 索引的 IV |
| 28 | `byte[indexSize]` | 索引密文 → 解密后是 UTF-8 JSON |
| 28 + indexSize | — | 数据区 |

索引明文：

```json
{
  "assets/radio/wrong-pill.mp3": [4820544, 4820544, "0a1b2c…"],
  "src/audio/radio.js":          [17880,   17880,    "…"]
}
```

`[数据区内的偏移, 字节数, 该文件的 IV]`，按路径字典序排列。

**加密细节**：索引和每个文件都用同一把 32 字节密钥，但 IV 各自独立
（索引用头部那 16 字节，文件用索引里各自的 16 字节）。CTR 是流模式，
所以索引里存的是「文件长度」而不是密文长度。

## 关于密钥

密钥不在文件里，是游戏启动时现算的。本仓库附带一份**已验证**的密钥表
（[`keys.json`](keys.json)，1.0.6 / appid 5378110），`omlpak` 默认会自动拿它试解索引，
能解出 JSON 就说明对上了。

游戏更新后密钥会变，重新抓法见 **[docs/key-recovery.md](docs/key-recovery.md)**：
一种是 `tools/find-key.js` 用调试器注入，另一种是往不进哈希校验的模块里塞探针
（这一版就是用后者抓到的）。抓到后：

```bash
node src/cli.js extract game.pak out --key <64位十六进制>
# 或临时用环境变量
OMLPAK_KEY=<hex> node src/cli.js list game.pak
```

## 命令

| 命令 | 作用 |
|---|---|
| `info <pak>` | 头部、索引、条目数、扩展名分布、当前密钥 |
| `list <pak> [--filter RE] [--json]` | 列条目（`大小 偏移 路径`） |
| `extract <pak> <dir> [--filter RE] [--flat] [--overwrite]` | 导出，默认保留目录结构 |
| `cat <pak> <entry>` | 把单个条目写到 stdout |
| `pack <dir> <out.pak> --key <hex>` | 反向打包（自建容器 / 测试用） |

全局参数：`--key <hex>`、`--filter <正则>`、`--json`、`--flat`、`--overwrite`、`-h`。

密钥解析顺序：`--key` → 环境变量 `OMLPAK_KEY` → `keys.json` 里逐条试解。

## 当库用

```js
const { PakFile } = require("./src/omlpak");

const pak = PakFile.open("game.pak", { candidates: require("./keys.json").keys.map(k => ({ key: k.key })) });
for (const e of pak.list()) console.log(e.size, e.name);
const mp3 = pak.read("assets/radio/wrong-pill.mp3");
pak.close();
```

`PakFile.open(path, { key })` 也接受显式密钥；密钥不对会直接抛错，不会静默返回垃圾。

## 测试

```bash
npm test
```

`test/roundtrip.js` 会现场造一个 OMLP 容器（含中文路径、空文件、共享 IV 等边角情况），
再用库读回来逐字节比对，并把错误密钥、损坏索引、非 OMLP 输入这些负例也过一遍。
不依赖任何游戏文件，CI 上可以直接跑。

## 目录

```
src/omlpak.js      容器读取（头部 / 索引 / 单条目解密）
src/pakbuild.js    容器写入（测试与 pack 命令）
src/cli.js         命令行
tools/find-key.js  调试器注入抓密钥
tools/probe-snippet.js  探针注入版抓密钥
docs/key-recovery.md    两种抓密钥的完整步骤
keys.json          已验证的密钥表
test/roundtrip.js  合成容器往返测试
```

## Web 移植

这个游戏的渲染层本来就是纯 Web（three.js + WebGL2 + WebAudio/AudioWorklet + IndexedDB），
Electron 只负责开窗口和接 Steam；`window.omlNative` 的每处调用都有判空，缺失时自动降级。
所以不需要改任何游戏 JS/HTML/CSS，把 `game.pak` 解成静态站点、用 HTTP 起根路径即可。

```powershell
$env:OML_PAK = "D:\SteamLibrary\steamapps\common\One More Lawn\resources\game.pak"
npm run web:extract        # 解包 955 个条目到 extracted/web
npm run web:verify         # 与索引逐条对账（missing / extra / 大小不符）
npm run web:serve          # http://127.0.0.1:8080/
```

不用 npm 脚本时等价于：

```bash
node src/cli.js extract "$OML_PAK" extracted/web --overwrite
node tools/verify-extract.js "$OML_PAK" extracted/web
node tools/serve.js extracted/web --port 8080
```

`extracted/` 已被 `.gitignore` 忽略，游戏资源不会进仓库。站点必须挂在服务器根路径，
因为部分资源走的是相对文档的 `assets/…`；服务器已处理 ES module MIME 与媒体 Range 请求。

打包发行版（产物在 `dist/`，同样被忽略）：

```powershell
npm run release -- --pak $env:OML_PAK
```

会生成 `dist/oml-web-1.0.6/` 与同名 `.zip`，内含 `site/`（站点本体）、`serve.js`、
`start.cmd` / `start.sh` 启动器、`README.txt` 和 `manifest.json`（逐文件 SHA-256 与 pak 指纹）。
接收方只需 Node 16+，双击 `start.cmd` 或执行 `sh start.sh` 即可在
`http://127.0.0.1:8080/` 游玩。

要发成 GitHub Pages 项目页（形如 `用户名.github.io/oml-web/`），用导出脚本生成独立仓库：

```powershell
node tools/export-pages.js --out ../oml-web --repo oml-web --pak $env:OML_PAK
cd ../oml-web
git init -b main; git add -A; git commit -m "One More Lawn web build (v1.0.6)"
gh repo create <user>/oml-web --public --source . --push
gh api -X POST repos/<user>/oml-web/pages -f "source[branch]=main" -f "source[path]=/"
```

脚本会把 `<base href="/oml-web/">` 注入两个 HTML，使文档相对路径的 `assets/…`
在子路径下正确解析；还会给联机面板补一段缩放规则（游戏里只有这个面板用固定 px，
小窗口下会显得过大），让它跟随游戏自身的弹窗缩放公式。本地可用
`node serve.js . --base /oml-web` 预演同款路径。

### 联机

房主当主机：一条命令同时起网页和联机中继，房主退出即全员下线。

```powershell
npm run host                  # 网页 8080 + 中继 8778
```

终端会打印本机与局域网地址。房主在自己的浏览器里「和朋友一起玩 → 开一局」拿到 6 位房间码，
朋友打开 `http://<房主IP>:8080/?relay=<房主IP>:8778` 输入房间码即可加入；
关掉终端或房主关闭页面，房间里所有人一起断线（游戏会提示「主机关闭了游戏」）。
只需要中继不想起网页时，用 `npm run relay`。

公网：房主的地址必须可达。最简单是端口映射 8080/8778；如果你用的是 Pages 的 https 页面，
浏览器会拦截 `ws://`，中继必须套 TLS 提供 `wss://`（反代或隧道）。导出时用 `--relay`
写入默认地址，脚本会把 `ws://` 改成按页面协议自动选择：

```powershell
node tools/export-pages.js --out ../oml-web --repo oml-web --pak $env:OML_PAK --relay relay.example.com --force
```

中继只做消息转发，房间码由它分配；仍可用 `?relay=其他地址` 临时覆盖。

已验证可用：启动进入游戏、音效与电台音乐、IndexedDB 存档、`editor.html` 地图编辑器、
WebSocket 中继下的双人联机（同房间 2/6、玩家列表与延迟同步）。
能力边界：Steam 成就跨设备同步、云存档、创意工坊/mod、自定义皮肤、方向盘力反馈、
Steam 好友邀请均不生效，但全部由游戏自身判空降级，不会崩溃；联机改用房间码 + 中继。
仅供本地个人使用，请勿公开分发解包出的游戏资源。

## 说明

- 只导出、不修改容器；本仓库不含任何游戏资源。
- 工具只对你合法拥有的游戏安装目录使用。
- 游戏更新后格式若变化，`info` 会报 magic/版本不对，而不是静默出错。

MIT License.
