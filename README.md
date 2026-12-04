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

## 说明

- 只导出、不修改容器；本仓库不含任何游戏资源。
- 工具只对你合法拥有的游戏安装目录使用。
- 游戏更新后格式若变化，`info` 会报 magic/版本不对，而不是静默出错。

MIT License.
