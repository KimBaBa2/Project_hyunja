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
  return [room, ...members];
}

const sect = choice => ({type:'augment',choice});
const hair = (augment, hair) => ({type:'custom',augment,hair});

test('분파별 외형을 복원하고 0초부터 선택을 잠근다', () => {
  const [room,a,b,c] = setup();
  room.pick(a,sect('hwasan'),0);
  for (const n of [0,1,2,3])
    assert.equal(room.customize(a,hair('hwasan',n),0),'applied');
  for (const n of [-1,4,1.5,'2',null])
    assert.equal(room.customize(a,hair('hwasan',n),0),'invalid');
  room.pick(b,sect('shaolin'),0);
  room.pick(c,sect('tang'),0);
  for (const n of [1,2,3,0])
    assert.equal(room.customize(c,hair('tang',n),0),'applied');
  for (const n of [-1,4,1.5,'2',null])
    assert.equal(room.customize(c,hair('tang',n),0),'invalid');
  room.start(0);
  room.pick(a,sect('shaolin'),1000);
  assert.equal(a.loadout.hair,undefined);
  assert.equal(room.customize(a,hair('shaolin',1),1000),'applied');
  const request = hair('shaolin',2);
  for (const bad of [hair('hwasan',2),hair('shaolin',3),{...request,id:b.id}])
    assert.equal(room.customize(a,bad,1100),'invalid');
  assert.equal(room.customize(room.enter('observer'),request,1100),'invalid');
  assert.equal(room.customize(a,hair('shaolin',0),1200),'applied');
  room.leave(a);
  const back = room.enter('a');
  assert.equal(room.view(room.snapshot(2000),back).loadout.hair,0);
  room.pick(back,sect('hwasan'),3000);
  assert.equal(back.loadout.hair,3);
  room.pick(back,sect('shaolin'),4000);
  assert.equal(back.loadout.hair,0);
  assert.equal(b.loadout.hair,undefined);
  assert.equal(room.customize(a,request,4999),'applied');
  assert.equal(room.customize(a,hair('shaolin',0),5000),'invalid');
  room.step(5000);
  const state = room.snapshot(5000);
  const {encodeFrame,decodeFrame}=globalThis.battleFrame;
  const phone=decodeFrame(encodeFrame(state,a.player,RULES),RULES,{},{});
  assert.deepEqual(phone.players.map(p=>p.hair),[2,b.player.hair,0]);
  assert.ok([0,1,2].includes(b.player.hair));
  assert.ok(room.view(state,a).options.every(card=>card.sect==='shaolin'));
  room.step(55000);
  assert.equal(room.view(room.snapshot(55000),a).round,1);
  for (let round=1; round<=5; round++) {
    const choice = room.view(room.snapshot(55000),a).options[0].id;
    assert.equal(room.pick(a,{type:'card',round,choice},55000),'applied');
  }
  assert.equal(room.pick(a,{type:'card',round:6,choice:'SU1'},55001),'applied');
  room.step(75000);
  assert.equal(room.snapshot(75000).phase,'battle');
  assert.equal(room.customize(a,hair('shaolin',0),65001),'invalid');
  assert.equal(a.player.hair,2);
  assert.equal(b.player.cards.length,6);
  assert.equal(c.player.hair,0);
  room.step(75050);
  assert.equal(room.match.tick,1);
});

test('사천당가 미선택자와 봇은 같은 확률로 외형을 받고 직접 고른 기본형은 유지된다', t => {
  const random = t.mock.method(Math,'random',()=>0);
  for (const n of [0,1,2,3]) {
    random.mock.mockImplementation(()=>n/4);
    const room = new Room(new Match({fullRoster:true}));
    const [a,b] = ['a','b'].map(nickname => {
      const m = room.enter(nickname);
      room.save(m,{nickname,victoryLine:''},0);
      room.pick(m,sect('tang'),0);
      return m;
    });
    room.customize(b,hair('tang',0),0);
    room.fillWithBots();
    room.start(0);
    room.step(5000);
    assert.equal(a.player.hair,n);
    assert.equal(b.player.hair,0);
    const bots = room.match.players.filter(p=>p.bot && p.augment==='tang');
    assert.ok(bots.length && bots.every(p=>p.hair===n));
  }
});

test('미선택 머리만 문파별로 추첨하고 파츠 없음은 보존한다', t => {
  const random = t.mock.method(Math,'random',()=>0);
  for (const n of [0,1,2,3]) {
    const [room,a,b,c] = setup();
    random.mock.mockImplementation(()=>n/4);
    room.pick(a,sect('hwasan'),0);
    room.pick(b,sect('shaolin'),0);
    room.pick(c,sect('hwasan'),0);
    room.customize(c,hair('hwasan',0),0);
    room.start(0);
    room.step(5000);
    assert.equal(a.player.hair,n);
    assert.equal(b.player.hair,Math.floor(n/4*3));
    assert.equal(c.player.hair,0);
  }
});
