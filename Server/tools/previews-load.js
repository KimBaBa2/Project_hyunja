// Loopback only. Compare card acknowledgments with and without preview requests.
// No browser decoding here. Run previews-check.js separately for that.
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {serve} from '../src/server.js';
import {peer,ticket} from './peer.js';

function p95(values) {
  return Math.round(values.sort((a,b)=>a-b)[Math.ceil(values.length*.95)-1]);
}

async function trial(download) {
  const game=await serve({port:0,screenPort:0,fullRoster:true});
  const wall=peer(game.screen);
  const users=[];
  try {
    await wall.ready;
    const start=performance.now();
    await Promise.all(Array.from({length:150},async(_,i)=>{
      const client=peer(game.url,await ticket(game.url));
      users.push(client);
      await client.ready;
      assert.equal(await client.profile('현자'+i),'saved');
      const ack=client.until(m=>m.type==='augmentAck');
      client.ws.send(JSON.stringify({type:'augment',choice:['hwasan','shaolin','tang'][i%3]}));
      assert.equal((await ack).status,'applied');
    }));
    assert.equal(new Set(users.map(u=>u.id)).size,150);
    const battle=wall.start().catch(error=>error);
    const times=[],acks=[];
    let requests=0,bytes=0;
    for(let round=1;round<=6;round++){
      await Promise.all(users.map(async(client,i)=>{
        const state=await client.until(m=>m.phase==='selection'&&m.round===round,14000);
        const begin=performance.now();
        const files=download ? Promise.all(state.options.map(async({id},index)=>{
          await wait(index*120 + (state.selfId%30)*4); // same scheduling as cardPicker
          const response=await fetch(new URL('/previews/'+id+'.webp',game.url));
          assert.equal(response.status,200);
          assert.equal(response.headers.get('content-type'),'image/webp');
          bytes+=(await response.arrayBuffer()).byteLength;
          requests++;
        })).then(()=>times.push(performance.now()-begin)) : null;
        // Select during load. Completion of the animation is never a prerequisite.
        const select=async()=>{
          await wait(75);
          const choice=state.options[i%3].id;
          const ack=client.until(m=>m.type==='cardAck');
          const sent=performance.now();
          client.ws.send(JSON.stringify({type:'card',choice,round}));
          assert.equal((await ack).status,'applied');
          acks.push(performance.now()-sent);
          if (round < 6) {
            const saved=await client.until(m=>m.phase==='selection'&&m.round===round+1);
            assert.equal(saved.cards.at(-1),choice);
          } else {
            await client.until(m=>m.phase==='zone');
          }
        };
        await Promise.all([files,select()]);
      }));
      console.log({download,round,requests,bytes,acks:acks.length,ackP95:p95(acks),fileP95:download?p95(times):null});
    }
    const result=await battle;
    if(result instanceof Error)throw result;
    assert.equal(acks.length,900);
    assert.equal(requests,download?2700:0);
    console.log('Passed',download?'with previews':'baseline',Math.round((performance.now()-start)/1000),'s');
  }finally{
    await Promise.all([...users,wall].map(u=>u.close()));
    await game.close();
  }
}
await trial(true);
await trial(false);