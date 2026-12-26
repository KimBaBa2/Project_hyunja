import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../src/room.js';
import { Match, RULES } from '../src/match.js';
import '../public/frame.js';

function setup() {
  const room = new Room(new Match());
  const members = ['a','b','c'].map(nickname => {
    const m = room.enter(nickname);
    room.save(m, {nickname, victoryLine:''}, 0);
    return m;
  });
  room.start(0);
  room.step(5000);
  for (const m of members.slice(0,2))
    room.pick(m, {type:'augment',choice:'shaolin'}, 5500);
  return [room, ...members];
}

test('소림 외형은 필살기 공통 마감부터 10초만 변경하고 전투 중 고정한다', () => {
  const [room,a,b,c] = setup();
  const request = {type:'custom',hair:2};
  const initial = b.player.hair;
  room.step(65000);
  assert.equal(room.pick(a,{type:'card',round:6,choice:'SU1'},65001),'applied');
  assert.equal(room.customize(a, request, 74999),'invalid');
  room.step(75000);
  assert.equal(room.snapshot(75000).phase,'custom');
  assert.equal(room.snapshot(75000).remaining,10);
  assert.equal(b.player.cards.length,6);
  assert.equal(room.customize(a,request,75000),'applied');
  assert.equal(room.customize(c,request,75001),'invalid');
  assert.equal(room.customize(room.enter('observer'),request,75002),'invalid');
  assert.equal(room.customize(a,{...request,id:b.id},75003),'invalid');
  assert.equal(room.customize(a,{...request,hair:3},75004),'invalid');
  room.leave(a);
  const back = room.enter('a');
  const state = room.snapshot(82000);
  assert.equal(state.remaining,3);
  assert.equal(state.tick,0);
  assert.equal(back.player.hair,2);
  assert.equal(b.player.hair,initial);
  const {encodeFrame,decodeFrame}=globalThis.battleFrame;
  const phone=decodeFrame(encodeFrame(state,a.player,RULES),RULES,{},{});
  assert.deepEqual(phone.players.map(p=>p.hair),[2,initial,0]);
  assert.equal(room.customize(a,{...request,hair:0},84999),'applied');
  assert.equal(room.customize(a,request,85000),'invalid');
  room.step(85000);
  assert.equal(room.snapshot(85000).phase,'zone');
  assert.equal(room.customize(a,request,85001),'invalid');
  assert.equal(a.player.hair,0);
  room.step(95000);
  assert.equal(room.snapshot(95000).phase,'battle');
  room.step(95050);
  assert.equal(room.match.tick,1);
});

test('파츠 없음도 유효한 추첨 결과이며 중복 확정으로 다시 뽑지 않는다', t => {
  const random = t.mock.method(Math,'random',()=>0.1);
  const [room,a,b] = setup();
  assert.equal(a.player.hair,0);
  random.mock.mockImplementation(()=>0.9);
  room.pick(a,{type:'augment',choice:'shaolin'},6000);
  room.step(15000);
  assert.equal(a.player.hair,0);
  assert.equal(b.player.hair,0);
  assert.equal(setup()[1].player.hair,2);
});
