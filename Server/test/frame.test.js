import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { Match, RULES, nearby } from '../src/match.js';
import { serve } from '../src/server.js';
import { peer, ticket } from '../tools/peer.js';

const {encodeFrame, decodeFrame} = globalThis.battleFrame;

test('a frame preserves a signed windup and completed swing after 255, 256 or 300 hits', () => {
  const self = {id:403,seq:44};
  const swings = Array.from({length:150},(_,i)=>[
    {from:i+300,tick:102,x:432,y:127,angle:-168.93},
    {from:i+300,tick:97,x:200,y:420,angle:180}
  ]).flat();
  for (const count of [255,256,300]) {
    const hits = Array.from({length:count}, (_,i) =>
      ({id:i+1,from:2,to:self.id,tick:97,damage:1,hp:300-i-1}));
    const frame = encodeFrame({tick:100,alive:16,players:[],hits,swings},self,RULES);
    const result = decodeFrame(frame,RULES,{},{});
    assert.deepEqual(result.hits,hits);
    assert.deepEqual(result.swings,swings);
  }
});

test('the warning and the committed swing survive encoding and a skipped update', () => {
  const m = new Match();
  const a = m.join(), b = m.join();
  Object.assign(a,{x:400,ready:0,augment:'hwasan'});
  Object.assign(b,{x:430,augment:'shaolin',mode:'guard'});
  let warning;
  for (let i=0; i<5; i++) {
    m.step();
    const local = nearby(m.snapshot(),a);
    const data = encodeFrame(local,a,RULES);
    const view = decodeFrame(data,RULES,{},{});
    warning ??= local.swings[0];
    assert.equal(warning.tick,3);
    assert.deepEqual(view.swings,[warning]);
    assert.equal(view.players.find(p=>p.id===b.id).hp,i<2 ? 300 : 298);
  }
});

test('a phone frame carries the same battle state as the full view through a full round', () => {
  const m = new Match({fullRoster:true});
  m.join({id:70,nickname:'현자'});
  m.fillWithBots(300); // ids above one byte
  m.players[7].online = false;
  m.players[7].seq = 70000;
  const names = Object.fromEntries(m.players.map(p=>[p.id,p.nickname]));
  let hits = 0, walking = 0;
  while (!m.result) {
    assert.ok(m.tick < 12000);
    if (m.tick === 2100) for (const p of m.players) p.mode = 'attack';
    m.step();
    if (m.tick % 20) continue;
    const state = m.snapshot();
    for (const self of m.players) {
      const {tick, alive, players, hits:recent, swings, ...info} = nearby(state,self);
      const data = Buffer.from(encodeFrame({tick, alive, players, hits:recent, swings},self,RULES));
      const view = decodeFrame(data,RULES,info,names);
      assert.deepEqual(view.swings,swings);
      assert.deepEqual([view.tick,view.alive,view.hits,view.targetNames],[tick,alive,recent,info.targetNames]);
      // Other fighters' request numbers and the bot flag are not shown on a phone.
      assert.deepEqual(view.players.map(({seq,...p})=>p),players.map(({seq,bot,...p})=>p));
      assert.equal(view.players.find(p=>p.id===self.id)?.seq,players.find(p=>p.id===self.id)?.seq);
      hits += recent.length;
      walking += players.filter(p=>p.walkFrame).length;
    }
  }
  assert.ok(hits && walking);
});

test('unchanged details are not resent, and a slow phone skips to the newest state without a disconnect', async t => {
  const match = new Match({fullRoster:true});
  const game = await serve({port:0,screenPort:0,match});
  t.after(game.close);
  const wall = peer(game.screen);
  const {key} = await wall.ready;
  const a = peer(game.url,await ticket(game.url));
  let names = 0, frames = 0;
  const details = [];
  a.ws.on('message',(data,binary)=>{
    if (binary) return frames++;
    const message = JSON.parse(data);
    if (message.type==='names') names++;
    if (message.type==='info') details.push(message);
  });
  await a.ready;
  await a.profile('현자');
  wall.ws.send(JSON.stringify({type:'fill',key}));
  await wall.until(m=>m.bots===149);
  await wall.start();
  const view = await a.until(m=>m.phase==='battle' && m.players.length>1);
  assert.equal(view.players.find(p=>p.id===a.id).nickname,'현자');
  assert.ok(view.players.every(p=>p.nickname));
  const initial = details.at(-1);
  details.length = frames = 0;
  await wait(1000);
  assert.ok(frames >= 8);
  assert.equal(names,1);
  // New and expired warnings change info, flight progress alone must not.
  let previous=initial;
  for (const current of details) {
    assert.deepEqual(current.cards,initial.cards);
    assert.equal(current.selfId,initial.selfId);
    assert.notDeepEqual(current,previous);
    previous=current;
  }

  // Report a backlog on the server's sockets, as a stalled network would.
  const socket = Object.getPrototypeOf(a.ws);
  const backlog = Object.getOwnPropertyDescriptor(socket,'bufferedAmount');
  t.after(()=>Object.defineProperty(socket,'bufferedAmount',backlog));
  Object.defineProperty(socket,'bufferedAmount',{configurable:true,get:()=>5000});
  await wait(100);
  const before = frames;
  await wait(500);
  assert.equal(frames,before);
  assert.equal(a.ws.readyState,1);
  Object.defineProperty(socket,'bufferedAmount',backlog);
  const newest = await a.until(m=>m.type==='state');
  assert.ok(Math.abs(newest.tick-match.tick) <= 2);
});
