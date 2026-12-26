import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { Match, nearby } from '../src/match.js';
import { serve } from '../src/server.js';

// Replay real server snapshots on a fixed clock to sample effects shorter than a frame broadcast.
function scenario(points, attackers, action) {
  const m = new Match();
  for (const [x,y] of points) {
    const p = m.join({nickname:'현자' + (m.players.length+1)});
    const sword = attackers.includes(p.id);
    Object.assign(p,{x,y,mode:sword?'attack':'guard',augment:sword?'hwasan':'shaolin',ready:sword?0:100});
  }
  m.step();
  m.step();
  const warning = m.snapshot();
  for (const p of m.players) p.mode = 'attack';
  if (action === 'miss') m.players[1].x = 380;
  if (action === 'move') m.choose(m.players[1],{type:'choose',mode:'evade',seq:1});
  m.step();
  m.step();
  return [warning, m.snapshot()];
}

function otherSect(augment) {
  // A horizontal weapon can hit the caster on the same tick as the third poison stack.
  // Keep the weapon vertical to isolate the strike under test.
  const m = new Match({random:()=>.5});
  Object.assign(m.join(), {x:480,y:300,augment});
  Object.assign(m.join(), {x:540,y:300,ready:100,
    augment:augment==='shaolin'?'tang':'hwasan',mode:augment==='shaolin'?'attack':'guard'});
  const release = augment === 'shaolin' ? 9 : 25;
  while (m.tick < release-1) m.step();
  const setup = m.snapshot();
  assert.equal(setup.hits.length,0);
  m.step();
  return [setup,m.snapshot()];
}

const fan = scenario([[480,300],[535,300],[490,234],[490,366],[415,300]], [1]);
// The four attackers are hidden by the 12-neighbour limit and the log keeps just three hits.
const group = scenario([[480,300],[420,300],[540,300],[480,240],[480,360],
  ...Array(145).fill([480,300])], [2,3,4,5]);
const miss = scenario([[480,300],[535,300]], [1], 'miss');
const moving = scenario([[480,300],[535,300]], [1], 'move');

function view(states, id, watching = 0) {
  return states.map(state => {
    const self = id ? state.players.find(p=>p.id === id) : {watching};
    return {...nearby(state,self), selfId:id};
  });
}

async function inspect(page, states, capture = false) {
  await page.evaluate(([before,after]) => {
    frame = null;
    let time = 0;
    performance.now = () => time;
    window.paint = ms => {
      time = ms;
      let offset, warnings = 0;
      const arc = ctx.arc;
      ctx.arc = function(x,y,r,start,end) {
        if (Math.abs((end-start)*180/Math.PI - 170) < 0.001) warnings++;
        arc.apply(this,arguments);
      };
      const fill = ctx.fillRect;
      ctx.fillRect = function(...args) {
        if (!offset) {
          const t = this.getTransform();
          offset = [t.e/t.a,t.f/t.d];
        }
        fill.apply(this,args);
      };
      try {
        if (ms === 0) update(before);
        else if (ms === 100 || ms === 450) update(after);
        else draw();
      } finally {
        ctx.arc = arc;
        ctx.fillRect = fill;
      }
      return {shake:shake?.strength ?? 0, slashes:slashes.length, impacts:impacts.size,
        offset, warnings, buttons:buttons.map(b=>b.getBoundingClientRect().top)};
    };
    paint(0);
  }, states);
  await page.waitForFunction(()=>canvas.width>0 && canvas.clientWidth>0);
  const before = await page.evaluate(()=>paint(25));
  assert.deepEqual([before.shake,before.slashes,before.impacts],[0,0,0]);
  assert.equal(before.warnings,states[0].swings.filter(s=>!s.thrust).length);
  if (capture) await page.screenshot({path:'../Logs/browser/warning.png'});
  const at = await page.evaluate(()=>paint(100));
  assert.equal(at.warnings,0);
  assert.deepEqual(at.buttons,before.buttons);
  // Canvas stores transform components with single-precision rounding.
  assert.ok(Math.abs(at.offset[0] - 3*at.shake) < 1e-5);
  assert.equal(at.offset[1],0);
  if (capture) await page.screenshot({path:'../Logs/browser/strike.png'});
  assert.equal((await page.evaluate(()=>paint(149))).impacts,at.impacts);
  const release = await page.evaluate(()=>paint(150));
  assert.equal(release.impacts,at.impacts); // pose has released, rebound is still running
  assert.equal(release.shake,at.shake);
  const rest = await page.evaluate(()=>paint(200));
  assert.deepEqual(rest.offset,[0,0]);
  assert.equal(rest.shake,0);
  assert.equal(rest.slashes,at.slashes);
  assert.equal((await page.evaluate(()=>paint(319))).impacts,at.impacts);
  assert.equal((await page.evaluate(()=>paint(320))).impacts,0);
  for (const ms of [400,450]) {
    const end = await page.evaluate(t=>paint(t),ms);
    assert.deepEqual([end.shake,end.slashes,end.impacts],[0,0,0]);
  }
  return [at.slashes,at.impacts,at.shake];
}

