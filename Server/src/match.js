import {
  augments, tickMs, distance2, assignSects, planMove, expirePoison,
  resolveAttack, guardedDamage, applyPushes
} from './combat.js';

// Distances are in world units. All simulation time is counted in server ticks.
export const RULES = Object.freeze({
  width: 960, height: 600, sight: 300, capacity: 150, countdownSeconds: 5, selectionSeconds: 10, nearbyEnemies: 12, augments,
  nameLimit: 12, lineLimit: 60,
  maxHp: 300, tickMs, speed: 5,
  evadeSeconds: 3, evadeCooldownSeconds: 10,
  zoneRadius: 300, graceSeconds: 10, shrinkSeconds: 60, zoneDamage: 10
});
const second = 1000 / RULES.tickMs;
const grace = RULES.graceSeconds * second;
const closeTick = grace + RULES.shrinkSeconds * second;
const strategies = new Set(['attack', 'guard', 'evade']);

function zoneAt(tick) {
  const remaining = Math.max(0, closeTick - tick);
  return {
    x: RULES.width / 2, y: RULES.height / 2,
    radius: RULES.zoneRadius * Math.min(1, remaining / (closeTick - grace)),
    startsIn: Math.max(0, Math.ceil((grace - tick) / second)),
    closesIn: Math.ceil(remaining / second)
  };
}

function outside(p, zone) {
  return zone.radius === 0 || distance2(p, zone) > zone.radius ** 2;
}

function startEvade(player, tick) {
  player.resumeMode = player.mode;
  player.mode = 'evade';
  player.evadeUntil = tick + RULES.evadeSeconds * second;
  player.evadeReady = tick + RULES.evadeCooldownSeconds * second;
}

export class Match {
  players = [];
  hits = [];
  tick = 0;
  event = 0;
  zone = zoneAt(0);
  result = null;

  constructor({fullRoster = false, poisonThreshold = 3} = {}) {
    // The five-stack comparison is opt-in for simulations, never a client setting.
    if (![3,5].includes(poisonThreshold)) throw new RangeError('Invalid poison threshold');
    this.poisonThreshold = poisonThreshold;
    this.fullRoster = fullRoster;
    this.required = fullRoster ? RULES.capacity : 2;
    this.bots = 0;
  }

  get canJoin() {
    return this.tick === 0 && this.players.length < RULES.capacity;
  }

  join({id, nickname = '', victoryLine = ''} = {}) {
    if (!this.canJoin) return null;
    const index = this.players.length;
    const angle = index * 2.39996;
    // Spread a full roster over the safe disk without stacking spawn points.
    const radius = this.fullRoster
      ? (this.zone.radius - 22) * Math.sqrt((index + 0.5) / RULES.capacity)
      : Math.min(60 + (index % 10) * 22, this.zone.radius * 0.9);
    const player = {
      id: id ?? index + 1, nickname, victoryLine, hp: RULES.maxHp, mode: 'attack', augment: '', seq: 0, online: true,
      x: !this.fullRoster && index < 2 ? 390 + index * 180 : Math.round(this.zone.x + radius * Math.cos(angle)),
      y: !this.fullRoster && index < 2 ? 300 : Math.round(this.zone.y + radius * Math.sin(angle)),
      target:null, turn:1, punch:null, poison:new Map(), sprayUntil:0, remainder:0,
      walkTicks: 0, ready: 0, nextZoneHit: 0, watching: 0,
      joined: this.tick, ended: null, rank: 0, tied: false, dealt: 0, zoneDamage: 0
    };
    this.players.push(player);
    return player;
  }

  fillWithBots(nextId = Math.max(0, ...this.players.map(p => p.id)) + 1) {
    if (!this.fullRoster || !this.canJoin) return;
    const modes = ['attack','guard','evade'];
    while (this.canJoin) {
      const id = nextId++;
      const bot = this.join({id,nickname:'봇 ' + id});
      bot.bot = true;
      const mode = modes[Math.floor(this.bots / augments.length) % modes.length];
      if (mode === 'evade') startEvade(bot, this.tick);
      else bot.mode = mode;
      this.bots++;
    }
  }

  assignSects() { assignSects(this.players); }

