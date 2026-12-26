'use strict';
const $ = id => document.getElementById(id);
const wall = Boolean($('invite'));
const buttons = [...document.querySelectorAll('button[data-mode]')];
const names = {attack:'공격', guard:'수비', evade:'회피'};
const colors = {attack:'#ff9776', guard:'#59e3ba', evade:'#95c7ff'};
const canvas = $('map');
const ctx = canvas.getContext('2d');
const pending = new Map();
let ws, rules, me, frame, seq = 0, confirmed = 0, active = false;
let reconnect, attempt = 0, lastUpdate, stopped = false;
let sent = 0, fast = 0, lastInput = 0;

function label(id, value) {
  if ($(id).textContent !== value) $(id).textContent = value;
}

function status(text, online = false) {
  label('connection', text);
  $('connection').classList.toggle('online', online);
}

function enable(value) {
  active = value;
  for (const button of buttons) button.disabled = !value;
}

function report() {
  if (!sent) return;
  label('rate', '300 ms 이내  ' + fast + '/' + sent + ' · ' + Math.floor(fast * 100 / sent) + '%');
}

// A request counts once, including when it is lost. Wait for a paint opportunity
// after confirmed state, not the immediate button press animation.
function setMode(player) {
  if (player.seq < confirmed) return;
  confirmed = player.seq;
  seq = Math.max(seq, confirmed);
  label('current', names[player.mode] + ' 중');
  for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.mode === player.mode));
  const start = pending.get(confirmed);
  if (start === undefined) return;
  const id = confirmed;
  pending.delete(id);
  requestAnimationFrame(() => {
    if (!active || confirmed !== id || document.hidden) return;
    requestAnimationFrame(() => {
      const elapsed = performance.now() - start;
      if (elapsed <= 300) fast++;
      label('latency', '최근 확정 ' + Math.ceil(elapsed) + ' ms');
      report();
    });
  });
}

for (const button of buttons) {
  button.addEventListener('pointerdown', () => { lastInput = performance.now(); });
  button.addEventListener('pointercancel', () => { lastInput = 0; });
  button.addEventListener('click', event => {
    if (!active || ws.readyState !== WebSocket.OPEN) return;
    const start = event.detail && lastInput ? lastInput : performance.now();
    lastInput = 0;
    seq++;
    pending.set(seq, start);
    sent++;
    label('latency', '전략 전송 중');
    report();
    ws.send(JSON.stringify({type:'choose', mode:button.dataset.mode, seq}));
  });
}

function draw() {
  if (!frame) return;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const focus = wall ? null : frame.players.find(p => p.id === me);
  // Tighten the phone view in a duel without dropping the other player's marker.
  const nearest = wall ? 0 : Math.min(rules.sight, ...frame.players
    .filter(p => p.id !== me && p.hp)
    .map(p => Math.hypot(p.x - focus.x, p.y - focus.y)));
  const extent = Math.max(115, nearest + 12);
  const scale = wall ? Math.min((w - 70) / rules.width, (h - 100) / rules.height) :
    Math.max(0.2, Math.min(w - 52, h - 148) / (extent * 2));
  const ox = w / 2 - (focus?.x ?? rules.width / 2) * scale;
  const oy = h / 2 - (focus?.y ?? rules.height / 2) * scale + (wall ? 10 : 0);
  ctx.clearRect(0,0,w,h);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 40, w, h - 76);
  ctx.clip();
  const grid = Math.max(16, (wall ? 80 : 40) * scale);
  ctx.fillStyle = '#162b44';
  ctx.fillRect(ox, oy, rules.width * scale, rules.height * scale);
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#203853';
  ctx.beginPath();
  for (let x = ox % grid; x < w; x += grid) { ctx.moveTo(x,0); ctx.lineTo(x,h); }
  for (let y = oy % grid; y < h; y += grid) { ctx.moveTo(0,y); ctx.lineTo(w,y); }
  ctx.stroke();
  ctx.strokeStyle = '#507797';
  ctx.strokeRect(ox, oy, rules.width * scale, rules.height * scale);
  const positions = new Map(frame.players.map(p => [p.id, {x:ox + p.x*scale, y:oy + p.y*scale}]));
  const crowded = frame.players.length > 16;
  const r = crowded ? 8 : wall ? Math.min(20,Math.max(12,scale * 23)) : Math.min(18, Math.max(10, scale * 18));
  if (focus && focus.hp) {
    ctx.beginPath();
    ctx.arc(w/2, h/2, rules.reach * scale, 0, Math.PI * 2);
    ctx.setLineDash([4,5]);
    ctx.strokeStyle = '#476783'; ctx.stroke();
    ctx.setLineDash([]);
  }
  for (const hit of frame.hits) {
    const from = positions.get(hit.from), to = positions.get(hit.to);
    if (!from || !to || frame.tick - hit.tick > 6) continue;
    ctx.strokeStyle = '#ffd380';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(from.x,from.y); ctx.lineTo(to.x,to.y); ctx.stroke();
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const p of frame.players) {
    if (!p.hp && p.id !== me && crowded) continue;
    const {x,y} = positions.get(p.id);
    const color = p.hp ? colors[p.mode] : '#8898ad';
    ctx.beginPath(); ctx.arc(x,y,r,0,2*Math.PI); ctx.fillStyle = color; ctx.fill();
    if (p.id === me) {
      ctx.strokeStyle = '#f2ffff'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x,y,r+4,0,2*Math.PI); ctx.stroke();
    }
    ctx.fillStyle = '#0a1a31';
    ctx.font = 'bold ' + (crowded ? 9 : Math.max(10,r * .9)) + 'px sans-serif';
    ctx.fillText(p.id,x,y);
    const bw = crowded ? 19 : wall ? 50 : r * 2 + 8;
    ctx.fillStyle = '#070f20'; ctx.fillRect(x-bw/2,y-r-11,bw,4);
    ctx.fillStyle = color; ctx.fillRect(x-bw/2,y-r-11,bw*p.hp/rules.maxHp,4);
    if (!crowded || p.id === me) {
      ctx.font = 'bold ' + (wall ? 14 : 12) + 'px sans-serif';
      ctx.fillStyle = '#f1f7ff';
      ctx.fillText(p.id === me ? '나' : String(p.hp), x, y-r-22);
      ctx.fillStyle = color;
      ctx.fillText(!p.hp ? '탈락' : names[p.mode] + (p.online ? '' : ' · 자동'),x,y+r+16);
    }
  }
  ctx.restore();
}

