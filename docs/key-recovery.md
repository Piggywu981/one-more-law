# 密钥是怎么拿到的

容器的格式（AES-256-CTR + 每文件一个 IV）是静态的，但**密钥不是**。
游戏在启动时自己算出来：把 `main.js`、`preload.js` 等文件喂进 sha256，再和 Steam 状态、
构建标记一起生成，算完直接用，不写进任何文件。所以「grep 一下找 key」是走不通的。

拿到 key 有两条路，本仓库都覆盖了。

---

## 方法 A：调试器注入（`tools/find-key.js`，推荐先试）

思路：不改游戏任何文件，用**同版本 Electron** 二进制去加载游戏自己的 `app.asar`，
开 `--inspect-brk` 卡在启动瞬间，从里层调用栈上取到 `require`，把
`crypto.createDecipheriv` 包一层，然后放行。游戏每次解密都会把 `(key, iv, 长度)` 写进临时
jsonl；跑完拿这些 key 逐个试解容器索引，能解出 JSON 的那个就是。

```bash
node tools/find-key.js \
  --asar     "C:/.../resources/app.asar" \
  --electron "C:/electron/dist/electron.exe" \
  --pak      "C:/.../resources/game.pak" \
  --steam-appid 5378110 \
  --timeout 30
```

要点：

- **Electron 版本必须对得上**（游戏日志 `instancias.log` 里写着 `Electron x.y.z`）。
  `package.json` 里可以放心写 `npx electron@<version>`，二进制要从镜像拉：
  `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node node_modules/electron/install.js`
- **伪装成 Steam 启动**：`SteamAppId` / `SteamGameId` / `SteamClientLaunch=1`。
  否则游戏发现「不是 Steam 拉起来的」，会调 Steam 重启自己然后退出（日志里是
  `Steam: abierto por fuera de Steam`）。
- `process.getBuiltinModule('node:crypto')` 在 Electron 里拿到的是**另一个实例**，
  包不到游戏用的那个，所以必须从有 `require` 的调用帧注入。
- 有些标题（包括 1.0.6 这个版本）在调试器挂着的时候会卡在启动早期，一帧都不往下走。
  那就用方法 B。

---

## 方法 B：探针注入（这一版实际用的）

思路一样，但把探针塞进一个**不进完整性校验**的模块里，游戏正常启动，探针随模块加载生效。

1. 把 `app.asar` 解到临时目录。
2. 选一个游戏会 `require` 的第三方包入口，
   例如 `node_modules/steamworks-ffi-node/dist/index.js`。
   判断标准：改了它游戏照样能跑（说明没被 hash）。
3. 把 [`tools/probe-snippet.js`](../tools/probe-snippet.js) 的内容**放在文件最前面**。
4. 用任意 asar 打包工具重建 `app.asar`，替换到 `resources/app.asar`（**先备份**）。
5. 以「假装是 Steam 启动」的环境变量跑游戏：
   ```powershell
   $env:SteamAppId="5378110"; $env:SteamGameId="5378110"; $env:SteamClientLaunch="1"
   .\resources\..\OneMoreLawn.exe
   ```
   或者直接跑同版本 electron 加载这份 asar。
6. 读 `%TEMP%\omlpak-probe.jsonl`。第一次启动就会刷出几百条：

   ```json
   {"t":"call","alg":"aes-256-ctr","key":"a80f2e82…d99b","iv":"180d1e2e…d273","inLen":8706,"outLen":8706,"head":"…"}
   ```

   同一个 `key` 配一大堆不同 `iv`，`inLen` 从几 KB 到几 MB —— 这就是资源密钥。
7. 拿这个 key 去试解容器索引（`omlpak info --key <hex>`），能出 JSON 就是对的。
8. **把 `app.asar` 还原**（或者让 Steam「验证文件完整性」）。

> 注意：注入会打破游戏的自校验，游戏可能提示「文件损坏」。这是预期的，还原即可。
> `assets` 的哈希校验通常只覆盖 `main.js` / `preload.js` 这类启动文件，
> 第三方包被排除在外——所以探针放那里不会踩雷。

---

## 校验

不管走哪条路，判据只有一个：用这个 key + 文件头里的 IV 解索引，明文应当是
`{"assets/…": [offset, size, "iv"], …}` 这样的 JSON。

```bash
node src/cli.js info game.pak --key <hex>
```

`info` 会打印 `entries`（条目数）、`payload` 大小和扩展名分布；对得上就说明密钥正确。
