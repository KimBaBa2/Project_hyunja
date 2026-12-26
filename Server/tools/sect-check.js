// Offline comparison: the same 150 starting positions, all in attack mode.
// Count actual damage events, excluding overkill on already defeated targets.
import {Match, RULES} from '../src/match.js';
import assert from 'node:assert/strict';

for (const poisonThreshold of [3,5]) {
  const m = new Match({fullRoster:true,poisonThreshold});
  while (m.canJoin) m.join();
  m.assignSects();
  const tally = new Map(RULES.augments.map(({id})=>[id,{casts:0,hits:0,targets:0}]));
  while (!m.result) {
    assert.ok(m.tick*RULES.tickMs < 600000, 'No result after 10 simulated minutes');
    // Each attack, including a wind-up that later misses, sets exactly one new deadline.
    const previous = m.players.map(p=>p.ready);
    const before = m.event;
    m.step();
    const victims = new Map();
    assert.equal(m.tickHits.length,m.event-before);
    for (const hit of m.tickHits) {
      victims.set(hit.from,(victims.get(hit.from)||0)+1);
    }
    for (const [index,p] of m.players.entries()) {
      const count = victims.get(p.id)||0;
      const stats = tally.get(p.augment);
      if (p.ready!==previous[index]) stats.casts++;
      if (count) stats.hits++;
      stats.targets += count;
    }
  }
  console.log('Poison threshold',poisonThreshold,'duration (s)',m.tick*RULES.tickMs/1000);
  console.table([...tally].map(([sect,{casts,hits,targets}])=>({
    sect,casts,hits,damageRate:(100*hits/casts).toFixed(1)+'%',targetsPerCast:(targets/casts).toFixed(2)
  })));
}
