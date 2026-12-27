import {move} from './effects.js';
import { constrain } from './arena.js';
import { distance2, tickMs } from './combat.js';

const second = 1000/tickMs;
const idle = 3*second, radius = 120, rockRadius = 36;
const rockDelay = 1.5*second, rockInterval = 10*second;
const weaponDelay = second, weaponWait = 10*second, longEvade = 20*second;
const prolonged = (p,tick) => p.mode==='evade' && tick-(p.evadeSince ?? 0)>=longEvade;
const speed = 360/second, range = 144, hitRadius = 14;
const inside = (p,g) => distance2(p,g) <= radius**2;
const unit = (x,y) => {
  const length = Math.hypot(x,y);
  return length ? {x:x/length,y:y/length} : {x:1,y:0};
};

const directions = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]]
  .map(([x,y])=>unit(x,y));

function dropSite(p,group) {
  const other = p.target || group;
  const back = unit(p.x-other.x,p.y-other.y);
  return {x:p.x+18*back.x,y:p.y+18*back.y};
}

function weaponPath(target,random,rules) {
  const axis = Math.floor(random()*3);
  const sign = () => random()<0.5 ? -1 : 1;
  const dir = unit(axis===1 ? 0 : sign(),axis===0 ? 0 : sign());
  // Clip along the ray, preserving the diagonal and the original aim point.
  function reach(side) {
    const dx = side*dir.x, dy = side*dir.y;
    return Math.min(range, dx ? ((dx>0 ? rules.width : 0)-target.x)/dx : Infinity,
      dy ? ((dy>0 ? rules.height : 0)-target.y)/dy : Infinity);
  }
  const before = reach(-1), after = reach(1);
  return {kind:random()<0.5?'sword':'club', radius:hitRadius,
    x:target.x-before*dir.x, y:target.y-before*dir.y,
    endX:target.x+after*dir.x, endY:target.y+after*dir.y, travel:(before+after)/speed};
}

// Earliest entry along the swept segment, with stable ties for coincident players.
function firstContact(h,tick,alive) {
  const d = unit(h.endX-h.x,h.endY-h.y);
  const start = Math.max(0,tick-h.due-1)*speed;
  const end = Math.min(tick-h.due,h.travel)*speed;
  let first, best = Infinity;
  for (const p of alive) {
    const dx = p.x-h.x, dy = p.y-h.y;
    const along = dx*d.x+dy*d.y, across = dx*d.y-dy*d.x;
    if (Math.abs(across)>h.radius) continue;
    const span = Math.sqrt(h.radius*h.radius-across*across);
    const entry = Math.max(start,along-span);
    if (entry>end || along+span<start) continue;
    if (entry<best || (entry===best && p.id<first.id)) {
      first = p;
      best = entry;
    }
  }
  return first;
}

export function inSight(h,focus,sight) {
  if (h.kind==='rock') return distance2(h,focus) <= (sight+h.radius)**2;
  const dx=h.endX-h.x, dy=h.endY-h.y;
  const t=Math.max(0,Math.min(1,((focus.x-h.x)*dx+(focus.y-h.y)*dy)/(dx*dx+dy*dy)));
  return distance2(focus,{x:h.x+t*dx,y:h.y+t*dy}) <= (sight+h.radius)**2;
}

// A warning outlives its participants. Only the lightweight, immutable geometry
// is sent to clients. Encounters and their cooldowns stay on this Match.
export class Hazards {
  groups = new Set();
  membership = new Map();
  active = [];
  nextId = 0;

  constructor(random = Math.random) { this.random = random; }

  prune(tick) {
    for (const g of this.groups) {
      for (const [p,last] of g.members) {
        if (p.hp && tick-last<idle && inside(p,g)) continue;
        this.membership.delete(p);
        g.members.delete(p);
      }
      if (g.members.size<3) g.rockAt = Infinity;
      if (!g.members.size) this.groups.delete(g);
    }
  }

  action(p,targets,tick) {
    let g = this.membership.get(p);
    if (!g) {
      if (!targets.length) return;
      // Proximity alone cannot join two fights.
      for (const q of targets) {
        const existing = this.membership.get(q);
        if (existing && inside(p,existing)) { g = existing; break; }
      }
      if (!g) {
        g = {x:p.x,y:p.y,members:new Map(),rockAt:Infinity,rockReady:0,weaponReady:0};
        this.groups.add(g);
      }
      this.membership.set(p,g);
    }
    g.members.set(p,tick);
    for (const q of targets) {
      if (!inside(q,g)) continue;
      const other = this.membership.get(q);
      if (other && other!==g) {
        // A direct attack can connect two local fights, but never import
        // distant fighters or add separate combat durations.
        if (![...other.members.keys()].every(member=>inside(member,g))) continue;
        for (const [member,last] of other.members) {
          g.members.set(member,last);
          this.membership.set(member,g);
        }
        this.groups.delete(other);
        g.rockReady = Math.max(g.rockReady,other.rockReady);
        g.rockAt = Math.max(g.rockReady,Math.min(g.rockAt,other.rockAt));
        g.weaponReady = Math.max(g.weaponReady,other.weaponReady);
        for (const event of this.active) if (event.owner===other) event.owner=g;
      }
      this.membership.set(q,g);
      g.members.set(q,tick);
    }
    if (g.members.size>=3 && g.rockAt===Infinity) {
      g.rockAt = Math.max(g.rockReady,tick+rockInterval);
    }
  }

