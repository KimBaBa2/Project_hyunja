// One detector per browser. Use server ticks, never render frames or wall-clock timers.
// update() must also run while muted so unmuting does not replay a backlog.
globalThis.createSfxEvents = function createSfxEvents(play) {
  const skills = new Set(['HU1','HU2','HU3','SU1','SU2','SU3','TU1','TU2','TU3']);
  // Card activations, marks and poison stacks can also carry positive values.
  // Only damage outcomes belong in the attacker's confirmation channel.
  const damageKinds = new Set(['hit','H01','H03','H04','H09','H10','H13','H14',
    'HU1','HU2','HU3','S04','S05','S11','SU1','poison','T04','T05','TU3']);
  const last = new Map();
  let previous, lastHit = 0;

  function reset() {
    previous = undefined;
    last.clear();
    lastHit = 0;
  }

  function phaseChange(frame, before) {
    switch (frame.phase) {
      case 'countdown':
        if (before.phase !== frame.phase || before.remaining !== frame.remaining) play('count');
        break;
      case 'selection':
        if (before.phase !== frame.phase || before.round !== frame.round)
          play(frame.round === 1 ? 'pick' : 'round');
        break;
      case 'zone':
      case 'battle':
        if (before.phase !== frame.phase) play(frame.phase);
        break;
      case 'finished':
        if (before.phase === frame.phase) break;
        if (frame.result?.winner) play('victory', frame);
        else play('result');
        break;
    }
  }

  function update(frame, wall, me) {
    const self = frame.selfId ?? me;
    const {tick, phase, players, hits, cues, swings, hazards, walls} = frame;
    const before = previous;
    if (tick < before?.tick && phase === 'battle' && before.phase === 'battle') return;
    const mine = wall ? null : players.find(p => p.id === self);
    // The strategy acknowledgement edits the app's player object in place.
    previous = wall ? frame : {...frame, selfId:self, players:mine ? [{...mine}] : []};
    if (!before || tick < before.tick || (!wall && (before.selfId !== self ||
        (before.watching || 0) !== (frame.watching || 0)))) {
      last.clear();
      lastHit = hits.at(-1)?.id ?? 0;
      return;
    }
    if (wall) phaseChange(frame, before);
    if (before.phase !== 'battle' || (phase !== 'battle' && phase !== 'finished') ||
        tick <= before.tick || (!wall && (!mine || frame.watching || !before.players[0]?.hp))) return;

    // The server can skip snapshots on slow connections. Sound only the last
    // two 50 ms ticks, even when older hits and cues are still on screen.
    const fresh = when => when > before.tick && when <= tick && tick - when < 2;
    const audible = id => wall || id === self;
    const events = new Set();
    const old = new Map(before.players.map(p => [p.id, p]));
    const skillMoves = new Set();
    const recent = tick - before.tick <= 3;
    const crowded = wall && frame.alive > 16;

    if (wall) {
      if (phase === 'battle' && frame.alive < before.alive) events.add('down');
      for (const h of hazards) {
        if (fresh(h.start)) events.add('warn');
        if (fresh(h.due)) events.add('hazard');
      }
      // A weapon can hit on its launch tick and leave the snapshot immediately.
      for (const h of before.hazards) if (fresh(h.due)) events.add('hazard');
      if (recent && before.walls.some(w => !walls.some(v => v.owner === w.owner))) events.add('wallEnd');
    } else {
      if (!mine.hp && frame.result?.winner !== self && frame.result?.reason !== 'draw') events.add('defeat');
      if (frame.cards?.[5] === 'SU3' && frame.used && !before.used) skillMoves.add(self);
      if (frame.kills > before.kills) events.add('kill');
      // Legacy snapshots have no confirmed counter contacts.
      if (!frame.feedback && frame.cards?.[2] === 'S08' && frame.guardReady > (before.guardReady ?? 0))
        events.add('counter');
    }

    for (const c of cues) {
      if (!fresh(c.start) || !audible(c.owner)) continue;
      if (c.kind === 'SU3') skillMoves.add(c.owner);
      if (c.kind === 'H07Parry') events.add('parry');
      else if (c.kind === 'SU1Finish') events.add('finish');
      else if (c.kind === 'TU3Burst') events.add('burst');
      else if (skills.has(c.kind) && (wall || c.kind !== 'SU3')) events.add(c.kind);
    }
    // HU1's visual cut survives its owner, even when no damage job runs.
    // The cue leaves the snapshot at the cut, so use the preceding warning.
    for (const c of before.cues) {
      if (c.kind === 'HU1' && audible(c.owner) && fresh(c.start + 8)) {
        skillMoves.add(c.owner);
        events.add('slash');
      }
    }
    let followUp = false;
    for (const swing of swings) {
      if (!audible(swing.from) || !fresh(swing.tick)) continue;
      events.add(swing.thrust ? 'fist' : 'sword');
      if (swing.followUp) followUp = true;
    }
    for (const h of hits) {
      if (h.id <= lastHit) continue;
      lastHit = h.id;
      if (!fresh(h.tick) || !(h.damage > 0)) continue;
      if (audible(h.to)) events.add(h.damage >= 20 ? 'heavy' : 'hit');
      // A busy frame can drop a contact from the eight cosmetic records.
      else if (frame.feedback && h.from === self) events.add(h.damage >= 20 ? 'landHeavy' : 'land');
    }

    // Keep the public mix bounded. One confirmation per phone update even if
    // an area attack, echo or poison chain damages several fighters at once.
    let extraPunch = false;
    for (const f of frame.feedback ?? []) {
      if (!fresh(f.tick) || !audible(f.owner)) continue;
      if (f.kind === 'counter') events.add('counter');
      else if (f.kind === 'guard') events.add('guard');
      else if (f.kind === 'S07') events.add('parry');
      else if (f.kind === 'T14' || f.kind === 'evade') events.add('dodge');
      else if (f.kind === 'T07' || f.kind === 'T13' || f.kind === 'T15') events.add('poison');
      else if (['heal','S10','T12','SU2'].includes(f.kind) && f.value > 0) events.add('heal');
      else if (damageKinds.has(f.kind) && f.value > 0 && f.target > 0 && f.target !== f.owner) {
        if (f.kind === 'S05' && !crowded) {
          events.add('fist');
          extraPunch = true;
        }
        if (wall) continue;
        if (f.kind === 'poison' || f.kind === 'T04' || f.kind === 'T05') events.add('venomHit');
        else if (f.value >= 20 || f.kind === 'H04' || f.kind === 'H09') events.add('landHeavy');
        else events.add('land');
      }
    }

    for (const p of players) {
      if (!audible(p.id)) continue;
      const prev = old.get(p.id);
      if (!prev) continue;
      // The personal hit list can truncate to three rows. The compact impact
      // history still distinguishes actual HP loss from full shield absorption.
      const impact = p.impact & 3;
      const older = tick - before.tick > 1 ? p.impact >> 2 : 0;
      const hurt = impact === 2 || older === 2;
      if (hurt) events.add('hit');
      if (impact === 1 || older === 1) events.add('guard');
      if (!recent || !p.hp) continue;
      if (p.spraying && !prev.spraying) events.add('poison');
      if (p.stunUntil > tick && !(prev.stunUntil > before.tick)) events.add('stun');
      if (p.hp > prev.hp) events.add('heal');
      if (p.shield > (prev.shield ?? 0)) {
        events.add('shield');
        // Shaolin receives shields only from a successful S12 counter.
        if (p.augment === 'shaolin') events.add('counter');
      }
      if (skillMoves.has(p.id)) continue;
      if (p.hidden && !prev.hidden) events.add('stealth');
      else if (p.mode === 'evade' && prev.mode !== 'evade') events.add('dodge');
      // Rapid displacement is visible, but its source card is not public.
      else if (!hurt && (p.x-prev.x)**2 + (p.y-prev.y)**2 >= 32**2) events.add('dash');
      else if (p.walkFrame !== prev.walkFrame && (p.walkFrame === 1 || p.walkFrame === 4))
        events.add('step');
    }

    // Collapse a crowd to one representative sound per family. The audio
    // engine owns cross-frame voice limits and prioritises critical cues.
    function emit(key, cooldown = 0, family = key) {
      if (!events.has(key) || tick - (last.get(family) ?? -Infinity) < cooldown) return false;
      last.set(family, tick);
      play(key);
      return true;
    }
    emit('warn', crowded ? 26 : 4);
    emit('hazard', crowded ? 10 : 4);
    for (const key of events) if (skills.has(key)) emit(key);
    emit('slash'); emit('finish'); emit('burst'); emit('wallEnd');
    emit('defeat'); emit('kill'); emit('down', crowded ? 18 : 6);
    emit('stun', crowded ? 14 : 6);
    emit(events.has('counter') ? 'counter' : 'shield', crowded ? 12 : 5, 'shield');
    emit(events.has('heavy') ? 'heavy' : 'hit', crowded ? 8 : 2, 'hit');
    emit(events.has('parry') ? 'parry' : 'guard', crowded ? 8 : 3, 'guard');
    if (!wall && !events.has('kill') && !events.has('defeat')) {
      const strike = events.has('venomHit') ? 'venomHit' : events.has('landHeavy') ? 'landHeavy' : 'land';
      emit(strike, 2, 'land');
    }
    emit('heal', crowded ? 38 : 12);
    if (crowded) {
      // Rotate whatever sects actually attacked, so frequent blades cannot
      // drown out the rarer punches and poison sprays on the shared speaker.
      const attacks = ['sword','fist','poison'].filter(key => events.has(key));
      attacks.sort((a,b) => (last.get(a) ?? -1) - (last.get(b) ?? -1));
      if (attacks.length && emit(attacks[0], 6, 'attack')) last.set(attacks[0], tick);
    } else {
      // Only confirmed H02 cuts and S05 punches bypass the normal gap.
      emit('sword', followUp ? 0 : 4); emit('fist', extraPunch ? 0 : 4); emit('poison', 5);
    }
    for (const key of ['stealth','dodge','dash','step']) {
      if (emit(key, crowded ? 10 : 6, crowded ? 'move' : key)) break;
    }
  }

  return {update, reset};
};
