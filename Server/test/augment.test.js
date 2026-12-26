import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../src/room.js';
import { Match } from '../src/match.js';
import { serve } from '../src/server.js';
import { peer, ticket } from '../tools/peer.js';

const pick = choice => ({type:'augment', choice});

test('only three sects, one immutable pick; countdown, spectator and expired requests denied', () => {
  const game = new Match(), room = new Room(game);
  const a = room.enter('a'), b = room.enter('b'), c = room.enter('c');
  for (const [i,m] of [a,b,c].entries()) room.save(m,{nickname:'현자'+i,victoryLine:''},0);
  room.start(0);
  assert.equal(room.pick(a,pick('hwasan'),4999),'invalid');
  room.step(5000);
  assert.equal(room.snapshot(5000).remaining,10);
  assert.equal(room.pick(room.enter('late'),pick('tang'),6000),'invalid');
  for (const request of [null, {}, pick(''), pick('power'), pick('haste'), pick('armor'), pick(['tang']), {...pick('tang'),id:2}]) {
    assert.equal(room.pick(a,request,6000),'invalid');
  }
  assert.equal(room.pick(a,pick('hwasan'),6000),'applied');
  assert.equal(room.pick(a,pick('hwasan'),6100),'duplicate');
  assert.equal(room.pick(a,pick('tang'),6200),'locked');
  assert.equal(a.player.seq,0);
  room.leave(a);
  room.leave(c);
  room.step(14000);
  assert.equal(room.enter('a').player.augment,'hwasan');
  assert.equal(room.snapshot(14000).remaining,1);
  assert.equal(room.pick(b,pick('tang'),14999),'applied');
  assert.equal(room.pick(c,pick('tang'),15000),'invalid');
  room.step(15000);
  assert.equal(game.tick,0);
  assert.deepEqual(game.players.map(p=>p.augment),['hwasan','tang','shaolin']);
  assert.equal(room.pick(b,pick('tang'),15001),'invalid');
  assert.equal(room.pick(a,{type:'card',round:1,choice:'S01'},15010),'invalid');
  const card={type:'card',round:1,choice:'H01'};
  assert.equal(room.pick(a,card,15020),'applied');
  assert.equal(room.pick(a,card,15030),'duplicate');
  room.step(25000);
  assert.equal(room.pick(a,card,25001),'invalid');
  room.step(75000);
  assert.equal(a.player.cards[0],'H01');
  assert.ok(game.players.every(p=>p.cards.length===6));
  room.step(75050);
  assert.equal(game.tick,1);
});

test('everyone choosing early still leaves all clocks and players frozen for ten seconds',()=>{
  const room = new Room(new Match());
  const players = ['a','b'].map(name=>room.enter(name));
  for(const member of players) room.save(member,{nickname:String(member.id),victoryLine:''},0);
  room.start(0);
  room.step(5000);
  for(const member of players) room.pick(member,pick('tang'),5001);
  const before = room.snapshot(5002);
  for(let now=5050; now<15000; now+=50) room.step(now);
  assert.deepEqual(room.snapshot(14999),{...before,remaining:1});
  assert.equal(before.phase,'selection');
  room.step(75000);
  assert.equal(room.snapshot(75000).phase,'battle');
});

test('wall and phones see one confirmed choice across retries, reconnect and rematch', async t => {
  const match = new Match({random:()=>0.45});
  const game = await serve({port:0,screenPort:0,match});
  t.after(game.close);
  const wall = peer(game.screen);
  const {rules} = await wall.ready;
  assert.deepEqual(rules.augments.map(o=>o.name),['화산파','소림','사천당가']);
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
  await request(a,pick('hwasan'),'invalid');
  assert.equal(await a.profile('하늘'),'saved');
  assert.equal(await b.profile('구름'),'saved');
  await request(a,pick('hwasan'),'invalid');
  const starting = wall.start();
  await a.until(m=>m.phase==='countdown');
  await request(a,pick('shaolin'),'invalid');
  await a.until(m=>m.phase==='selection',7000);
  assert.ok(match.players.every(p=>!p.augment));
  await request(a,{...pick('hwasan'),id:b.id},'invalid');
  await request(a,pick('hwasan'),'applied');
  await request(a,pick('hwasan'),'duplicate');
  assert.equal((await a.send({type:'ultimate'})).status,'invalid');
  await a.close();
  const back = peer(game.url,cookie);
  await back.ready;
  assert.equal(back.id,a.id);
  await request(back,pick('tang'),'locked');
  const spectator = peer(game.url,await ticket(game.url));
  await spectator.ready;
  await request(spectator,pick('shaolin'),'invalid');
  assert.equal(match.players.length,2);
  await starting;
  await request(back,pick('tang'),'invalid');
  const frames = await Promise.all([wall,back,b].map(p=>p.until(m=>m.hits?.some(h=>h.from===a.id))));
  for (const frame of frames) {
    assert.deepEqual(frame.players.map(p=>p.augment),['hwasan','shaolin']);
    assert.equal(frame.hits.find(h=>h.from===a.id).damage,6);
  }
  match.players[1].hp=1;
  await wall.until(m=>m.phase==='finished');
  assert.equal(await game.restart(),true);
  const next = peer(game.url,await ticket(game.url));
  await next.ready;
  assert.equal(await next.profile('하늘'),'saved');
  assert.equal((await next.until(m=>m.registered)).loadout.augment,'');
  await request(next,pick('shaolin'),'invalid');
});
