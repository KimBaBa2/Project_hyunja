import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match, RULES } from '../src/match.js';
import { Broadcast } from '../src/broadcast.js';
import { Room } from '../src/room.js';
import { serve } from '../src/server.js';
import { peer, ticket } from '../tools/peer.js';

const profile = (nickname, victoryLine = '') => ({nickname, victoryLine});
function readyRoom(size = 2) {
  const room = new Room(new Match());
  for (let i = 1; i <= size; i++) {
    const member = room.enter('phone' + i);
    assert.equal(room.save(member, profile('현자' + i, '비밀 대사 ' + i), 0), 'saved');
  }
  return room;
}

test('20 in lobby, late QR, one last-second name and one blank leave 19 fighters and two observers', () => {
  const room = readyRoom(18);
  const writer = room.enter('writer');
  const empty = room.enter('empty');
  room.step(30000);
  const lobby = room.snapshot(30000);
  assert.equal(lobby.phase, 'waiting');
  assert.equal(lobby.count, 18);
  assert.equal(lobby.entering, 2);
  assert.equal(JSON.stringify(lobby).includes('비밀 대사'), false);
  assert.equal(room.start(30000), true);
  assert.equal(room.snapshot(30000).remaining, 5);
  assert.equal(room.start(30900), false);
  const late = room.enter('late');
  assert.equal(room.save(late, profile('지각'), 31000), 'closed');
  assert.equal(room.view(room.snapshot(31000), late).editable, false);
  assert.equal(room.save(empty, profile('    ', '대사만 작성'), 32500), 'saved');
  room.step(34999);
  const last = room.snapshot(34999);
  assert.deepEqual([last.phase,last.remaining,last.tick], ['countdown',1,0]);
  assert.equal(last.canJoin,false);
  assert.equal(room.save(writer, profile(' 달빛 '), 34999), 'saved');
  assert.equal(room.save(empty, profile('늦은 이름'), 35000), 'closed');
  assert.equal(room.save(writer, profile('바꾼 이름'), 35000), 'closed');
  room.step(35000);
  const state = room.snapshot(35000);
  assert.deepEqual([state.phase,state.count,state.spectators,state.entering], ['selection',19,2,0]);
  assert.equal(state.players.at(-1).nickname, '달빛');
  for (const observer of [late,empty]) {
    const view = room.view(state,observer);
    assert.equal(view.selfId,0);
    assert.equal(view.record,null);
    assert.equal(view.targets.length,19);
    assert.equal(view.targetNames.at(-1),'달빛');
    assert.deepEqual(view.players,[]);
    assert.deepEqual(view.hits,[]);
  }
  assert.equal(JSON.stringify(state).includes('비밀 대사'),false);
  assert.equal(room.start(36000),false);
});

test('first view prefers recent visible combat, otherwise the closest pair, and preserves a manual choice', () => {
  const room = readyRoom(5);
  room.start(0);
  room.step(5000);
  room.step(75000);
  const match = room.match;
  match.tick = 100;
  match.players.forEach((p,i)=>Object.assign(p,{x:[150,450,600,970,980][i],y:300}));
  match.hits = [
    {tick:39,from:2,to:1}, // expired
    {tick:40,from:1,to:2}, // exactly three seconds ago
    {tick:95,from:3,to:2},
    {tick:96,from:4,to:1}, // out of sight
    {tick:97,from:0,to:2}  // environment
  ];
  const observe = token => room.view(room.snapshot(75000),room.enter(token));
  const first = observe('late');
  assert.equal(first.watching,3);
  assert.ok(first.players.some(p=>p.id===3));
  assert.equal(first.selfId,0);
  assert.equal(first.record,null);
  assert.equal(match.watch(room.enter('late'),{type:'watch',target:2}),true);
  room.leave(room.members.get('late'));
  match.players[2].hp=0;
  assert.equal(observe('second').watching,1);
  match.tick++;
  assert.equal(observe('third').watching,4);
  assert.equal(observe('late').watching,2);
  assert.equal(observe('phone1').watching,0);
});

