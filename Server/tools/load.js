// Short, loopback-only probe. It measures acknowledgments, not screen paint.
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
import { serve } from '../src/server.js';
import { peer, ticket } from './peer.js';

for (const size of [10,50,100,150]) {
  const game = await serve({port:0,screenPort:0});
  const screen = peer(game.screen);
  try {
    await screen.ready;
    const start = performance.now();
    const samples = [];
    const users = await Promise.all(Array.from({length:size}, async () => {
      const cookie = await ticket(game.url);
      const client = peer(game.url,cookie,globalThis.battleFrame.protocol);
      await client.ready;
      client.ws.send(JSON.stringify({type:'viewport',width:352,height:500}));
      assert.equal(await client.profile('모의현자'+client.id),'saved');
      return {cookie,client,seq:0};
    }));
    assert.equal(new Set(users.map(p => p.client.id)).size, size);
    await screen.until(m => m.type==='state' && m.count===size);
    await screen.start();
    for (let round = 0; round < 4; round++) {
      await Promise.all(users.map(async user => {
        const mode = ['evade','attack','guard','attack'][user.seq];
        const before = performance.now();
        const ack = await user.client.send({type:'choose', seq:++user.seq, mode});
        assert.equal(ack.status,'applied');
        assert.equal(ack.mode,mode);
        assert.equal(ack.seq,user.seq);
        samples.push(performance.now() - before);
      }));
      if (round < 3) await Promise.all(users.map(({client}) =>
        client.until(m => m.type==='state' && m.modeLeft===0)));
    }
    const group = users.slice(-Math.ceil(size/10));
    await Promise.all(group.map(u=>u.client.close()));
    await screen.until(m => m.type === 'state' && m.players.filter(p=>!p.online).length === group.length);
    await Promise.all(group.map(async u => {
      const before = u.client.id;
      u.client = peer(game.url,u.cookie,globalThis.battleFrame.protocol);
      await u.client.ready;
      u.client.ws.send(JSON.stringify({type:'viewport',width:352,height:500}));
      assert.equal(u.client.id,before);
      const state = await u.client.until(m=>m.type==='state');
      assert.equal(state.count,size);
      assert.equal(state.players.find(p=>p.id===before).seq,u.seq);
    }));
    await screen.until(m=>m.type==='state' && m.count===size && m.players.every(p=>p.online));
    samples.sort((a,b)=>a-b);
    console.log({clients:size,acks:samples.length,rejoined:group.length,
      median_ms:Math.ceil(samples[Math.floor(samples.length/2)]),p95_ms:Math.ceil(samples[Math.ceil(.95*samples.length)-1]),max_ms:Math.ceil(samples.at(-1)),
      under300:samples.filter(v=>v<=300).length,elapsed_ms:Math.round(performance.now()-start)});
  } finally { game.close(); }
}
