import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { serve } from '../src/server.js';
import { peer,ticket } from './peer.js';

const game=await serve({port:0,screenPort:0});
let browser;
try{
  browser=await chromium.launch({channel:process.env.BROWSER||'chrome'});
  const phone=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const errors=[];
  phone.on('pageerror',e=>errors.push(e.message));
  const wall=peer(game.screen),other=peer(game.url,await ticket(game.url));
  await Promise.all([wall.ready,other.ready]);
  await other.profile('상대');
  await phone.goto(game.url);
  await phone.fill('#nickname','테스트');
  await wall.until(m=>m.count===2);
  const hwasan = process.argv.includes('--hwasan');
  const picks=hwasan ? ['hwasan','H02','H06','H08','H11','H14','HU1'] : ['shaolin','S02','S06','S08','S11','S14','SU1'];
  await phone.locator('[data-choice="'+picks[0]+'"]').tap();
  const hair = n => phone.locator('[data-hair="'+n+'"]');
  await hair(2).waitFor({state:'visible',timeout:15000});
  assert.equal(await phone.locator('[data-hair]:visible').count(), hwasan ? 4 : 2);
  await phone.waitForFunction(()=>characters.naturalWidth === 204 && characters.naturalHeight === 238);
  for (const n of hwasan ? [0,1,3,2] : [0,2]) {
    const row = hwasan ? 3 + n : n === 2 ? 2 : 1;
    const preview = await hair(n).locator('span').evaluate(el=>getComputedStyle(el).backgroundPositionY);
    assert.equal(Math.round(parseFloat(preview) * 6 / 100), row);
    await hair(n).tap();
    await phone.waitForFunction(n=>frame?.loadout?.hair===n,n);
  }
  await phone.screenshot({path:'../Logs/lobby-'+picks[0]+'.png',fullPage:true});
  await phone.locator('[data-choice=tang]').tap();
  await phone.waitForFunction(()=>frame.loadout.augment==='tang');
  assert.ok(await phone.locator('#hairOptions').isHidden());
  await phone.locator('[data-choice="'+picks[0]+'"]').tap();
  await phone.waitForFunction(()=>frame.loadout.hair===2);
  await phone.reload();
  await phone.locator('[data-hair="2"][aria-pressed="true"]').waitFor({timeout:6000});
  const started=wall.start();
  for(const [round,id] of picks.entries()){
    if(!round) continue;
    const button=phone.locator('[data-choice="'+id+'"]');
    await button.waitFor({state:'visible',timeout:18000});
    if(round===6)await phone.screenshot({path:'../Logs/cards.png'});
    await button.tap();
    await wall.until(m=>m.phase==='selection'&&m.round===round&&m.picked===1);
    if(round===3)await phone.reload();
  }
  await phone.locator('[data-zone="A"]').waitFor({timeout:13000});
  assert.equal(await phone.locator('[data-zone]').count(),6);
  for (const zone of ['A','B','A']) {
    await phone.locator('[data-zone="'+zone+'"]').tap();
    await phone.locator('[data-zone="'+zone+'"][aria-pressed="true"]').waitFor({timeout:1500});
    await wall.until(m=>m.phase==='zone' && m.density[zone==='A'?0:1]===1);
  }
  await phone.reload();
  await phone.locator('[data-zone="A"][aria-pressed="true"]').waitFor({timeout:3000});
  await phone.screenshot({path:'../Logs/zone-choice.png'});
  await started;
  await phone.locator('#ultimate:enabled').waitFor();
  await phone.screenshot({path:'../Logs/outline-' + picks[0] + '-battle.png'});
  await phone.locator('#ultimate:enabled').tap();
  await phone.getByText('사용 완료',{exact:true}).waitFor({timeout:4000});
  assert.deepEqual(errors,[]);
  console.log('PASS: 7 choices, hair switch, zone changes, reconnect, ultimate',picks);
}finally{
  await browser?.close();
  game.close();
}
