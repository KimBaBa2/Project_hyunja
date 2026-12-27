// Three paired comparisons, one loopback server per run. Fixed scenes isolate
// payload size from combat randomness. arena150-check measures real-time play.
import assert from 'node:assert/strict';
import {serve} from '../src/server.js';
import {Match} from '../src/match.js';
import {peer,ticket} from './peer.js';

for (let run=1;run<=3;run++) {
  const match=new Match({fullRoster:true,random:()=>.5});
  match.fillWithBots(300);
  match.assignSects();
  match.tick=1;
  match.step=()=>{};
  const game=await serve({port:0,screenPort:0,match});
  try {
    const clients=await Promise.all(Array.from({length:150},async (_,i)=>{
      const modern=i%2===0;
      const client=peer(game.url,await ticket(game.url),modern?globalThis.battleFrame.protocol:'arena-health-v1');
      await client.ready;
      return {modern,client};
    }));
    const sample=async()=>{
      // One identical publication on every socket, including the JSON preceding it.
      const received=clients.map(({client,modern})=>new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('Missed snapshot')),3000);
        let json=0;
        function receive(raw,binary) {
          if (!binary) {json+=raw.length;return;}
          if (client.state.tick!==match.tick) {json=0;return;}
          clearTimeout(timer);
          client.ws.off('message',receive);
          const state=client.state;
          assert.equal(!!state.spectating,modern);
          if (modern && state.alive<=16) assert.equal(state.players.length,state.alive);
          resolve({modern,json,binary:raw.length});
        }
        client.ws.on('message',receive);
      }));
      match.tick+=2;
      const results=await Promise.all(received);
      return [false,true].map(flag=>{
        const rows=results.filter(r=>r.modern===flag);
        return rows.reduce((sum,r)=>sum+r.binary+r.json,0)/rows.length;
      });
    };
    await sample();
    const measurements=[];
    for (const n of [150,17,16,8,4,2]) {
      match.players.forEach((p,i)=>p.hp=i<n?250:0);
      const transition=await sample();
      const [legacy,studio]=await sample();
      measurements.push({n,legacy,studio,transition,deltaKBpsAt150:(studio-legacy)*1.5});
    }
    console.log('run',run,JSON.stringify(measurements));
  } finally { game.close(); }
}