  choose(player, message) {
    if (!message || message.type !== 'choose' || Object.keys(message).length !== 3 ||
        !Number.isSafeInteger(message.seq) || message.seq < 1 || !strategies.has(message.mode)) {
      return 'invalid';
    }
    if (player.hp === 0) return 'out';
    if (this.result) return 'finished';
    if (message.seq <= player.seq) return 'stale';
    // Lobby choices can be revised freely. Only the final selection carries into tick zero.
    if (message.mode === 'evade') {
      if (player.hp !== undefined && this.tick < player.evadeReady) return 'cooldown';
      if (player.mode !== 'evade') startEvade(player, this.tick);
    } else {
      player.mode = message.mode;
      if (player.hp === undefined) player.evadeReady = 0;
    }
    if (player.mode !== 'attack') player.punch = null;
    if (player.mode === 'evade') {
      player.sprayUntil = 0;
      for (const p of this.players) if (p.target === player) p.target = null;
    }
    player.seq = message.seq;
    return 'applied';
  }

  augment(player, message) {
    if (message?.type !== 'augment' || Object.keys(message).length !== 2 ||
        !augments.some(option => option.id === message.choice)) return 'invalid';
    if (this.result) return 'finished';
    if (player.hp === 0) return 'out';
    // One immutable slot per fighter per round, independent of strategy sequence numbers.
    if (player.augment) return player.augment === message.choice ? 'duplicate' : 'locked';
    player.augment = message.choice;
    return 'applied';
  }

  watch(player, message) {
    if (this.result || player.hp || message?.type !== 'watch' || Object.keys(message).length !== 2 ||
        !Number.isInteger(message.target) || !this.players.some(p => p.id === message.target && p.hp > 0)) {
      return false;
    }
    player.watching = message.target;
    return true;
  }

  step() {
    if (this.result || this.players.length < this.required) return;
    if (!this.tick && this.players.some(p=>!p.augment)) this.assignSects();
    this.tick++;
    this.zone = zoneAt(this.tick);
    const alive = this.players.filter(p => p.hp > 0);
    const moves = [];
    const attacks = [];
    const zoneHits = [];
    const returning = new Set();
    const pushes = new Map();
    for (const p of alive) {
      expirePoison(p,this.tick);
      if (outside(p, this.zone)) {
        // Return takes priority without overwriting the last accepted strategy.
        returning.add(p);
        p.punch = null;
        p.sprayUntil = 0;
        const d = Math.sqrt(distance2(p, this.zone));
        const fraction = d ? Math.min(1, RULES.speed / d) : 0;
        moves.push([p, p.x + (this.zone.x - p.x) * fraction, p.y + (this.zone.y - p.y) * fraction]);
        // Once closed even the exact center is unsafe. All remaining players take the same pulses.
        const due = this.zone.radius ? this.tick >= p.nextZoneHit : (this.tick - closeTick) % second === 0;
        if (due) {
          zoneHits.push([null, p, RULES.zoneDamage]);
          p.nextZoneHit = this.tick + second;
        }
        continue;
      }
      const move = planMove(p,alive,RULES);
      if (move) moves.push(move);
    }
    for (const [p, x, y] of moves) {
      if (Math.round(x) !== Math.round(p.x) || Math.round(y) !== Math.round(p.y)) {
        p.lastMove = this.tick;
        p.walkTicks++;
      }
      p.x = x;
      p.y = y;
    }
    for (const p of alive) {
      if (!returning.has(p) && p.mode !== 'evade') {
        resolveAttack(p,alive,this.tick,attacks,pushes,this.poisonThreshold);
      }
      if (p.lastMove !== this.tick) p.walkTicks = 0;
    }
    // Keep evade active for every attack on the last tick, regardless of roster order.
    for (const p of alive) {
      if (p.mode === 'evade' && this.tick >= p.evadeUntil) p.mode = p.resumeMode;
    }
    if (!attacks.length && !zoneHits.length) return;
    // No elimination or victory decision until every simultaneous hit has landed.
    const before = new Map(alive.map(p => [p.id, p.hp]));
    for (const [source, target, amount] of [...attacks, ...zoneHits]) {
      if (!target.hp) continue;
      const damage = Math.min(target.hp, source ? guardedDamage(target,amount) : amount);
      target.hp -= damage;
      if (source) source.dealt += damage;
      else target.zoneDamage += damage;
      this.hits.push({id: ++this.event, tick: this.tick, from: source?.id ?? 0, to: target.id,
        damage, hp: target.hp});
    }
    if (this.hits.length > RULES.capacity * 2) this.hits.splice(0, this.hits.length - RULES.capacity * 2);
    applyPushes(pushes,RULES);
    const out = alive.filter(p => !p.hp);
    if (!out.length) return;

    const survivors = alive.filter(p => p.hp);
    for (const p of alive) {
      if (!p.target?.hp || !p.hp) p.target = null;
      if (p.poison.size) for (const q of out) p.poison.delete(q);
    }
    for (const p of out) {
      p.punch = null;
      p.poison.clear();
      p.ended = this.tick;
      p.rank = survivors.length + 1;
      p.tied = out.length > 1;
    }
    if (survivors.length === 1) {
      const winner = survivors[0];
      winner.rank = 1;
      winner.ended = this.tick;
      this.result = {reason:'survivor', winner:winner.id, finalists:[]};
    } else if (survivors.length === 0) {
      const finalists = alive.map(p => ({id:p.id, hp:before.get(p.id)}))
        .sort((a,b) => b.hp - a.hp || a.id - b.id);
      for (const p of alive) {
        p.rank = finalists.findIndex(f => f.hp === before.get(p.id)) + 1;
        p.tied = finalists.filter(f => f.hp === before.get(p.id)).length > 1;
      }
      const draw = finalists[0].hp === finalists[1].hp;
      this.result = {reason:draw ? 'draw' : 'health', winner:draw ? 0 : finalists[0].id, finalists};
    }
    if (this.result?.winner) {
      const winner = alive.find(p => p.id === this.result.winner);
      this.result.nickname = winner.nickname;
      this.result.victoryLine = winner.victoryLine;
    }
    for (const p of this.players) {
      if (p.watching && (this.result || !survivors.some(s => s.id === p.watching))) p.watching = 0;
    }
  }

