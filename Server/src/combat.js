// Server owns targeting and timing. The clients only draw the resolved pose and hits.
const unit = 36;
export const tickMs = 50;
const ticks = ms => ms / tickMs;
const sword = {id:'hwasan', name:'화산파', reach:2*unit, period:ticks(300), damage:6,
  effect:'적 한 명을 선회하며 0.3초마다 피해 6'};
const fist = {id:'shaolin', name:'소림', reach:3*unit, width:unit, period:ticks(1200), damage:24,
  effect:'0.3초 조준 후 직선 피해 24와 밀어내기'};
const fan = {id:'tang', name:'사천당가', reach:2.4*unit, period:ticks(600), damage:36,
  effect:'주변에 독을 뿌려 3중첩마다 피해 36'};
export const augments = Object.freeze([sword, fist, fan]);
const orbitRadius = 1.8 * unit;
const expiry = ticks(1500);
const epsilon = 1e-8;
export const distance2 = (a,b) => (a.x-b.x)**2 + (a.y-b.y)**2;
export const clamp = (v,max) => Math.min(max-18,Math.max(18,v));

export function assignSects(players) {
  const counts = augments.map(({id})=>players.filter(p=>p.augment===id).length);
  for (const p of players) {
    if (p.augment) continue;
    const index = counts.indexOf(Math.min(...counts));
    p.augment = augments[index].id;
    counts[index]++;
  }
}

function acquire(p, alive) {
  if (p.target?.hp && p.target.mode !== 'evade') return p.target;
  let nearest = null, best = Infinity;
  for (const other of alive) {
    if (other === p || other.mode === 'evade') continue;
    const d = distance2(p,other);
    if (d < best || (d === best && other.id < nearest.id)) {
      nearest = other;
      best = d;
    }
  }
  p.target = nearest;
  if (nearest) p.turn = (p.id + nearest.id) % 2 ? 1 : -1;
  return nearest;
}

function direction(p,target) {
  const distance = Math.sqrt(distance2(p,target));
  return distance ? {x:(target.x-p.x)/distance,y:(target.y-p.y)/distance,distance}
    : {x:p.id < target.id ? 1 : -1,y:0,distance};
}

// Compute all destinations from pre-move positions, including for orbiting fighters.
export function planMove(p,alive,rules) {
  const target = acquire(p,alive);
  if (!target || p.mode==='guard' || p.punch) return;
  const {x,y,distance} = direction(p,target);
  let forward = Math.min(rules.speed,distance), sideways = 0;
  if (p.mode==='evade') {
    forward = -rules.speed*1.16;
  } else if (p.augment===sword.id && distance<=sword.reach) {
    // Reserve sideways movement even when first entering reach or sharing a spawn point.
    const maxRadial = rules.speed * 0.8;
    forward = Math.max(-maxRadial,Math.min(maxRadial,distance-orbitRadius));
    sideways = p.turn*Math.sqrt(rules.speed**2-forward**2);
  } else {
    const reach = p.augment===sword.id ? sword.reach : p.augment===fist.id ? fist.reach : fan.reach;
    if (distance<=reach) return;
  }
  return [p,clamp(p.x+x*forward-y*sideways,rules.width),clamp(p.y+y*forward+x*sideways,rules.height)];
}

function strike(p,alive,attacks,pushes) {
  const {x,y} = p.punch;
  p.punch = null;
  const targets = [];
  for (const q of alive) {
    if (p===q) continue;
    const dx = q.x-p.x, dy = q.y-p.y;
    const along = dx*x + dy*y, across = Math.abs(dy*x - dx*y);
    if (along < -epsilon || along > fist.reach+epsilon || across > fist.width/2+epsilon) continue;
    targets.push(q);
    attacks.push([p,q,fist.damage]);
    const sum = pushes.get(q) || {x:0,y:0};
    sum.x += x;
    sum.y += y;
    pushes.set(q,sum);
  }
  return targets; // A released punch counts once, even on a miss.
}

// Stacks live on the attacker. Expiration runs even during evade.
export function expirePoison(p,tick) {
  for (const [target,stack] of p.poison) {
    if (stack.until <= tick) p.poison.delete(target);
  }
}

// Return contacts for one executed action. Damage rows alone miss poison stacks
// and would count a single multi-target attack more than once.
export function resolveAttack(p,alive,tick,attacks,pushes,threshold) {
  if (p.punch) {
    if (tick>=p.punch.due) return strike(p,alive,attacks,pushes);
    return;
  }
  if (tick<p.ready) return;
  const target = p.target;
  if (p.augment===fan.id) {
    const targets = [];
    for (const q of alive) {
      if (q===p || distance2(p,q)>fan.reach**2+epsilon) continue;
      targets.push(q);
      const count = (p.poison.get(q)?.count || 0)+1;
      if (count===threshold) {
        attacks.push([p,q,threshold===5 ? 60 : fan.damage]);
        p.poison.delete(q);
      } else {
        p.poison.set(q,{count,until:tick+expiry});
      }
    }
    if (targets.length) {
      p.ready = tick+(p.mode==='guard' ? ticks(1000) : fan.period);
      p.sprayUntil = tick+ticks(200);
      return targets;
    }
  } else if (p.mode==='attack' && target && target.mode!=='evade') {
    if (p.augment===sword.id && distance2(p,target)<=sword.reach**2+epsilon) {
      attacks.push([p,target,sword.damage]);
      p.ready = tick+sword.period;
      return [target];
    } else if (p.augment===fist.id && distance2(p,target)<=fist.reach**2+epsilon) {
      const {x,y} = direction(p,target);
      p.punch = {x,y,due:tick+ticks(300)};
      p.ready = tick+fist.period;
    }
  }
}

export function applyPushes(pushes,rules) {
  for (const [p,{x,y}] of pushes) {
    if (!p.hp) continue;
    const scale = unit/Math.max(1,Math.hypot(x,y));
    p.x = clamp(p.x+x*scale,rules.width);
    p.y = clamp(p.y+y*scale,rules.height);
  }
}

// Carry fifths of a hit so that many small guarded hits lose no more to rounding.
export function guardedDamage(p,amount) {
  if (p.mode!=='guard') return amount;
  const fifths = 2*amount+p.remainder;
  p.remainder = fifths%5;
  return Math.floor(fifths/5);
}