// Sample what was actually drawn, including the sprite transform, not the health bar.
async function checkRebound(page, state, own) {
  const samples = await page.evaluate(state=>{
    frame = null;
    let clock = 0;
    performance.now = () => clock;
    update(state);
    const next = structuredClone(state);
    next.tick += 2;
    const victim = next.players.find(p=>p.id===2);
    victim.impact = 6; // shield, then health damage
    victim.hp -= 4;
    const original = lighting.sprite;
    const draws = [];
    let time;
    lighting.sprite = function(c,layers,pose,at,x,y,size,flash) {
      original.apply(this,arguments);
      if (at.x !== victim.x || at.y !== victim.y) return;
      const t = c.getTransform(), dpr = canvas.width/canvas.clientWidth;
      const center = t.transformPoint(new DOMPoint(x+size/2,y+size/2));
      const pixels = c.getImageData(Math.round(center.x)-8,Math.round(center.y)-8,16,16).data;
      let tinted = 0;
      for (let i=0;i<pixels.length;i+=4) {
        if (pixels[i]===(flash===1?141:255) && pixels[i+1]===(flash===1?229:255) && pixels[i+2]===255) tinted++;
      }
      draws.push({time,flash:flash||0,sx:t.a/dpr,sy:t.d/dpr,tinted});
    };
    try {
      for (time of [0,40,50,90,170,270,280,290]) {
        clock = 100+time;
        if (time===0 || time===280) update(next);
        else if (time===290) {
          const overlapping=structuredClone(next);
          overlapping.tick++;
          overlapping.players.find(p=>p.id===2).impact=8; // already displayed
          update(overlapping);
        } else draw();
      }
    } finally { lighting.sprite=original; }
    return draws;
  },state);
  assert.deepEqual(samples.map(d=>d.flash),[1,0,2,0,0,0,0,0]);
  assert.ok(samples[0].tinted>15 && samples[2].tinted>15,JSON.stringify(samples));
  const strength = own ? 1 : .5;
  for (const [i,x,y] of [[0,.08,-.08],[2,.2,-.2],[4,-.1,.15],[5,0,0]]) {
    assert.ok(Math.abs(samples[i].sx-1-x*strength)<.002 && Math.abs(samples[i].sy-1-y*strength)<.002,
      JSON.stringify(samples[i]));
  }
}

