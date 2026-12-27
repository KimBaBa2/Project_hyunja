// Loopback only. Compare the same live match before and during simultaneous bursts.
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {serve} from '../src/server.js';
import {Match} from '../src/match.js';
import {peer,ticket} from './peer.js';

const match = new Match();
const guestsOnly = process.argv.includes('--spectators');
if (guestsOnly) {
  match.join({nickname:'하나'});
  match.join({nickname:'둘'});
}
const game = await serve({port:0,screenPort:0,match});
let browser;
try {
  const plain = peer(game.screen);
  await plain.ready;
  const users = await Promise.all(Array.from({length:150}, async () => {
    const client = peer(game.url,await ticket(game.url));
    await client.ready;
    return client;
  }));
  if (!guestsOnly) {
    await users[0].profile('하나');
    await users[1].profile('둘');
    await plain.start();
  }
  const guests = users.slice(guestsOnly ? 0 : 2);
  let leaks=0, closed=0, bytes=0;
  for (const client of [plain,...users]) {
    client.ws.on('close',()=>closed++);
    client.ws.on('message',(data,binary)=>{
      if (!binary && JSON.parse(data).type==='reactions') leaks++;
    });
  }
  browser=await chromium.launch({channel:process.env.BROWSER || 'chrome'});
  const page=await browser.newPage({viewport:{width:1366,height:768}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('websocket',socket=>socket.on('framereceived',({payload})=>{
    if (JSON.parse(payload).type==='reactions') bytes+=Buffer.byteLength(payload);
  }));
  await page.goto(game.screen.replace('ws:', 'http:').replace('/screen','/'));
  await page.waitForFunction(()=>frame?.phase==='battle');
  await page.evaluate(()=>{
    window.peak=window.framesSeen=0;
    new MutationObserver(()=>window.peak=Math.max(window.peak,bubbles.childElementCount))
      .observe(bubbles,{childList:true});
    requestAnimationFrame(function sample(){window.framesSeen++;requestAnimationFrame(sample);});
  });
  const burst=JSON.stringify({type:'react',counts:[2,1,1,1,1]});
  let seq=0;
  for (const active of [false,true]) {
    const times=[];
    const start=performance.now();
    await page.evaluate(()=>{window.framesSeen=0;});
    for(let n=0;n<15;n++) {
      if(active) for(const user of guests) user.ws.send(burst);
      const before=performance.now();
      if(guestsOnly) {
        const ack=guests[0].until(m=>m.type==='watchAck');
        guests[0].ws.send(JSON.stringify({type:'watch',target:1+n%2}));
        assert.ok((await ack).accepted);
      } else {
        const ack=await users[0].send({type:'choose',seq:++seq,mode:n%2?'guard':'attack'});
        assert.ok(['applied','cooldown','stunned'].includes(ack.status));
      }
      times.push(performance.now()-before);
      await delay(Math.max(0,start+200*(n+1)-performance.now()));
    }
    const [frames,peak]=await page.evaluate(()=>[window.framesSeen,window.peak]);
    console.log({spectators:guests.length,active,frames,peak,closed,leaks,
      maxAckMs:Math.ceil(Math.max(...times)),wallPayload:bytes,phoneUpload:active?15*guests.length*burst.length:0});
    assert.equal(peak,active?40:0);
  }
  await delay(2600);
  assert.equal(await page.locator('.reaction-layer span').count(),0);
  assert.equal(closed+leaks,0);
  assert.deepEqual(errors,[]);
} finally {
  await browser?.close();
  game.close();
}
