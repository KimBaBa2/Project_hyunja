import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Match, RULES, nearby} from '../src/match.js';
import '../public/frame.js';
import {constrain} from '../src/arena.js';

function fixture(n=3,random=()=>0.4) {
  const game = new Match({random});
  for (let i=0; i<n; i++) Object.assign(game.join(),{
    x:400+i*30, y:300, mode:'guard', augment:'hwasan',ready:1000
  });
  return [game,...game.players];
}
const advance = (game,count) => { for (let i=0; i<count; i++) game.step(); };
const choose = (m,p,mode) => m.choose(p,{type:'choose',mode,seq:p.seq+1});
const active = m => m.snapshot().hazards;
// Start impact and avoidance tests at the warning, independent of scheduling.
function brawl(m) {
  const [a,b,c] = m.players;
  m.hazards.action(a,[b,c],m.tick);
  const g=m.hazards.membership.get(a);
  m.hazards.warnRocks(g,m.tick);
  return g;
}

test('a third contact starts ten seconds; extra attacks and nearby pairs do not accelerate it',()=>{
  const [m,a,b,c,d,e] = fixture(5), h=m.hazards;
  for (let i=0;i<12;i++) h.action(a,[b],1);
  d.mode=e.mode='attack';
  h.action(d,[e],1);
  assert.equal(h.groups.size,2);
  assert.ok(!h.membership.has(c));
  h.action(b,[a,c],2);
  for (let i=0;i<20;i++) h.action(c,[b],3);
  for (let t=3;t<=202;t++) {
    h.prune(t);
    if (t%50===0) h.action(a,[b,c],t);
    h.warn(t,RULES);
    if (t<202) assert.equal(h.active.length,0);
  }
  assert.equal(h.active.length,3);
  assert.ok(h.active.every(e=>e.data.kind==='rock' && e.data.due===232));
});

test('five fighters get five fixed warnings on both screens, even with a late replacement',()=>{
  const [m,a,b,c,d,e,f]=fixture(6), h=m.hazards;
  f.x=415;
  a.target=b;
  for (let t=0;t<200;t+=40) {
    h.action(a,t<160?[b,c,d,e]:[b,d,e,f],t);
    if (t===160) c.x=600;
    advance(m,40);
  }
  const zones=active(m);
  assert.deepEqual(zones.map(z=>z.x),[382,448,472,538,433]);
  assert.deepEqual(nearby(m.snapshot(),a).hazards,zones);
  assert.ok(zones.every(z=>z.start===200 && z.due===230));
  c.x=420;
  h.action(a,[b,c,d,e],200);
  f.x=600;
  advance(m,29);
  assert.deepEqual(active(m),zones);
});

test('merged fights retain the earlier deadline without bypassing a pending drop',()=>{
  const [m,a,b,c,d,e,f]=fixture(6), h=m.hazards;
  d.x=410; e.x=420; f.x=430;
  h.action(a,[b,c],0);
  h.action(d,[e,f],30);
  h.action(d,[a],40);
  const group=h.membership.get(d);
  assert.equal(group.rockAt,200);
  assert.equal(group.members.size,6);
  for (let t=80;t<=200;t+=40) {
    h.prune(t);
    h.action(d,[a,b,c,e,f],t);
    h.warn(t,RULES);
  }
  assert.equal(h.active.length,6);
  for (const p of [a,b,c,d]) p.x=700;
  h.prune(210);
  assert.equal(group.rockAt,Infinity);
  a.x=400;
  h.action(e,[a],215);
  assert.equal(group.rockAt,430);
  a.x=700;
  h.prune(240);
  a.x=400;
  h.action(e,[a,f],265);
  assert.equal(group.rockAt,465);
});

test('radius 120 is inclusive, inactivity expires at 60 ticks; 4→3 keeps the deadline, 3→2 resets',()=>{
  const [m,a,b,c,d]=fixture(4), h=m.hazards;
  h.action(a,[b,c],0);
  const g=h.membership.get(a);
  d.x=520;
  h.action(d,[a],0);
  assert.equal(g.rockAt,200);
  h.prune(59);
  assert.equal(g.members.size,4);
  d.x+=0.01;
  h.prune(59);
  assert.equal(g.members.size,3);
  assert.equal(g.rockAt,200);
  c.x=540;
  h.prune(59);
  assert.equal(g.rockAt,Infinity);
  c.x=490;
  h.action(c,[b],59);
  assert.equal(g.rockAt,259);
  h.prune(60);
  assert.deepEqual([...g.members.keys()],[b,c]);
  assert.equal(g.rockAt,Infinity);
  h.prune(119);
  assert.equal(h.groups.size,0);
});

