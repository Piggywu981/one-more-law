"use strict";

/**
 * Round-trip test: build a synthetic OMLP container with knowable contents,
 * then read it back with the library and with the CLI code paths.
 *
 *   node test/roundtrip.js
 *
 * No game files are needed, so this runs on CI.
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const { PakFile, isJsonIndex } = require("../src/omlpak");
const { buildPak, ctrEncrypt } = require("../src/pakbuild");

const key = crypto.randomBytes(32);
const indexIv = crypto.randomBytes(16);

function makeFiles() {
  const files = [
    { name: "assets/radio/big.bin", data: crypto.randomBytes(200000) },
    { name: "assets/radio/empty.bin", data: Buffer.alloc(0) },
    { name: "assets/radio/small.json", data: Buffer.from('{"hello":"world"}', "utf8") },
    { name: "src/main.js", data: Buffer.from("console.log(1);\n".repeat(50), "utf8") },
    { name: "deep/nested/dir/file.txt", data: crypto.randomBytes(1234) },
  ];
  // non-ASCII path, because the index is UTF-8 JSON
  files.push({ name: "assets/自述/说明.txt", data: Buffer.from("你好 👋", "utf8") });
  return files;
}

function testRoundTrip() {
  const files = makeFiles();
  const pakBuf = buildPak(files, key, { indexIv });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omlpak-"));
  const pakPath = path.join(tmp, "test.pak");
  fs.writeFileSync(pakPath, pakBuf);

  // header
  const header = PakFile.readHeader(pakPath);
  assert.strictEqual(header.magic, "OMLP");
  assert.strictEqual(header.version, 1);
  assert.deepStrictEqual(header.indexIv, indexIv);

  // wrong key must not look like an index
  const wrong = Buffer.alloc(32, 7);
  assert.strictEqual(PakFile.tryIndex(pakPath, header, wrong), null, "wrong key must fail");

  // right key
  const pak = PakFile.open(pakPath, { key });
  const listed = pak.list();
  assert.strictEqual(listed.length, files.length);
  for (const f of files) {
    const got = pak.read(f.name);
    assert.ok(got.equals(f.data), `mismatch for ${f.name}`);
  }

  // auto-detection through candidates
  const auto = PakFile.open(pakPath, {
    candidates: [{ key: wrong.toString("hex"), label: "wrong" }, { key: key.toString("hex"), label: "right" }],
  });
  const jsSize = files.find((f) => f.name === "src/main.js").data.length;
  assert.strictEqual(auto.read("src/main.js").length, jsSize);
  auto.close();

  pak.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log("ok  round-trip", files.length, "entries");
}

function testEdgeCases() {
  // index decryption is CTR, so an entry encrypted with the index IV still works
  const files = [{ name: "a.txt", data: Buffer.from("same iv") }];
  const buf = buildPak(files, key, { indexIv, randomEntryIv: false });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omlpak-"));
  const pakPath = path.join(tmp, "same-iv.pak");
  fs.writeFileSync(pakPath, buf);
  const pak = PakFile.open(pakPath, { key });
  assert.strictEqual(pak.read("a.txt").toString(), "same iv");
  pak.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log("ok  shared-iv containers");

  // truncated file
  assert.throws(() => PakFile.readHeader(__filename), /bad magic|too small/);
  console.log("ok  rejects non-OMLP input");

  // a corrupt index must be reported, not silently parsed
  assert.strictEqual(isJsonIndex(Buffer.from("not json")), false);
  console.log("ok  index validation");
}

function testCtr() {
  const iv = crypto.randomBytes(16);
  const data = crypto.randomBytes(4096);
  const enc = ctrEncrypt(key, iv, data);
  const dec = crypto.createDecipheriv("aes-256-ctr", key, iv);
  const back = Buffer.concat([dec.update(enc), dec.final()]);
  assert.ok(back.equals(data));
  console.log("ok  ctr round-trip");
}

testCtr();
testRoundTrip();
testEdgeCases();
console.log("\nall tests passed");
