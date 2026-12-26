import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Match, RULES, nearby } from '../src/match.js';
import { serve } from '../src/server.js';
import { peer, ticket } from '../tools/peer.js';

const second = 1000 / RULES.tickMs;
const closure = (RULES.graceSeconds + RULES.shrinkSeconds) * second;
const choose = (mode, seq = 1) => ({type:'choose', mode, seq});
const watch = target => ({type:'watch', target});
const step = (match,n) => { for (let i=0; i<n; i++) match.step(); };

test('waiting does not spend zone time and the radius shrinks to zero', () => {
  const m = new Match();
  m.join();
  step(m, closure + 1);
  assert.equal(m.tick, 0);
  assert.equal(m.snapshot().phase,'waiting');
  m.join();
  for (const p of m.players) p.mode='guard';
  step(m, RULES.graceSeconds * second);
  assert.equal(m.zone.radius,RULES.zoneRadius);
  step(m, RULES.shrinkSeconds * second / 2);
  assert.equal(m.zone.radius,RULES.zoneRadius / 2);
  step(m, RULES.shrinkSeconds * second / 2);
  assert.equal(m.zone.radius,0);
  step(m, 32 * second);
  assert.equal(m.snapshot().phase,'finished');
  assert.equal(m.result.reason,'draw');
});

test('evade expires at 3s and can restart exactly 10s after activation', () => {
  const m = new Match();
  const a = m.join(), b = m.join();
  m.choose(a,choose('guard'));
  step(m,7);
  assert.equal(m.choose(a,choose('evade',2)),'applied');
  step(m,3*second-1);
  assert.equal(a.mode,'evade');
  assert.equal(m.choose(a,choose('evade',3)),'cooldown');
  assert.equal(m.choose(b,choose('evade')),'applied');
  m.step();
  assert.equal(a.mode,'guard');
  assert.equal(nearby(m.snapshot(),a).evadeReady,7+10*second);
  step(m,7*second-1);
  assert.equal(b.mode,'attack');
  assert.equal(m.choose(a,choose('evade',4)),'cooldown');
  m.step();
  assert.equal(m.choose(a,choose('evade',5)),'applied');
  assert.equal(m.choose(a,choose('attack',6)),'applied');
  step(m,3*second);
  assert.equal(a.mode,'attack');
  assert.equal(m.choose(a,choose('evade',7)),'cooldown');
});

test('offline evade returns first, takes repeated damage, then resumes the last strategy', () => {
  const m = new Match();
  const a = m.join(), b = m.join();
  Object.assign(a,{x:20,online:false});
  m.choose(a,choose('evade'));
  b.mode = 'guard';
  m.step();
  assert.equal(a.x,25);
  assert.equal(a.hp,290);
  assert.equal(m.snapshot().players[0].outside,true);
  step(m,second);
  assert.equal(a.hp,280);
  assert.equal(a.zoneDamage,20);
  step(m,11);
  assert.equal(a.x,180);
  assert.equal(m.snapshot().players[0].outside,false);
  m.step();
  assert.ok(a.x < 180);
  assert.equal(a.mode,'evade');
  assert.equal(a.hp,280);
  m.choose(a,choose('guard',2));
  step(m,2*second);
  assert.equal(a.hp,280);
  assert.equal(a.mode,'guard');
});

test('a returning fighter cannot attack, even if a target is in range', () => {
  const m = new Match();
  const a = m.join(), b = m.join();
  Object.assign(a,{x:790, ready:0, hp:11});
  Object.assign(b,{x:755, ready:0, augment:'hwasan'});
  m.step();
  assert.equal(a.hp,0);
  assert.equal(b.hp,300);
  assert.deepEqual(m.hits.map(h => [h.from,h.damage]),[[b.id,6],[0,5]]);
  assert.equal(m.result.winner,b.id);
  assert.equal(m.result.reason,'survivor');
  assert.equal(m.choose(b,choose('guard')), 'finished');
  assert.equal(m.join(),null);
  const final = m.snapshot();
  step(m,100);
  assert.deepEqual(m.snapshot(),final);
});

for (const [hpA,hpB,reason,winner] of [[12,3,'survivor',1],[8,3,'health',1],[8,8,'draw',0]]) {
  test('final zone tick ' + hpA + ' vs ' + hpB + ' is independent of iteration order', () => {
    for (const reverse of [false,true]) {
      const m = new Match();
      const a = m.join(), b = m.join();
      Object.assign(a,{hp:hpA, x:480, online:false});
      Object.assign(b,{hp:hpB, x:480});
      if (reverse) m.players.reverse();
      m.tick = closure - 1;
      m.step();
      assert.equal(m.result.reason,reason);
      assert.equal(m.result.winner,winner);
      assert.equal(a.hp, Math.max(0,hpA-10));
      assert.equal(a.rank,1);
      assert.equal(b.rank, winner ? 2 : 1);
      assert.equal(a.tied,!winner);
      if (!m.snapshot().alive) assert.deepEqual(m.result.finalists.map(f=>f.hp),[hpA,hpB]);
    }
  });
}

test('combat and zone deaths on one tick use the HP of all and only the final survivors', () => {
  const m = new Match();
  const a = m.join(), b = m.join(), c=m.join(), d=m.join();
  Object.assign(d,{x:10, hp:9});
  m.step();
  assert.equal(d.rank,4);
  a.augment=b.augment='hwasan';
  a.target=b; b.target=a;
  Object.assign(a,{x:760,y:300,hp:4,ready:0});
  Object.assign(b,{x:770,y:300,hp:4,ready:0});
  Object.assign(c,{x:800,y:300,hp:8});
  m.step();
  assert.equal(m.result.winner,c.id);
  assert.equal(m.result.finalists.length,3);
  assert.deepEqual(m.players.map(p=>p.rank),[2,2,1,4]);
  assert.equal(a.tied,true);
});

