'use strict';
const $ = id => document.getElementById(id);
const wall = Boolean($('invite'));
const buttons = [...document.querySelectorAll('button[data-mode]')];
const names = {attack:'공격', guard:'수비', evade:'회피'};
const colors = {attack:'#ff9776', guard:'#59e3ba', evade:'#95c7ff'};
const canvas = $('map');
const ctx = canvas.getContext('2d');
const sage = new Image();
sage.onload = draw;
sage.src = '/sage.png';
const attack = new Image();
attack.onload = draw;
attack.src = '/attack.png';
const slashMs = 300;
const slashes = [];
let animation = 0;
const pending = new Map();
const augments = new Map();
let choosing = false;
let ws, rules, me, roomKey, frame, seq = 0, confirmed = 0, active = false;
let reconnect, attempt = 0, lastUpdate, stopped = false;
let sent = 0, fast = 0, lastInput = 0;

function label(id, value) {
  if ($(id).textContent !== String(value)) $(id).textContent = value;
}

function status(text, online = false) {
  label('connection', text);
  $('connection').classList.toggle('online', online);
}

function enable(value) {
  active = value;
  for (const button of buttons) button.disabled = !value;
  if (!wall && !value) {
    $('target').disabled = true;
    $('augment').disabled = true;
    $('picker').close();
    choosing = false;
  }
}

function setupAugments() {
  augments.clear();
  for (const option of rules.augments || []) augments.set(option.id, option);
  if (wall) return;
  choosing = false;
  $('choices').replaceChildren(...[...augments.values()].map(option => {
    const button = document.createElement('button');
    button.dataset.choice = option.id;
    const effect = document.createElement('small');
    effect.textContent = option.effect;
    button.append(option.name, effect);
    button.addEventListener('click', () => {
      if (!active || choosing || ws.readyState !== WebSocket.OPEN) return;
      choosing = true;
      $('picker').close();
      showAugment('');
      ws.send(JSON.stringify({type:'augment', choice:option.id}));
    });
    return button;
  }));
}

function showAugment(id) {
  const selected = augments.get(id);
  if (selected && $('picker').open) $('picker').close();
  $('augment').disabled = !active || choosing || !!selected || !augments.size;
  $('augment').classList.toggle('chosen', !!selected);
  label('augmentName', selected ? '증강 · ' + selected.name : choosing ? '선택 확인 중' : '증강 선택');
  label('augmentEffect', selected?.effect || '경기당 1개');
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
  label('current', player.outside ? '복귀 중 · ' + names[player.mode] + ' 선택' : names[player.mode] + ' 중');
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

if (wall) {
  $('fill').addEventListener('click', () => {
    if (frame?.canJoin && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({type:'fill', key:roomKey}));
    }
  });
  $('next').addEventListener('click', () => {
    if (frame?.result && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({type:'next', key:roomKey}));
    }
  });
} else {
  $('augment').addEventListener('click', () => $('picker').showModal());
  $('later').addEventListener('click', () => $('picker').close());
  $('target').addEventListener('change', () => {
    const target = Number($('target').value);
    if (target && frame?.targets.includes(target) && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({type:'watch', target}));
    }
  });
}

// A snapshot repeats recent hits. The first view after joining or switching
// spectators establishes a baseline, and only subsequent hits start a swing.
function updateSlashes(state) {
  if (!frame || state.watching !== frame.watching || state.phase !== 'battle') {
    slashes.length = 0;
    return;
  }
  const now = performance.now();
  const previousId = frame.hits.at(-1)?.id ?? 0;
  let fighters;
  for (const hit of state.hits) {
    if (!hit.from || hit.id <= previousId || hit.tick <= frame.tick) continue;
    const age = (state.tick - hit.tick) * rules.tickMs;
    if (age >= slashMs) continue;
    fighters ??= new Map(state.players.map(p => [p.id,p]));
    const from = fighters.get(hit.from), to = fighters.get(hit.to);
    if (!from || !to) continue;
    const dx = to.x - from.x, dy = to.y - from.y;
    const angle = dx || dy ? Math.atan2(dy,dx) : from.id < to.id ? 0 : Math.PI;
    slashes.push({x:(from.x + to.x)/2, y:(from.y + to.y)/2, angle, start:now-age});
  }
}

