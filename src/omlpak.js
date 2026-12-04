"use strict";

/**
 * OMLPak — reader for the `game.pak` / `skin.pak` containers used by the game
 * "One More Lawn" (Electron build, resources/game.pak).
 *
 * Container layout (version 1)
 * ----------------------------
 *   offset 0    char[4]  magic  "OMLP"
 *   offset 4    u32 LE   version (currently 1)
 *   offset 8    u32 LE   indexSize
 *   offset 12   byte[16] indexIv
 *   offset 28   byte[indexSize]            AES-256-CTR(index)   -> UTF-8 JSON
 *   offset 28+indexSize                    payload area
 *
 * The decrypted index is a JSON object:
 *
 *   { "assets/radio/song.mp3": [offset, size, "ivHex"], ... }
 *
 * `offset` is relative to the start of the payload area, and every entry is
 * encrypted with AES-256-CTR using the *same* key and its own 16 byte IV.
 */

const fs = require("fs");
const crypto = require("crypto");

const MAGIC = "OMLP";
const HEADER_SIZE = 28;
const IV_SIZE = 16;
const KEY_SIZE = 32;

function isJsonIndex(buf) {
  // Cheap but reliable check for a successfully decrypted index.
  if (!buf || buf.length < 2 || buf[0] !== 0x7b) return false;
  const tail = buf.slice(Math.max(0, buf.length - 64)).toString("latin1");
  if (!tail.includes("}")) return false;
  try {
    const obj = JSON.parse(buf.toString("utf8"));
    return !!obj && typeof obj === "object" && !Array.isArray(obj);
  } catch (e) {
    return false;
  }
}

class PakFile {
  /**
   * @param {string} filePath  path to game.pak
   * @param {Buffer} key       32 byte AES key
   * @param {object} header    parsed header
   * @param {object} index     decrypted index object
   */
  constructor(filePath, key, header, index) {
    this.filePath = filePath;
    this.key = key;
    this.header = header;
    this.index = index;
    this.fd = fs.openSync(filePath, "r");
  }

  static readHeader(filePath) {
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(HEADER_SIZE);
      const n = fs.readSync(fd, buf, 0, HEADER_SIZE, 0);
      if (n < 12) throw new Error("file too small to be an OMLP container");
      const magic = buf.slice(0, 4).toString("latin1");
      if (magic !== MAGIC) {
        throw new Error(`bad magic ${JSON.stringify(magic)} (expected "OMLP")`);
      }
      return {
        magic,
        version: buf.readUInt32LE(4),
        indexSize: buf.readUInt32LE(8),
        indexIv: buf.slice(12, 12 + IV_SIZE),
        headerSize: HEADER_SIZE,
      };
    } finally {
      fs.closeSync(fd);
    }
  }

  static readIndexCipher(filePath, header) {
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(header.indexSize);
      const n = fs.readSync(fd, buf, 0, header.indexSize, header.headerSize);
      if (n !== header.indexSize) {
        throw new Error(`truncated index: wanted ${header.indexSize}, got ${n}`);
      }
      return buf;
    } finally {
      fs.closeSync(fd);
    }
  }

  /**
   * Decrypt the index with `key`. Returns null when the key is wrong.
   */
  static tryIndex(filePath, header, key) {
    const cipher = PakFile.readIndexCipher(filePath, header);
    const d = crypto.createDecipheriv("aes-256-ctr", key, header.indexIv);
    const plain = Buffer.concat([d.update(cipher), d.final()]);
    if (!isJsonIndex(plain)) return null;
    return { index: JSON.parse(plain.toString("utf8")), plain };
  }

  /**
   * Open a container.
   * @param {string} filePath
   * @param {{key?: Buffer|string, candidates?: Array<{key:string,label?:string}>}} opts
   *        `key` (hex or Buffer) is used directly; `candidates` are tried in order.
   */
  static open(filePath, opts = {}) {
    const header = PakFile.readHeader(filePath);
    const tried = [];

    if (opts.key) {
      const key = Buffer.isBuffer(opts.key) ? opts.key : Buffer.from(String(opts.key), "hex");
      if (key.length !== KEY_SIZE) throw new Error("key must be 32 bytes (64 hex chars)");
      const res = PakFile.tryIndex(filePath, header, key);
      if (!res) throw new Error("the given key does not decrypt the index");
      return new PakFile(filePath, key, header, res.index);
    }

    for (const cand of opts.candidates || []) {
      const key = Buffer.from(cand.key, "hex");
      if (key.length !== KEY_SIZE) continue;
      const res = PakFile.tryIndex(filePath, header, key);
      if (res) {
        const pak = new PakFile(filePath, key, header, res.index);
        pak.keyLabel = cand.label || null;
        return pak;
      }
      tried.push(cand.label || cand.key.slice(0, 12) + "…");
    }

    throw new Error(
      "no known key decrypts this container" +
        (tried.length ? ` (tried: ${tried.join(", ")})` : "") +
        "\nObtain the key with tools/find-key.js and pass it with --key <hex>."
    );
  }

  get dataStart() {
    return this.header.headerSize + this.header.indexSize;
  }

  /** @returns {Array<{name:string, offset:number, size:number, iv:Buffer}>} */
  list() {
    return Object.keys(this.index)
      .sort()
      .map((name) => {
        const [offset, size, ivHex] = this.index[name];
        return { name, offset, size, iv: Buffer.from(ivHex, "hex") };
      });
  }

  /** Total size of all payload entries. */
  get payloadSize() {
    let total = 0;
    for (const name in this.index) total += this.index[name][1];
    return total;
  }

  /** Read and decrypt a single entry by its exact path inside the container. */
  read(name) {
    const entry = this.index[name];
    if (!entry) throw new Error(`no such entry: ${name}`);
    const [offset, size, ivHex] = entry;
    const buf = Buffer.alloc(size);
    const got = fs.readSync(this.fd, buf, 0, size, this.dataStart + offset);
    if (got !== size) throw new Error(`short read for ${name} (${got}/${size})`);
    const d = crypto.createDecipheriv("aes-256-ctr", this.key, Buffer.from(ivHex, "hex"));
    return Buffer.concat([d.update(buf), d.final()]);
  }

  close() {
    if (this.fd !== null && this.fd !== undefined) {
      fs.closeSync(this.fd);
      this.fd = null;
    }
  }
}

module.exports = { PakFile, MAGIC, HEADER_SIZE, IV_SIZE, KEY_SIZE, isJsonIndex };