test('spectator can only see and follow a survivor and must reselect when that survivor falls', () => {
  const m = new Match();
  const a=m.join(), b=m.join(), c=m.join(), d=m.join();
  assert.equal(m.watch(a,watch(b.id)),false);
  Object.assign(a,{x:20,hp:1});
  Object.assign(b,{x:720});
  Object.assign(c,{x:710,y:300});
  Object.assign(d,{x:240,y:300});
  m.step();
  assert.equal(m.canJoin,false);
  assert.equal(m.watch(a,watch(a.id)),false);
  assert.equal(m.watch(a,watch(999)),false);
  assert.equal(m.watch(a,watch(b.id)),true);
  const view=nearby(m.snapshot(),a);
  assert.equal(view.record.rank,4);
  assert.deepEqual(view.players.map(p=>p.id), [b.id,c.id]);
  assert.deepEqual(view.targets,[2,3,4]);
  assert.equal(m.choose(a,choose('evade')),'out');
  assert.equal(b.mode,'attack');
  Object.assign(b,{x:820,hp:1});
  m.step();
  assert.equal(a.watching,0);
  assert.equal(m.watch(a,watch(b.id)),false);
  assert.equal(m.watch(a,watch(d.id)),true);
  assert.equal(nearby(m.snapshot(),a).record.rank,4);
  assert.equal(nearby(m.snapshot(),b).record.rank,3);
});

test('four phones, observer reconnect, target loss, result and a clean local-only rematch', async t => {
  const match = new Match();
  const game = await serve({port:0,screenPort:0,match});
  t.after(game.close);
  const wall = peer(game.screen);
  const {key, qr} = await wall.ready;
  const old = game.url;
  const cookie = await ticket(old);
  const phones=[];
  for (let i=0; i<4; i++) {
    const phone = peer(old, i ? await ticket(old) : cookie);
    await phone.ready;
    assert.equal(await phone.profile('현자'+(i+1),'승리 대사 '+(i+1)), 'saved');
    phones.push(phone);
  }
  const [a,b,c,d] = phones;
  await wall.start();
  assert.equal(await game.restart(),false);
  const request = async (peer, target) => {
    const reply=peer.until(m=>m.type==='watchAck');
    peer.ws.send(JSON.stringify(watch(target)));
    return (await reply).accepted;
  };
  assert.equal(await request(a,2),false);
  Object.assign(match.players[0],{x:20,hp:1});
  const view=await a.until(m=>m.record?.rank===4);
  assert.deepEqual(view.targets,[2,3,4]);
  assert.equal(await request(a,2),true);
  assert.equal((await a.send(choose('evade'))).status,'out');
  assert.equal(match.players[1].mode,'attack');
  await a.close();
  const back = peer(old,cookie);
  await back.ready;
  assert.equal((await back.until(m=>m.type==='state')).watching,2);
  assert.equal((await back.send(choose('guard'))).status,'out');
  const late = peer(old,await ticket(old));
  assert.equal((await late.ready).id,0);
  assert.equal(await request(late,2),true);
  assert.equal((await late.send(choose('guard'))).status,'invalid');
  assert.equal(await late.profile('지각'), 'closed');
  assert.equal((await late.until(m=>m.type==='state')).record,null);
  Object.assign(match.players[1],{x:20,hp:1});
  await Promise.all([back,late].map(p=>p.until(m=>m.type==='state' && !m.watching && m.alive===2)));
  assert.equal(await request(late,3),true);
  assert.equal(await request(back,2),false);
  assert.equal(await request(back,3),true);
  Object.assign(match.players[2],{hp:8});
  Object.assign(match.players[3],{hp:3});
  match.tick = closure-1;
  const end = await Promise.all([wall,back,b,c,d,late].map(p=>p.until(m=>m.phase==='finished')));
  for (const frame of end) {
    assert.deepEqual(frame.result,end[0].result);
    assert.equal(frame.result.winner,3);
    assert.equal(frame.result.nickname,'현자3');
    assert.equal(frame.result.victoryLine,'승리 대사 3');
    assert.equal(frame.result.reason,'health');
  }
  assert.equal(end[1].record.rank,4);
  assert.equal(end[1].watching,0);
  assert.equal(await request(back,3),false);
  assert.equal((await back.send({type:'next',key})).status,'invalid');
  assert.equal(game.url,old);
  const closed=once(back.ws,'close');
  wall.ws.send(JSON.stringify({type:'next',key}));
  assert.equal((await closed)[0],4003);
  assert.notEqual(game.url,old);
  const redirect = await fetch(old,{redirect:'manual'});
  assert.equal(redirect.status,302);
  assert.equal(redirect.headers.get('location'),new URL(game.url).pathname);
  assert.equal(redirect.headers.get('set-cookie'),null);
  assert.equal((await fetch(old)).url,game.url);
  const wall2=peer(game.screen);
  assert.notEqual((await wall2.ready).qr,qr);
  const next=peer(game.url,await ticket(game.url));
  await next.ready;
  const fresh=await next.until(m=>m.type==='state');
  assert.equal(fresh.phase,'waiting');
  assert.deepEqual([fresh.tick,fresh.count,fresh.watching,fresh.result,fresh.record],[0,0,0,null,null]);
  assert.deepEqual(fresh.hits,[]);
  assert.equal(fresh.registered,false);
  assert.equal((await next.ready).victoryLine,'');
  assert.deepEqual(fresh.players,[]);
});
