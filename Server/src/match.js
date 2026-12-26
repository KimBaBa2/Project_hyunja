// The same values drive both combat and the descriptions sent to each display.
const power = 2, armor = 1, hastePercent = 30;
const augments = Object.freeze([
  {id:'power', name:'강타', effect:`기본 공격 피해 +${power}`},
  {id:'armor', name:'철벽', effect:`받는 타격 피해 −${armor}`},
  {id:'haste', name:'신속', effect:`이동 속도 +${hastePercent}%`}
]);

// Distances are in world units. All simulation time is counted in server ticks.
export const RULES = Object.freeze({
  width: 960, height: 600, sight: 300, capacity: 150, countdownSeconds: 5, nearbyEnemies: 12, augments,
  nameLimit: 12, lineLimit: 60,
  maxHp: 300, tickMs: 50, reach: 72, halfArc: 85, windup: 2, cooldown: 22, speed: 5,
  evadeSeconds: 3, evadeCooldownSeconds: 10
});
const second = 1000 / RULES.tickMs;
const strategies = new Set(['attack', 'guard', 'evade']);
const distance2 = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
const clamp = (v, max) => Math.min(max - 18, Math.max(18, v));

const arcCos = Math.cos(RULES.halfArc * Math.PI / 180);

function prepareSwing(p, target, tick) {
  const dx = target.x - p.x, dy = target.y - p.y;
  // A coincident target is always in range. Give the visual a stable facing.
  const angle = dx || dy ? Math.atan2(dy, dx) * 180 / Math.PI : p.id < target.id ? 0 : 180;
  return {from:p.id, tick:tick + RULES.windup, x:p.x, y:p.y, angle:Math.round(angle * 100) / 100};
}

function strike(p, swing, alive, attacks) {
  const radians = swing.angle * Math.PI / 180;
  const ux = Math.cos(radians), uy = Math.sin(radians);
  for (const target of alive) {
    if (target === p) continue;
    const dx = target.x - swing.x, dy = target.y - swing.y;
    const d2 = dx * dx + dy * dy;
    // Include the apex and both edges, even with floating point roundoff.
    if (d2 > RULES.reach ** 2 + 1e-9 || dx * ux + dy * uy + 1e-9 < Math.sqrt(d2) * arcCos) continue;
    const base = target.mode === 'guard' ? 2 : 5;
    const damage = base + (p.augment === 'power' ? power : 0) - (target.augment === 'armor' ? armor : 0);
    attacks.push([p, target, Math.max(1, damage)]);
  }
}

