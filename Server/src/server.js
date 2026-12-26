import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import { Match, RULES } from './match.js';
import {ultimate} from './effects.js';
import { cards } from './cards.js';
import { Room } from './room.js';
import '../public/frame.js';

const skillSheets = ['Fist','Gold','Mint','Wall','Rain','Fan','InkSlash','PlumSeal','PlumBlink','PlumAfterimage'].map(name=>'/Skill'+name+'.webp');
const soundBanks = Object.values(JSON.parse(readFileSync(new URL('../public/sfx.json', import.meta.url), 'utf8')));
const pages = new Map([
  ...soundBanks.map(({file}) => [file,[file.slice(1),'audio/mpeg']]),
  ['/sfx.json', ['sfx.json', 'application/json']],
  ['/sfx.js', ['sfx.js', 'text/javascript']],
  ['/sfx-events.js', ['sfx-events.js', 'text/javascript']],
  ...skillSheets.map(file=>[file,[file.slice(1),'image/webp']]),
  ['/phone', ['index.html', 'text/html']],
  ['/wall', ['screen.html', 'text/html']],
  ['/BG.webp', ['BG.webp', 'image/webp']],
  ['/Abata_run_sorim_1.png', ['Abata_run_sorim_1.png', 'image/png']],
  ['/Hair_run_sorim_1_2.png', ['Hair_run_sorim_1_2.png', 'image/png']],
  ['/Hair_run_sorim_2_2.png', ['Hair_run_sorim_2_2.png', 'image/png']],
  ['/Abata_run_hwassan_2.png', ['Abata_run_hwassan_2.png', 'image/png']],
  ['/Hair_run_hwassan_1_1.png', ['Hair_run_hwassan_1_1.png', 'image/png']],
  ['/Hair_run_hwassan_2_3.png', ['Hair_run_hwassan_2_3.png', 'image/png']],
  ['/Hair_run_hwassan_3_1.png', ['Hair_run_hwassan_3_1.png', 'image/png']],
  ['/Abata_run_dang_2.png', ['Abata_run_dang_2.png', 'image/png']],
  ['/Hair_run_dang_1_1.png', ['Hair_run_dang_1_1.png', 'image/png']],
  ['/Hair_run_dang_2_1.png', ['Hair_run_dang_2_1.png', 'image/png']],
  ['/Hair_run_dang_3_3.png', ['Hair_run_dang_3_3.png', 'image/png']],
  ['/characters.png', ['characters.png', 'image/png']],
  ['/sage.png', ['sage.png', 'image/png']],
  ['/foot-dust.png', ['foot-dust.png', 'image/png']],
  ['/thrust.png', ['thrust.png', 'image/png']],
  ['/attack.png', ['attack.png', 'image/png']],
  ['/attack-strong.png', ['attack-strong.png', 'image/png']],
  ['/SkillWhirlBack.webp', ['SkillWhirlBack.webp', 'image/webp']],
  ['/SkillWhirlFront.webp', ['SkillWhirlFront.webp', 'image/webp']],
  ['/SkillVeilBack.webp', ['SkillVeilBack.webp', 'image/webp']],
  ['/SkillVeilFront.webp', ['SkillVeilFront.webp', 'image/webp']],
  ['/SkillParry.webp', ['SkillParry.webp', 'image/webp']],
  ['/SkillQiGuard.webp', ['SkillQiGuard.webp', 'image/webp']],
  ['/SkillQiGuardHit.webp', ['SkillQiGuardHit.webp', 'image/webp']],
  ['/SkillForceStack.webp', ['SkillForceStack.webp', 'image/webp']],
  ['/SkillForceCombo.webp', ['SkillForceCombo.webp', 'image/webp']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/lighting.js', ['lighting.js', 'text/javascript']],
  ['/frame.js', ['frame.js', 'text/javascript']],
  ['/feedback.js', ['feedback.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']]
].map(([route, [file, mime]]) => {
  const body = readFileSync(new URL('../public/' + file, import.meta.url));
  return [route, [body, mime, '"' + createHash('sha256').update(body).digest('base64url') + '"']];
}));
// Bypass the previous seven-row sheet cached by returning clients.
pages.set('/characters.png?v=12', pages.get('/characters.png'));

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

export async function serve({port = 8787, screenPort = 8788, publicOrigin, openTunnel, fullRoster = false, match = new Match({fullRoster})} = {}) {
  const allowBots = match.fullRoster && !publicOrigin && !openTunnel;
  // Only previously issued links can lead to a fresh session. Never forward old sockets.
  const retired = new Set();
  const lobbyId = randomBytes(12).toString('hex');
  let key, path, rotating = false;
  let room = new Room(match);
  const connections = new Map();
  const sockets = new WebSocketServer({noServer: true, maxPayload: 512, perMessageDeflate: false});
  let origin, qr, timer, heartbeat;

  async function invite() {
    const nextKey = randomBytes(12).toString('hex');
    const nextPath = '/join/' + nextKey;
    const image = await QRCode.toBuffer(origin + nextPath, {margin:4, scale:6, errorCorrectionLevel:'M'});
    if (path) retired.add(path);
    key = nextKey;
    path = nextPath;
    qr = image.toString('base64');
  }

  async function nextRound(expectedKey) {
    if (rotating || !match.result || expectedKey !== key) return false;
    rotating = true;
    try {
      await invite();
      match = new Match({fullRoster:match.fullRoster});
      connections.clear();
      room = new Room(match);
      // A new socket also renews the Unity welcome/QR. Old inputs lose ownership first.
      for (const ws of sockets.clients) ws.close(ws.member ? 4003 : 4004, 'New round');
      return true;
    } finally {
      rotating = false;
    }
  }

  function handleRequest(screen, req, res) {
    res.setHeader('Cache-Control', 'no-store');
    const expectedHost = screen ? display.host : origin && new URL(origin).host;
    const wsOrigin = screen ? 'ws://' + expectedHost : origin?.replace(/^http/, 'ws');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; connect-src 'self' " +
      wsOrigin + "; frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!screen && qr && req.method === 'GET' && req.headers.host === expectedHost && retired.has(req.url)) {
      res.writeHead(302, {Location:path}).end();
      return;
    }
    const entry = req.url === (screen ? '/' : path);
    let asset;
    if (entry) asset = pages.get(screen ? '/wall' : '/phone');
    else if (req.url !== '/phone' && req.url !== '/wall') asset = pages.get(req.url);
    if (!qr || req.method !== 'GET' || !asset || req.headers.host !== expectedHost) {
      res.writeHead(404).end('This match is unavailable.');
      return;
    }
    if (entry && !screen && !session(req)) {
      const secure = origin.startsWith('https:') ? '; Secure' : '';
      res.setHeader('Set-Cookie', 'hyunja=' + randomBytes(24).toString('base64url') +
        '; Path=' + path + '; HttpOnly; SameSite=Lax' + secure);
    }
    if (!entry) {
      // Every round reloads all phones at once. Images are reused without asking,
      // code is revalidated so an updated server never runs with an old client.
      // Only the versioned MP3 URLs are immutable. Revalidate the index on every round.
      res.setHeader('Cache-Control', asset[1] === 'audio/mpeg' ? 'public, max-age=31536000, immutable' :
        asset[1].startsWith('image/') ? 'public, max-age=3600' : 'no-cache');
      res.setHeader('ETag', asset[2]);
      // A proxy that recompresses the body marks the same tag as weak.
      if (req.headers['if-none-match']?.replace(/^W\//, '') === asset[2]) {
        res.writeHead(304).end();
        return;
      }
    }
    res.writeHead(200, {'Content-Type': asset[1].startsWith('text/') ? asset[1] + '; charset=utf-8' : asset[1]}).end(asset[0]);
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
          send(ws, {type:'welcome', key, qr, url:origin + path, rules:RULES, allowBots,
            botCards:allowBots ? cards.map(({id,name,sect,round}) => ({id,name,sect,round})) : undefined});
          send(ws, room.snapshot(performance.now()));
          ws.on('message', (data, binary) => {
            if (binary || ws.readyState !== WebSocket.OPEN) return;
            let message;
            try { message = JSON.parse(data.toString()); }
            catch { return ws.close(1007, 'Bad JSON'); }
            if (message?.type === 'fill' && allowBots && message.key === key && !rotating) {
              room.fillWithBots();
            }
            if (message?.type === 'start' && message.key === key && !rotating) {
              if (room.start(performance.now(), allowBots ? message.botPlan : undefined)) broadcast();
            }
            if (message?.type === 'next') {
              nextRound(message.key).catch(error => console.error('새 경기 준비 실패', error.message));
            }
          });
          return;
        }
        const member = room.enter(token);
        ws.member = member;
        const old = connections.get(member);
        connections.set(member, ws);
        if (old) old.close(4001, 'Replaced');
        ws.on('close', () => {
          if (connections.get(member) !== ws) return;
          connections.delete(member);
          room.leave(member);
        });
        let budget = 30;
        let refill = Date.now();
        ws.on('message', (data, binary) => {
          if (connections.get(member) !== ws) return;
          const now = Date.now();
          budget = Math.min(30, budget + (now - refill) / 50);
          refill = now;
          if (budget < 1 || binary) return ws.close(1008, 'Invalid input');
          budget--;
          let request;
          try { request = JSON.parse(data.toString()); }
          catch { return ws.close(1007, 'Bad JSON'); }
          if (request?.type === 'profile') {
            const status = room.save(member, request, performance.now());
            send(ws, {type:'profileAck', status, nickname:member.nickname, registered:!!member.nickname, revision:request.revision});
            return;
          }
          const player = member.player;
          const loadout = player || (member.nickname && !room.started ? member.loadout : null);
          if (request?.type === 'zone') {
            const status = room.selectZone(member, request, performance.now());
            send(ws, {type:'zoneAck', status});
            return;
          }
          if (request?.type === 'custom') {
            const status = room.customize(member, request, performance.now());
            send(ws, {type:'customAck', status, hair:loadout?.hair});
            return;
          }
          if (request?.type === 'augment' || request?.type==='card') {
            const status = room.pick(member, request, performance.now());
            send(ws, {type:request.type==='card'?'cardAck':'augmentAck', status, augment:loadout?.augment, tick:match.tick});
            return;
          }
          if(request?.type==='ultimate' && player && match.tick && !match.result){
            send(ws,{type:'ultimateAck',status:ultimate(player,match.tick,match.players)});
            return;
          }
          if (request?.type === 'watch') {
            const accepted = match.watch(player || member, request);
            send(ws, {type:'watchAck', accepted});
            sendView(ws, room.snapshot(performance.now()));
            return;
          }
          const strategy = match.fullRoster ? loadout : player;
          const status = strategy ? match.choose(strategy, request) : 'invalid';
          send(ws, {type:'ack', status, seq:strategy?.seq,
            rejectedSeq:status==='stunned' ? request.seq : undefined, mode:strategy?.mode, tick:match.tick});
        });
        send(ws, {type:'welcome', key, lobbyId, id:member.id, rules:RULES,
          nickname:member.nickname, victoryLine:member.victoryLine});
        sendView(ws, room.snapshot(performance.now()));
      });
    });
  }
  upgrade(phones, false);
  upgrade(display, true);

  // Positions change every frame and travel as binary. Names are fixed for a round and sent once.
  // Everything else is resent only when it differs.
  function sendView(ws, state) {
    if (ws.readyState !== WebSocket.OPEN) return;
    const {tick, alive, players, hits, swings, cues, walls, images, feedback, gauge, targetNames, ...rest} = room.view(state, ws.member);
    if (room.started && !ws.named) {
      ws.named = true;
      send(ws, {type:'names', names:Object.fromEntries(state.players.map(p => [p.id, p.nickname]))});
    }
    const player = ws.member.player;
    // Names are fixed after selection. Send only our three active names once per connection.
    if (!ws.skillsNamed && player?.cards.length === RULES.selectionRounds) {
      send(ws, {type:'skillNames', names:[0,2,4].map(i => cards.find(c => c.id === player.cards[i]).name)});
      ws.skillsNamed = true;
    }
    const info = JSON.stringify({...rest, type:'info'});
    if (info !== ws.info) ws.send(info);
    ws.info = info;
    const self = {id:rest.selfId, seq:ws.member.player?.seq ?? 0, kills:ws.member.player?.kills ?? 0,
      stealthReady:ws.member.player?.stealthReady};
    // A skipped broadcast leaves the owner's activations queued until the next writable frame.
    const skillCasts = player?.hp && !state.result ? player.skillCasts?.splice(0,255) : undefined;
    ws.send(globalThis.battleFrame.encodeFrame({tick, alive, players, hits, swings, cues, walls, images, feedback, gauge, skillCasts}, self, RULES));
  }

  function broadcast() {
    const state = room.snapshot(performance.now());
    for (const ws of sockets.clients) {
      // A slow link skips to the newest state. The heartbeat drops one that never recovers.
      if (ws.bufferedAmount > 1024) continue;
      if (!ws.member) send(ws, state);
      else if (connections.get(ws.member) === ws) sendView(ws, state);
    }
  }

  function close() {
    clearTimeout(timer);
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
    await invite();
    let pulse = 0;
    // Anchor deadlines to a monotonic clock. A late Windows timer must not slow every later tick.
    let due = performance.now() + RULES.tickMs;
    function advance() {
      const now = performance.now();
      let shouldBroadcast = false;
      // Bound catch-up after a suspended laptop, and send only the newest snapshot.
      if (now - due > 4 * RULES.tickMs) due = now;
      while (now >= due) {
        const placing = room.zoneEnd !== null;
        room.step(due);
        // Publish the exact starting sites before any catch-up movement.
        if (placing && room.zoneEnd === null) {
          broadcast();
          shouldBroadcast = false;
          pulse = 0;
        }
        due += RULES.tickMs;
        if (++pulse % 2 === 0) shouldBroadcast = true;
      }
      timer = setTimeout(advance, Math.max(1, Math.ceil(due - performance.now())));
      if (shouldBroadcast && sockets.clients.size) broadcast();
    }
    timer = setTimeout(advance, RULES.tickMs);
    heartbeat = setInterval(() => {
      for (const ws of sockets.clients) {
        if (!ws.active) { ws.terminate(); continue; }
        ws.active = false;
        ws.ping();
      }
    }, 5000);
    return {get url() { return origin + path; }, local, screen:'ws://' + display.host + '/screen',
      restart:() => nextRound(key), close};
  } catch (error) {
    close();
    throw error;
  }
}
