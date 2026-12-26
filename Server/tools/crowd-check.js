import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';
import { PNG } from 'pngjs';

import { Match, nearby } from '../src/match.js';
import { sites } from '../src/zones.js';
import { serve } from '../src/server.js';

// The compact crop must retain every visible pixel in all six frames.
for (const sheet of ['sage','Abata_run_sorim_1','Hair_run_sorim_2_2']) {
  const {width,height,data}=PNG.sync.read(readFileSync(new URL('../public/'+sheet+'.png',import.meta.url)));
  assert.deepEqual([width,height],[192,32]);
  for (let i=0;i<width*height;i++) {
    if (data[i*4+3]) assert.ok(i%32>=6 && i%32<26 && i>=5*width,sheet);
  }
}
// Feed deterministic snapshots through the real browser renderer. Measure
// painted sprite, text and HP rectangles, not just the placement function.
const game = await serve({port:0, screenPort:0});
let browser;
try {
  browser = await chromium.launch({channel:process.env.BROWSER || 'chrome'});
  const wall = await browser.newPage();
  const phone = await browser.newPage({isMobile:true,hasTouch:true});
  await wall.goto(game.screen.replace('ws:', 'http:').replace('/screen','/'));
  await phone.goto(game.url);
  for (const page of [wall,phone]) {
    await page.waitForFunction(()=>frame?.phase==='waiting' && sage.naturalWidth && sorim.naturalWidth);
    await page.evaluate(()=>{stopped=true; ws.onmessage=null;});
  }
  const match = new Match({fullRoster:true});
  for (let id=1; id<=150; id++) {
    const p = match.join({id,nickname:'현자'+id});
    p.augment = id%2 ? 'hwasan' : 'shaolin';
    p.mode = 'guard';
  }
  async function check(page,state,expected,name,details=0) {
    const result = await page.evaluate(state=>{
      frame = null;
      update({...state,spectators:0});
      const boxes = [], sizes = new Set();
      let tags=0, bars=0;
      const originals = {};
      for (const op of ['drawImage','fillText','fillRect']) {
        originals[op] = ctx[op];
        ctx[op] = function(...args) {
          if (op==='drawImage' && [sage,sorim].includes(args[0])) {
            boxes.push(args.slice(-4));
            sizes.add([args[3],args[4],args[7],args[8]].join(','));
          } else if (op==='fillText' && /^(#|현자)/.test(args[0])) {
            tags++;
            const [text,x,y,max]=args;
            const width=Math.min(max??Infinity,this.measureText(text).width);
            boxes.push([x-width/2,y-6.5,width,13]);
          } else if (op==='fillRect' && this.fillStyle===colors.guard) {
            bars++;
            boxes.push(args);
          }
          return originals[op].apply(this,args);
        };
      }
      try { draw(); } finally { Object.assign(ctx,originals); }
      const top = wall && canvas.clientWidth>600 ? 40 : 58;
      let collisions=0, outside=0;
      for(const [i,[x,y,w,h]] of boxes.entries()){
        if (x<0 || y<top || x+w>canvas.clientWidth || y+h>canvas.clientHeight-46) outside++;
        for(const [a,b,c,d] of boxes.slice(0,i))
          if (x<a+c && a<x+w && y<b+d && b<y+h) collisions++;
      }
      return {sprites:boxes.length-tags-bars,collisions,outside,sizes:[...sizes],tags,bars};
    },state);
    if (name) await page.screenshot({path:'../Logs/'+name+'.png'});
    assert.deepEqual(result,{sprites:expected,collisions:0,outside:0,sizes:['20,27,20,27'],tags:details,bars:details});
  }

  for (const [width,height] of [[1366,768],[1280,720],[1920,1080],[761,560],[375,800],[320,568]]) {
    await wall.setViewportSize({width,height});
    for (const zone of 'CBADEF') {
      match.players.forEach((p,i)=>Object.assign(p,sites.get(zone)[i]));
      const state = match.snapshot();
      await check(wall,state,150,width===1366 && zone==='C'?'crowd-wall':null);
    }
    console.log('PASS wall',width,height,'A-F, 150 native-scale sprites, no labels or HP bars');
  }
  for (const [width,height] of [[390,844],[320,568],[844,390]]) {
    await phone.setViewportSize({width,height});
    for (const [zone,points] of sites) {
      match.players.forEach((p,i)=>Object.assign(p,points[i]));
      const state=nearby(match.snapshot(),match.players[0]);
      await check(phone,{...state,selfId:1},13,width===390 && zone==='C'?'crowd-phone':null);
    }
    console.log('PASS phone',width,height,'A-F, focus and 12 neighbours');
  }
  await wall.setViewportSize({width:1366,height:768});
  for (let step=1; step<=20; step++) {
    match.players.forEach((p,i)=>{
      const a=sites.get('C')[i], b=sites.get('ABCDEF'[i%6])[Math.floor(i/6)];
      p.x=a.x+(b.x-a.x)*step/20;
      p.y=a.y+(b.y-a.y)*step/20;
    });
    await check(wall,match.snapshot(),150);
  }
  console.log('PASS 20 frames from concentrated to distributed');
  for (const p of match.players) Object.assign(p,{x:480,y:300});
  await check(wall,match.snapshot(),150);
  await check(phone,{...nearby(match.snapshot(),match.players[0]),selfId:1},13);
  console.log('PASS coincident fighters');

  // Sample a spread-out final group so every label and bar is countable.
  match.players.forEach((p,i)=>Object.assign(p,{x:200+(i%4)*190,y:120+Math.floor(i/4)*120,hp:i<16?300:0}));
  await check(wall,match.snapshot(),16,'final-16',16);
  for (const p of match.players) Object.assign(p,{x:480,y:300});
  for (const [width,height] of [[1366,768],[761,560],[375,800],[320,568]]) {
    await wall.setViewportSize({width,height});
    await check(wall,match.snapshot(),16,null,16);
  }
  console.log('PASS 16 survivors with labels and health bars');
} finally {
  await browser?.close();
  game.close();
}
