import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Match, RULES} from '../src/match.js';

const step = (m,n=1) => { while (n--) m.step(); };
function fighter(m,augment,x=400,y=300,mode='attack') {
  return Object.assign(m.join(),{augment,x,y,mode});
}
function choose(m,p,mode) {
  // Isolate weapon timing at fixed ticks. round.test covers the input lock.
  p.modeReady = 0;
  assert.equal(m.choose(p,{type:'choose',mode,seq:p.seq+1}),'applied');
}

test('sword hits once per cycle while circling, locks a tie by ID, chases and drops stealth',()=>{
  const m=new Match(), a=fighter(m,'hwasan');
  const b=fighter(m,'shaolin',470,300,'guard'), c=fighter(m,'shaolin',330,300,'guard');
  m.players.reverse();
  step(m);
  assert.equal(a.target,b);
  assert.notEqual(a.y,300);
  const turn=a.turn;
  c.x=395;
  assert.equal(m.hits.length,0);
  step(m,RULES.windup);
  choose(m,a,'guard');
  step(m);
  assert.equal(a.target,b);
  c.x=300; // Keep b nearest on attack entry to isolate sword timing.
  choose(m,a,'attack');
  c.x=395;
  step(m,4);
  assert.equal(a.target,b);
  assert.equal(a.turn,turn);
  assert.equal(m.hits.length,1);
  step(m);
  assert.deepEqual(m.hits.map(h=>[h.to,h.tick]),[[b.id,3],[b.id,9]]);
  assert.ok(Math.abs(Math.hypot(a.x-b.x,a.y-b.y)-64.8)<0.5);
  b.x=650;
  const before=a.x;
  step(m);
  assert.ok(a.x>before);
  choose(m,b,'evade');
  step(m);
  assert.equal(a.target,c);
  assert.equal(a.ready,13);
});

test('fixed punch ignores the original target leaving and hits the closed rectangle only',()=>{
  const m=new Match(), a=fighter(m,'shaolin');
  const b=fighter(m,'hwasan',450,300,'guard');
  const c=fighter(m,'hwasan',510,322.5,'guard');
  const d=fighter(m,'hwasan',480,277.499,'guard');
  const e=fighter(m,'hwasan',510.01,300,'guard');
  const f=fighter(m,'hwasan',470,277.5,'guard');
  step(m);
  assert.equal(m.snapshot().players[0].aim,0);
  b.y=325;
  step(m,3);
  assert.equal(m.hits.length,0);
  step(m,4);
  assert.deepEqual(m.hits.map(h=>[h.to,h.tick]),[[f.id,7],[c.id,8]]);
  assert.deepEqual([c.x,f.x,d.x,e.x],[546,506,480,510.01]);
  assert.equal(a.ready,21);
  assert.equal(a.punch,null);
});

test('thrust hits each band once, never retargets or damages the trail',()=>{
  const m=new Match(), a=fighter(m,'shaolin');
  const targets=[30,60,100].map(x=>fighter(m,'hwasan',400+x,300,'guard'));
  const late=fighter(m,'hwasan',420,340,'guard');
  step(m,5);
  assert.equal(m.hits.length,0);
  assert.deepEqual(m.snapshot().swings,[{from:a.id,tick:5,x:400,y:300,angle:0,thrust:true}]);
  step(m);
  late.y=300;
  a.y=350;
  choose(m,a,'guard');
  step(m,6);
  assert.deepEqual(m.hits.map(h=>[h.to,h.tick]),targets.map((p,i)=>[p.id,6+i]));
  assert.equal(late.hp,300);
  assert.equal(m.snapshot().swings.length,1);
  step(m);
  assert.equal(m.snapshot().swings.length,0);
});

test('a moving target cannot skip the advancing tip between ticks',()=>{
  const m=new Match(), a=fighter(m,'shaolin');
  const b=fighter(m,'tang',438,300,'guard');
  b.ready=100;
  step(m,6);
  assert.equal(b.hp,300);
  choose(m,b,'attack');
  a.x=300; // The attacker moved away. The released thrust stays at x=400.
  step(m);
  assert.equal(b.hp,273);
  assert.equal(b.x,469);
});

