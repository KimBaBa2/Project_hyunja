import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match, RULES } from '../src/match.js';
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
