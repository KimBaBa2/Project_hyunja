import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match, RULES, nearby } from '../src/match.js';

function battle(count) {
  const m = new Match();
  for (let i=0; i<count; i++) {
    Object.assign(m.join(), {x:480+i*8, y:300, mode:'guard', ready:i===0 ? 0 : 100});
  }
  return m;
}

function advance(m, ticks) {
  for (let i=0; i<ticks; i++) m.step();
}

test('windup locks facing for 100 ms, then chooses all occupants once before movement', () => {
  const m = battle(5);
  const [source, original, left, first, second] = m.players;
  Object.assign(left,{x:420});
  first.x=second.x=560;
  m.step();
  assert.equal(RULES.tickMs*RULES.windup,100);
  assert.deepEqual(m.snapshot().swings,[{from:source.id,tick:3,x:480,y:300,angle:0}]);
  original.x=479;
  first.x=510;
  m.step();
  assert.equal(m.hits.length,0);
  second.x=552;
  m.step();
  assert.deepEqual(m.hits.map(h=>h.to),[first.id,second.id]);
  assert.equal(m.snapshot().swings.length,1);
  original.x=520;
  advance(m,6);
  assert.equal(m.hits.length,2);
  assert.deepEqual(m.snapshot().swings,[]);
  advance(m,RULES.cooldown-6);
  assert.equal(m.hits.at(-1).tick,3+RULES.cooldown);
});

test('apex, radial and angular boundaries included; behind and outside excluded', () => {
  const m = battle(8);
  const [a,aim,apex,top,bottom,far,wide,rear]=m.players;
  m.step();
  apex.x=a.x;
  const polar = (p,d,angle) => {
    p.x=a.x+d*Math.cos(angle*Math.PI/180);
    p.y=a.y+d*Math.sin(angle*Math.PI/180);
  };
  polar(top,72,-85);
  polar(bottom,72,85);
  polar(far,72.01,0);
  polar(wide,40,85.1);
  polar(rear,10,180);
  advance(m,2);
  assert.deepEqual(m.hits.map(h=>h.to),[aim.id,apex.id,top.id,bottom.id]);
});

test('miss consumes cooldown; cancelled windups do not land', () => {
  const m=battle(2);
  m.step();
  m.players[1].x=400;
  advance(m,2);
  assert.equal(m.hits.length,0);
  assert.equal(m.snapshot().swings[0].tick,m.tick);
  assert.equal(m.players[0].ready,m.tick+RULES.cooldown);
  m.players[1].x=490;
  advance(m,RULES.cooldown-RULES.windup);
  assert.equal(m.choose(m.players[0],{type:'choose',mode:'evade',seq:1}),'applied');
  advance(m,2);
  assert.equal(m.hits.length,0);
  assert.deepEqual(m.snapshot().swings,[]);
});

test('death during a warning cancels only the pending attack', () => {
  const m=battle(3);
  Object.assign(m.players[1],{ready:4,hp:1});
  advance(m,2);
  assert.equal(m.snapshot().swings.length,2);
  advance(m,2);
  assert.equal(m.players[1].hp,0);
  assert.deepEqual(m.snapshot().swings.map(s=>s.from),[1]);
  assert.equal(m.players[0].hp,300);
});

test('each target receives full damage with its own guard and armor at impact', () => {
  for (const power of [false,true]) {
    const m=battle(5);
    const [a,b,c,,e]=m.players;
    advance(m,2);
    if (power) m.augment(a,{type:'augment',choice:'power'});
    c.augment=e.augment='armor';
    b.mode=c.mode='attack';
    m.step();
    assert.deepEqual(m.hits.map(h=>h.damage),power?[7,6,4,3]:[5,4,2,1]);
    assert.equal(a.dealt,power?20:12);
  }
  for (const power of [false,true]) {
    const m=battle(6);
    for (const p of m.players) p.mode='attack';
    if (power) m.players[0].augment='power';
    advance(m,3);
    assert.equal(m.players[0].dealt,power?35:25);
  }
});

test('150 overlapping players trade blows and draw, independent of capped hit history', () => {
  const m = new Match({fullRoster:true});
  while (m.canJoin) Object.assign(m.join(),{x:480,y:300});
  advance(m,RULES.cooldown);
  const state=m.snapshot();
  assert.equal(state.alive,0);
  assert.equal(state.swings.length,150);
  assert.equal(state.result.reason,'draw');
  assert.ok(m.players.every(p=>p.hp===0 && p.tied && p.rank===1));
  assert.equal(m.players.reduce((sum,p)=>sum+p.dealt,0),150*300);
  assert.equal(nearby(state,m.players[0]).record.received,300);
  assert.ok(Buffer.byteLength(JSON.stringify(state))<512*1024);
});
