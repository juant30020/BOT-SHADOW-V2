'use strict';

const crypto = require('crypto');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_CLIENTS = 25;

function encodeFrame(opcode, payloadBuffer) {
  const payload = Buffer.isBuffer(payloadBuffer) ? payloadBuffer : Buffer.from(String(payloadBuffer || ''), 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function createWebSocketHub({ authenticate, isOriginAllowed }) {
  const clients = new Set();

  function rejectUpgrade(socket, statusCode, message) {
    try {
      socket.write(`HTTP/1.1 ${statusCode} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    } catch {}
  }

  function handleUpgrade(req, socket) {
    let pathname = '';
    try {
      pathname = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`).pathname;
    } catch {
      return rejectUpgrade(socket, 400, 'Bad Request');
    }
    if (pathname !== '/ws') return rejectUpgrade(socket, 404, 'Not Found');
    if (!isOriginAllowed(req)) return rejectUpgrade(socket, 403, 'Forbidden');
    const session = authenticate(req);
    if (!session) return rejectUpgrade(socket, 401, 'Unauthorized');
    if (clients.size >= MAX_CLIENTS) return rejectUpgrade(socket, 503, 'Too Many Connections');

    const key = req.headers['sec-websocket-key'];
    const upgradeHeader = String(req.headers.upgrade || '').toLowerCase();
    if (!key || upgradeHeader !== 'websocket') return rejectUpgrade(socket, 400, 'Bad Request');

    const accept = crypto.createHash('sha1').update(`${key}${WS_GUID}`).digest('base64');
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '\r\n',
    ].join('\r\n'));

    const client = {
      socket,
      sessionId: session.id,
      username: session.username,
      request: { headers: { cookie: req.headers.cookie } },
      alive: true,
    };
    clients.add(client);

    let buffer = Buffer.alloc(0);
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > 64 * 1024) {
        buffer = Buffer.alloc(0);
        try { socket.end(encodeFrame(0x8, Buffer.alloc(0))); } catch {}
        return;
      }
      while (buffer.length >= 2) {
        const firstByte = buffer[0];
        const secondByte = buffer[1];
        const opcode = firstByte & 0x0f;
        const masked = (secondByte & 0x80) !== 0;
        let payloadLen = secondByte & 0x7f;
        let offset = 2;
        if (payloadLen === 126) {
          if (buffer.length < 4) return;
          payloadLen = buffer.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (buffer.length < 10) return;
          payloadLen = Number(buffer.readBigUInt64BE(2));
          offset = 10;
        }
        const maskBytes = masked ? 4 : 0;
        if (!Number.isSafeInteger(payloadLen) || payloadLen > 64 * 1024) {
          buffer = Buffer.alloc(0);
          try { socket.end(encodeFrame(0x8, Buffer.alloc(0))); } catch {}
          return;
        }
        if (buffer.length < offset + maskBytes + payloadLen) return;
        let payload = buffer.subarray(offset + maskBytes, offset + maskBytes + payloadLen);
        if (masked) {
          const maskKey = buffer.subarray(offset, offset + 4);
          const unmasked = Buffer.allocUnsafe(payload.length);
          for (let i = 0; i < payload.length; i++) unmasked[i] = payload[i] ^ maskKey[i % 4];
          payload = unmasked;
        }
        buffer = buffer.subarray(offset + maskBytes + payloadLen);

        if (opcode === 0x8) {
          try { socket.end(encodeFrame(0x8, Buffer.alloc(0))); } catch {}
          clients.delete(client);
          return;
        }
        if (opcode === 0x9) {
          try { socket.write(encodeFrame(0xA, payload)); } catch {}
        } else if (opcode === 0xA) {
          client.alive = true;
        }
      }
    });

    const cleanup = () => clients.delete(client);
    socket.on('close', cleanup);
    socket.on('error', cleanup);
    sendTo(client, { type: 'connected', at: Date.now(), username: session.username });
  }

  function sendTo(client, payload) {
    if (client.socket.destroyed || !client.socket.writable) {
      clients.delete(client);
      return;
    }
    try {
      client.socket.write(encodeFrame(0x1, Buffer.from(JSON.stringify(payload), 'utf8')));
    } catch {
      clients.delete(client);
    }
  }

  function broadcast(payload) {
    if (!clients.size) return;
    const frame = encodeFrame(0x1, Buffer.from(JSON.stringify(payload), 'utf8'));
    for (const client of clients) {
      if (client.socket.destroyed || !client.socket.writable) {
        clients.delete(client);
        continue;
      }
      try { client.socket.write(frame); } catch { clients.delete(client); }
    }
  }

  const heartbeat = setInterval(() => {
    for (const client of clients) {
      // Una sesión caducada o revocada deja de recibir datos aunque siga conectada.
      if (!client.alive || !authenticate(client.request)) {
        try { client.socket.destroy(); } catch {}
        clients.delete(client);
        continue;
      }
      client.alive = false;
      try { client.socket.write(encodeFrame(0x9, Buffer.from('ping'))); } catch { clients.delete(client); }
    }
  }, 30_000);
  heartbeat.unref?.();

  function closeBySession(sessionId) {
    if (!sessionId) return;
    for (const client of [...clients]) {
      if (client.sessionId !== sessionId) continue;
      clients.delete(client);
      try { client.socket.end(encodeFrame(0x8, Buffer.alloc(0))); } catch {}
      try { client.socket.destroy(); } catch {}
    }
  }

  function disconnectAll() {
    for (const client of [...clients]) {
      clients.delete(client);
      try { client.socket.end(encodeFrame(0x8, Buffer.alloc(0))); } catch {}
      try { client.socket.destroy(); } catch {}
    }
  }

  function closeAll() {
    clearInterval(heartbeat);
    disconnectAll();
  }

  return {
    handleUpgrade,
    broadcast,
    closeBySession,
    disconnectAll,
    closeAll,
    clientCount: () => clients.size,
  };
}

module.exports = { createWebSocketHub, encodeFrame };
