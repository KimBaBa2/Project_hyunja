import test from 'node:test';
import assert from 'node:assert/strict';
import {Match,RULES} from '../src/match.js';
import {Room} from '../src/room.js';
import {Broadcast} from '../src/broadcast.js';

function duel(a,b){
  const match=new Match(),desk=new Broadcast(RULES,'가');
  for(const [hp,nickname] of [[a,'가'],[b,'나']]) {
    Object.assign(match.join({nickname}),{augment:'hwasan',x:480,hp,ready:0});
  }
  for(let i=0;i<=RULES.windup;i++) {
    match.step();
    desk.observe(match);
  }
  return {match,desk};
}

test('wall gets confirmed recovery before and after the killing blow, not a frame delta',()=>{
  const {match,desk}=duel(7,3);
  const view=desk.view(match);
  assert.equal(match.result.reason,'survivor');
  assert.deepEqual(view.kills,[1,0]);
  assert.equal(view.best.title,'기사회생');
  assert.equal(view.best.detail,'HP 1 → 151');
  assert.deepEqual(view.finish.victims,[{tick:match.tick,target:2}]);
  assert.equal(view.finish.hp.at(-1)[1],151);
  assert.equal(view.defender,1);
  const before=JSON.stringify(view);
  desk.observe(match);
  assert.equal(JSON.stringify(desk.view(match)),before);
  assert.equal(match.snapshot().broadcast,undefined);
});

test('no false comeback or champion on a simultaneous knockout',()=>{
  for(const [a,b,winner] of [[4,4,0],[4,3,1]]) {
    const {match,desk}=duel(a,b);
    assert.equal(match.result.winner,winner);
    assert.deepEqual(desk.view(match).kills,[1,1]);
    assert.notEqual(desk.view(match).best.title,'기사회생');
    assert.equal(!!desk.view(match).finish,!!winner);
    assert.ok(match.credits.every(c=>!c.from && !c.to));
  }
});

test('cheering is restricted to the current live target and five seconds per member',()=>{
  const match=new Match(),desk=new Broadcast(RULES),room=new Room(match);
  const user=room.enter('spectator');
  const player=match.join(),other=match.join();
  user.watching=player.id;
  assert.equal(desk.cheer(match,user,player.id),false);
  match.tick=10;
  assert.equal(desk.cheer(match,user,other.id),false);
  assert.equal(desk.cheer(match,user,player.id),true);
  room.leave(user);
  assert.equal(desk.cheer(match,room.enter('spectator'),player.id),false);
  const fighter={player:other};
  other.watching=player.id;
  assert.equal(desk.cheer(match,fighter,player.id),false);
  other.hp=0;
  assert.equal(desk.cheer(match,fighter,player.id),true);
  match.tick+=99;
  assert.equal(desk.cheer(match,user,player.id),false);
  match.tick++;
  assert.equal(desk.cheer(match,user,player.id),true);
  assert.equal(desk.view(match).cheers[player.id],3);
  assert.equal(room.view(room.snapshot(0),user).broadcast,undefined);
  match.result={winner:player.id};
  match.tick+=100;
  assert.equal(desk.cheer(match,user,player.id),false);
});

test('bounded public history, same-name ambiguity, no data carried into another room',()=>{
  const match=new Match(),desk=new Broadcast(RULES,'동명');
  match.join({nickname:'동명'});
  match.join({nickname:'동명'});
  assert.equal(desk.view(match).defender,0);
  for(let tick=1;tick<15000;tick++){
    match.tick=tick;
    desk.observe(match);
  }
  assert.ok(desk.samples.length<=240);
  assert.equal(new Broadcast(RULES).view(match).previousName,undefined);
});

test('a late highlight can take precedence, without reannouncing every hit',()=>{
  const match=new Match(),desk=new Broadcast(RULES);
  for (let i=0;i<5;i++)match.join({nickname:'선수'+i});
  for(let tick=1;tick<=3;tick++){
    match.tick=tick;
    match.players[tick].hp=0;
    match.players[0].kills=tick;
    match.tickHits=[{from:1,to:tick+1,hp:0}];
    match.credits=[{id:1,target:tick+1,from:170,to:300,total:tick}];
    desk.observe(match);
  }
  assert.equal(desk.focus.title,'첫 처치');
  assert.equal(desk.events[0].title,'파죽지세');
  assert.equal(desk.events.length,3);
  match.tick=101;
  match.tickHits=[];
  match.credits=[];
  match.cues=[{kind:'H07Parry',owner:1,start:101,guards:0}];
  desk.observe(match);
  assert.equal(desk.focus.title,'완벽한 검막');
});

test('room reactions are transient, validated and independent of target cheering',()=>{
  const match=new Match(), desk=new Broadcast(RULES);
  const a=match.join(), b=match.join(), guest={watching:a.id};
  const taps=[1,2,3,4,5];
  assert.equal(desk.react(match,guest,taps),false);
  match.tick=2;
  assert.equal(desk.react(match,{player:b,watching:a.id},taps),false);
  assert.equal(desk.react(match,{},taps),false);
  for(const counts of [null,[],[0,0,0,0,0], ...[-1,41,1.2,'2',null].map(n=>[n,0,0,0,0])])
    assert.equal(desk.react(match,guest,counts),false);
  assert.equal(desk.takeReactions(),null);
  assert.ok(desk.cheer(match,guest,a.id));
  assert.ok(desk.react(match,guest,taps));
  b.hp=0;
  b.watching=a.id;
  assert.ok(desk.react(match,{player:b},taps));
  assert.deepEqual(desk.takeReactions(),[2,4,6,8,10]);
  assert.equal(desk.takeReactions(),null);
  assert.equal(new Broadcast(RULES).takeReactions(),null);
  match.result={winner:a.id};
  assert.equal(desk.react(match,guest,taps),false);
});
