import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match, RULES } from '../src/match.js';
import { serve } from '../src/server.js';
import { peer, ticket } from '../tools/peer.js';

const pick = choice => ({type:'augment', choice});

test('a single valid augment per round, no stacking or changes to strategy sequence', () => {
  const game = new Match(), a = game.join();
  for (const request of [null, {}, pick(''), pick('other'), pick(['power']), {...pick('armor'),id:2}]) {
    assert.equal(game.augment(a,request),'invalid');
  }
  assert.equal(a.augment,'');
  assert.equal(game.augment(a,pick('power')),'applied');
  assert.equal(game.augment(a,pick('power')),'duplicate');
  assert.equal(game.augment(a,pick('armor')),'locked');
  assert.equal(a.augment,'power');
  assert.equal(game.choose(a,{type:'choose',mode:'guard',seq:1}),'applied');
  assert.equal(a.seq,1);
});

test('compare the same strike before and after power, armor and guard, including auto-combat', () => {
  const game = new Match(), a = game.join(), b = game.join();
  function strike(damage) {
    const hp = b.hp;
    for (let i=0; i<RULES.cooldown; i++) game.step();
    assert.equal(hp - b.hp,damage);
    assert.equal(game.hits.filter(h=>h.from===a.id).at(-1).damage,damage);
    assert.equal(a.dealt,RULES.maxHp - b.hp);
  }
  strike(5);
  game.augment(a,pick('power'));
  game.augment(a,pick('power'));
  strike(7);
  game.augment(b,pick('armor'));
  strike(6);
  game.choose(b,{type:'choose',mode:'guard',seq:1});
  a.online = false;
  strike(3);
  b.x = 20;
  game.step();
  assert.equal(b.zoneDamage,RULES.zoneDamage);
});

test('haste affects chasing, evasion and returning but never cancels zone damage', () => {
  const game = new Match(), a = game.join(), b = game.join();
  game.augment(a,pick('haste'));
  game.step();
  assert.equal(a.x,396.5);
  assert.equal(b.x,565);
  game.choose(a,{type:'choose',mode:'evade',seq:1});
  game.step();
  assert.ok(Math.abs(396.5-a.x-6.5*1.16)<1e-6);
  a.x = 50;
  game.step();
  assert.equal(a.x,56.5);
  assert.equal(a.zoneDamage,RULES.zoneDamage);
  assert.equal(a.mode,'evade');
});

test('a spectator cannot select for a fighter, and the winner cannot pick after the round', () => {
  const game = new Match(), a = game.join(), b = game.join(), c = game.join();
  Object.assign(a,{x:10,hp:1});
  game.step();
  assert.equal(game.watch(a,{type:'watch',target:b.id}),true);
  assert.equal(game.augment(a,pick('armor')),'out');
  assert.equal(b.augment,'');
  Object.assign(c,{x:10,hp:1});
  game.step();
  assert.equal(game.augment(b,pick('power')),'finished');
});

test('wall and phones see one confirmed choice across retries, reconnect and rematch', async t => {
  const match = new Match();
  const game = await serve({port:0,screenPort:0,match});
  t.after(game.close);
  const wall = peer(game.screen);
  const {rules} = await wall.ready;
  assert.deepEqual(rules.augments.map(o=>o.name),['강타','철벽','신속']);
  const cookie = await ticket(game.url);
  const a = peer(game.url,cookie);
  await a.ready;
  const b = peer(game.url,await ticket(game.url));
  await b.ready;
  async function request(client,message,status) {
    const ack = client.until(m => m.type==='augmentAck');
    client.ws.send(JSON.stringify(message));
    assert.equal((await ack).status,status);
  }
  await request(a,pick('power'),'invalid');
  assert.equal(await a.profile('하늘'),'saved');
  assert.equal(await b.profile('구름'),'saved');
  await request(a,pick('power'),'invalid');
  const starting = wall.start();
  await a.until(m=>m.phase==='countdown');
  await request(a,pick('armor'),'invalid');
  await starting;
  assert.ok(match.players.every(p=>!p.augment));
  await request(a,{...pick('power'),id:b.id},'invalid');
  await request(a,pick('power'),'applied');
  await request(a,pick('power'),'duplicate');
  assert.equal((await a.send({type:'ultimate'})).status,'invalid');
  await a.close();
  const back = peer(game.url,cookie);
  await back.ready;
  assert.equal(back.id,a.id);
  await request(back,pick('haste'),'locked');
  const spectator = peer(game.url,await ticket(game.url));
  await spectator.ready;
  await request(spectator,pick('armor'),'invalid');
  assert.equal(match.players.length,2);
  const frames = await Promise.all([wall,back,b].map(p=>p.until(m=>m.hits?.some(h=>h.from===a.id))));
  for (const frame of frames) {
    assert.deepEqual(frame.players.map(p=>p.augment),['power','']);
    assert.equal(frame.hits.find(h=>h.from===a.id).damage,7);
  }
  Object.assign(match.players[1],{x:10,hp:1});
  await wall.until(m=>m.phase==='finished');
  assert.equal(await game.restart(),true);
  const next = peer(game.url,await ticket(game.url));
  await next.ready;
  assert.equal(await next.profile('하늘'),'saved');
  assert.equal((await next.until(m=>m.registered)).loadout.augment,'');
  await request(next,pick('armor'),'invalid');
});
