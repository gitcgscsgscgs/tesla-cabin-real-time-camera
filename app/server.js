'use strict';

const http = require('http');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = Number.parseInt(process.env.PORT || '8787', 10);
const TOKEN = process.env.TOKEN || '';
const TURN_SECRET = process.env.TURN_SECRET || '';

if (!TOKEN || TOKEN.length < 6) {
  console.error('TOKEN is missing or too short');
  process.exit(1);
}

const car = { ws: null, since: 0 };
const viewers = new Set();
let viewerSeq = 0;

function sameToken(value) {
  if (typeof value !== 'string') return false;
  const a = Buffer.from(value);
  const b = Buffer.from(TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const AUTH_WINDOW_MS = 10 * 60 * 1000;
const AUTH_BLOCK_MS = 15 * 60 * 1000;
const AUTH_MAX_FAILURES = 10;
const authFailures = new Map();

function getClientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '')
    .split(',')[0]
    .trim();
  return String(req.headers['x-real-ip'] || forwarded || req.socket.remoteAddress || 'unknown').trim();
}

function isAuthBlocked(ip) {
  const entry = authFailures.get(ip);
  if (!entry) return false;
  const now = Date.now();
  if (entry.blockedUntil && entry.blockedUntil > now) return true;
  if (now - entry.firstAt > AUTH_WINDOW_MS) {
    authFailures.delete(ip);
  }
  return false;
}

function recordAuthFailure(ip) {
  const now = Date.now();
  let entry = authFailures.get(ip);
  if (!entry || now - entry.firstAt > AUTH_WINDOW_MS) {
    entry = { count: 0, firstAt: now, blockedUntil: 0 };
  }
  entry.count += 1;
  if (entry.count >= AUTH_MAX_FAILURES) {
    entry.blockedUntil = now + AUTH_BLOCK_MS;
    entry.count = 0;
    entry.firstAt = now;
  }
  authFailures.set(ip, entry);

  if (authFailures.size > 5000) {
    for (const [key, value] of authFailures) {
      if (now - value.firstAt > AUTH_WINDOW_MS && (!value.blockedUntil || value.blockedUntil < now)) {
        authFailures.delete(key);
      }
    }
  }
}

function sendJson(ws, payload) {
  if (!ws || ws.readyState !== ws.OPEN) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch (_) {
    // Ignore a socket that disappeared between the state check and send.
  }
}

function broadcastViewerCount() {
  if (car.ws) {
    sendJson(car.ws, { type: 'viewers', count: viewers.size });
  }
}

function broadcastCarStatus() {
  const payload = { type: 'status', car: Boolean(car.ws), viewers: viewers.size };
  for (const viewer of viewers) sendJson(viewer, payload);
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      ok: true,
      car: Boolean(car.ws),
      viewers: viewers.size,
      uptimeSeconds: Math.floor(process.uptime())
    }));
    return;
  }

  if (req.method === 'GET' && req.url === '/ice') {
    const ip = getClientIp(req);
    if (isAuthBlocked(ip)) {
      res.writeHead(429, { 'retry-after': '900', 'content-type': 'text/plain; charset=utf-8' });
      res.end('Too many requests');
      return;
    }
    if (!sameToken(req.headers['x-pet-token'])) {
      recordAuthFailure(ip);
      res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Unauthorized');
      return;
    }
    authFailures.delete(ip);

    const host = String(process.env.TURN_HOST || req.headers.host || '')
      .split(':')[0]
      .replace(/[^A-Za-z0-9.-]/g, '');
    const iceServers = [];
    if (host) {
      iceServers.push({ urls: `stun:${host}:3478` });
      if (TURN_SECRET) {
        const username = `${Math.floor(Date.now() / 1000) + 3600}:pet`;
        const credential = crypto.createHmac('sha1', TURN_SECRET).update(username).digest('base64');
        iceServers.push({
          urls: [
            `turn:${host}:3478?transport=udp`,
            `turn:${host}:3478?transport=tcp`
          ],
          username,
          credential
        });
      }
    }
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store'
    });
    res.end(JSON.stringify({ iceServers }));
    return;
  }

  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

const wss = new WebSocketServer({
  noServer: true,
  maxPayload: 2 * 1024 * 1024,
  perMessageDeflate: false,
  handleProtocols(protocols) {
    return protocols.has('pet-v1') ? 'pet-v1' : false;
  }
});