test('activity refreshes on poison pulse, slash or released punch, even when it misses',()=>{
  const [m,a,b,c]=fixture();
  Object.assign(a,{augment:'tang',ready:0});
  m.step();
  const g=m.hazards.membership.get(a);
  assert.equal(g.members.get(a),1);
  assert.equal(m.hits.length,0);
  for(let tick=2;tick<=5;tick++){
    a.ready=0;
    m.step();
    assert.equal(m.tickHits.length,tick===5?2:0);
    assert.equal(g.members.get(a),tick);
  }
  Object.assign(a,{augment:'hwasan',mode:'attack',ready:0});
  m.step();
  assert.equal(g.members.get(a),5);
  advance(m,2);
  assert.equal(g.members.get(a),8);
  Object.assign(a,{augment:'shaolin',ready:0,x:400,y:300});
  m.step();
  assert.ok(a.punch);
  choose(m,a,'guard');
  assert.equal(g.members.get(a),8);
  Object.assign(a,{mode:'attack',ready:0});
  m.step();
  b.y=c.y=350;
  advance(m,6);
  assert.equal(m.tickHits.length,0);
  assert.equal(g.members.get(a),14);
});

test('fixed red sites survive departures, hit bystanders once and disperse by 72 with 1s stun',()=>{
  const [m,a,b,c,d]=fixture(4);
  a.x=400; b.x=430; c.x=460; d.x=432;
  const g=brawl(m);
  const zones=active(m);
  assert.equal(zones.length,3);
  assert.equal(new Set(zones.map(h=>h.batch)).size,1);
  assert.ok(zones.filter(h=>Math.abs(h.x-b.x)<36).length>=2);
  b.mode=c.mode='attack';
  b.augment=c.augment='shaolin';
  a.x=160;
  advance(m,29);
  assert.deepEqual(active(m).filter(h=>h.kind==='rock'),zones);
  assert.equal(b.hp,300);
  m.step();
  assert.deepEqual([a.hp,b.hp,c.hp,d.hp],[300,280,280,280]);
  assert.deepEqual([b.x,c.x],[502,532]);
  assert.equal(g.members.has(c),false);
  assert.equal(m.hazards.membership.has(d),false);
  assert.equal(b.environment,20);
  assert.equal(m.tickHits.filter(h=>h.to===b.id).length,1);
  assert.equal(choose(m,b,'evade'),'stunned');
  assert.equal(b.mode,'attack');
  choose(m,b,'attack');
  b.augment='hwasan';
  b.ready=0;
  advance(m,19);
  assert.equal(b.x,502);
  assert.equal(b.dealt,0);
  assert.equal(choose(m,b,'evade'),'stunned');
  m.step();
  assert.ok(b.windup);
  advance(m,2);
  assert.ok(b.dealt>0);
  assert.equal(choose(m,b,'evade'),'applied');
});

test('a rock warning, two guard shots and their independent cooldowns may overlap',()=>{
  const [m,a,b,c]=fixture(), h=m.hazards;
  h.action(a,[b],0);
  m.step();
  const pair=active(m);
  assert.equal(pair.length,2);
  assert.equal(pair[0].due,21);
  assert.notEqual(pair[0].id,pair[1].id);
  assert.equal(pair[0].batch,pair[1].batch);
  assert.deepEqual(pair.map(x=>x.x),[a.x,b.x]);
  advance(m,8);
  const g=brawl(m);
  assert.equal(active(m).length,5);
  choose(m,b,'attack');
  b.augment='shaolin';
  advance(m,12);
  assert.deepEqual(active(m).slice(0,2),pair);
  assert.equal(m.event,0);
  advance(m,8);
  assert.deepEqual([a.hp,b.hp],[294,285]);
  assert.equal(g.weaponReady,229);
  assert.equal(g.rockReady,239);
  assert.equal(active(m).length,3);
  for (const p of [a,b,c]) p.x=220;
  advance(m,10);
  assert.equal(m.event,2);
});

test('continuous combat warns at 200 and 430, with impacts at 230 and 460',()=>{
  const [m,a,b,c]=fixture(), h=m.hazards;
  for (let t=0;t<460;t++) {
    if (t%40===0) h.action(a,[b,c],t);
    if (t===200) a.y=b.y=c.y=370;
    m.step();
    const zones=active(m);
    const start=m.tick>=430 ? 430 : 200;
    const visible=m.tick>=start && m.tick<start+36;
    assert.equal(zones.length,visible ? 3 : 0);
    assert.ok(zones.every(z=>z.start===start && z.due===start+30));
    if (m.tick<460) assert.equal(a.hp,300);
  }
  assert.equal(a.hp,280);
});

