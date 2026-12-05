"use strict";

/**
 * Zero-dependency WebSocket relay for One More Lawn co-op.
 *
 *   node tools/relay.js [--port 8778] [--host 0.0.0.0] [--quiet]
 *
 * The game's WebSocket transport talks JSON:
 *
 *   client -> relay   {op:"create", max, code?} -> {op:"created", code, id}
 *                     {op:"join", code}         -> {op:"joined", id, host}
 *                     {op:"send", to, data}     -> forwarded as {op:"msg", from, data}
 *                     {op:"leave"}
 *   relay  -> client  {op:"peer", id, on}        (someone joined / left)
 *                     {op:"closed", why}
 *
 * This server only routes messages; the game protocol (hello/welcome/pjoin)
 * runs end to end between the clients.
 */

const http = require("http");
const crypto = require("crypto");

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const DEFAULT_PORT = 8778;
const DEFAULT_MAX = 6;
const MAX_FRAME = 8 * 1024 * 1024;

function usage() {
  return `oml relay — WebSocket relay for One More Lawn co-op

Usage:
  node tools/relay.js [--port 8778] [--host 0.0.0.0] [--quiet]

Options:
  --port <n>     监听端口（默认 8778，游戏默认也是这个）
  --host <addr>  监听地址（默认 0.0.0.0，局域网可连）
  --quiet        关闭连接日志
  -h, --help     显示帮助

Notes:
  - 浏览器从 https 页面连接时必须走 wss://，请在外层套 TLS（反代或隧道）。
  - 本机测试：游戏页面用 http:// 打开，relay 用 ws://127.0.0.1:8778 即可。
`;
}

function parseArgs(argv) {
  const cfg = { port: DEFAULT_PORT, host: "0.0.0.0", quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") cfg.help = true;
    else if (a === "--quiet") cfg.quiet = true;
    else if (a === "--port") cfg.port = Number(argv[++i]);
    else if (a.startsWith("--port=")) cfg.port = Number(a.slice(7));
    else if (a === "--host") cfg.host = argv[++i];
    else if (a.startsWith("--host=")) cfg.host = a.slice(7);
  }
  return cfg;
}

/* ------------------------------------------------------------ websocket -- */

function encodeFrame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) {
    head = Buffer.alloc(2);
    head[1] = len;
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[1] = 127;
    head.writeUInt32BE(0, 2);
    head.writeUInt32BE(len, 6);
  }
  head[0] = 0x80 | opcode;
  return Buffer.concat([head, payload]);
}

class Connection {
  constructor(socket, id, onText, onClose) {
    this.socket = socket;
    this.id = id;
    this.onText = onText;
    this.onClose = onClose;
    this.buf = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentOp = 0;
    this.closed = false;

    socket.on("data", (chunk) => this.feed(chunk));
    socket.on("error", () => this.destroy());
    socket.on("close", () => this.destroy());
  }

  feed(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    while (!this.closed) {
      const frame = this.readFrame();
      if (!frame) return;
      this.handleFrame(frame);
    }
  }

  readFrame() {
    const buf = this.buf;
    if (buf.length < 2) return null;
    const fin = (buf[0] & 0x80) !== 0;
    const opcode = buf[0] & 0x0f;
    const masked = (buf[1] & 0x80) !== 0;
    let len = buf[1] & 0x7f;
    let off = 2;

    if (len === 126) {
      if (buf.length < off + 2) return null;
      len = buf.readUInt16BE(off);
      off += 2;
    } else if (len === 127) {
      if (buf.length < off + 8) return null;
      const high = buf.readUInt32BE(off);
      const low = buf.readUInt32BE(off + 4);
      len = high * 4294967296 + low;
      off += 8;
    }
    if (len > MAX_FRAME) {
      this.destroy();
      return null;
    }
    const maskLen = masked ? 4 : 0;
    if (buf.length < off + maskLen + len) return null;

    let payload = buf.slice(off + maskLen, off + maskLen + len);
    if (masked) {
      const mask = buf.slice(off, off + 4);
      payload = Buffer.from(payload);
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
    }
    this.buf = buf.slice(off + maskLen + len);
    return { fin, opcode, payload };
  }

  handleFrame({ fin, opcode, payload }) {
    if (opcode === 0x8) {
      this.sendFrame(0x8, Buffer.alloc(0));
      this.destroy();
      return;
    }
    if (opcode === 0x9) {
      this.sendFrame(0xa, payload);
      return;
    }
    if (opcode === 0xa) return;

    if (opcode === 0x0) {
      this.fragments.push(payload);
      if (fin) {
        const full = Buffer.concat(this.fragments);
        this.fragments = [];
        const op = this.fragmentOp;
        this.fragmentOp = 0;
        if (op === 0x1) this.onText(full.toString("utf8"));
      }
      return;
    }

    if (opcode === 0x1 || opcode === 0x2) {
      if (!fin) {
        this.fragments = [payload];
        this.fragmentOp = opcode;
        return;
      }
      if (opcode === 0x1) this.onText(payload.toString("utf8"));
    }
  }

  sendFrame(opcode, payload) {
    if (this.closed) return;
    try {
      this.socket.write(encodeFrame(opcode, payload));
    } catch (e) {
      this.destroy();
    }
  }

  sendJson(obj) {
    this.sendFrame(0x1, Buffer.from(JSON.stringify(obj), "utf8"));
  }

  destroy() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.socket.destroy();
    } catch (e) {
      /* ignore */
    }
    this.onClose();
  }
}