  snapshot() {
    const players = this.players.map(p => ({
      id:p.id, nickname:p.nickname, x:Math.round(p.x), y:Math.round(p.y), hp:p.hp, mode:p.mode, augment:p.augment, online:p.online, seq:p.seq,
      aim:p.punch ? (Math.round(Math.atan2(p.punch.y,p.punch.x)*180/Math.PI)+360)%360 : -1,
      spraying:p.sprayUntil>this.tick,
      // All views use the same six-frame cycle, advancing every 100 ms.
      walkFrame: p.hp && !this.result && p.walkTicks ? Math.floor((p.walkTicks - 1) * RULES.tickMs / 100) % 6 : 0,
      bot:p.bot, outside:p.hp > 0 && outside(p,this.zone)
    }));
    return {type:'state', tick:this.tick, count:players.length,
      required:this.required, bots:this.bots,
      phase:this.result ? 'finished' : players.length < this.required ? 'waiting' : 'battle',
      zone:this.zone, result:this.result, canJoin:this.canJoin,
      alive:players.filter(p => p.hp > 0).length, players,
      hits:this.hits.filter(hit => this.tick - hit.tick <= 60)};
  }
}

// The server selects the view. Spectating changes only the camera, never the socket owner.
export function nearby(state, self) {
  const target = self.watching && !state.result && state.players.find(p => p.id === self.watching && p.hp);
  const watching = target ? target.id : 0;
  const focus = target || (self.hp !== undefined ? self : null);
  let players, hits;
  if (!focus) {
    players = [];
    hits = [];
  } else if (state.required === RULES.capacity || state.count > 16) {
    // Only the personal display is bounded. The simulator and wall keep all 150.
    const center = state.players.find(p => p.id === focus.id);
    const others = state.players.filter(p => p.hp && p !== center && distance2(p,center) <= RULES.sight ** 2);
    others.sort((a,b) => distance2(a,center) - distance2(b,center) || a.id-b.id);
    players = others.slice(0,RULES.nearbyEnemies);
    players.push(center); // draw the focus last, even when everyone converges
    hits = state.hits.filter(h => h.to === center.id || h.from === center.id).slice(-3);
  } else {
    players = state.players.filter(p => distance2(p, focus) <= RULES.sight ** 2);
    const ids = new Set(players.map(p => p.id));
    hits = state.hits.filter(h => h.to === focus.id || h.from === focus.id ||
      ((!h.from || ids.has(h.from)) && ids.has(h.to)));
  }
  const record = self.rank ? {
    rank:self.rank, tied:self.tied, dealt:self.dealt, received:RULES.maxHp - self.hp,
    zoneDamage:self.zoneDamage, seconds:Math.floor((self.ended - self.joined) / second)
  } : null;
  const live = !self.hp && !state.result ? state.players.filter(p => p.hp) : [];
  return {...state, evadeReady:self.evadeReady, players, hits, watching, targets:live.map(p => p.id),
    targetNames:live.map(p => p.nickname), record};
}
