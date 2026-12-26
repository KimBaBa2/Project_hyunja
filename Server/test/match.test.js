import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match, RULES, nearby } from '../src/match.js';

function duel() {
  const game = new Match();
  const a = game.join(), b = game.join();
  return {game, a, b};
}
const choose = (mode, seq) => ({type:'choose', mode, seq});

test('wait, chase, block on the server tick, do not repair earlier damage', () => {
  const game = new Match();
  const a = game.join();
  for (let i=0; i<40; i++) game.step();
  assert.equal(a.hp, RULES.maxHp);
  const b = game.join();
  const left = a.x, right = b.x;
  game.step();
  assert.ok(a.x > left && b.x < right);
  a.x=450; b.x=510;
  b.augment='hwasan';
  game.choose(a, choose('guard', 1));
  const before = a.hp;
  for (let i=0; i<=RULES.windup; i++) game.step();
  assert.equal(a.hp, before - 2);
  assert.equal(game.hits.at(-1).damage, 2);
  assert.equal(b.hp, RULES.maxHp);
  game.choose(b, choose('guard', 1));
  assert.equal(b.hp, RULES.maxHp);
});

test('last accepted strategy wins over invalid, duplicate and late commands', () => {
  const { game, a, b } = duel();
  assert.equal(game.choose(a, choose('guard', 1)), 'applied');
  assert.equal(game.choose(a, choose('evade', 3)), 'applied');
  for (const seq of [3, 2]) assert.equal(game.choose(a, choose('attack', seq)), 'stale');
  for (const msg of [null, 'attack', { ...choose('attack',4), id:b.id },
    choose('attack',-1), choose('attack', 1.5), choose('attack','4'), choose('cheat',4)]) {
    assert.equal(game.choose(a, msg), 'invalid');
  }
  assert.equal(a.mode, 'evade');
  assert.equal(b.mode, 'attack');
  const gap = b.x - a.x;
  game.step();
  assert.ok(b.x - a.x > gap);
});

test('a disconnected fighter fights to zero HP and cannot act again', () => {
  const { game, a, b } = duel();
  a.online = false;
  a.hp = 1;
  a.x=450; b.x=510;
  a.augment=b.augment='hwasan';
  for (let i=0; i<=RULES.windup; i++) game.step();
  assert.equal(a.hp, 0);
  assert.equal(b.hp, RULES.maxHp);
  assert.equal(b.kills, 1);
  assert.equal(b.received, 6);
  assert.equal(game.choose(a, choose('evade', 1)), 'out');
  assert.equal(game.snapshot().alive, 1);
});

test('capacity, personal field of view and hit visibility', () => {
  const {game,a,b} = duel();
  const c = game.join();
  c.x = RULES.width - 1;
  c.y = RULES.height - 1;
  game.hits.push({from:a.id,to:b.id,tick:0},{from:b.id,to:c.id,tick:0});
  const state = nearby(game.snapshot(), a);
  assert.deepEqual(state.players.map(p=>p.id), [1,2]);
  assert.equal(state.hits.length, 1);
  while (game.players.length < RULES.capacity) game.join();
  assert.equal(game.join(), null);
  assert.equal(game.snapshot().count, 150);
});

test('walk cycles follow actual movement, reset on guard and match the phone view', () => {
  const {game, a, b} = duel();
  b.mode = 'guard';
  const frames = [];
  for (let i = 0; i < 15; i++) {
    game.step();
    const state = game.snapshot();
    frames.push(state.players[0].walkFrame);
    assert.equal(nearby(state, a).players[0].walkFrame, state.players[0].walkFrame);
    assert.equal(state.players[1].walkFrame, 0);
  }
  assert.deepEqual(frames, [0,0,1,1,2,2,3,3,4,4,5,5,0,0,1]);
  a.mode = 'guard';
  game.step();
  assert.equal(game.snapshot().players[0].walkFrame, 0);
  a.mode = 'attack';
  game.step();
  assert.equal(game.snapshot().players[0].walkFrame, 0);
});
