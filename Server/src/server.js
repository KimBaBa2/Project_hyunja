import http from 'node:http';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import { Match, nearby, RULES } from './match.js';

const pages = new Map([
  ['/phone', ['index.html', 'text/html']],
  ['/wall', ['screen.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']]
].map(([route, [file, mime]]) => [route, [readFileSync(new URL('../public/' + file, import.meta.url)), mime]]));

function session(req) {
  return /(?:^|; *)hyunja=([a-zA-Z0-9_-]{32})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
}

function send(ws, data) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
}

async function listen(server, port) {
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

export async function serve({port = 8787, screenPort = 8788, publicOrigin, openTunnel} = {}) {
  const match = new Match();
  const key = randomBytes(12).toString('hex');
  const path = '/join/' + key;
  const owners = new Map();
  const connections = new Map();
  const sockets = new WebSocketServer({noServer: true, maxPayload: 512, perMessageDeflate: false});
  let origin, qr, timer, heartbeat;

  function handleRequest(screen, req, res) {
    res.setHeader('Cache-Control', 'no-store');
    const expectedHost = screen ? display.host : origin && new URL(origin).host;
    const wsOrigin = screen ? 'ws://' + expectedHost : origin?.replace(/^http/, 'ws');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; connect-src " +
      wsOrigin + "; frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const entry = req.url === (screen ? '/' : path);
    let asset;
    if (entry) asset = pages.get(screen ? '/wall' : '/phone');
    else if (req.url === '/style.css' || req.url === '/app.js') asset = pages.get(req.url);
    if (!qr || req.method !== 'GET' || !asset || req.headers.host !== expectedHost) {
      res.writeHead(404).end('This match is unavailable.');
      return;
    }
    if (entry && !screen && !session(req)) {
      const secure = origin.startsWith('https:') ? '; Secure' : '';
      res.setHeader('Set-Cookie', 'hyunja=' + randomBytes(24).toString('base64url') +
        '; Path=' + path + '; HttpOnly; SameSite=Lax' + secure);
    }
    res.writeHead(200, {'Content-Type': asset[1] + '; charset=utf-8'}).end(asset[0]);
  }
  // A separate loopback-only listener keeps Unity and the browser wall out of the tunnel.
  const phones = http.createServer((req, res) => handleRequest(false, req, res));
  const display = http.createServer((req, res) => handleRequest(true, req, res));
  function upgrade(server, screen) {
    server.on('upgrade', (req, socket, head) => {
      const token = session(req);
      const allowed = screen
        ? req.url === '/screen' && req.headers.host === display.host &&
          (!req.headers.origin || req.headers.origin === 'http://' + display.host)
        : origin && req.url === path + '/play' && token && req.headers.origin === origin &&
          req.headers.host === new URL(origin).host;
      if (!qr || !allowed) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      sockets.handleUpgrade(req, socket, head, ws => {
        ws.on('error', () => ws.terminate());
        ws.on('pong', () => { ws.active = true; });
        ws.active = true;
        if (screen) {
          send(ws, {type:'welcome', key, qr, url:origin + path, rules:RULES});
          send(ws, match.snapshot());
          return;
        }
        const player = owners.get(token) || match.join();
        if (!player) return ws.close(4002, 'Full');
        owners.set(token, player);
        const old = connections.get(player);
        connections.set(player, ws);
        if (old) old.close(4001, 'Replaced');
        player.online = true;
        ws.on('close', () => {
          if (connections.get(player) !== ws) return;
          connections.delete(player);
          player.online = false;
        });
        let budget = 30;
        let refill = Date.now();
        ws.on('message', (data, binary) => {
          if (connections.get(player) !== ws) return;
          const now = Date.now();
          budget = Math.min(30, budget + (now - refill) / 50);
          refill = now;
          if (budget < 1 || binary) return ws.close(1008, 'Invalid input');
          budget--;
          let request;
          try { request = JSON.parse(data.toString()); }
          catch { return ws.close(1007, 'Bad JSON'); }
          const status = match.choose(player, request);
          send(ws, {type:'ack', status, seq:player.seq, mode:player.mode, tick:match.tick});
        });
        ws.player = player;
        send(ws, {type:'welcome', key, id:player.id, rules:RULES});
        send(ws, nearby(match.snapshot(), player));
      });
    });
  }
  upgrade(phones, false);
  upgrade(display, true);

  function close() {
    clearInterval(timer);
    clearInterval(heartbeat);
    for (const ws of sockets.clients) ws.terminate();
    sockets.close();
    for (const server of [phones, display]) {
      server.close();
      server.closeAllConnections();
    }
  }
  try {
    const local = 'http://127.0.0.1:' + await listen(phones, port);
    display.host = '127.0.0.1:' + await listen(display, screenPort);
    origin = openTunnel ? await openTunnel(local) : publicOrigin || local;
    if (origin !== local && (new URL(origin).protocol !== 'https:' || new URL(origin).origin !== origin)) {
      throw new Error('PUBLIC_URL must be an HTTPS origin without a trailing slash or path.');
    }
    const url = origin + path;
    qr = (await QRCode.toBuffer(url, {margin:4, scale:6, errorCorrectionLevel:'M'})).toString('base64');
    timer = setInterval(() => {
      match.step();
      if (match.tick % 2 || !sockets.clients.size) return;
      const state = match.snapshot();
      for (const ws of sockets.clients) {
        if (ws.bufferedAmount > 256 * 1024) { ws.terminate(); continue; }
        if (!ws.player) send(ws, state);
        else if (connections.get(ws.player) === ws) send(ws, nearby(state, ws.player));
      }
    }, RULES.tickMs);
    heartbeat = setInterval(() => {
      for (const ws of sockets.clients) {
        if (!ws.active) { ws.terminate(); continue; }
        ws.active = false;
        ws.ping();
      }
    }, 5000);
    return {url, local, screen:'ws://' + display.host + '/screen', close};
  } catch (error) {
    close();
    throw error;
  }
}
