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
let choosing = false, canAugment = false, allowBots = false;
// Where each fighter was drawn when the newest state arrived, to glide from there.
let glide = new Map(), arrived = 0;
let ws, rules, me, roomKey, info, nicknames = {}, frame, seq = 0, confirmed = 0, active = false;
let reconnect, attempt = 0, lastUpdate, stopped = false;
let sent = 0, fast = 0, lastInput = 0;

function label(id, value) {
  if ($(id).textContent !== String(value)) $(id).textContent = value;
}

function status(text, online = false) {
  label('connection', text);
  $('connection').classList.toggle('online', online);
}

function enable(value, allowAugment = false) {
  active = value;
  canAugment = allowAugment;
  for (const button of buttons) button.disabled = !value;
  if (!wall && !canAugment) {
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
      if (!canAugment || choosing || ws.readyState !== WebSocket.OPEN) return;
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
  $('augment').disabled = !canAugment || choosing || !!selected || !augments.size;
  $('augment').classList.toggle('chosen', !!selected);
  label('augmentName', selected ? selected.name : choosing ? '선택 확인 중' : '문파 선택');
  label('augmentEffect', selected ? ({hwasan:'선회 연타',shaolin:'직선 넉백',tang:'범위 중독'})[id] : '첫 증강');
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
  const stunned = player.stunUntil>frame.tick;
  label('current', stunned ? '기절 중' : names[player.mode] + ' 중');
  for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.mode === player.mode));
  const remaining = Math.ceil(((frame.evadeReady ?? 0) - frame.tick) * rules.tickMs / 1000);
  $('evadeTime').parentElement.disabled = !active || stunned || remaining > 0;
  label('evadeTime', remaining > 0 ? remaining + '초 후 가능' :
    rules.evadeSeconds + '초 · 쿨 ' + rules.evadeCooldownSeconds + '초');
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

const credits = $('credits');
credits.innerHTML = `
  <h2 lang="en">CREDIT</h2>
  <h3>기획</h3>
  <p>김효장 이수성</p>
  <h3>프로그래밍</h3>
  <p>박민영</p>
  <h3>아트</h3>
  <p><span>오지현 백하은</span> <span>박진우 신수현</span></p>
  <form method="dialog"><button>닫기</button></form>`;
$('openCredits').addEventListener('click', () => {
  // Keep the host's QR code and start button available beside the roster.
  if (wall) credits.show();
  else credits.showModal();
});

if (wall) {
  $('fill').addEventListener('click', () => {
    if (frame?.canJoin && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({type:'fill', key:roomKey}));
    }
  });
  $('start').addEventListener('click', () => {
    if (frame?.phase === 'waiting' && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({type:'start', key:roomKey}));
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
  for (const input of [$('nickname'), $('victoryLine')]) {
    input.addEventListener('input', event => {
      if (!event.isComposing) saveProfile();
    });
    input.addEventListener('compositionend', saveProfile);
    input.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.isComposing) return;
      if (input === $('nickname')) $('victoryLine').focus();
      else input.blur();
    });
  }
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
    if (!from || !to || from.augment !== 'hwasan') continue;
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
}

// States arrive every 100 ms. Cover that gap instead of jumping, the camera included.
function position(p) {
  const from = glide.get(p.id);
  const left = from ? Math.max(0, 1 - (performance.now() - arrived) / 100) : 0;
  return {x:p.x + (from?.x - p.x || 0) * left, y:p.y + (from?.y - p.y || 0) * left};
}