new ResizeObserver(() => {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = canvas.clientWidth * dpr;
  canvas.height = canvas.clientHeight * dpr;
  ctx.setTransform(dpr,0,0,dpr,0,0);
  draw();
}).observe(canvas);

function update(state) {
  frame = state;
  const mine = wall ? null : state.players.find(p => p.id === me);
  label('tick', '진행 ' + Math.floor(state.tick * rules.tickMs / 1000) + '초');
  label('count', '생존 ' + state.alive + ' / ' + state.count + '명');
  label('notice', mine?.hp === 0 ? '탈락했습니다' :
    state.count < 2 ? '두 명이 모이면 전투가 시작됩니다' :
    state.alive < 2 ? '전투 상대를 기다리는 중' : '');
  const lines = state.hits.filter(h => wall || h.from === me || h.to === me).slice(wall ? -3 : -2);
  label('hit', lines.reverse().map(h => '#' + h.id + '　' + h.from + ' → ' + h.to +
    '　−' + h.damage + '　체력 ' + h.hp).join('\n') || (wall ? '최근 타격이 없습니다' : ''));
  if (mine) {
    label('name', '내 현자  #' + me);
    label('hp', mine.hp + ' / ' + rules.maxHp);
    $('health').style.width = (100 * mine.hp / rules.maxHp) + '%';
    setMode(mine);
    enable(mine.hp > 0);
    if (!mine.hp) label('current', '전투 종료');
  }
  draw();
}

function connect() {
  if (stopped) return;
  clearTimeout(reconnect);
  const endpoint = new URL(wall ? '/screen' : location.pathname + '/play', location.href);
  endpoint.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = ws = new WebSocket(endpoint);
  lastUpdate = Date.now();
  socket.onmessage = event => {
    if (socket !== ws) return;
    lastUpdate = Date.now();
    const msg = JSON.parse(event.data);
    if (msg.type === 'welcome') {
      rules = msg.rules;
      me = msg.id;
      attempt = 0;
      confirmed = 0;
      status('연결됨', true);
      if (wall) {
        $('qr').src = 'data:image/png;base64,' + msg.qr;
        $('qr').hidden = false;
        $('link').href = msg.url;
        label('link', msg.url);
        label('join', msg.url.startsWith('https:') ? 'QR로 참가' : '이 PC에서만 접속 가능');
      }
    } else if (msg.type === 'state') update(msg);
    else if (msg.type === 'ack' && msg.status === 'applied') {
      const mine = frame.players.find(p => p.id === me);
      mine.mode = msg.mode;
      mine.seq = msg.seq;
      setMode(mine);
      draw();
    }
  };
  socket.onclose = event => {
    if (socket !== ws) return;
    enable(false);
    pending.clear();
    if (wall) { $('qr').hidden = true; $('link').removeAttribute('href'); label('link', ''); }
    if (!wall) { label('latency', '확정 대기 중'); label('current', '연결 끊김'); }
    if (event.code === 4001 || event.code === 4002) {
      stopped = true;
      status('연결 종료');
      label('notice', event.code === 4001 ? '다른 탭에서 참가 중입니다' : '전장 정원이 찼습니다');
      return;
    }
    status('다시 연결 중');
    label('notice', attempt > 3 ? '서버와 최신 QR 코드를 확인하세요' : '연결 복구 중');
    reconnect = setTimeout(connect, Math.min(4000, 350 * 2 ** attempt++));
  };
}
window.addEventListener('pagehide', () => {
  stopped = true;
  clearTimeout(reconnect);
  ws.close();
});
window.addEventListener('pageshow', event => {
  if (event.persisted) { stopped = false; enable(false); pending.clear(); connect(); }
});
setInterval(() => {
  if (stopped) return;
  if (Date.now() - lastUpdate > 6000 && ws.readyState !== WebSocket.CLOSED) {
    // A mobile network change may leave a half-open socket for minutes.
    enable(false);
    pending.clear();
    status('다시 연결 중');
    ws.close();
    connect();
  }
  for (const [id, start] of pending) {
    if (performance.now() - start > 3000) {
      pending.delete(id);
      label('latency', '확정 표시 누락');
    }
  }
}, 1000);
connect();
