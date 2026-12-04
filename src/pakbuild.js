"use strict";

/**
 * OMLP container writer.
 *
 * Used by the test suite to prove the format implementation round-trips, and
 * available as `omlpak pack` for anyone who wants to rebuild a container.
 * It is not needed to *read* a game pak.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { MAGIC, HEADER_SIZE, IV_SIZE, KEY_SIZE } = require("./omlpak");

function ctrEncrypt(key, iv, data) {
  const c = crypto.createCipheriv("aes-256-ctr", key, iv);
  return Buffer.concat([c.update(data), c.final()]);
}

/**
 * Build an OMLP container.
 *
 * @param {Array<{name:string, data:Buffer}>} files entries (order is preserved)
 * @param {Buffer} key   32 byte key
 * @param {object} [opts]
 * @param {Buffer} [opts.indexIv] 16 byte IV for the index (random when omitted)
 * @param {boolean} [opts.randomEntryIv=true] random per-entry IVs (default),
 *        or `false` to reuse the index IV for every entry (some builds do this)
 * @returns {Buffer}
 */
function buildPak(files, key, opts = {}) {
  if (!Buffer.isBuffer(key) || key.length !== KEY_SIZE) {
    throw new Error("key must be a 32 byte Buffer");
  }
  const indexIv = opts.indexIv || crypto.randomBytes(IV_SIZE);
  if (indexIv.length !== IV_SIZE) throw new Error("indexIv must be 16 bytes");

  const index = {};
  const chunks = [];
  let offset = 0;
  for (const { name, data } of files) {
    if (Object.prototype.hasOwnProperty.call(index, name)) {
      throw new Error(`duplicate entry: ${name}`);
    }
    const iv = opts.randomEntryIv === false ? indexIv : crypto.randomBytes(IV_SIZE);
    const enc = ctrEncrypt(key, iv, data);
    index[name] = [offset, enc.length, iv.toString("hex")];
    chunks.push(enc);
    offset += enc.length;
  }

  const indexJson = Buffer.from(JSON.stringify(index), "utf8");
  const indexCipher = ctrEncrypt(key, indexIv, indexJson);

  const header = Buffer.alloc(HEADER_SIZE);
  header.write(MAGIC, 0, "latin1");
  header.writeUInt32LE(1, 4);
  header.writeUInt32LE(indexCipher.length, 8);
  indexIv.copy(header, 12);

  return Buffer.concat([header, indexCipher, ...chunks]);
}

/** Collect files from disk, keeping their path relative to `root`. */
function collectFiles(root, { filter } = {}) {
  const out = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const abs = path.join(dir, name);
      const st = fs.statSync(abs);
      if (st.isDirectory()) walk(abs);
      else {
        const rel = path.relative(root, abs).split(path.sep).join("/");
        if (filter && !filter(rel)) continue;
        out.push({ name: rel, data: fs.readFileSync(abs) });
      }
    }
  };
  walk(root);
  return out;
}

module.exports = { buildPak, collectFiles, ctrEncrypt };