  warnRocks(g,tick) {
    const due = tick+rockDelay;
    g.rockAt = g.rockReady = due+rockInterval;
    const batch = this.nextId+1;
    for (const p of g.members.keys()) {
      const site = dropSite(p,g);
      const data = {id:++this.nextId,batch,kind:'rock',start:tick,due,...site,radius:rockRadius};
      this.active.push({data,owner:g,center:g});
    }
  }

  warnWeapon(p,tick,rules,batch,owner) {
    if (p.weaponReady===Infinity || (prolonged(p,tick) && tick<p.weaponReady)) return;
    const data = {id:++this.nextId,batch,start:tick,due:tick+weaponDelay,
      ...weaponPath(p,this.random,rules)};
    this.active.push({data,owner,aimedAt:p});
    p.weaponReady = Infinity;
    if (owner) owner.weaponReady = Infinity;
  }

  warn(tick,rules,alive=[]) {
    for (const g of this.groups) {
      if (tick>=g.rockAt) this.warnRocks(g,tick);
      if (g.members.size!==2 || tick<g.weaponReady) continue;
      const batch = this.nextId+1;
      for (const p of g.members.keys()) {
        if (p.mode!=='guard' && p.mode!=='evade') continue;
        this.warnWeapon(p,tick,rules,batch,g);
      }
    }
    // A duel warning above already covers the same player.
    for (const p of alive) {
      if (p.hp && prolonged(p,tick)) this.warnWeapon(p,tick,rules,this.nextId+1);
    }
  }

  resolve(tick,alive,attacks) {
    if (!this.active.length) return;
    const crushed = new Set();
    this.active = this.active.filter(({data:h,owner,center,aimedAt})=>{
      if (tick<h.due) return true;
      if (h.kind==='rock') {
        // Keep the impact visible briefly, including on 100ms display updates.
        if (tick!==h.due) return tick<h.due+6;
        for (const p of alive) {
          if (crushed.has(p) || distance2(p,h)>h.radius**2) continue;
          crushed.add(p);
          const dir = distance2(p,center) ? unit(p.x-center.x,p.y-center.y) : unit(p.x-h.x,p.y-h.y);
          attacks.push([null,p,20,'rock',dir]);
          p.stunUntil = tick+second;
          p.windup = null;
          p.punch = null;
          p.sprayUntil = 0;
          p.walkTicks = 0;
        }
        return true;
      }
      const p = firstContact(h,tick,alive);
      if (!p && tick-h.due<h.travel) return true;
      if (p) attacks.push([null,p,h.kind==='sword'?15:10,h.kind,unit(h.endX-h.x,h.endY-h.y)]);
      // Any surviving projectile below keeps the shared cooldown locked.
      if (aimedAt) aimedAt.weaponReady = prolonged(aimedAt,tick) ? tick+weaponWait : 0;
      if (owner) owner.weaponReady = tick+weaponWait;
      return false;
    });
    for (const {owner,data} of this.active) {
      if (owner && data.kind!=='rock') owner.weaponReady=Infinity;
    }
  }

  // An evade with no live target (or against a wall) would otherwise stand
  // still inside the red warning. Only redirect when normal movement is blocked.
  escape(p,tick,rules) {
    const zones = this.active.filter(({data:h})=>h.kind==='rock' && tick<h.due);
    if (!zones.some(({data:h})=>distance2(p,h)<=h.radius**2)) return;
    const step = rules.speed*1.16;
    // Seek the shortest straight exit from the union, not just one circle:
    // pushing away from alternating overlapping sites would oscillate.
    let exit, shortest = rockDelay+1;
    for (const d of directions) {
      for (let n=1;n<shortest;n++) {
        const [x,y]=constrain(p.x+d.x*step*n,p.y+d.y*step*n);
        if (zones.some(({data:h})=>(x-h.x)**2+(y-h.y)**2<=h.radius**2)) continue;
        shortest = n;
        exit = [p,...constrain(p.x+d.x*step,p.y+d.y*step)];
        break;
      }
    }
    return exit;
  }
}

export function applyHazardPushes(attacks,rules) {
  for (const [,p,,kind,dir] of attacks) {
    if (!p.hp || !dir || kind==='sword') continue;
    const distance = kind==='rock' ? 72 : 36;
    move(p,p.x+dir.x*distance,p.y+dir.y*distance,true);
  }
}