// Lay out the focus first, then paint it last so nearby names cannot cover it.
function phoneLabels(players, positions, focusId, r, w, h, top, focusColor) {
  const labels = [];
  const occupied = [{cx:w/2,cy:h/2,half:r+8,height:r+13}];
  for (const p of players) {
    if (!p.hp) continue;
    const {x,y} = positions.get(p.id);
    if (x < -r || x > w+r || y < top-r || y > h-46+r) continue;
    const primary = p.id === focusId;
    const color = primary ? focusColor : '#f1f7ff';
    const font = primary ? 'bold 15px sans-serif' : 'bold 12px sans-serif';
    ctx.font = font;
    const number = '#' + p.id;
    let text = p.nickname || number;
    let cy = Math.max(top+10, y-r-(primary ? 32 : 22));
    const bounds = () => {
      const half = Math.min(w/2-4, ctx.measureText(text).width/2+5);
      const cx = Math.max(half+3, Math.min(w-half-3, x));
      return {half,cx};
    };
    let {half,cx} = bounds();
    const overlaps = (center = cx) => occupied.some(b =>
      Math.abs(b.cy-cy) < b.height+12 && Math.abs(b.cx-center) < b.half+half+2);
    if (!primary && overlaps()) {
      text = number;
      ({half,cx} = bounds());
      if (overlaps()) {
        const side = x < w/2 ? -1 : 1;
        // Try nearby rows as well when several fighters share one position.
        const origin = cy;
        let slot;
        for (const row of [0,-1,1,-2,2,3]) {
          cy = origin + row*22;
          if (cy < top+10 || cy > h-56) continue;
          slot = [0,1,-1,2,-2,3,-3,4,-4].map(i => cx + side*i*(2*half+3))
            .find(center => center >= half && center <= w-half && !overlaps(center));
          if (slot !== undefined) break;
        }
        if (slot === undefined) continue;
        cx = slot;
      }
    }
    occupied.push({cx,cy,half,height:10});
    labels.push({text,font,color,half,cx,cy,primary,x});
  }
  return labels;
}

const hazardName = {rock:'바위',sword:'검',club:'몽둥이'};

function drawHazards(ox,oy,scale,focus) {
  // Extrapolate at most one broadcast interval. Hits and despawns come from the server.
  const tick = frame.tick + Math.min(2,(performance.now()-arrived)/rules.tickMs);
  let warning;
  for (const h of frame.hazards) {
    const progress = Math.min(1,(tick-h.start)/(h.due-h.start));
    const x = ox+h.x*scale, y = oy+h.y*scale;
    ctx.save();
    ctx.translate(x,y);
    let danger;
    if (h.kind==='rock') {
      const radius = h.radius*scale;
      danger = focus && Math.hypot(focus.x-h.x,focus.y-h.y)<=h.radius;
      ctx.beginPath();
      ctx.arc(0,0,radius,0,2*Math.PI);
      ctx.fillStyle = 'rgba(255,35,52,'+(0.22+progress*0.36)+')';
      ctx.fill();
      ctx.strokeStyle = '#ff4857';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0,0,radius*(1-progress),0,2*Math.PI);
      ctx.strokeStyle = '#ffb0a1';
      ctx.stroke();
      // Falling stone and the brief impact share the exact server target.
      const fall = Math.max(0,(progress-0.66)/0.34);
      if (fall>0) {
        ctx.translate(0,-radius*2.5*(1-fall*fall));
        ctx.rotate(-0.45*(1-fall));
        ctx.fillStyle = '#514854';
        ctx.strokeStyle = '#e3c6ab';
        ctx.beginPath();
        ctx.scale(radius,radius);
        ctx.lineWidth = 2/radius;
        ctx.moveTo(-.6,.14); ctx.lineTo(-.46,-.35); ctx.lineTo(.08,-.62);
        ctx.lineTo(.5,-.28); ctx.lineTo(.62,.19); ctx.lineTo(.24,.57);
        ctx.lineTo(-.36,.5); ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#938077';
        ctx.beginPath();
        ctx.moveTo(-.5,.04); ctx.lineTo(-.39,-.29); ctx.lineTo(.07,-.52);
        ctx.lineTo(.27,-.25); ctx.fill();
      }
    } else {
      const dx=h.endX-h.x, dy=h.endY-h.y;
      const len=Math.hypot(dx,dy);
      const along = focus && ((focus.x-h.x)*dx+(focus.y-h.y)*dy)/len;
      danger = focus && along>=0 && along<=len &&
        Math.abs((focus.x-h.x)*dy-(focus.y-h.y)*dx)<=len*h.radius;
      ctx.rotate(Math.atan2(dy,dx));
      const length = len*scale;
      ctx.fillStyle = '#ffcf451f';
      ctx.fillRect(0,-h.radius*scale,length,2*h.radius*scale);
      ctx.strokeStyle = '#ffce4e';
      ctx.lineWidth = 2;
      ctx.setLineDash([8,6]);
      ctx.beginPath(); ctx.moveTo(0,0); ctx.lineTo(length,0); ctx.stroke();
      ctx.setLineDash([]);
      for (const tip of [length*.26,length*.74,length]) {
        ctx.beginPath();
        ctx.moveTo(tip-9,-5); ctx.lineTo(tip,0); ctx.lineTo(tip-9,5); ctx.stroke();
      }
      // Show the selected weapon at the tail before launch.
      ctx.translate(Math.max(0,Math.min(1,(tick-h.due)/h.travel))*length,0);
      const size = Math.max(.7,scale);
      ctx.scale(size,size);
      ctx.fillStyle = '#432519';
      ctx.fillRect(-18,-3,16,6);
      ctx.fillStyle = '#ffd16c';
      ctx.fillRect(-9,-7,4,14);
      ctx.fillStyle = h.kind==='club' ? '#dd9350' : '#edfaff';
      ctx.beginPath();
      if (h.kind==='club') ctx.roundRect(-5,-6,23,12,5);
      else {
        ctx.moveTo(-5,-3); ctx.lineTo(11,-3); ctx.lineTo(20,0);
        ctx.lineTo(11,3); ctx.lineTo(-5,3);
      }
      ctx.fill();
    }
    ctx.restore();
    if (danger && tick<h.due && (!warning || warning.due>h.due)) warning=h;
  }
  return warning;
}