test('simultaneous losses skip dead neighbors and the next switch uses the latest death position', () => {
  const room = readyRoom(6);
  room.start(0);
  room.step(5000);
  room.step(75000);
  const [a,b,c,d,e,f] = room.match.players;
  room.match.players.forEach((p,i)=>Object.assign(p,{x:[150,160,250,400,800,900][i],y:300}));
  const observer = room.enter('late');
  const view = () => room.view(room.snapshot(75000),observer);
  assert.equal(view().watching,a.id);
  a.hp = b.hp = 0;
  assert.equal(view().watching,c.id);
  c.x = 880;
  assert.equal(view().watching,c.id);
  c.hp = 0;
  assert.equal(view().watching,f.id);
  assert.equal(room.match.watch(observer,{type:'watch',target:d.id}),true);
  assert.equal(view().watching,d.id);
  assert.equal(e.watching,0);
});

test('a confirmed phone keeps its fighter offline and can reclaim it only with its original session', () => {
  const room = readyRoom();
  const original = room.enter('phone1');
  room.leave(original);
  room.start(0);
  room.step(5000);
  room.step(15000);
  room.step(75000);
  const {x,y} = original.player;
  room.step(75050);
  assert.equal(original.player.online,false);
  assert.notDeepEqual([original.player.x,original.player.y],[x,y]);
  const other = room.enter('otherPhone');
  assert.equal(room.save(other,profile('현자1'),75100),'closed');
  assert.equal(room.enter('phone1').player,original.player);
  assert.equal(original.player.online,true);
  assert.equal(room.snapshot(75100).count,2);
});

test('phone activations are private and never replayed on takeover or reconnect',()=>{
  const room=readyRoom();
  room.start(0);
  room.step(5000);
  room.step(75000);
  room.step(75050);
  const [a,b]=room.match.players;
  assert.deepEqual(a.skillCasts,[0]);
  assert.deepEqual(b.skillCasts,[0]);
  const owner=room.enter('phone1');
  assert.deepEqual(a.skillCasts,[]);
  assert.deepEqual(b.skillCasts,[0]);
  room.leave(owner);
  assert.equal(a.skillCasts,null);
  assert.deepEqual(room.enter('phone1').player.skillCasts,[]);
});

test('minimum, cancel after a nickname is cleared, reopen, and enforce the 150 name cap', () => {
  const room = readyRoom(1);
  const second = room.enter('phone2');
  assert.equal(room.save(second,profile('\u200b'),0),'saved');
  assert.equal(room.start(0),false);
  assert.equal(room.save(second,profile('가'.repeat(13)),0),'invalid');
  assert.equal(room.save(second,profile('나','나'.repeat(61)),0),'invalid');
  assert.equal(room.save(second,profile('현자1'),0),'saved');
  assert.equal(room.start(100),true);
  const late = room.enter('late');
  assert.equal(room.save(second,profile(''),101),'saved');
  room.step(5100);
  const state = room.snapshot(5100);
  assert.equal(state.phase,'waiting');
  assert.match(state.notice,/2명/);
  assert.equal(room.save(late,profile('현자1'),5200),'saved');
  assert.equal(room.start(5300),true);
  room.step(10300);
  assert.equal(room.snapshot(10300).phase,'selection');

  const full = readyRoom(RULES.capacity);
  const extra = full.enter('new');
  assert.equal(full.save(extra,profile('추가'),0),'full');
  assert.equal(full.view(full.snapshot(0),extra).editable,false);
  assert.equal(full.snapshot(0).spectators,1);
  assert.equal(full.save(full.enter('phone1'),profile('수정'),0),'saved');
  full.start(0);
  full.step(5000);
  assert.equal(full.snapshot(5000).count,150);
  assert.equal(extra.player,null);
});

