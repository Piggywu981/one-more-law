# omlpak

Reader for the `resources/game.pak` container used by **One More Lawn**
(Steam appid `5378110`, an Electron game). It extracts the MP3 / WAV / JS /
textures / JSON payload byte-for-byte. `skin.pak` uses the same layout.

No dependencies. Node 16+.

```bash
node src/cli.js info    game.pak
node src/cli.js list    game.pak --filter "assets/radio/.*\.mp3$"
node src/cli.js extract game.pak ./out --filter "assets/radio/"
node src/cli.js cat     game.pak assets/radio/canciones.json
```

## Container format

The header is plaintext; the index and every payload entry are AES-256-CTR.

| Offset | Type | Meaning |
|---:|---|---|
| 0 | `char[4]` | magic `"OMLP"` |
| 4 | `u32 LE` | version (`1`) |
| 8 | `u32 LE` | index size in bytes |
| 12 | `byte[16]` | IV for the index |
| 28 | `byte[indexSize]` | encrypted index → UTF-8 JSON |
| 28 + indexSize | — | payload area |

Decrypted index:

```json
{ "assets/radio/wrong-pill.mp3": [4820544, 4820544, "0a1b2c…"], … }
```

`[offset within the payload area, size, per-entry IV]`, sorted by path.

The index and every entry share one 32-byte key but each entry has its own
16-byte IV (the index uses the one from the header). CTR is a stream cipher,
which is why the index stores the *plaintext* length.

## About the key

The key is not stored on disk — the game derives it at startup. This repo ships
a verified key table ([`keys.json`](keys.json)) for 1.0.6 and tries it
automatically: a key is correct if and only if it turns the index into JSON.

When the game updates, recover the new key with
**[docs/key-recovery.md](docs/key-recovery.md)** — either `tools/find-key.js`
(inspector injection) or the probe snippet for builds that stall under a
debugger. Then:

```bash
node src/cli.js extract game.pak out --key <64 hex chars>
```

## Commands

| Command | Purpose |
|---|---|
| `info <pak>` | header, index, entry count, extension histogram, current key |
| `list <pak> [--filter RE] [--json]` | list entries (`size offset path`) |
| `extract <pak> <dir> [--filter RE] [--flat] [--overwrite]` | write files, directory tree preserved |
| `cat <pak> <entry>` | dump one entry to stdout |
| `pack <dir> <out.pak> --key <hex>` | build a container (tests / your own data) |

Global flags: `--key <hex>`, `--filter <regex>`, `--json`, `--flat`,
`--overwrite`, `-h`.

Key resolution: `--key` → `OMLPAK_KEY` env var → every key in `keys.json`
(tried until one decrypts the index).

## As a library

```js
const { PakFile } = require("./src/omlpak");

const pak = PakFile.open("game.pak", {
  candidates: require("./keys.json").keys.map((k) => ({ key: k.key })),
});
console.log(pak.list().length, "entries");
const mp3 = pak.read("assets/radio/wrong-pill.mp3");
pak.close();
```

A wrong key throws instead of returning garbage.

## Tests

```bash
npm test
```

`test/roundtrip.js` builds a synthetic OMLP container (non-ASCII paths, empty
files, shared-IV entries), reads it back and compares byte-for-byte, plus
negative cases (wrong key, corrupt index, non-OMLP input). No game files
required, so it runs on CI.

## Layout

```
src/omlpak.js            reader (header / index / per-entry decryption)
src/pakbuild.js          writer (tests and `pack`)
src/cli.js               command line
tools/find-key.js        inspector-injection key recovery
tools/probe-snippet.js   probe-injection key recovery
docs/key-recovery.md     both recipes, step by step
keys.json                verified key table
test/roundtrip.js        synthetic round-trip test
```

## Notes

- Read-only: the tool never modifies a container, and this repo contains no
  game assets.
- Use it on installs you own.
- If a future version changes the format, `info` reports the mismatch instead
  of silently producing junk.

MIT License.