test('0/1/2 guarded fighters, not attack count; a shot blocked by C is consumed once',()=>{
  const [m,a,b,c]=fixture(3,()=>0.9);
  a.y=b.y=c.y=RULES.height/2;
  a.mode=b.mode='attack';
  a.augment=b.augment='shaolin';
  m.hazards.action(a,[b],0);
  advance(m,3);
  assert.equal(active(m).length,0);
  choose(m,b,'guard');
  m.step();
  const [shot]=active(m);
  assert.equal(shot.kind,'club');
  assert.equal(shot.due,m.tick+20);
  assert.equal(active(m).length,1);
  c.x=b.x-50; c.y=b.y-50;
  choose(m,a,'guard');
  advance(m,19);
  assert.deepEqual(active(m),[shot]);
  advance(m,7);
  assert.deepEqual([a.hp,b.hp,c.hp],[300,300,296]);
  assert.equal(m.hits[0].kind,'club');
  assert.ok(Math.abs(Math.hypot(c.x-380,c.y-(RULES.height/2-50))-36)<1e-6);
  assert.equal(active(m).length,0);
  assert.equal(m.hazards.membership.has(c),false);
  advance(m,10);
  assert.equal(m.event,1);
});

test('before 20s evading fighters draw one fixed shot each only during a duel, sharing the guard cooldown',()=>{
  for (const mode of ['attack','guard','evade']) {
    const [m,a,b]=fixture(2);
    a.cards=['H02','H06','H07','H10','H15','HU2'];
    b.augment='shaolin';
    choose(m,a,'evade');
    choose(m,b,mode);
    m.step();
    assert.deepEqual(active(m),[]);
    m.hazards.action(b,[a],m.tick);
    m.step();
    const shots=active(m);
    // The fixture always sends vertical swords through the current x coordinates.
    assert.deepEqual(shots.map(h=>h.x),mode==='attack'?[a.x]:[b.x,a.x]);
    assert.ok(shots.every(h=>h.due===m.tick+20 && h.batch===shots[0].batch));
    const x=a.x;
    choose(m,b,'guard');
    advance(m,4);
    assert.notEqual(a.x,x);
    assert.equal(active(m).at(-1).x,x);
    assert.equal(active(m).length,shots.length);
  }
});

test('all six weapon and axis combinations use guard at impact, evading takes full damage',()=>{
  for (const axis of [0,1,2]) for (const club of [false,true]) for (const guard of [false,true]) {
    const rolls=[(axis+.1)/3,0,0,club ? .8 : .1];
    if (axis!==2) rolls.splice(1,1);
    const [m,a,b]=fixture(2,()=>rolls.shift());
    a.y=RULES.height/2;
    b.x=500;
    b.y=a.y+50;
    b.mode='attack'; b.augment='shaolin';
    m.hazards.action(a,[b],0);
    m.step();
    const [h]=active(m);
    assert.equal(h.kind,club?'club':'sword');
    assert.equal(h.x===h.endX,axis===1);
    assert.equal(h.y===h.endY,axis===0);
    if (!guard) choose(m,a,'evade');
    const attacks=[];
    m.hazards.resolve(28,[a],attacks);
    assert.equal(attacks.length,0);
    // Keep the body stationary to isolate the impact/strategy boundary.
    m.tick=28;
    a.root=m.tick+2;
    m.step();
    assert.equal(a.mode,guard?'guard':'evade');
    assert.equal(a.environment,club ? (guard?4:10) : (guard?6:15));
    assert.ok(Math.abs(Math.hypot(a.x-400,a.y-RULES.height/2)-(club?36:0))<1e-6);
  }
});

test('the last projectile starts the wait, guard and evade are targeted again at 200 ticks',()=>{
  const [m,a,b]=fixture(2);
  m.hazards.action(a,[b],0);
  m.step();
  const g=m.hazards.membership.get(a);
  b.x+=30;
  advance(m,28);
  assert.equal(active(m).length,1);
  advance(m,8);
  assert.equal(active(m).length,0);
  assert.equal(g.weaponReady,m.tick+200);
  for (let n=0;n<199;n++) {
    if (n%30===0) m.hazards.action(a,[b],m.tick);
    m.step();
  }
  assert.equal(active(m).length,0);
  choose(m,b,'evade');
  m.step();
  assert.equal(active(m).length,2);
});

