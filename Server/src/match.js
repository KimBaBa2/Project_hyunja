import { arenaWidth, arenaHeight, spawn } from './arena.js';
import {
  augments, sword, fist, advanceThrust, tickMs, distance2, assignSects, planMove, expirePoison,
  resolveAttack, guardedDamage, applyPushes
} from './combat.js';

import { Hazards, applyHazardPushes, inSight } from './hazards.js';

// Distances are in world units. All simulation time is counted in server ticks.
export const RULES = Object.freeze({
  width: arenaWidth, height: arenaHeight, sight: 300, capacity: 150, countdownSeconds: 5, customSeconds: 10, selectionRounds: 7, selectionSeconds: 10, nearbyEnemies: 12, augments,
  nameLimit: 12, lineLimit: 60,
  maxHp: 300, tickMs, speed: 5, reach:sword.reach, halfArc:sword.halfArc, windup:sword.windup,
  evadeSeconds: 3, evadeCooldownSeconds: 10
});
const second = 1000 / RULES.tickMs;
const strategies = new Set(['attack', 'guard', 'evade']);

function startEvade(player, tick) {
  player.resumeMode = player.mode;
  player.mode = 'evade';
  player.evadeUntil = tick + RULES.evadeSeconds * second;
  player.evadeReady = tick + RULES.evadeCooldownSeconds * second;
}

export class Match {
  players = [];
  hits = [];
  tickHits = [];
  tick = 0;
  event = 0;
  result = null;

