import test from 'node:test';
import assert from 'node:assert/strict';
import {cards,choices} from '../src/cards.js';

test('three sects, 54 unique effects, all 2187 valid builds',()=>{
  assert.equal(cards.length,54);
  assert.equal(new Set(cards.map(c=>c.id)).size,54);
  for(const sect of ['hwasan','shaolin','tang']){
    let builds=[[]];
    for(let r=1;r<=6;r++){
      builds=builds.flatMap(ids=>{
        const options=choices({augment:sect,cards:ids},r);
        assert.equal(options.length,3);
        return options.map(c=>{
          assert.ok(c.name && c.effect && c.sect===sect && c.round===r);
          return [...ids,c.id];
        });
      });
    }
    assert.equal(new Set(builds.map(ids=>ids.join(','))).size,729);
  }
});