test('two weapons can hit one bystander and each deals its own damage',()=>{
  const [m,a,b,c]=fixture();
  a.x=b.x=c.x=480; c.y=365;
  m.hazards.action(a,[b],0);
  advance(m,30);
  assert.deepEqual([a.hp,b.hp,c.hp],[300,300,288]);
  assert.equal(m.hits.length,2);
  assert.equal(m.hazards.membership.has(c),false);
});

test('both guards can be hit without ordinary attacks, no environmental credit on a final draw',()=>{
  const [m,a,b]=fixture(2);
  a.hp=b.hp=5;
  m.hazards.action(a,[b],0);
  advance(m,29);
  assert.equal(m.result.reason,'draw');
  assert.deepEqual([a.environment,b.environment,a.dealt,b.dealt],[5,5,0,0]);
  assert.equal(m.result.topKills,undefined);
  assert.equal(m.result.topDamage,undefined);
  assert.equal(nearby(m.snapshot(),a).record.environment,5);
  assert.equal(active(m).length,0);
  assert.equal(m.hazards.groups.size,0);
});

test('ordinary attacks and hazards reconcile once before deciding the last survivor',()=>{
  const [m,a,b]=fixture(2);
  a.hp=6; b.hp=3;
  a.mode='attack'; a.augment='shaolin';
  m.hazards.action(a,[b],0);
  m.step();
  choose(m,b,'attack');
  b.augment='shaolin';
  // The only warned fighter moves away. A stands in the flight path.
  a.x=430; b.x=490;
  advance(m,25);
  a.punch={x:1,y:0,due:27};
  advance(m,3);
  assert.equal(m.result.reason,'health');
  assert.equal(m.result.winner,a.id);
  assert.deepEqual([a.dealt,a.environment,b.hp],[3,6,0]);
});

test('phone and observer recover visible hazards beyond 12 players, stun and source survive binary roundtrip',()=>{
  const [m,a,b,c,...others]=fixture(20);
  for (const [i,p] of others.entries()) p.x=395-i;
  brawl(m);
  const watcher=others.at(-1);
  watcher.hp=0;
  assert.ok(m.watch(watcher,{type:'watch',target:a.id}));
  const before=nearby(m.snapshot(),watcher);
  assert.equal(before.players.length,13);
  assert.ok(!before.players.some(p=>p.id===c.id));
  assert.deepEqual(before.hazards,active(m));
  watcher.watching=0;
  watcher.x=940;
  assert.deepEqual(nearby(m.snapshot(),watcher).hazards,[]);
  advance(m,30);
  const {players,hits,swings,tick,alive,...info}=nearby(m.snapshot(),a);
  const bytes=globalThis.battleFrame.encodeFrame({players,hits,swings,tick,alive},a,RULES);
  const restored=globalThis.battleFrame.decodeFrame(bytes,RULES,info,{});
  assert.deepEqual(restored.hits,hits);
  assert.equal(restored.hits.at(-1).kind,'rock');
  assert.equal(restored.players.at(-1).stunUntil,50);
  // The push sent C past radius 120: both remaining guards are now warned.
  assert.deepEqual(restored.hazards,active(m));
  assert.deepEqual(restored.hazards.map(h=>h.kind),['rock','rock','rock','sword','sword']);
  advance(m,20);
  assert.ok(m.snapshot().players.every(p=>p.stunUntil===0));
  assert.deepEqual(active(m).map(h=>h.kind),['sword','sword']);
  advance(m,16);
  assert.equal(active(m).length,0);
});

test('simultaneous evades can escape without targets, even against an arena edge',()=>{
  for (const start of [constrain(0,RULES.height/2)[0],400]) {
    const [m,a,b,c]=fixture();
    for (const p of [a,b,c]) Object.assign(p,{x:start,y:RULES.height/2});
    brawl(m);
    for (const p of m.players) assert.equal(choose(m,p,'evade'),'applied');
    advance(m,30);
    assert.ok(m.players.every(p=>p.hp===300 && Math.abs(p.x-constrain(p.x,p.y)[0])<1e-8 && !p.stunUntil));
  }
});

test('three simultaneous evades leave the whole set of overlapping circles',()=>{
  for (let spacing=10;spacing<60;spacing+=2) {
    const [m,a,b,c]=fixture();
    b.x=a.x+spacing;
    c.x=b.x+spacing;
    a.target=b; b.target=a; c.target=b;
    brawl(m);
    for (const p of m.players) choose(m,p,'evade');
    advance(m,30);
    assert.equal(m.event,0,'spacing '+spacing);
  }
});