function drawSlashes(ox, oy, scale, radius) {
  const now = performance.now();
  const cell = attack.naturalHeight;
  const size = radius * 3;
  for (let i = slashes.length - 1; i >= 0; i--) {
    const slash = slashes[i];
    const progress = (now - slash.start) / slashMs;
    if (progress >= 1) {
      slashes.splice(i,1);
      continue;
    }
    if (!cell) continue;
    const index = Math.floor(progress * (attack.naturalWidth / cell));
    ctx.save();
    ctx.translate(ox + slash.x * scale, oy + slash.y * scale);
    ctx.rotate(slash.angle);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(attack, index*cell, 0, cell, cell, -size/2, -size/2, size, size);
    ctx.restore();
  }
  if (slashes.length && !animation) {
    animation = requestAnimationFrame(() => {
      animation = 0;
      draw();
    });
  }
}

function draw() {
  if (!frame) return;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const focusId = frame.watching || me;
  const focus = wall ? null : frame.players.find(p => p.id === focusId);
  // Tighten the phone view in a duel without dropping the other player's marker.
  const nearest = wall ? 0 : Math.min(rules.sight, ...frame.players
    .filter(p => p.id !== focusId && p.hp)
    .map(p => Math.hypot(p.x - focus.x, p.y - focus.y)));
  const extent = Math.max(115, nearest + 12);
  const scale = wall ? Math.min((w - 70) / rules.width, (h - 100) / rules.height) :
    Math.max(0.2, Math.min(w - 52, h - 148) / (extent * 2));
  const ox = w / 2 - (focus?.x ?? rules.width / 2) * scale;
  const oy = h / 2 - (focus?.y ?? rules.height / 2) * scale + (wall ? 10 : 0);
  ctx.clearRect(0,0,w,h);
  ctx.save();
  ctx.beginPath();
  const top = wall && w > 600 ? 40 : 58;
  ctx.rect(0, top, w, Math.max(0, h - top - 46));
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
  // Draw the unsafe part of the map in a different color, clipped at the arena edges.
  const zone = frame.zone;
  ctx.save();
  ctx.beginPath();
  ctx.rect(ox, oy, rules.width * scale, rules.height * scale);
  ctx.clip();
  ctx.beginPath();
  ctx.rect(ox, oy, rules.width * scale, rules.height * scale);
  ctx.moveTo(ox + (zone.x + zone.radius) * scale, oy + zone.y * scale);
  ctx.arc(ox + zone.x * scale, oy + zone.y * scale, zone.radius * scale, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(169, 60, 63, .34)';
  ctx.fill('evenodd');
  if (zone.radius > 0) {
    ctx.beginPath();
    ctx.arc(ox + zone.x * scale, oy + zone.y * scale, zone.radius * scale, 0, Math.PI * 2);
    ctx.strokeStyle = '#59e3ba';
    ctx.lineWidth = wall ? 3 : 2;
    ctx.stroke();
  }
  ctx.restore();
  const positions = new Map(frame.players.map(p => [p.id, {x:ox + p.x*scale, y:oy + p.y*scale}]));
  const crowded = frame.players.filter(p => p.hp).length > (wall ? 16 : 6);
  const r = crowded ? 10 : wall ? Math.min(20,Math.max(12,scale * 23)) : Math.min(18, Math.max(10, scale * 18));
  if (focus && focus.hp) {
    ctx.beginPath();
    ctx.arc(w/2, h/2, rules.reach * scale, 0, Math.PI * 2);
    ctx.setLineDash([4,5]);
    ctx.strokeStyle = '#476783'; ctx.stroke();
    ctx.setLineDash([]);
  }
  drawSlashes(ox, oy, scale, r);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const p of frame.players) {
    if (!p.hp && p.id !== focusId) continue;
    const {x,y} = positions.get(p.id);
    if (!wall && (x < -r || x > w+r || y < top-r || y > h-46+r)) continue;
    const color = p.hp ? p.outside ? '#ffd380' : colors[p.mode] : '#8898ad';
    if (sage.naturalWidth) {
      ctx.imageSmoothingEnabled = false;
      const size = Math.round(r * 2);
      ctx.drawImage(sage, (p.walkFrame ?? 0) * 32, 0, 32, 32,
        Math.round(x-r), Math.round(y-r), size, size);
    } else {
      ctx.beginPath(); ctx.arc(x,y,r,0,2*Math.PI); ctx.fillStyle = color; ctx.fill();
    }
    if (p.id === focusId) {
      ctx.strokeStyle = '#f2ffff'; ctx.lineWidth = crowded ? 3 : 2;
      ctx.beginPath(); ctx.arc(x,y,r+4,0,2*Math.PI); ctx.stroke();
    }
    const tag = '#' + p.id;
    const bw = crowded ? 19 : wall ? 50 : r * 2 + 8;
    ctx.fillStyle = '#070f20'; ctx.fillRect(x-bw/2,y-r-11,bw,4);
    ctx.fillStyle = color; ctx.fillRect(x-bw/2,y-r-11,bw*p.hp/rules.maxHp,4);
    if (crowded && p.augment) {
      ctx.fillStyle = '#ffd380';
      ctx.fillRect(x+r-3, y-r, 4, 4);
    }
    if (crowded) {
      ctx.fillStyle = '#f1f7ff';
      ctx.font = 'bold 9px sans-serif';
      ctx.fillText(p.id === me ? tag + ' 나' : tag, x, y-r-18);
    } else {
      ctx.font = 'bold ' + (wall ? 14 : 12) + 'px sans-serif';
      ctx.fillStyle = '#f1f7ff';
      ctx.fillText(tag + (p.id === me ? ' 나' : ' · ' + p.hp), x, y-r-22);
      ctx.fillStyle = color;
      ctx.fillText(!p.hp ? '탈락' : p.outside ? '복귀' : names[p.mode] + (p.online ? '' : ' · 자동'),x,y+r+16);
      const selected = augments.get(p.augment);
      if (p.hp && selected) {
        ctx.fillStyle = '#ffd380';
        ctx.fillText(selected.name, x, y+r+34);
      }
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

function showOutcome(result) {
  $('outcome').hidden = !result;
  if (!result) return;
  label('winner', result.winner ? '현자 #' + result.winner + ' 우승' : '무승부');
  const hp = result.finalists.slice(0,3).map(p => '#' + p.id + '  ' + p.hp).join('   ·   ');
  const extra = result.finalists.length > 3 ? ' 외 ' + (result.finalists.length-3) + '명' : '';
  label('reason', result.reason === 'survivor' ? '마지막까지 살아남은 현자입니다' :
    (result.reason === 'draw' ? '동시 탈락 · 직전 최고 체력 동률' : '동시 탈락 · 직전 체력으로 결정') +
    '\n탈락 직전 체력   ' + hp + extra);
}

function showWall(state) {
  $('invite').hidden = !state.canJoin;
  $('closed').hidden = state.canJoin;
  $('next').hidden = !state.result;
  if (state.canJoin) return;
  label('phase', state.result ? '경기 종료' : '참가 마감');
  label('summary', state.result ? state.count + '명 참가' : state.alive + '명 생존');
  label('bots',state.bots ? '모의 참가자 ' + state.bots + '명 포함' : '');
  label('note', state.result ? '다음 경기를 열면 새 QR 코드가 발급됩니다.' :
    state.alive === state.count ? '개인 화면에서 전략과 증강을 선택하세요.' :
    '탈락한 참가자는 휴대폰에서 관전할 현자를 선택하세요.');
}

function showRecord(state, previous) {
  const record = state.record;
  label('personal', '내 현자 #' + me + ' · 전투 기록');
  label('rank', (record.tied ? '공동 ' : '') + record.rank + '위');
  label('duration', record.seconds + '초');
  label('dealt', record.dealt);
  label('received', record.received);
  label('zoneDamage', record.zoneDamage);
  $('watch').hidden = Boolean(state.result);
  if (state.result) return;
  const list = $('target');
  const ids = state.targets.join(',');
  if (list.dataset.ids !== ids) {
    list.dataset.ids = ids;
    const placeholder = new Option('생존자 선택', '0');
    placeholder.disabled = true;
    list.replaceChildren(placeholder, ...state.targets.map(id => new Option('현자 #' + id, String(id))));
  }
  list.disabled = !state.targets.length;
  if (list.value !== String(state.watching)) list.value = String(state.watching);
  if (state.watching) label('watchHint','관전 중 · 다른 생존자로 전환할 수 있습니다');
  else if (previous?.watching) label('watchHint','관전 대상 탈락 · 다른 생존자를 선택하세요');
  else if (!previous?.record) label('watchHint','관전할 현자를 선택하세요');
}

function update(state) {
  updateSlashes(state);
  const previous = frame;
  frame = state;
  const id = state.watching || me;
  const focus = wall ? null : state.players.find(p => p.id === id);
  const count = wall ? state.players.filter(p => p.hp && p.augment).length : 0;
  label('tick', '진행 ' + Math.floor(state.tick * rules.tickMs / 1000) + '초' +
    (count ? ' · 증강 ' + count + '명' : ''));
  const waiting = state.phase === 'waiting';
  const starting = state.phase === 'countdown';
  label('count', waiting && state.required > 2 ? '참가 ' + state.count + ' / ' + state.required + '명' :
    '생존 ' + state.alive + ' / ' + state.count + '명');
  const zone = state.zone;
  const outside = focus?.outside;
  label('zone', waiting || starting ? '' : !zone.radius ? '안전 구역 폐쇄 · 지속 피해' :
    outside ? '구역 밖 · 자동 복귀 중' : zone.startsIn ? '안전 구역 축소 ' + zone.startsIn + '초 전' :
    '안전 구역 축소 중 · 폐쇄까지 ' + zone.closesIn + '초');
  $('zone').classList.toggle('danger', outside || !zone.radius);
  $('notice').classList.toggle('lobby', waiting || starting);
  label('notice', starting ? '전투 시작까지 ' + state.countdown + '초' :
    waiting && state.required > 2 ? (state.required - state.count) + '명 더 모이면 시작합니다' :
    waiting ? '두 명이 모이면 전투가 시작됩니다' :
    state.record && !state.watching && !state.result ? '탈락했습니다' : '');
  const lines = state.hits.filter(h => wall || h.from === id || h.to === id).slice(wall ? -3 : -2);
  label('hit', lines.reverse().map(h => '#' + h.id + '　' + (h.from || '구역') + ' → ' + h.to +
    '　−' + h.damage + '　체력 ' + h.hp).join('\n') || (wall ? '최근 타격이 없습니다' : ''));
  showOutcome(state.result);
  if (wall) showWall(state);
  else {
    label('name', (state.watching ? '관전 중 · 현자 #' : '내 현자  #') + id);
    const selected = augments.get(focus.augment);
    $('focusAugment').hidden = !state.record || !selected;
    label('focusAugment', selected?.name || '');
    label('hp', focus.hp + ' / ' + rules.maxHp);
    $('health').style.width = (100 * focus.hp / rules.maxHp) + '%';
    document.querySelector('.controls').hidden = !!state.record;
    document.querySelector('.records').hidden = !state.record;
    if (state.record) {
      if (active) enable(false);
      showRecord(state, previous);
    } else {
      setMode(focus);
      enable(true);
      showAugment(focus.augment);
    }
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
      setupAugments();
      roomKey = msg.key;
      frame = null;
      me = msg.id;
      attempt = 0;
      confirmed = 0;
      status('연결됨', true);
      if (wall) {
        $('fill').hidden = !msg.allowBots;
        $('qr').src = 'data:image/png;base64,' + msg.qr;
        $('qr').hidden = false;
        $('link').href = msg.url;
        label('link', msg.url);
        label('join', msg.url.startsWith('https:') ? 'QR로 참가' : '이 PC에서만 접속 가능');
      }
    } else if (msg.type === 'state') update(msg);
    else if (msg.type === 'augmentAck' && active) {
      choosing = false;
      showAugment(msg.augment);
    } else if (msg.type === 'watchAck' && !msg.accepted) {
      label('watchHint','관전할 수 없습니다. 다른 생존자를 선택하세요.');
    } else if (msg.type === 'ack' && msg.status === 'applied' && active) {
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
    if (wall) {
      $('next').hidden = true;
      $('fill').hidden = true;
    }
    const reason = {
      4001:'다른 탭에서 참가 중입니다', 4002:'전장 정원이 찼습니다',
      4003:'새 경기 QR을 스캔하세요', 4005:'참가가 마감되었습니다'
    }[event.code];
    if (reason) {
      stopped = true;
      status(event.code === 4003 ? '새 QR로 참가' : '연결 종료');
      label('notice', reason);
      if (event.code === 4003 && frame?.result) label('personal',reason);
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