const game = await serve({port:0,screenPort:0});
let browser;
try {
  await mkdir('../Logs/browser',{recursive:true});
  browser = await chromium.launch({channel:process.env.BROWSER || 'chrome'});
  const wall = await browser.newPage({viewport:{width:1440,height:900}});
  const phone = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await wall.goto(game.screen.replace('ws:', 'http:').replace('/screen','/'));
  await phone.goto(game.url);
  for (const page of [wall,phone]) {
    await page.waitForFunction(()=>frame && rules && characters.naturalWidth && attack.naturalHeight && thrust.naturalHeight);
    await page.evaluate(()=>{ ws.onmessage = null; });
  }
  assert.deepEqual(await inspect(wall,fan),[1,3,0]);
  assert.deepEqual(await inspect(phone,view(fan,1)),[1,3,0]);
  assert.deepEqual(await inspect(phone,view(fan,2),true),[1,3,1.1]);
  assert.deepEqual(await inspect(phone,view(fan,0,2)),[1,3,0]);
  assert.deepEqual(await inspect(phone,view(miss,1)),[1,0,0]);
  await checkRebound(phone,view(fan,2)[0],true);
  await checkRebound(phone,view(fan,1)[0],false);
  await checkRebound(wall,fan[0],false);
  const movingView = view(moving,2);
  assert.deepEqual(await inspect(phone,movingView),[1,1,1.1]);
  const positions = await phone.evaluate(([before,after])=>{
    let now = 0;
    performance.now = () => now;
    frame = null;
    update(before);
    now = 100;
    update(after);
    const victim = frame.players.find(p=>p.id===2);
    return [100,149,175,200].map(ms=>{
      now = ms;
      return position(victim).x;
    });
  },movingView);
  assert.deepEqual(positions,[535,535,541,547]);
  // Shaolin deals 24, guarded Tang deals 14. Neither should create a sword blade.
  assert.deepEqual(await inspect(phone,view(otherSect('shaolin'),2)),[0,1,2]);
  assert.deepEqual(await inspect(phone,view(otherSect('tang'),2)),[0,1,1.7]);
  // With one snapshot held still, the tip must reach exactly the advertised distance
  // at 150 ms and the same cast must expire even without another server update.
  for (const page of [phone,wall]) {
    const pair = otherSect('shaolin');
    const widths = await page.evaluate(state=>{
      let time = 0;
      performance.now = () => time;
      frame = null;
      update(state);
      const original = ctx.drawImage;
      const result = [];
      ctx.drawImage = function(image,...args) {
        if (image === thrust) result.push(args[6]);
        original.call(this,image,...args);
      };
      try {
        for (time of [0,50,100,350]) draw();
        update(state); // A repeated snapshot must not restart the effect.
      } finally { ctx.drawImage = original; }
      return result;
    },page===phone ? view(pair,1)[0] : pair[0]);
    assert.equal(widths.length,3);
    assert.ok(Math.abs(widths[0]*3-widths[2])<1e-5);
    assert.ok(Math.abs(widths[1]*1.5-widths[2])<1e-5);
    await page.evaluate(()=>{ performance.now=()=>100; draw(); });
    await page.screenshot({path:'../Logs/browser/thrust-'+(page===phone?'phone':'wall')+'.png'});
  }
  const crowded = view(group,150);
  assert.equal(crowded[1].hits.length,3);
  assert.equal(crowded[1].players.length,13);
  assert.ok(crowded[1].swings.every(s=>!crowded[1].players.some(p=>p.id===s.from)));
  assert.deepEqual(await inspect(phone,crowded),[4,13,2]);
  assert.deepEqual(await phone.evaluate(()=>[2,5,10,20,300].map(shakeStrength)),[0.5,1,1.5,2,2]);
  const [previous, current] = view(fan,2);
  const watch = view(fan,0,3)[1];
  const baseline = await phone.evaluate(({previous,current,watch})=>{
    frame = null;
    update(current);
    const first = [slashes.length,impacts.size,shake];
    update(previous);
    update(current);
    update(watch);
    return [...first, slashes.length,impacts.size,shake];
  },{previous,current,watch});
  assert.deepEqual(baseline,[0,0,null,0,0,null]);
  console.log('Hwasan area strike, Shaolin, Tang, miss, victim-only shake, shield and white pixels, 50/100/220 ms timing, bounded rebound, grouped damage, repeat, reconnect and cut passed');
} finally {
  await browser?.close();
  game.close();
}