test('a landing scatters survivors instead of counting deaths as dispersal',()=>{
  function compare(withDrop) {
    const [m,a,b,c]=fixture();
    if (withDrop) brawl(m);
    advance(m,50);
    assert.equal(m.snapshot().alive,3);
    return [a,b,c].filter(p=>Math.hypot(p.x-400,p.y-300)<=120).length;
  }
  assert.equal(compare(false),3);
  assert.equal(compare(true),2);
});

test('one piercing wave joins fighters on successive ticks without restarting the timer',()=>{
  const [m,a,b,c,d]=fixture(4);
  d.x=480; // Stay inside 120 even after the 36-unit push.
  Object.assign(a,{mode:'attack',augment:'shaolin',punch:{x:1,y:0,due:1}});
  advance(m,4);
  const g=m.hazards.membership.get(a);
  assert.equal(g.members.size,4);
  assert.equal(g.rockAt,203);
  assert.deepEqual([b.hp,c.hp,d.hp],[290,290,290]);
});

test('rock cancels a pending slash and punch but a released wave keeps travelling',()=>{
  const [m,a,b,c,d]=fixture(4);
  brawl(m);
  advance(m,29);
  a.windup={from:a.id,tick:31,x:a.x,y:a.y,angle:0};
  b.punch={x:1,y:0,due:31};
  c.punch={x:1,y:0,due:30};
  m.step();
  assert.equal(a.windup,null);
  assert.equal(b.punch,null);
  assert.ok(c.thrust && c.stunUntil>m.tick);
  advance(m,3);
  assert.ok(c.dealt>0);
  assert.equal(a.dealt+b.dealt,0);
});

test('rock and club displacement stay inside the railing',()=>{
  for (const kind of ['rock','club']) {
    const [m,a,b]=fixture(2);
    const startX=1305;
    a.x=startX;
    a.y=b.y=RULES.height/2;
    const data={kind,x:a.x,y:a.y,endX:RULES.width,endY:a.y,due:1,radius:36,travel:4};
    m.hazards.active.push({data,center:b,owner:{}});
    m.step();
    assert.ok(a.environment>0);
    assert.deepEqual([a.x,a.y],constrain(startX+(kind==='rock'?72:36),RULES.height/2));
  }
});

test('unengaged evade warns at 20s, fires one second later and repeats after resolution',()=>{
  const [m,a,b]=fixture(2);
  b.x=800;
  choose(m,a,'evade');
  advance(m,399);
  assert.deepEqual(active(m),[]);
  choose(m,a,'evade');
  m.step();
  assert.equal(m.hazards.groups.size,0);
  assert.deepEqual(active(m).map(h=>[h.kind,h.start,h.due]),[['sword',400,420]]);
  assert.deepEqual(nearby(m.snapshot(),a).hazards,active(m));
  advance(m,40);
  assert.equal(a.environment,15);
  const next=a.weaponReady;
  assert.ok(next>=620 && next<=636);
  advance(m,next-m.tick-1);
  assert.deepEqual(active(m),[]);
  m.step();
  assert.equal(active(m).length,1);
});

test('leaving evade resets the timer when re-entering after cooldown',()=>{
  const [m,a,b]=fixture(2);
  choose(m,a,'evade');
  advance(m,399);
  choose(m,a,'guard');
  assert.equal(choose(m,a,'evade'),'cooldown');
  advance(m,20);
  assert.equal(choose(m,a,'evade'),'applied');
  choose(m,b,'evade');
  advance(m,399);
  assert.deepEqual(active(m),[]);
  m.step();
  assert.deepEqual(active(m).map(h=>h.start),[819,819]);
});

test('duel and long evade warnings on the same tick share one weapon per target',()=>{
  const [m,a,b]=fixture(2);
  choose(m,a,'evade');
  advance(m,399);
  Object.assign(b,{x:a.x,y:a.y,mode:'attack'});
  m.hazards.action(b,[a],m.tick);
  m.step();
  assert.equal(m.hazards.membership.has(a),true);
  assert.equal(active(m).length,1);
  advance(m,50);
  assert.deepEqual(active(m),[]);
});

test('a duel shot still in flight at 20s counts toward the personal cooldown',()=>{
  const [m,a,b]=fixture(2);
  choose(m,a,'evade');
  advance(m,390);
  Object.assign(b,{x:a.x,y:a.y,mode:'attack'});
  m.hazards.action(b,[a],m.tick);
  advance(m,10);
  assert.deepEqual(active(m).map(h=>h.start),[391]);
  advance(m,40);
  assert.deepEqual(active(m),[]);
  assert.equal(m.hazards.nextId,1);
});