/* ----------------------------------------------------------------- relay -- */

function createRelay(cfg) {
  const rooms = new Map();
  const conns = new Map();
  let nextId = 1;

  const log = (line) => {
    if (!cfg.quiet) console.log(line);
  };

  function roomOfCode(code) {
    return rooms.get(String(code)) || null;
  }

  function newCode() {
    for (let i = 0; i < 200; i++) {
      const code = String(Math.floor(100000 + Math.random() * 900000));
      if (!rooms.has(code)) return code;
    }
    return null;
  }

  function notifyPeers(room, exceptId, id, on) {
    for (const memberId of room.members) {
      if (memberId === exceptId) continue;
      const conn = conns.get(memberId);
      if (conn) conn.sendJson({ op: "peer", id, on });
    }
  }

  function leave(id, why) {
    const conn = conns.get(id);
    if (!conn) return;
    conns.delete(id);
    const room = conn.room ? rooms.get(conn.room) : null;
    conn.room = null;
    if (!room) return;

    const wasHost = room.hostId === id;
    room.members.delete(id);
    if (wasHost) {
      for (const memberId of room.members) {
        const other = conns.get(memberId);
        if (other) {
          other.sendJson({ op: "closed", why: why || "host" });
          other.room = null;
        }
      }
      rooms.delete(room.code);
      log(`room ${room.code} closed (host left)`);
    } else {
      notifyPeers(room, id, id, false);
      log(`room ${room.code}: ${id} left (${room.members.size} left)`);
      if (room.members.size === 0) rooms.delete(room.code);
    }
  }

  function handleMessage(conn, raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (e) {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    const op = msg.op;

    if (op === "create") {
      if (conn.room) leave(conn.id);
      const max = Math.max(2, Math.min(16, Number(msg.max) || DEFAULT_MAX));
      let code = msg.code && /^\d{6}$/.test(String(msg.code)) ? String(msg.code) : null;
      if (code && rooms.has(code)) code = null;
      if (!code) code = newCode();
      if (!code) {
        conn.sendJson({ op: "error", err: "create" });
        return;
      }
      const room = { code, hostId: conn.id, members: new Set([conn.id]), max };
      rooms.set(code, room);
      conn.room = code;
      conn.sendJson({ op: "created", code, id: conn.id });
      log(`room ${code} created by ${conn.id} (max ${max})`);
      return;
    }

    if (op === "join") {
      const code = String(msg.code || "").replace(/\D/g, "");
      const room = roomOfCode(code);
      if (!room) {
        conn.sendJson({ op: "error", err: "nocode" });
        return;
      }
      if (room.members.size >= room.max) {
        conn.sendJson({ op: "error", err: "full" });
        return;
      }
      if (conn.room) leave(conn.id);
      room.members.add(conn.id);
      conn.room = code;
      notifyPeers(room, conn.id, conn.id, true);
      conn.sendJson({ op: "joined", id: conn.id, host: room.hostId });
      log(`room ${code}: ${conn.id} joined (${room.members.size}/${room.max})`);
      return;
    }

    if (op === "send") {
      const from = conn.id;
      const data = msg.data;
      if (typeof data !== "string") return;
      if (msg.to === "*") {
        for (const memberId of conns.keys()) {
          const other = conns.get(memberId);
          if (other && other !== conn && other.room === conn.room) {
            other.sendJson({ op: "msg", from, data });
          }
        }
        return;
      }
      const target = conns.get(String(msg.to));
      if (target) target.sendJson({ op: "msg", from, data });
      return;
    }

    if (op === "leave") {
      if (conn.room) {
        const room = rooms.get(conn.room);
        if (room && room.hostId === conn.id) leave(conn.id, "host");
        else {
          leave(conn.id);
          conn.sendJson({ op: "closed", why: "left" });
        }
      }
      return;
    }
  }

  const server = http.createServer((req, res) => {
    res.writeHead(426, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("websocket only\n");
  });

  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    if (!key || req.headers.upgrade !== "websocket") {
      socket.destroy();
      return;
    }
    const accept = crypto.createHash("sha1").update(key + GUID).digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    socket.setNoDelay(true);

    const id = String(nextId++);
    let conn = null;
    conn = new Connection(
      socket,
      id,
      (text) => handleMessage(conn, text),
      () => leave(id)
    );
    conns.set(id, conn);
    log(`connect ${id}`);
  });

  server.on("error", (err) => {
    if (err && err.code === "EADDRINUSE") console.error(`error: port ${cfg.port} is already in use`);
    else console.error(`error: ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
  });

  return server;
}

function main(argv) {
  const cfg = parseArgs(argv);
  if (cfg.help) {
    process.stdout.write(usage());
    return 0;
  }
  if (!Number.isInteger(cfg.port) || cfg.port < 0 || cfg.port > 65535) {
    console.error("error: --port must be 0..65535");
    return 1;
  }
  const server = createRelay(cfg);
  server.listen(cfg.port, cfg.host, () => {
    const addr = server.address();
    console.log(`relay listening on ws://${cfg.host === "0.0.0.0" ? "127.0.0.1" : cfg.host}:${addr.port}/`);
    if (cfg.host === "0.0.0.0") console.log("bound to all interfaces; use TLS in front for public play");
  });
  return null;
}

if (require.main === module) {
  const code = main(process.argv.slice(2));
  if (typeof code === "number") process.exitCode = code;
}

module.exports = { main, createRelay };