for (const [hp,reason,line] of [[12,'survivor','최후의 현자'],[4,'health',''],[3,'draw','미공개']]) {
  test('public and private result matches for ' + reason, () => {
    const room = readyRoom();
    room.start(0);
    room.save(room.enter('phone1'),profile('승자',line),4999);
    const observer = room.enter('observer');
    room.step(5000);
    const match = room.match;
    match.players[0].hp=hp;
    match.players[1].hp=3;
    for (const p of match.players) Object.assign(p,{ready:0,augment:'hwasan'});
    room.step(15000);
    room.step(75000);
    for(const p of match.players) Object.assign(p,{x:480,y:300});
    for(const p of match.players)p.cards=['H02','H05','H08','H11','H15','HU2'];
    assert.equal(match.hits.length,0);
    room.step(75050);
    const state = room.snapshot(75050);
    assert.equal(state.result.reason,reason);
    assert.equal(state.result.nickname,reason === 'draw' ? undefined : '승자');
    assert.equal(state.result.victoryLine,reason === 'draw' ? undefined : line);
    assert.deepEqual(room.view(state,observer).result,state.result);
    assert.equal(JSON.stringify(state).includes('비밀 대사'),false);
  });
}

test('host-only start, eligibility on reconnect, and no private victory lines in shared state', async t => {
  const game = await serve({port:0,screenPort:0});
  t.after(game.close);
  const wall = peer(game.screen);
  const {key} = await wall.ready;
  const cookie = await ticket(game.url);
  const a = peer(game.url,cookie), b = peer(game.url,await ticket(game.url));
  await Promise.all([a.ready,b.ready]);
  await a.profile('별빛','비밀');
  await b.profile('달빛');
  assert.equal((await a.send({type:'start',key})).status,'invalid');
  wall.ws.send(JSON.stringify({type:'start',key:'old'}));
  const lobby = await wall.until(m => m.count===2);
  assert.equal(lobby.phase,'waiting');
  assert.equal(JSON.stringify(lobby).includes('비밀'),false);
  wall.ws.send(JSON.stringify({type:'start',key}));
  await a.until(m => m.phase==='countdown');
  await a.close();
  const back = peer(game.url,cookie);
  assert.equal((await back.ready).victoryLine,'비밀');
  assert.equal(await back.profile('별빛','최종 대사'),'saved');
  const late = peer(game.url,await ticket(game.url));
  await late.ready;
  assert.equal(await late.profile('새 현자'),'closed');
  assert.equal((await b.send({type:'choose',mode:'guard',seq:1})).status,'invalid');
  for (const client of [b,late,wall]) {
    const snapshot = await client.until(m=>m.type==='state');
    assert.equal(snapshot.count,2);
    assert.equal(snapshot.tick,0);
    assert.equal(JSON.stringify(snapshot).includes('최종 대사'),false);
  }
});

test('shared broadcast chooses a live fight, preserves private cameras and returns to automatic on loss',()=>{
  const room=readyRoom(20), desk=new Broadcast(RULES);
  room.start(0);
  room.step(5000);
  room.step(75000);
  const m=room.match, a=room.enter('A'), b=room.enter('B');
  m.tick=100;
  m.players.forEach((p,i)=>Object.assign(p,{x:10+10*i,y:120}));
  m.hits=[{tick:99,from:7,to:8}];
  let s=room.snapshot(75000);
  const view=member=>room.view(s,member,desk.phone(s,m));
  assert.equal(view(a).watching,7);
  m.tick+=42;
  s=room.snapshot(77100);
  s.cues=[{kind:'SU3',owner:9,start:m.tick}];
  assert.equal(view(a).watching,9);
  assert.equal(view(a).cues[0].kind,'SU3');
  a.manualTarget=1;
  desk.focus={tick:m.tick+1,id:4,seq:2};
  m.tick++;
  s=room.snapshot(75050);
  assert.equal(view(a).watching,1);
  assert.equal(view(b).watching,4);
  assert.equal(view(room.enter('phone3')).watching,0);
  m.players[0].hp=0;
  s=room.snapshot(75100);
  assert.equal(view(a).watching,4);
  assert.equal(a.manualTarget,0);
  for (const p of m.players.slice(4)) p.hp=0;
  m.players[2].x=1300;
  a.manualTarget=2;
  s=room.snapshot(75200);
  assert.equal(view(a).players.length,2);
  assert.equal(view(b).players.length,3);
  m.players[3].hp=0;
  s=room.snapshot(75300);
  assert.equal(view(a).watching,2);
  assert.equal(view(a).players.length,2);
  assert.equal(view(b).players.length,2);
});
