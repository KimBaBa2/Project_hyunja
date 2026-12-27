import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../src/room.js';
import { Match } from '../src/match.js';
import { serve } from '../src/server.js';
import { peer, ticket } from '../tools/peer.js';

const pick = choice => ({type:'augment', choice});

test('only three sects, editable until deadline; spectator and expired requests denied', () => {
  const game = new Match(), room = new Room(game);
  const a = room.enter('a'), b = room.enter('b'), c = room.enter('c');
  for (const [i,m] of [a,b,c].entries()) room.save(m,{nickname:'현자'+i,victoryLine:''},0);
  room.start(0);
  assert.equal(room.pick(room.enter('late'),pick('tang'),4000),'invalid');
  for (const request of [null, {}, pick(''), pick('power'), pick('haste'), pick('armor'), pick(['tang']), {...pick('tang'),id:2}]) {
    assert.equal(room.pick(a,request,4000),'invalid');
  }
  assert.equal(room.pick(a,pick('tang'),4100),'applied');
  assert.equal(room.pick(a,pick('tang'),4200),'duplicate');
  assert.equal(room.pick(a,pick('hwasan'),4999),'applied');
  assert.equal(room.pick(b,pick('tang'),4999),'applied');
  assert.equal(room.pick(c,pick('tang'),5000),'invalid');
  room.leave(a);
  room.leave(c);
  room.step(5000);
  assert.equal(room.enter('a').player.augment,'hwasan');
  assert.equal(a.player.seq,0);
  assert.equal(room.view(room.snapshot(5000),a).round,1);
  assert.equal(game.tick,0);
  assert.deepEqual(game.players.map(p=>p.augment),['hwasan','tang','shaolin']);
  assert.equal(room.pick(b,pick('tang'),5001),'invalid');
  assert.equal(room.pick(a,{type:'card',round:1,choice:'S01'},5010),'invalid');
  const card={type:'card',round:1,choice:'H01'};
  assert.equal(room.pick(a,card,5020),'applied');
  assert.equal(room.pick(a,card,5030),'duplicate');
  room.step(15000);
  assert.equal(room.pick(a,card,15001),'duplicate');
  room.step(75000);
  assert.equal(a.player.cards[0],'H01');
  assert.ok(game.players.every(p=>p.cards.length===6));
  room.step(75050);
  assert.equal(game.tick,1);
});

test('an idle selection keeps the battle frozen with one shared deadline',()=>{
  const room = new Room(new Match());
  const players = ['a','b'].map(name=>room.enter(name));
  for(const member of players) room.save(member,{nickname:String(member.id),victoryLine:''},0);
  room.start(0);
  for(const member of players) room.pick(member,pick('tang'),4999);
  room.step(5000);
  const before = room.snapshot(5002);
  for(let now=5050; now<15000; now+=50) room.step(now);
  assert.deepEqual(room.snapshot(14999),{...before,remaining:51});
  assert.equal(before.phase,'selection');
  room.step(75000);
  assert.equal(room.snapshot(75000).phase,'battle');
});

function startSelection(fullRoster = false) {
  const room = new Room(new Match({fullRoster}));
  const [a,b] = ['a','b'].map(name => {
    const member = room.enter(name);
    room.save(member,{nickname:name,victoryLine:''},0);
    return member;
  });
  if (fullRoster) room.fillWithBots();
  room.start(0);
  room.step(5000);
  const view = (member,now) => room.view(room.snapshot(now),member);
  function choose(member,now) {
    const {round,options} = view(member,now);
    const request = {type:'card',round,choice:options[0].id};
    assert.equal(room.pick(member,request,now),'applied');
    return request;
  }
  return {room,a,b,view,choose};
}

test('personal rounds share 60 seconds, resume on reconnect and start a full zone timer',()=>{
  const {room,a,b,view,choose} = startSelection();
  const observer = room.enter('observer');
  const first = choose(a,8000);
  assert.equal(view(a,8000).remaining,57);
  assert.equal(view(a,8000).round,2);
  assert.equal(room.pick(observer,first,8000),'invalid');
  room.leave(a,9000);
  room.step(17000);
  assert.equal(view(b,17000).round,1);
  assert.equal(view(room.enter('a'),17000).round,2);
  assert.equal(view(a,17000).remaining,48);
  for (let i=2;i<=6;i++) choose(a,18000+i);
  assert.equal(room.pick(a,first,19000),'invalid');
  assert.equal(room.snapshot(19000).picked,1);
  assert.equal(room.snapshot(19000).selecting,2);
  assert.equal(view(a,19000).options,undefined);
  assert.equal(view(b,19000).picked,undefined);
  for (let i=1;i<=6;i++) choose(b,34994+i);
  assert.equal(room.snapshot(35000).phase,'zone');
  assert.equal(room.snapshot(35000).remaining,10);
  room.step(44999);
  assert.equal(room.snapshot(44999).phase,'zone');
  room.step(45000);
  assert.equal(room.snapshot(45000).phase,'battle');
});

test('last unfinished phone leaving completes only missing cards including bots',()=>{
  const {room,a,b,choose} = startSelection(true);
  const first = choose(b,5100);
  for (let i=1;i<=6;i++) choose(a,5200+i);
  room.leave(b,6000);
  assert.equal(room.snapshot(6000).phase,'zone');
  assert.equal(room.enter('b').player.cards[0],first.choice);
  assert.ok(room.match.players.every(p=>p.cards.length===6));
  assert.equal(room.pick(b,first,6001),'invalid');
});

test('zero phones wait for the deadline and timeout keeps all manual picks',()=>{
  const {room,a,b,choose} = startSelection();
  room.leave(a,5100);
  room.leave(b,5200);
  assert.equal(room.snapshot(5200).phase,'selection');
  room.enter('a');
  for (let i=0;i<4;i++) choose(a,64996+i);
  const manual = [...a.player.cards];
  const {options,round} = room.view(room.snapshot(64999),a);
  assert.equal(room.pick(a,{type:'card',round,choice:options[0].id},65000),'invalid');
  room.step(65000);
  assert.deepEqual(a.player.cards.slice(0,4),manual);
  assert.equal(a.player.cards.length,6);
  assert.equal(b.player.cards.length,6);
  assert.equal(room.snapshot(65000).phase,'zone');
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
  await request(a,pick('hwasan'),'applied');
  const starting = wall.start();
  await a.until(m=>m.phase==='countdown');
  await request(a,pick('shaolin'),'applied');
  await request(a,{...pick('hwasan'),id:b.id},'invalid');
  await request(a,pick('hwasan'),'applied');
  await request(a,pick('hwasan'),'duplicate');
  assert.equal((await a.send({type:'ultimate'})).status,'invalid');
  await a.close();
  const back = peer(game.url,cookie);
  await back.ready;
  assert.equal(back.id,a.id);
  assert.equal((await back.until(m=>m.registered)).loadout.augment,'hwasan');
  await back.until(m=>m.phase==='selection',7000);
  await request(back,pick('tang'),'invalid');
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
  await request(next,pick('shaolin'),'applied');
});
