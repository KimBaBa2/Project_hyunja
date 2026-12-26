import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match, RULES } from '../src/match.js';
import { constrain } from '../src/arena.js';
import { applyPushes, planMove } from '../src/combat.js';

// Sample the railing separately from the movement code. Coordinates are measured
// on the source artwork, with one world pixel reserved for network rounding.
function onFloor({x,y}) {
  const u = x * 1080 / RULES.width;
  const v = (y - RULES.height/2) * 1080 / RULES.width + 300;
  return u >= 102 && u <= 1002 && v >= 80 && v <= 542 &&
    v >= 352 - .545*u && v >= .555*u - 262 &&
    v <= .53*u + 278 && v <= 893 - .59*u;
}

test('the expanded arena scales both the duel and full-roster layout', () => {
  assert.deepEqual([RULES.width,RULES.height],[1440,900]);
  const duel = new Match();
  duel.join();
  duel.join();
  assert.deepEqual(duel.players.map(p=>[p.x,p.y]),[[585,450],[855,450]]);
  const roster = new Match({fullRoster:true});
  roster.fillWithBots();
  const xs = roster.players.map(p=>p.x), ys = roster.players.map(p=>p.y);
  assert.ok(Math.min(...xs)<300 && Math.max(...xs)>1150);
  assert.ok(Math.min(...ys)<225 && Math.max(...ys)>675);
});

test('the outer ring is traversable and the bridge, pillars and stairs are closed', () => {
  for (const point of [[720,450],[180,465],[1298,450],[750,173],[728,753]]) {
    assert.deepEqual(constrain(...point),point);
  }
  for (const point of [[0,450],[720,0],[1440,450],[720,900],[1110,203],[1050,735],
                       [0,0],[1440,0],[1440,900],[0,900]]) {
    const [x,y] = constrain(...point);
    assert.ok(onFloor({x,y}));
    const again = constrain(x,y);
    assert.ok(Math.hypot(again[0]-x,again[1]-y)<1e-8);
  }
});

test('evading into a railing slides along it and repeated pushes stop at the post', () => {
  const [x,y] = constrain(1110,203);
  const p = {id:1,x,y,hp:300,mode:'evade'};
  const target = {id:2,x:x-60,y:y+10,hp:300,mode:'attack'};
  const [,nx,ny] = planMove(p,[p,target],RULES);
  assert.ok(nx>x && ny>y && onFloor({x:nx,y:ny}));
  assert.ok(Math.hypot(nx-x,ny-y)<=RULES.speed*1.16);
  const pushes = new Map([[p,{x:1,y:0}]]);
  for (let i=0;i<16;i++) {
    const prev = {...p};
    applyPushes(pushes);
    assert.ok(onFloor(p));
    assert.ok(Math.hypot(p.x-prev.x,p.y-prev.y)<=36+1e-8);
  }
  assert.ok(p.x>1320);
  const atPost = {...p};
  applyPushes(pushes);
  assert.deepEqual(p,atPost);
});

for (const count of [2,150]) {
  test(count+' fighters remain on the floor from spawn to the final frame', () => {
    const match = new Match({fullRoster:count===150});
    match.join();
    match.join();
    match.fillWithBots();
    const first = match.snapshot();
    assert.equal(first.bots,count-2);
    assert.equal(new Set(first.players.map(p=>p.x+','+p.y)).size,count);
    for (let i=0;i<2000;i++) {
      assert.ok(match.players.every(onFloor),'simulation at tick '+i);
      assert.ok(match.snapshot().players.every(onFloor),'network at tick '+i);
      if (match.result) break;
      if (i===80) {
        for (const p of match.players) if (p.hp) match.choose(p,{type:'choose',mode:'attack',seq:2});
      }
      match.step();
    }
    assert.ok(match.result);
  });
}