function startEvade(player, tick) {
  if (player.swing?.tick > tick) player.swing = null;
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
  result = null;

  constructor({fullRoster = false} = {}) {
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
    // Spread a full roster over the arena center without stacking spawn points.
    const spawnRadius = Math.min(RULES.width, RULES.height) / 2;
    const radius = this.fullRoster
      ? (spawnRadius - 22) * Math.sqrt((index + 0.5) / RULES.capacity)
      : Math.min(60 + (index % 10) * 22, spawnRadius * 0.9);
    const player = {
      id: id ?? index + 1, nickname, victoryLine, hp: RULES.maxHp, mode: 'attack', augment: '', seq: 0, online: true,
      x: !this.fullRoster && index < 2 ? 390 + index * 180 : Math.round(RULES.width / 2 + radius * Math.cos(angle)),
      y: !this.fullRoster && index < 2 ? 300 : Math.round(RULES.height / 2 + radius * Math.sin(angle)),
      walkTicks: 0, ready: this.tick + RULES.cooldown, watching: 0,
      joined: this.tick, ended: null, rank: 0, tied: false, dealt: 0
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
      const mode = modes[bot.id % modes.length];
      if (mode === 'evade') startEvade(bot, this.tick);
      else bot.mode = mode;
      bot.augment = augments[Math.floor(bot.id / modes.length) % augments.length].id;
      this.bots++;
    }
  }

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
    this.tick++;
    const alive = this.players.filter(p => p.hp > 0);
    const moves = [];
    const attacks = [];
    for (const p of alive) {
      // Lock the origin and direction, never the victim list. Resolve before movement.
      if (p.swing && p.swing.tick >= this.tick) {
        if (p.swing.tick === this.tick) {
          strike(p, p.swing, alive, attacks);
          p.ready = this.tick + RULES.cooldown;
        }
        continue;
      }
      const moveSpeed = RULES.speed * (p.augment === 'haste' ? 1 + hastePercent / 100 : 1);
      let target;
      let best = Infinity;
      for (const other of alive) {
        if (other === p) continue;
        const d = distance2(p, other);
        if (d < best) { target = other; best = d; }
      }
      if (!target) continue;
      const distance = Math.sqrt(best);
      const away = p.mode === 'evade';
      if (away || (p.mode === 'attack' && distance > RULES.reach)) {
        const speed = away ? -moveSpeed * 1.16 : moveSpeed;
        const dx = distance ? (target.x - p.x) / distance : (p.id < target.id ? 1 : -1);
        const dy = distance ? (target.y - p.y) / distance : 0;
        moves.push([p, clamp(p.x + dx * speed, RULES.width), clamp(p.y + dy * speed, RULES.height)]);
      } else if (distance <= RULES.reach && this.tick + RULES.windup >= p.ready) {
        p.swing = prepareSwing(p, target, this.tick);
      }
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
      // Resolve the last evade movement before restoring the previous strategy.
      if (p.mode === 'evade' && this.tick >= p.evadeUntil) p.mode = p.resumeMode;
      if (p.lastMove !== this.tick) p.walkTicks = 0;
    }
    if (!attacks.length) return;
    // No elimination or victory decision until every simultaneous hit has landed.
    const before = new Map(alive.map(p => [p.id, p.hp]));
    for (const [source, target, amount] of attacks) {
      if (!target.hp) continue;
      const damage = Math.min(target.hp, amount);
      target.hp -= damage;
      source.dealt += damage;
      this.hits.push({id: ++this.event, tick: this.tick, from: source.id, to: target.id,
        damage, hp: target.hp});
    }
    if (this.hits.length > RULES.capacity * 2) this.hits.splice(0, this.hits.length - RULES.capacity * 2);
    const out = alive.filter(p => !p.hp);
    if (!out.length) return;

    const survivors = alive.filter(p => p.hp);
    for (const p of out) {
      if (p.swing?.tick > this.tick) p.swing = null;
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
      // All views use the same six-frame cycle, advancing every 100 ms.
      walkFrame: p.hp && !this.result && p.walkTicks ? Math.floor((p.walkTicks - 1) * RULES.tickMs / 100) % 6 : 0,
      bot:p.bot
    }));
    // One swing per attacker, including a miss. A future tick means windup.
    const swings = [];
    for (const {swing} of this.players) {
      if (!swing || (this.tick - swing.tick) * RULES.tickMs >= 300 ||
          (this.result && swing.tick > this.tick)) continue;
      swings.push({...swing, x:Math.round(swing.x), y:Math.round(swing.y)});
    }
    return {type:'state', tick:this.tick, count:players.length, swings,
      required:this.required, bots:this.bots,
      phase:this.result ? 'finished' : players.length < this.required ? 'waiting' : 'battle',
      result:this.result, canJoin:this.canJoin,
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
      (ids.has(h.from) && ids.has(h.to)));
  }
  const visible = new Set(players.map(p => p.id));
  const swings = state.swings.filter(s => visible.has(s.from) ||
    (focus && distance2(s,focus) <= RULES.reach ** 2));
  const record = self.rank ? {
    rank:self.rank, tied:self.tied, dealt:self.dealt, received:RULES.maxHp - self.hp,
    seconds:Math.floor((self.ended - self.joined) / second)
  } : null;
  const live = !self.hp && !state.result ? state.players.filter(p => p.hp) : [];
  return {...state, evadeReady:self.evadeReady, players, hits, swings, watching, targets:live.map(p => p.id),
    targetNames:live.map(p => p.nickname), record};
}