test('evade takes full damage until manually switched to guard',()=>{
  const m=new Match(), a=fighter(m,'shaolin'), b=fighter(m,'hwasan',450,300,'guard');
  step(m);
  choose(m,b,'evade');
  a.punch.due = m.tick+1;
  step(m,3);
  assert.equal(b.hp,273);
  assert.equal(b.mode,'evade');
  choose(m,b,'guard');
  assert.equal(b.mode,'guard');
});

for(const mode of ['guard','evade']) {
  test('interrupt punch on '+mode+' without refunding the cooldown',()=>{
    const m=new Match(), a=fighter(m,'shaolin'), b=fighter(m,'hwasan',455,300,'guard');
    step(m);
    choose(m,a,mode);
    step(m);
    assert.equal(a.punch,null);
    choose(m,a,'attack');
    step(m,5);
    assert.equal(a.ready,21);
    assert.equal(b.hp,300);
    assert.deepEqual(m.snapshot().swings,[]);
  });
}

test('stealth drops the lock but does not prevent a prepared punch or a poison stack',()=>{
  const m=new Match(), a=fighter(m,'shaolin'), b=fighter(m,'hwasan',430,300,'guard');
  const c=fighter(m,'tang',400,335,'guard');
  c.ready=7;
  step(m);
  choose(m,b,'evade');
  step(m,9);
  assert.notEqual(a.target,b);
  assert.equal(b.hp,273);
  assert.equal(c.poison.get(b).count,1);
  assert.equal(m.snapshot().players[2].spraying,true);
});

test('same-tick poison and punch both land before push, even if one dies',()=>{
  for(const reverse of [false,true]) {
    const m=new Match(), a=fighter(m,'shaolin'), b=fighter(m,'tang',480);
    if(reverse) m.players.reverse();
    a.ready=42;
    step(m,48);
    if(reverse) b.hp=27;
    step(m);
    assert.equal(a.hp,reverse ? a.maxHp : 264);
    assert.equal(a.received,36);
    assert.equal(b.hp,reverse ? 0 : 273);
    assert.equal(b.x,reverse ? 480 : 516);
    assert.equal(b.poison.size,0);
    assert.deepEqual(m.hits.map(h=>h.tick),[49,49]);
  }
});

test('two fists add their vectors with a single cap and can cancel one another',()=>{
  for (const opposite of [false,true]) {
    const m=new Match();
    fighter(m,'shaolin',400,280);
    fighter(m,'shaolin',opposite ? 520 : 400,320);
    const b=fighter(m,'hwasan',460,300,'guard');
    // Each fighter faces the target rather than the other puncher.
    m.players[0].target=b;
    m.players[1].target=b;
    step(m,9);
    assert.equal(b.x,opposite ? 460 : 496);
    assert.equal(b.y,300);
    assert.equal(b.hp,279);
  }
});

test('poison is per pair, not per victim. Expiry happens before an equal-time pulse',()=>{
  const m=new Match(), a=fighter(m,'tang'), b=fighter(m,'tang',420);
  const c=fighter(m,'hwasan',460,300,'guard');
  b.ready=37;
  step(m,37);
  assert.deepEqual([a.poison.get(c).count,b.poison.get(c).count,c.hp],[4,1,300]);
  b.ready=67;
  step(m,12);
  assert.deepEqual([a.poison.has(c),b.poison.get(c).count,c.hp],[false,1,286]);
  choose(m,a,'evade');
  step(m,18);
  assert.equal(b.poison.get(c).count,1);
  assert.equal(c.hp,286);
  assert.equal(a.poison.size,0);
  c.hp=1;
  choose(m,a,'attack');
  Object.assign(a,{x:c.x,y:c.y,augment:'hwasan',target:c,ready:0});
  step(m,1+RULES.windup);
  assert.equal(c.hp,0);
  assert.equal(b.poison.has(c),false);
});

