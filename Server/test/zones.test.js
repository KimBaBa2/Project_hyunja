import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Match, RULES} from '../src/match.js';
import {Room} from '../src/room.js';
import {clearance, constrain} from '../src/arena.js';
import {sites, density, zoneAt, zoneNames, minDistance} from '../src/zones.js';

function setup(n) {
  const room = new Room(new Match({fullRoster:n===150, random:()=>0.45}));
  const members = Array.from({length:n}, (_,i) => {
    const member = room.enter(String(i));
    room.save(member,{nickname:'P'+i,victoryLine:''},0);
    return member;
  });
  assert.equal(room.start(0),true);
  room.step(5000);
  room.step(64999);
  assert.equal(room.selectZone(members[0],{type:'zone',zone:'A'},64999),'invalid');
  room.step(65000);
  assert.equal(room.snapshot(65000).remaining,10);
  const choose = (i,zone,now=65001) => room.selectZone(members[i],{type:'zone',zone},now);
  return {room, members, choose};
}

function nearest(points) {
  let d2 = Infinity;
  for (const [i,p] of points.entries()) {
    for (let j=0;j<i;j++) {
      const q=points[j];
      d2 = Math.min(d2, (p.x-q.x)**2 + (p.y-q.y)**2);
    }
  }
  return Math.sqrt(d2);
}

test('all primary and reserve sites, including opposite sides of boundaries', t => {
  const all = [...sites.values()].flat();
  assert.equal(minDistance,Math.floor(14*RULES.width/960));
  assert.equal(nearest(all),minDistance);
  for (const [name,points] of sites) {
    assert.ok(points.length >= RULES.capacity);
    for (const {x,y} of points) {
      assert.deepEqual(constrain(x,y),[x,y]);
      assert.ok(clearance(x,y)>=minDistance/2);
      assert.equal(zoneAt(x,y),name);
    }
  }
  t.diagnostic(all.length+' sites, '+all.length*(all.length-1)/2+' pairs');
});

for (const name of zoneNames) test('150 players in '+name, t => {
  const {room,members,choose}=setup(150);
  for (let i=149;i>=0;i--) assert.equal(choose(i,name),'applied');
  room.step(74999);
  assert.equal(room.snapshot(74999).phase,'zone');
  room.step(75000);
  const start = room.snapshot(75000);
  assert.equal(start.phase,'battle');
  assert.equal(start.tick,0);
  assert.equal(start.players.length,150);
  const points = start.players.slice().reverse();
  assert.ok(points.every((p,i)=>p.id===members[149-i].id && zoneAt(p.x,p.y)===name));
  const bands = points.map(p=>Math.floor((clearance(p.x,p.y)-minDistance/2)/minDistance));
  assert.ok(bands.every((b,i)=>!i || b>=bands[i-1]));
  const min = nearest(points);
  assert.ok(min>=minDistance);
  t.diagnostic(name+' sites='+sites.get(name).length+' min='+min+' pairs=11175');
  room.step(75050);
  assert.equal(room.match.tick,1);
});

test('relative density includes undecided players and both inclusive thresholds',()=>{
  assert.deepEqual([0,1,2,3,5,6].map(n=>density(n,24)),[0,1,1,2,2,3]);
  assert.deepEqual([1,2].map(n=>density(n,4)),[1,3]);
  assert.deepEqual([5,6,10,11].map(n=>density(n,48)),[1,2,2,3]);
});

test('changes, same-zone retries, reconnect, privacy and exact cutoff',()=>{
  const {room,members,choose}=setup(4);
  const spectator=room.enter('late');
  const input={type:'zone',zone:'A'};
  assert.equal(room.selectZone(spectator,input,65001),'invalid');
  assert.equal(room.selectZone(members[0],{...input,id:2},65001),'invalid');
  assert.equal(choose(0,'G'),'invalid');
  assert.deepEqual(room.snapshot(65001).density,[0,0,0,0,0,0]);
  choose(0,'A'); choose(1,'A'); choose(2,'A');
  choose(0,'B'); choose(1,'A');
  room.leave(members[1]);
  const state=room.snapshot(66000);
  assert.deepEqual(state.density,[3,1,0,0,0,0]);
  assert.equal(state.zone,undefined);
  assert.equal(room.view(state,room.enter('1')).zone,'A');
  assert.equal(room.view(state,spectator).zone,'');
  assert.equal(choose(0,'A',74999),'applied');
  assert.equal(choose(0,'B',75000),'invalid');
  room.step(75000);
  for (const [i,id] of [1,2,0].entries()) {
    const {x,y}=members[id].player;
    const point=sites.get('A')[i];
    assert.deepEqual([x,y],[point.x,point.y]);
  }
  assert.equal(choose(0,'B',75001),'invalid');
});

test('24-player example fills actual minima one at a time and preserves manual order',()=>{
  const {room,members,choose}=setup(24);
  [...'AAAAAABBBCCCCCDDDDEEE'].forEach((name,i)=>choose(i,name));
  choose(6,'A');
  assert.deepEqual(room.snapshot(72000).density,[3,1,2,2,2,0]);
  room.step(75000);
  const points=members.map(m=>m.player);
  const zones=points.map(p=>zoneAt(p.x,p.y));
  assert.ok(zones.slice(21).filter(z=>z==='F').length>=2);
  assert.ok(zones.slice(21).every(z=>z==='B'||z==='F'));
  assert.deepEqual([points[6].x,points[6].y],[sites.get('A')[6].x,sites.get('A')[6].y]);
  assert.ok(nearest(points)>=minDistance);
});