function draw() {
  if (!frame || frame.phase === 'waiting' || frame.phase === 'countdown') return;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const focusId = frame.watching || me;
  const world = new Map(frame.players.map(p => [p.id, position(p)]));
  const focus = wall ? null : world.get(focusId);
  if (!wall && !focus) {
    ctx.clearRect(0,0,w,h);
    return;
  }
  // Tighten the phone view in a duel without dropping the other player's marker.
  const nearest = wall ? 0 : Math.min(rules.sight, ...frame.players
    .filter(p => p.id !== focusId && p.hp)
    .map(p => Math.hypot(world.get(p.id).x - focus.x, world.get(p.id).y - focus.y)));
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
  const positions = new Map([...world].map(([id, p]) => [id, {x:ox + p.x*scale, y:oy + p.y*scale}]));
  const living = frame.players.filter(p => p.hp);
  // In a close fight the two extra lines below each fighter cover other zones.
  const crowded = living.length > (wall ? 16 : 6) || (frame.hazards.length>0 &&
    living.some((p,i)=>living.some((q,j)=>i<j && Math.abs(p.x-q.x)*scale<86 && Math.abs(p.y-q.y)*scale<58)));
  const r = crowded ? 10 : wall ? Math.min(20,Math.max(12,scale * 23)) : Math.min(18, Math.max(10, scale * 18));
  for (const p of frame.players) {
    if (!p.hp || (p.aim < 0 && !p.spraying)) continue;
    const option = augments.get(p.augment);
    if (!option) continue;
    const {x,y} = positions.get(p.id);
    ctx.save();
    ctx.translate(x,y);
    if (p.aim >= 0) {
      ctx.rotate(p.aim*Math.PI/180);
      ctx.fillStyle = crowded ? '#ffae3920' : '#ffae3940';
      ctx.fillRect(0,-option.width*scale/2,option.reach*scale,option.width*scale);
      ctx.fillStyle = '#ffd380';
      ctx.fillRect(0,-1,option.reach*scale,2);
    } else {
      ctx.beginPath();
      ctx.arc(0,0,option.reach*scale,0,2*Math.PI);
      ctx.strokeStyle = crowded ? '#8aff9866' : '#8aff98';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.restore();
  }
  const self = focus && frame.players.find(p => p.id === focusId);
  const warning = drawHazards(ox,oy,scale,self);
  const reach = augments.get(self?.augment)?.reach;
  if (self?.hp && reach && self.aim < 0) {
    ctx.beginPath();
    ctx.arc(w/2, h/2, reach * scale, 0, 2*Math.PI);
    ctx.setLineDash([4,5]);
    ctx.strokeStyle = '#476783'; ctx.stroke();
    ctx.setLineDash([]);
  }
  drawSlashes(ox, oy, scale, r);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const players = wall ? frame.players : [...frame.players].sort((a,b) =>
    Number(b.id === focusId) - Number(a.id === focusId));
  const focusColor = frame.watching ? '#75d6ff' : '#ffdf47';
  const labels = wall ? [] : phoneLabels(players, positions, focusId, r, w, h, top, focusColor);
  for (const p of wall ? players : players.reverse()) {
    if (!p.hp && p.id !== focusId) continue;
    const {x,y} = positions.get(p.id);
    if (!wall && (x < -r || x > w+r || y < top-r || y > h-46+r)) continue;
    const color = p.hp ? colors[p.mode] : '#8898ad';
    ctx.save();
    if (p.mode === 'evade') ctx.globalAlpha = 0.45;
    if (sage.naturalWidth) {
      ctx.imageSmoothingEnabled = false;
      const size = Math.round(r * 2);
      ctx.drawImage(sage, (p.walkFrame ?? 0) * 32, 0, 32, 32,
        Math.round(x-r), Math.round(y-r), size, size);
    } else {
      ctx.beginPath(); ctx.arc(x,y,r,0,2*Math.PI); ctx.fillStyle = color; ctx.fill();
    }
    ctx.restore();
    if (p.stunUntil>frame.tick) {
      ctx.strokeStyle = '#ffda60';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(x,y,r+3,-Math.PI/2,2*Math.PI*(p.stunUntil-frame.tick)*rules.tickMs/1000-Math.PI/2);
      ctx.stroke();
    }
    const tag = '#' + p.id;
    const bw = crowded ? 19 : wall ? 50 : r * 2 + 8;
    ctx.fillStyle = '#070f20'; ctx.fillRect(x-bw/2,y-r-11,bw,4);
    ctx.fillStyle = color; ctx.fillRect(x-bw/2,y-r-11,bw*p.hp/rules.maxHp,4);
    if (crowded && p.augment) {
      ctx.fillStyle = p.augment==='hwasan' ? '#ff9776' : p.augment==='shaolin' ? '#ffd380' : '#59e3ba';
      ctx.fillRect(x+r-3, y-r, 4, 4);
    }
    if (crowded && wall) {
      ctx.fillStyle = '#f1f7ff';
      ctx.font = 'bold 9px sans-serif';
      ctx.fillText(tag, x, y-r-18);
    } else if (!crowded) {
      ctx.font = 'bold ' + (wall ? 14 : 12) + 'px sans-serif';
      ctx.fillStyle = '#f1f7ff';
      if (wall) {
        const title = p.nickname ? p.nickname + ' ' + tag : tag;
        const half = ctx.measureText(title).width/2 + 3;
        const labelY = Math.max(top+8,y-r-38);
        ctx.fillText(title, Math.max(half, Math.min(w-half,x)), labelY);
        ctx.fillStyle = color;
        ctx.fillText(String(p.hp), x, labelY+16);
      }
      ctx.fillStyle = color;
      const status = !p.hp ? '탈락' : p.stunUntil>frame.tick ? '기절' : names[p.mode] + (p.online ? '' : ' · 자동');
      ctx.fillText(!wall && p.hp && p.id !== focusId ? status + ' · ' + p.hp : status,x,y+r+16);
      const selected = augments.get(p.augment);
      if (p.hp && selected) {
        ctx.fillStyle = '#ffd380';
        ctx.fillText(selected.name, x, y+r+34);
      }
    }
  }
  for (const {text,font,color,half,cx,cy,primary,x} of labels.reverse()) {
    ctx.fillStyle = '#081324ed';
    ctx.beginPath();
    ctx.roundRect(cx-half,cy-10,half*2,20,5);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.font = font;
    ctx.fillText(text,cx,cy,half*2-8);
    if (primary) {
      ctx.beginPath();
      ctx.moveTo(x-6,cy+11);
      ctx.lineTo(x+6,cy+11);
      ctx.lineTo(x,cy+18);
      ctx.fill();
    }
  }
  ctx.restore();
  if (wall && living.length<=16 && frame.hazards.length) {
    const first = frame.hazards.find(h=>frame.tick<h.due);
    if (first) {
      const count = frame.hazards.filter(h=>h.batch===first.batch).length;
      const rocks = first.kind==='rock';
      ctx.fillStyle = rocks ? '#ff9197' : '#ffda60';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = 'bold 15px sans-serif';
      const secs = ((first.due-frame.tick)*rules.tickMs/1000).toFixed(1);
      ctx.fillText((rocks ? '바위 낙하 ' + count + '곳' : '무기 발사 ' + count + '개') + '  ·  ' + secs + '초',w/2,top+18);
    }
  }
  if (warning || self?.stunUntil>frame.tick) {
    const stun = self.stunUntil>frame.tick;
    const title = stun ? '기절' : warning.kind==='rock' ? '바위 낙하' : hazardName[warning.kind]+' 발사';
    const seconds = ((stun ? self.stunUntil : warning.due)-frame.tick)*rules.tickMs/1000;
    ctx.fillStyle = !stun && warning.kind==='rock' ? '#b42238' : '#ffda60';
    ctx.beginPath(); ctx.roundRect(w/2-74,31,148,24,8); ctx.fill();
    ctx.fillStyle = !stun && warning.kind==='rock' ? 'white' : '#251d0d';
    ctx.font = 'bold 13px sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(title + '  ' + seconds.toFixed(1) + '초',w/2,43);
  }
  const moving = frame.players.some(p => world.get(p.id).x !== p.x || world.get(p.id).y !== p.y);
  const effects = frame.hazards.length && performance.now()-arrived<100;
  if ((moving || slashes.length || effects) && !animation) {
    animation = requestAnimationFrame(() => {
      animation = 0;
      draw();
    });
  }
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
  label('winner', result.winner ? result.nickname + ' #' + result.winner + ' 우승' : '무승부');
  $('quote').hidden = !result.victoryLine;
  label('quote', result.victoryLine ? '“' + result.victoryLine + '”' : '');
  const hp = result.finalists.slice(0,3).map(p => '#' + p.id + '  ' + p.hp).join('   ·   ');
  const extra = result.finalists.length > 3 ? ' 외 ' + (result.finalists.length-3) + '명' : '';
  label('reason', result.reason === 'survivor' ? '마지막까지 살아남은 현자입니다' :
    (result.reason === 'draw' ? '동시 탈락 · 직전 최고 체력 동률' : '동시 탈락 · 직전 체력으로 결정') +
    '\n탈락 직전 체력   ' + hp + extra);
}

let revision = 0, lastProfile = '', lobbyId;
const nameKey = 'hyunja.lastNickname';

function rememberName(nickname) {
  try {
    if (nickname) localStorage.setItem(nameKey, JSON.stringify({lobbyId,nickname}));
    else localStorage.removeItem(nameKey);
  } catch { /* Storage may be disabled. Manual entry still works. */ }
}

function restoreName() {
  let profile;
  try { profile = JSON.parse(localStorage.getItem(nameKey)); } catch { return; }
  if (!lobbyId || profile?.lobbyId !== lobbyId || typeof profile.nickname !== 'string') return;
  $('nickname').value = profile.nickname;
  saveProfile();
}
function saved(text, ok = false) {
  label('saveStatus', text);
  $('saveStatus').classList.toggle('saved', ok);
}

function showLengths() {
  label('nameLength', $('nickname').value.length + ' / ' + rules.nameLimit);
  label('lineLength', $('victoryLine').value.length + ' / ' + rules.lineLimit);
}

function saveProfile() {
  if (!frame?.editable || ws.readyState !== WebSocket.OPEN) return;
  const profile = {nickname:$('nickname').value, victoryLine:$('victoryLine').value};
  const serialized = JSON.stringify(profile);
  // Some mobile keyboards emit both compositionend and input for the same edit.
  if (serialized === lastProfile) return;
  lastProfile = serialized;
  showLengths();
  saved('저장 중…');
  ws.send(JSON.stringify({type:'profile', ...profile, revision:++revision}));
}

function showLobby(state) {
  const counting = state.phase === 'countdown';
  $('lobby').classList.toggle('counting', counting);
  $('openCredits').hidden = counting;
  label('joined', '참가 확정 ' + state.count + '명' + (state.bots ? ' · 봇 ' + state.bots + '명 포함' : ''));
  label('editing', '입력 중 ' + state.entering + '명');
  label('countdown', counting ? '문파 선택 ' + state.remaining + '초 전' :
    wall ? '참가자 명단' : !state.editable ? '관전 대기 중' : state.registered ? '참가가 확정됐습니다' : '현자의 이름을 지어 주세요');
  if (wall) {
    label('lobbyHint', counting ? '신규 참가는 마감됐습니다. 닉네임과 승리 대사 입력을 마쳐 주세요.' :
      state.notice || (state.bots ? '게임 시작 전까지 새 참가자가 봇 자리를 대신합니다.' :
        '모두 모이면 진행자가 게임을 시작합니다.'));
    const list = $('roster');
    const key = JSON.stringify(state.roster);
    if (list.dataset.roster !== key) {
      list.dataset.roster = key;
      list.replaceChildren(...state.roster.map(p => {
        const item = document.createElement('li');
        const number = document.createElement('b');
        number.textContent = '#' + p.id;
        item.append(number, p.nickname);
        if (!p.online) {
          const offline = document.createElement('small');
          offline.textContent = '자동';
          item.append(offline);
        }
        return item;
      }));
    }
  } else {
    $('profile').hidden = !state.editable;
    const strategy = state.registered && state.required === rules.capacity;
    document.querySelector('.controls').hidden = !strategy;
    enable(strategy, false);
    if (strategy) setMode(state.loadout);
    label('stage', state.editable ? '참가 대기실' : '관전 대기실');
    let hint = state.registered ? '시작 5초 뒤 문파를 고릅니다. 선택 시간은 10초입니다.' :
      '닉네임을 입력하면 참가가 확정됩니다. 승리 대사는 우승할 때만 공개됩니다.';
    if (state.notice) hint = state.notice;
    if (counting) hint = state.registered ? '0초 전까지 승리 대사를 수정할 수 있습니다.' :
      '0초까지 닉네임이 없으면 관전으로 전환됩니다.';
    if (!state.editable) hint = counting ? '참가가 마감됐습니다. 곧 관전할 생존자를 선택할 수 있어요.' :
      '정원이 찼습니다. 전투가 시작되면 생존자를 선택할 수 있어요.';
    label('lobbyHint', hint);
  }
}

function showWall(state) {
  const waiting = state.phase === 'waiting';
  $('invite').hidden = !!state.result;
  $('closed').hidden = !state.result;
  $('next').hidden = !state.result;
  $('fill').hidden = !allowBots || !waiting || state.count === rules.capacity;
  label('bots',state.bots ? '봇 ' + state.bots + '명 포함' : '');
  $('start').hidden = !waiting;
  $('start').disabled = !waiting || state.count < state.required;
  label('start', state.count < state.required ? state.required + '명 모이면 시작 가능' : '게임 시작');
  label('spectators', '관전 ' + state.spectators + '명');
  const action = !state.canJoin ? '관전하기' : '참가하기';
  label('join', ($('link').href.startsWith('https:') ? 'QR로 ' : '이 PC에서 ') + action);
  $('qr').alt = action + ' QR 코드';
  if (!state.result) return;
  label('phase', '경기 종료');
  label('summary', state.count + '명 참가');
  label('note', '다음 경기를 열면 참가자가 새 대기실로 이동합니다.');
}

function showRecord(state, previous) {
  const record = state.record;
  $('stats').hidden = !record;
  if (record) {
    label('personal', '내 현자 #' + me + ' · 전투 기록');
    label('rank', (record.tied ? '공동 ' : '') + record.rank + '위');
    label('duration', record.seconds + '초');
    label('dealt', record.dealt);
    label('received', record.received);
  }
  $('watch').hidden = Boolean(state.result);
  if (state.result) return;
  const list = $('target');
  const ids = state.targets.join(',');
  if (list.dataset.ids !== ids) {
    list.dataset.ids = ids;
    const placeholder = new Option('생존자 선택', '0');
    placeholder.disabled = true;
    list.replaceChildren(placeholder, ...state.targets.map((id,i) =>
      new Option(state.targetNames[i] + '  #' + id, String(id))));
  }
  list.disabled = !state.targets.length;
  if (list.value !== String(state.watching)) list.value = String(state.watching);
  if (state.watching) label('watchHint','관전 중 · 다른 생존자로 전환할 수 있습니다');
  else if (previous?.watching) label('watchHint','관전 대상 탈락 · 다른 생존자를 선택하세요');
  else if (!previous || previous.phase !== 'battle' || (record && !previous.record))
    label('watchHint','관전할 현자를 선택하세요');
}

function update(state) {
  updateSlashes(state);
  const previous = frame;
  // A new spectator target is a camera cut, not a movement.
  glide = new Map(previous && previous.watching === state.watching ? previous.players.map(p => [p.id, position(p)]) : []);
  arrived = performance.now();
  frame = state;
  const lobby = state.phase === 'waiting' || state.phase === 'countdown';
  if (credits.open && state.phase !== 'waiting') credits.close();
  $('lobby').hidden = !lobby;
  if (wall) {
    showWall(state);
    document.querySelector('.log').hidden = lobby;
  } else {
    me = state.selfId;
    document.querySelector('.arena').hidden = lobby;
    document.querySelector('.vitals').hidden = lobby;
  }
  if (lobby) {
    if (!wall && !previous && state.editable && !state.registered && !$('nickname').value) restoreName();
    showLobby(state);
    label('count', '참가 ' + state.count + ' / ' + rules.capacity + '명');
    showOutcome(null);
    return;
  }
  const id = state.watching || me;
  const focus = wall ? null : state.players.find(p => p.id === id);
  const count = wall ? state.players.filter(p => p.hp && p.augment).length : 0;
  const selecting = state.phase === 'selection';
  label('tick', selecting ? (wall ? '문파 확정 ' + count + '명' : '전투 준비') + ' · ' + state.remaining + '초' : '진행 ' + Math.floor(state.tick * rules.tickMs / 1000) + '초' +
    (count ? ' · 문파 ' + count + '명' : ''));
  label('count', '생존 ' + state.alive + ' / ' + state.count + '명');
  label('notice', !wall && !state.watching && !state.result ?
    !me ? '아래 목록에서 관전할 현자를 선택하세요' : state.record ? '탈락했습니다' : '' : '');
  const lines = state.hits.filter(h => wall || h.from === id || h.to === id).slice(wall ? -3 : -2);
  label('hit', lines.reverse().map(h => '#' + h.id + '　' + (hazardName[h.kind] || h.from) + ' → ' + h.to +
    '　−' + h.damage + '　체력 ' + h.hp).join('\n') || (wall ? '최근 타격이 없습니다' : ''));
  showOutcome(state.result);
  if (!wall) {
    const observing = !me || !!state.record;
    label('name', focus ? (state.watching ? '관전 중 · ' : '') + focus.nickname + ' #' + id :
      state.result ? '경기 종료' : '관전 모드');
    const selected = augments.get(focus?.augment);
    $('focusAugment').hidden = !observing || !selected;
    label('focusAugment', selected?.name || '');
    label('hp', focus ? focus.hp + ' / ' + rules.maxHp : '');
    document.querySelector('.track').hidden = !focus;
    $('health').style.width = (100 * (focus?.hp || 0) / rules.maxHp) + '%';
    document.querySelector('.controls').hidden = observing;
    document.querySelector('.records').hidden = !observing || (!me && !!state.result);
    if (observing) {
      if (active || canAugment) enable(false);
      showRecord(state, previous);
    } else {
      enable(!selecting, selecting && !selected);
      setMode(focus);
      showAugment(focus.augment);
      if (selecting) {
        label('current', selected ? '선택 완료 · 시작 대기' : '문파 선택 중');
        label('pickerTime', state.remaining + '초');
        $('pickProgress').value = state.remaining;
        if (!selected && previous?.phase !== 'selection') $('picker').showModal();
      }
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
  socket.binaryType = 'arraybuffer';
  lastUpdate = Date.now();
  socket.onmessage = event => {
    if (socket !== ws) return;
    lastUpdate = Date.now();
    if (typeof event.data !== 'string') {
      update(decodeFrame(event.data, rules, info, nicknames));
      return;
    }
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
        allowBots = msg.allowBots;
        $('qr').src = 'data:image/png;base64,' + msg.qr;
        $('qr').hidden = false;
        $('link').href = msg.url;
        label('link', msg.url);
      } else {
        lobbyId = msg.lobbyId;
        if (msg.nickname) rememberName(msg.nickname);
        lastProfile = '';
        $('nickname').maxLength = rules.nameLimit;
        $('victoryLine').maxLength = rules.lineLimit;
        $('nickname').value = msg.nickname;
        $('victoryLine').value = msg.victoryLine;
        $('nickname').disabled = $('victoryLine').disabled = false;
        showLengths();
        saved(msg.nickname ? '저장 완료 · 참가 확정' : '닉네임을 입력해 주세요', !!msg.nickname);
      }
    } else if (msg.type === 'profileAck' && msg.revision === revision) {
      if (msg.status === 'saved') {
        rememberName(msg.nickname);
        const ready = msg.registered;
        saved(ready ? '저장 완료 · 참가 확정' : '저장 완료 · 닉네임을 입력해 주세요', ready);
      } else {
        lastProfile = '';
        saved(msg.status === 'full' ? '정원이 찼습니다. 이번 경기는 관전할 수 있어요.' : '입력이 마감됐습니다.');
      }
    } else if (msg.type === 'state') update(msg);
    else if (msg.type === 'info') info = msg;
    else if (msg.type === 'names') nicknames = msg.names;
    else if (msg.type === 'augmentAck' && canAugment) {
      choosing = false;
      showAugment(msg.augment);
    } else if (msg.type === 'watchAck' && !msg.accepted) {
      label('watchHint','관전할 수 없습니다. 다른 생존자를 선택하세요.');
    } else if (msg.type === 'ack' && msg.status === 'stunned') {
      pending.delete(msg.rejectedSeq);
      label('current','기절 중');
    } else if (msg.type === 'ack' && msg.status === 'applied' && active) {
      const mine = frame.loadout || frame.players.find(p => p.id === me);
      frame.evadeReady = msg.evadeReady;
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
      $('start').disabled = true;
    } else {
      $('nickname').disabled = $('victoryLine').disabled = true;
      saved('연결이 끊겼습니다.');
    }
    if (!wall && event.code === 4003) {
      stopped = true;
      location.replace(location.href);
      return;
    }
    const reason = {
      4001:'다른 탭에서 참가 중입니다', 4002:'전장 정원이 찼습니다'
    }[event.code];
    if (reason) {
      stopped = true;
      status('연결 종료');
      label('notice', reason);
      if (!wall) saved(reason);
      return;
    }
    status('다시 연결 중');
    label('notice', attempt > 3 ? '서버와 최신 QR 코드를 확인하세요' : '연결 복구 중');
    // A sleeping phone can miss the round-change close frame.
    if (!wall && event.code === 1006) {
      fetch(location.pathname).then(response => {
        if (socket === ws && !stopped && response.redirected) location.replace(response.url);
      }).catch(() => {});
    }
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