test('poison guard interval, range and changing strategy keep the previous deadline',()=>{
  // An arrow from the right pushes the defender toward the poison caster.
  const m=new Match({random:()=>0}), a=fighter(m,'tang'), b=fighter(m,'hwasan',486.4,300,'guard');
  step(m);
  choose(m,a,'guard');
  b.x=487;
  step(m,11);
  assert.equal(a.poison.get(b).count,1);
  b.x=486.4;
  step(m);
  assert.equal(a.ready,33);
  choose(m,a,'attack');
  step(m,19);
  assert.equal(b.environment,5);
  assert.equal(b.hp,295);
  assert.equal(b.x,486.4-18);
  assert.equal(a.dealt,0);
  step(m,25);
  assert.equal(b.hp,281);
  assert.equal(a.dealt,14);
  assert.equal(a.poison.size,0);
});

test('cardless poison deals 36 every five sprays',()=>{
  const m=new Match();
  fighter(m,'tang');
  const b=fighter(m,'hwasan',460);
  b.ready=1000;
  step(m,48);
  assert.equal(b.hp,300);
  step(m);
  assert.equal(b.hp,264);
  step(m,60);
  assert.equal(b.hp,228);
});

test('guard carries fractional damage, no automatic counter on the fifth hit',()=>{
  const m=new Match(), a=fighter(m,'hwasan'), b=fighter(m,'shaolin',464,300,'guard');
  step(m,25+RULES.windup);
  assert.equal(b.hp,288);
  assert.equal(a.hp,300);
  assert.equal(m.hits.length,5);
  assert.equal(a.dealt,12);
});

test('150-player spray is not truncated by the phone visibility limit',()=>{
  const m=new Match({fullRoster:true}), a=fighter(m,'tang');
  while (m.canJoin) fighter(m,'shaolin',450,300,'guard');
  step(m,37);
  assert.equal(a.poison.size,RULES.capacity-1);
  step(m,12);
  assert.equal(a.poison.size,0);
  assert.equal(m.hits.length,149);
  assert.equal(a.dealt,149*14);
});

test('a missed punch costs the full period even when its target disappears',()=>{
  const m=new Match(), a=fighter(m,'shaolin'), b=fighter(m,'hwasan',450,300,'guard');
  step(m);
  b.y=360;
  step(m,4);
  assert.equal(m.hits.length,0);
  assert.equal(m.snapshot().swings[0].thrust,true);
  step(m,15);
  assert.equal(a.punch,null);
  step(m);
  assert.equal(a.punch.due,25);
});

test('dense poison ticks count all damage while bounding the display history',()=>{
  const m=new Match({fullRoster:true});
  while (m.canJoin) fighter(m,'tang',450);
  step(m,49);
  assert.equal(m.tickHits.length,RULES.capacity*Math.ceil(RULES.maxHp/36));
  assert.equal(m.event,m.tickHits.length);
  assert.equal(m.snapshot().hits.length,RULES.capacity*2);
  assert.equal(m.players.reduce((sum,p)=>sum+p.dealt,0),RULES.capacity*RULES.maxHp);
  assert.equal(m.result.reason,'draw');
});

test('two guards can hold without a timeout and resume combat on attack',()=>{
  const m=new Match(), a=fighter(m,'hwasan',400,300,'guard'), b=fighter(m,'shaolin',460,300,'guard');
  step(m,120000/RULES.tickMs);
  assert.deepEqual([m.result,a.hp,b.hp,m.event],[null,300,300,0]);
  choose(m,a,'attack');
  step(m,RULES.windup);
  assert.equal(b.hp,300);
  step(m);
  assert.equal(b.hp,298);
});

test('poison crest uses the maximum, distinguishes expiry, and restores the latest stack after a burst',()=>{
  const m=new Match(), a=fighter(m,'tang'), b=fighter(m,'tang',1100), q=fighter(m,'shaolin',460);
  b.ready=q.ready=999;
  const stage=()=>m.snapshot().players.find(p=>p.id===q.id).poisonStage;
  a.poison.set(q,{count:4,until:1});
  b.poison.set(q,{count:2,until:50});
  assert.equal(stage(),4);
  step(m);
  assert.equal(stage(),2);
  a.poison.set(q,{count:4,until:50});
  a.ready=2;
  step(m);
  assert.equal(stage(),5);
  b.poison.set(q,{count:3,until:9});
  step(m,5);
  assert.equal(stage(),5);
  step(m);
  assert.equal(stage(),3);
  step(m);
  assert.equal(stage(),undefined);
});
