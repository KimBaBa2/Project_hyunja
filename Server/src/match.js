// World units and balance values for the two-phone demonstration.
export const RULES = Object.freeze({
  width: 960, height: 600, sight: 300, capacity: 150,
  maxHp: 300, tickMs: 50, reach: 72, cooldown: 22, speed: 5
});
const strategies = new Set(['attack', 'guard', 'evade']);
const distance2 = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
const clamp = (v, max) => Math.min(max - 18, Math.max(18, v));

export class Match {
  players = [];
  hits = [];
  tick = 0;
  event = 0;

  join() {
    const index = this.players.length;
    if (index >= RULES.capacity) return null;
    const angle = index * 2.39996;
    const radius = 60 + (index % 10) * 22;
    const player = {
      id: index + 1, hp: RULES.maxHp, mode: 'attack', seq: 0, online: true,
      x: index < 2 ? 390 + index * 180 : Math.round(480 + radius * Math.cos(angle)),
      y: index < 2 ? 300 : Math.round(300 + radius * Math.sin(angle)),
      ready: this.tick + RULES.cooldown
    };
    this.players.push(player);
    return player;
  }

  choose(player, message) {
    if (!message || message.type !== 'choose' || Object.keys(message).length !== 3 ||
        !Number.isSafeInteger(message.seq) || message.seq < 1 || !strategies.has(message.mode)) {
      return 'invalid';
    }
    if (!player.hp) return 'out';
    if (message.seq <= player.seq) return 'stale';
    player.mode = message.mode;
    player.seq = message.seq;
    return 'applied';
  }

  step() {
    this.tick++;
    const alive = this.players.filter(p => p.hp > 0);
    if (alive.length < 2) return;
    // All decisions see the same starting positions. Apply damage only after all moves.
    const attacks = [];
    const moves = [];
    for (const p of alive) {
      let target;
      let best = Infinity;
      for (const other of alive) {
        if (other === p) continue;
        const d = distance2(p, other);
        if (d < best) { target = other; best = d; }
      }
      const distance = Math.sqrt(best);
      const away = p.mode === 'evade';
      if (away || (p.mode === 'attack' && distance > RULES.reach)) {
        const speed = away ? -RULES.speed * 1.16 : RULES.speed;
        const dx = distance ? (target.x - p.x) / distance : (p.id < target.id ? 1 : -1);
        const dy = distance ? (target.y - p.y) / distance : 0;
        moves.push([p, clamp(p.x + dx * speed, RULES.width), clamp(p.y + dy * speed, RULES.height)]);
      } else if (distance <= RULES.reach && this.tick >= p.ready) {
        attacks.push([p, target]);
        p.ready = this.tick + RULES.cooldown;
      }
    }
    for (const [p, x, y] of moves) { p.x = x; p.y = y; }
    for (const [source, target] of attacks) {
      if (!target.hp) continue;
      const damage = Math.min(target.hp, target.mode === 'guard' ? 2 : 5);
      target.hp -= damage;
      this.hits.push({ id: ++this.event, tick: this.tick, from: source.id, to: target.id,
        damage, hp: target.hp });
    }
    if (this.hits.length > RULES.capacity * 2) this.hits.splice(0, this.hits.length - RULES.capacity * 2);
  }

  snapshot() {
    const players = this.players.map(({id, x, y, hp, mode, online, seq}) =>
      ({id, x: Math.round(x), y: Math.round(y), hp, mode, online, seq}));
    return {type: 'state', tick: this.tick, count: players.length,
      alive: players.filter(p => p.hp > 0).length, players,
      hits: this.hits.filter(hit => this.tick - hit.tick <= 60)};
  }
}

// The phone has a local field of view. A personal hit stays visible after a retreat.
export function nearby(state, self) {
  const players = state.players.filter(p => distance2(p, self) <= RULES.sight ** 2);
  const ids = new Set(players.map(p => p.id));
  const hits = state.hits.filter(h => h.to === self.id || h.from === self.id ||
    (ids.has(h.from) && ids.has(h.to)));
  return {...state, players, hits};
}
