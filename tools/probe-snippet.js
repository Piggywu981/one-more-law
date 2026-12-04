// ---------------------------------------------------------------------------
// OMLPak probe snippet
//
// Prepend this file to any CommonJS module the game loads but does *not*
// include in its integrity hash (third-party packages under node_modules are
// the usual choice), rebuild the app.asar, run the game, and every
// crypto.createDecipheriv() call lands in %TEMP%/omlpak-probe.jsonl as one
// JSON object per line.
//
// See docs/key-recovery.md for the full recipe.
// ---------------------------------------------------------------------------
(function () {
  try {
    const fs = require("fs");
    const os = require("os");
    const path = require("path");
    const crypto = require("crypto");

    const LOG = path.join(os.tmpdir(), "omlpak-probe.jsonl");
    const write = (o) => { try { fs.appendFileSync(LOG, JSON.stringify(o) + "\n"); } catch (e) {} };

    write({ t: "install", pid: process.pid, electron: process.versions.electron, v8: process.versions.v8 });

    const orig = crypto.createDecipheriv;
    crypto.createDecipheriv = function (alg, key, iv, opt) {
      const d = orig.call(this, alg, key, iv, opt);
      try {
        const keyHex = Buffer.from(key).toString("hex");
        const ivHex = iv ? Buffer.from(iv).toString("hex") : "";
        let rec = null;
        const update = d.update;
        d.update = function (data) {
          const out = update.apply(this, arguments);
          try {
            if (!rec) {
              rec = {
                t: "call", alg,
                key: keyHex, iv: ivHex,
                inLen: data ? data.length : 0,
                outLen: out ? out.length : 0,
                head: out ? out.slice(0, 16).toString("hex") : "",
              };
              write(rec);
            }
          } catch (e) {}
          return out;
        };
      } catch (e) {}
      return d;
    };
  } catch (e) {}
})();