server.on('upgrade', (req, socket, head) => {
  let url;
  try {
    url = new URL(req.url, 'https://localhost');
  } catch (_) {
    socket.destroy();
    return;
  }

  if (url.pathname !== '/ws') {
    socket.destroy();
    return;
  }

  const role = url.searchParams.get('role');
  const offered = String(req.headers['sec-websocket-protocol'] || '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  const token = offered[1] || '';
  const ip = getClientIp(req);

  if (isAuthBlocked(ip)) {
    socket.write('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 900\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    socket.destroy();
    return;
  }

  if ((role !== 'car' && role !== 'view') || offered[0] !== 'pet-v1' || !sameToken(token)) {
    recordAuthFailure(ip);
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    socket.destroy();
    return;
  }

  authFailures.delete(ip);

  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.role = role;
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });
    wss.emit('connection', ws, req);
  });
});

wss.on('connection', (ws) => {
  const role = ws.role;

  if (role === 'car') {
    if (car.ws && car.ws.readyState === car.ws.OPEN) {
      sendJson(car.ws, { type: 'replaced' });
      try {
        car.ws.close(4000, 'replaced');
      } catch (_) {
        // The old car socket is already gone.
      }
    }
    car.ws = ws;
    car.since = Date.now();
    console.log(new Date().toISOString(), 'car connected');
    sendJson(ws, { type: 'ready', role: 'car', viewers: viewers.size });
    broadcastCarStatus();
  } else if (role === 'view') {
    ws.viewerId = ++viewerSeq;
    viewers.add(ws);
    console.log(new Date().toISOString(), 'viewer connected; total', viewers.size);
    sendJson(ws, { type: 'status', car: Boolean(car.ws), viewers: viewers.size });
    broadcastViewerCount();
  }

  ws.on('message', (data, isBinary) => {
    if (role === 'view') {
      if (isBinary) return;
      const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
      if (text.charAt(0) === 'V') {
        if (car.ws && car.ws.readyState === car.ws.OPEN) {
          try {
            car.ws.send(text);
          } catch (_) {
            // Drop the voice chunk if the car socket is gone.
          }
        }
        return;
      }
      let message;
      try {
        message = JSON.parse(text);
      } catch (_) {
        return;
      }
      if (!car.ws || !message) return;
      if (message.type === 'rtc-request' || message.type === 'rtc-answer' || message.type === 'rtc-ice') {
        sendJson(car.ws, Object.assign({}, message, { viewerId: ws.viewerId }));
      }
      return;
    }
    if (role !== 'car') return;

    let carRtc = null;
    if (!isBinary) {
      const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
      if (text.charAt(0) === '{') {
        try { carRtc = JSON.parse(text); } catch (_) { carRtc = null; }
      }
    }

    if (carRtc && typeof carRtc.type === 'string' && carRtc.type.indexOf('rtc-') === 0 && carRtc.viewerId != null) {
      for (const viewer of viewers) {
        if (viewer.viewerId === carRtc.viewerId) {
          sendJson(viewer, carRtc);
          break;
        }
      }
      return;
    }

    for (const viewer of viewers) {
      if (viewer.readyState !== viewer.OPEN) continue;
      if (!isBinary) {
        const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
        try {
          viewer.send(text);
        } catch (_) {
          // Drop only this viewer's copy.
        }
        continue;
      }
      if (viewer.bufferedAmount > 1024 * 1024) continue;
      try {
        viewer.send(data, { binary: true });
      } catch (_) {
        // Drop only this viewer's copy.
      }
    }
  });

  ws.on('close', () => {
    if (role === 'car') {
      if (car.ws === ws) {
        car.ws = null;
        car.since = 0;
        console.log(new Date().toISOString(), 'car disconnected');
        broadcastCarStatus();
      }
    } else if (role === 'view') {
      viewers.delete(ws);
      if (car.ws) sendJson(car.ws, { type: 'rtc-leave', viewerId: ws.viewerId });
      console.log(new Date().toISOString(), 'viewer disconnected; total', viewers.size);
      broadcastViewerCount();
      broadcastCarStatus();
    }
  });

  ws.on('error', () => {
    // 'close' handles cleanup.
  });
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      try {
        ws.terminate();
      } catch (_) {
        // Already terminated.
      }
      continue;
    }
    ws.isAlive = false;
    try {
      ws.ping();
    } catch (_) {
      // 'close' handles cleanup.
    }
  }
}, 30000);

wss.on('close', () => {
  clearInterval(heartbeat);
});

function shutdown() {
  clearInterval(heartbeat);
  for (const ws of wss.clients) {
    try {
      ws.close(1001, 'server shutdown');
    } catch (_) {
      // Ignore.
    }
  }
  wss.close(() => {
    server.close(() => process.exit(0));
  });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(PORT, '127.0.0.1', () => {
  console.log(new Date().toISOString(), `tesla-pet relay listening on 127.0.0.1:${PORT}`);
});
