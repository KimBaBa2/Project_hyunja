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
  room.pick(c,{type:'augment',choice:'tang'},5500);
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

test('화산파는 네 외형을 균등 배정하고 변경 마감과 재접속 시 선택을 유지한다', t => {
  const random = t.mock.method(Math, 'random', () => 0);
  for (const hair of [0,1,2,3]) {
    const [room,,,c] = setup();
    random.mock.mockImplementation(() => hair / 4);
    assert.equal(room.pick(c,{type:'augment',choice:'hwasan'},5500),'applied');
    assert.equal(c.player.hair,hair);
    random.mock.mockImplementation(() => 0.99);
    room.step(74999);
    assert.equal(c.player.hair,hair);
    const request = {type:'custom',hair:(hair+1)%4};
    assert.equal(room.customize(c,request,74999),'invalid');
    room.step(75000);
    for (const invalid of [-1,4,1.5,'2',null])
      assert.equal(room.customize(c,{type:'custom',hair:invalid},75000),'invalid');
    assert.equal(room.customize(c,request,75000),'applied');
    room.leave(c);
    const back = room.enter('c');
    assert.equal(back.player.hair,request.hair);
    assert.equal(room.customize(back,{type:'custom',hair},85000),'invalid');
    room.step(85000);
    assert.equal(room.snapshot(85000).players.find(p=>p.id===back.id).hair,request.hair);
  }
});

test('자동 배정된 화산파 봇도 머리를 한 번 뽑는다', t => {
  const room = new Room(new Match({fullRoster:true}));
  room.fillWithBots();
  room.start(0);
  t.mock.method(Math,'random',()=>0.8);
  room.step(5000);
  const bots = room.match.players.filter(p=>p.bot && p.augment==='hwasan');
  assert.equal(bots.length,50);
  assert.ok(bots.every(p=>p.hair===3));
  Math.random.mock.mockImplementation(()=>0.1);
  room.step(5050);
  assert.ok(bots.every(p=>p.hair===3));
});