  constructor({fullRoster = false, poisonThreshold = 3, random} = {}) {
    this.hazards = new Hazards(random);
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
    const [x,y] = spawn(index,this.fullRoster,RULES.capacity);
    const player = {
      id: id ?? index + 1, nickname, victoryLine, hp: RULES.maxHp, mode: 'attack', augment: '', cards:[], seq: 0, online: true,
      x, y,
      target:null, turn:1, windup:null, swing:null, punch:null, thrust:null, poison:new Map(), sprayUntil:0, remainder:0,
      walkTicks: 0, ready: 0, watching: 0,
      joined: this.tick, ended: null, rank: 0, tied: false, dealt: 0, environment: 0, stunUntil: 0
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
      if (this.tick < player.stunUntil) return 'stunned';
      if (player.hp !== undefined && this.tick < player.evadeReady) return 'cooldown';
      if (player.mode !== 'evade') startEvade(player, this.tick);
    } else {
      player.mode = message.mode;
      if (player.hp === undefined) player.evadeReady = 0;
    }
    if (player.mode !== 'attack') {
      player.punch = null;
      player.windup = null;
    }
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
    this.tickHits.length = 0;
    const alive = this.players.filter(p => p.hp > 0);
    const moves = [];
    const attacks = [];
    const pushes = new Map();
    for (const p of alive) {
      expirePoison(p,this.tick);
      p.beforeX = p.x;
      p.beforeY = p.y;
      if (this.tick<p.stunUntil) continue;
      let move = planMove(p,alive,RULES);
      if (p.mode==='evade' && (!move || (move[1]===p.x && move[2]===p.y))) {
        move = this.hazards.escape(p,this.tick,RULES);
      }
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
    this.hazards.prune(this.tick);
    for (const p of this.players) {
      const wave = p.thrust;
      if (!wave) continue;
      const start = attacks.length;
      advanceThrust(p,alive,this.tick,attacks,pushes);
      if (p.hp && attacks.length>start) {
        const targets = attacks.slice(start).map(row=>row[1]);
        this.hazards.action(p,targets,this.tick,wave);
      }
    }
    for (const p of alive) {
      if (p.mode !== 'evade' && this.tick>=p.stunUntil) {
        const contacts = resolveAttack(p,alive,this.tick,attacks,pushes,this.poisonThreshold);
        if (contacts) this.hazards.action(p,contacts,this.tick,p.thrust);
      }
      if (p.lastMove !== this.tick) p.walkTicks = 0;
    }
    this.hazards.resolve(this.tick,alive,attacks);
    // Apply guard before the last tick of an evade restores the previous strategy.
    for (const hit of attacks) {
      if (hit[3]!=='rock') hit[2] = guardedDamage(hit[1],hit[2]);
    }
    for (const p of alive) {
      if (p.mode === 'evade' && this.tick >= p.evadeUntil) p.mode = p.resumeMode;
    }
    if (!attacks.length) {
      this.hazards.warnGuards(this.tick,RULES);
      return;
    }
    // No elimination or victory decision until every simultaneous hit has landed.
    const before = new Map(alive.map(p => [p.id, p.hp]));
    for (const [source, target, amount, kind] of attacks) {
      if (!target.hp) continue;
      const damage = Math.min(target.hp,amount);
      target.hp -= damage;
      if (source) source.dealt += damage;
      else target.environment += damage;
      this.tickHits.push({id: ++this.event, tick: this.tick, from: source?.id ?? 0, to: target.id,
        damage, hp: target.hp, ...(kind && {kind})});
    }
    // Preserve the full tick for combat checks, but bound the display history.
    this.hits.push(...this.tickHits);
    if (this.hits.length > RULES.capacity * 2) this.hits.splice(0, this.hits.length - RULES.capacity * 2);
    applyPushes(pushes);
    applyHazardPushes(attacks,RULES);
    this.hazards.prune(this.tick);
    this.hazards.warnGuards(this.tick,RULES);
    const out = alive.filter(p => !p.hp);
    if (!out.length) return;

    const survivors = alive.filter(p => p.hp);
    for (const p of alive) {
      if (!p.target?.hp || !p.hp) p.target = null;
      if (p.poison.size) for (const q of out) p.poison.delete(q);
    }
    for (const p of out) {
      p.punch = null;
      p.windup = null;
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
    if (this.result) this.hazards = new Hazards();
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
      id:p.id, nickname:p.nickname, x:Math.round(p.x), y:Math.round(p.y), hp:p.hp, mode:p.mode, augment:p.augment, hair:p.hair ?? 0, online:p.online, seq:p.seq,
      aim:p.punch ? (Math.round(Math.atan2(p.punch.y,p.punch.x)*180/Math.PI)+360)%360 : -1,
      spraying:p.sprayUntil>this.tick,
      stunUntil:p.hp && !this.result && this.tick<p.stunUntil ? p.stunUntil : 0,
      // All views use the same six-frame cycle, advancing every 100 ms.
      walkFrame: p.hp && !this.result && p.walkTicks ? Math.floor((p.walkTicks - 1) * RULES.tickMs / 100) % 6 : 0,
      bot:p.bot
    }));
    // The next warning can overlap the last 100 ms of a 300 ms blade.
    const swings = [];
    for (const {swing,windup} of this.players) {
      if (swing && this.tick - swing.tick < (swing.thrust ? fist.travel + fist.fade : 300/tickMs))
        swings.push({...swing,x:Math.round(swing.x),y:Math.round(swing.y)});
      if (windup && !this.result)
        swings.push({...windup,x:Math.round(windup.x),y:Math.round(windup.y)});
    }
    return {type:'state', tick:this.tick, count:players.length, swings,
      required:this.required, bots:this.bots,
      phase:this.result ? 'finished' : players.length < this.required ? 'waiting' : 'battle',
      result:this.result, canJoin:this.canJoin,
      alive:players.filter(p => p.hp > 0).length, players,
      hazards:this.hazards.active.map(event=>event.data),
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
  const visible = new Set(players.map(p => p.id));
  const swings = state.swings.filter(s => visible.has(s.from) ||
    (focus && distance2(s,focus) <= (s.thrust ? fist.reach**2 + (fist.width/2)**2 : sword.reach**2)));
  const record = self.rank ? {
    rank:self.rank, tied:self.tied, dealt:self.dealt, environment:self.environment, received:RULES.maxHp - self.hp,
    seconds:Math.floor((self.ended - self.joined) / second)
  } : null;
  const live = !self.hp && !state.result ? state.players.filter(p => p.hp) : [];
  const hazards = focus ? state.hazards.filter(h=>inSight(h,focus,RULES.sight)) : [];
  return {...state, evadeReady:self.evadeReady, hazards, players, hits, swings, watching, targets:live.map(p => p.id),
    targetNames:live.map(p => p.nickname), record};
}
