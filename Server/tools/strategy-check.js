// Compare opening strategies on matched rosters, rotating every player through all three.
import assert from 'node:assert/strict';
import {Match, RULES} from '../src/match.js';
import {choices} from '../src/cards.js';
import {ZoneSelection} from '../src/zones.js';

const modes = ['attack','guard','evade'];
const second = 1000 / RULES.tickMs;
const seeds = 20;
const opening = process.argv[2] === 'hold' ? null : Number(process.argv[2] ?? 3);
const limit = 300;
assert.ok(opening === null || (Number.isInteger(opening) && opening > 0 && opening < limit));
const rng = seed => () => ((seed = (Math.imul(1664525,seed)+1013904223) >>> 0) / 4294967296);
const choose = (match,p,mode) => {
  assert.equal(match.choose(p,{type:'choose',mode,seq:p.seq+1}),'applied');
};

function setup(seed,rotation) {
  const random = rng(50000 + seed*1111);
  const match = new Match({fullRoster:true, random:rng(1030 + seed*23)});
  const groups = Array.from({length:RULES.capacity},(_,i)=>i % modes.length);
  for (let i=groups.length-1; i>0; i--) {
    const j = Math.floor(random()*(i+1));
    [groups[i],groups[j]] = [groups[j],groups[i]];
  }
  for (const group of groups) {
    const p = match.join();
    p.opening = modes[(group+rotation) % modes.length];
    random(); // Preserve the original comparison's per-player timing draw.
  }
  match.assignSects();
  for (const p of match.players) {
    for (let i=1; i<=RULES.selectionRounds; i++) {
      const pool = choices(p,i);
      p.cards.push(pool[Math.floor(random()*pool.length)].id);
    }
    if (p.opening !== 'attack') choose(match,p,p.opening);
  }
  new ZoneSelection().place(match.players,random);
  return match;
}

const rows = Object.fromEntries(modes.map(mode=>[mode,{n:0,damage:0,kills:0,alive10:0,top16:0,wins:0}]));
let finished=0, seconds=0, remaining=0, maxKills=0;
for (let seed=0; seed<seeds; seed++) for (let rotation=0; rotation<modes.length; rotation++) {
  const m = setup(seed,rotation);
  while (!m.result && m.tick<limit*second) {
    if (opening !== null && m.tick===opening*second) {
      for (const p of m.players) if (p.hp && p.mode!=='attack') choose(m,p,'attack');
    }
    m.step();
  }
  if (m.result) {
    finished++;
    seconds += m.tick/second;
  } else remaining += m.players.filter(p=>p.hp).length;
  for (const p of m.players) {
    const row = rows[p.opening];
    row.n++;
    if (p.hp || p.ended > 10*second) row.alive10++;
    row.damage += p.dealt;
    row.kills += p.kills;
    maxKills = Math.max(maxKills,p.kills);
    if (m.result && p.rank<=16) row.top16++;
    if (p.id===m.result?.winner) row.wins++;
  }
}
const rounds = seeds*modes.length;
console.log({opening:opening ?? 'hold',limit,rounds,finished,meanSeconds:finished ? seconds/finished : null,
  meanAliveAtTimeout:finished<rounds ? remaining/(rounds-finished) : null,maxKills});
console.table(modes.map(mode=>{
  const r = rows[mode];
  return {mode,n:r.n,damage:(r.damage/r.n).toFixed(2),kills:(r.kills/r.n).toFixed(3),
    alive10pct:(100*r.alive10/r.n).toFixed(2),
    top16pct:finished===rounds ? (100*r.top16/r.n).toFixed(2) : null,wins:r.wins};
}));
