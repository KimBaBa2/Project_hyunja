import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match, RULES, nearby } from '../src/match.js';
import { serve } from '../src/server.js';
import { peer, ticket } from '../tools/peer.js';

function step(m,n) { for(let i=0; i<n; i++) m.step(); }
const delay = RULES.countdownSeconds * 1000 / RULES.tickMs;

test('149 wait without damage or shrink, then all 150 start together from distinct safe positions', () => {
  const m = new Match({fullRoster:true});
  for(let i=0; i<149; i++) m.join();
  const initial = m.snapshot();
  assert.equal(initial.phase,'waiting');
  step(m,2100);
  assert.deepEqual(m.snapshot(),initial);
  m.join();
  const ready = m.snapshot();
  assert.equal(m.join(),null);
  assert.equal(ready.phase,'countdown');
  assert.equal(ready.countdown,5);
  assert.equal(ready.canJoin,false);
  assert.equal(new Set(ready.players.map(p=>p.x+','+p.y)).size,150);
  assert.ok(ready.players.every(p=>!p.outside));
  step(m,delay-1);
  assert.equal(m.snapshot().countdown,1);
  assert.equal(m.tick,0);
  assert.deepEqual(m.snapshot().players,ready.players);
  step(m,1);
  assert.equal(m.snapshot().phase,'battle');
  step(m,1);
  assert.equal(m.tick,1);
  assert.ok(m.players.every(p=>p.joined===0));
});

test('personal views keep the focus amid a crowded arena, without limiting combat or spectator selection', () => {
  const m = new Match({fullRoster:true});
  while(m.canJoin) Object.assign(m.join(),{x:480,y:300});
  const a=m.players[0], b=m.players[100];
  const state=m.snapshot();
  assert.equal(state.players.length,150);
  const first=nearby(state,b);
  assert.equal(first.players.length,13);
  assert.equal(first.players.at(-1).id,b.id);
  a.hp=1;
  step(m,delay+RULES.cooldown);
  assert.equal(a.hp,0);
  assert.equal(nearby(m.snapshot(),a).targets.length,149);
  assert.equal(m.watch(a,{type:'watch',target:b.id}),true);
  assert.equal(nearby(m.snapshot(),a).players.at(-1).id,b.id);
});

test('local fill is wall-only, preserves people, finishes once and resets to a fresh 150 lobby', async t => {
  const match=new Match({fullRoster:true});
  const game=await serve({port:0,screenPort:0,match});
  t.after(game.close);
  const wall=peer(game.screen);
  const {key,allowBots}=await wall.ready;
  assert.equal(allowBots,true);
  const a=peer(game.url,await ticket(game.url));
  await a.ready;
  assert.equal((await a.send({type:'fill',key})).status,'invalid');
  wall.ws.send(JSON.stringify({type:'fill',key:'wrong'}));
  await wall.until(m=>m.count===1);
  assert.equal(match.bots,0);
  wall.ws.send(JSON.stringify({type:'fill',key}));
  wall.ws.send(JSON.stringify({type:'fill',key}));
  const ready=await wall.until(m=>m.phase==='countdown');
  assert.equal(ready.count,150);
  assert.equal(ready.bots,149);
  assert.ok(!match.players[0].bot);
  step(match,delay+2100);
  const result=await a.until(m=>m.result);
  assert.ok(result.record.rank>=1);
  assert.ok(match.players.every(p=>p.rank>=1 && p.rank<=150));
  assert.ok(await game.restart());
  const next=peer(game.screen);
  await next.ready;
  const state=await next.until(m=>m.phase==='waiting');
  assert.deepEqual([state.required,state.count,state.bots,state.tick],[150,0,0,0]);
});

test('an internet-configured match never offers or accepts local bot fill', async t => {
  const match=new Match({fullRoster:true});
  const game=await serve({port:0,screenPort:0,match,publicOrigin:'https://example.invalid'});
  t.after(game.close);
  const wall=peer(game.screen);
  const {key,allowBots}=await wall.ready;
  assert.equal(allowBots,false);
  wall.ws.send(JSON.stringify({type:'fill',key}));
  await wall.until(m=>m.type==='state');
  await wall.until(m=>m.type==='state');
  assert.equal(match.players.length,0);
});
