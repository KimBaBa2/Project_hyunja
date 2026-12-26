import { chromium } from 'playwright-core';
import { PNG } from 'pngjs';
import jsQR from 'jsqr';
import { mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { serve } from '../src/server.js';

// Real-time round. No test-only messages, health edits or clock jumps.
const dir = '../Logs/round/';
await mkdir(dir, {recursive:true});
const game = await serve({port:0,screenPort:0});
const browser = await chromium.launch({channel:process.env.BROWSER || 'chrome'});
const errors = [];
async function page(mobile = true) {
  const tab = await browser.newPage({viewport:mobile ? {width:390,height:844} : {width:1440,height:900},
    isMobile:mobile,hasTouch:mobile});
  tab.setDefaultTimeout(8000);
  tab.on('pageerror', error => errors.push(error.message));
  return tab;
}
async function capture(tab,name) {
  assert.ok(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await tab.screenshot({path:dir + name + '.png',fullPage:true});
}
async function decode(tab) {
  const png = PNG.sync.read(await tab.locator('#qr').screenshot());
  return jsQR(new Uint8ClampedArray(png.data),png.width,png.height)?.data;
}
const see = (tab, selector, text, timeout=8000) => tab.waitForFunction(([s,t]) =>
  document.querySelector(s)?.textContent.includes(t), [selector,text], {timeout});

try {
  const [wall,a,b,c,d] = await Promise.all([page(false),page(),page(),page(),page()]);
  const phones = [a,b,c,d];
  await wall.goto(game.screen.replace('ws:', 'http:').replace('/screen','/'));
  const url = await decode(wall);
  assert.equal(url,game.url);
  for (const [i, phone] of phones.entries()) {
    await phone.goto(url);
    await see(phone,'#name','#'+(i+1));
    await phone.locator('[data-mode=' + ['evade','guard','guard','attack'][i] + ']').tap();
  }
  await see(wall,'#count','4 / 4');
  await see(a,'#zone','자동 복귀',15000);
  await capture(a,'return');
  await see(wall,'#zone','축소 중',16000);
  await capture(wall,'shrinking');
  await see(a,'#rank','4위',55000);
  assert.ok(await a.locator('.controls').isHidden());
  await capture(a,'eliminated');
  assert.ok(Number(await a.locator('#zoneDamage').textContent()) > 0);
  await a.selectOption('#target','4');
  await see(a,'#name','관전 중 · 현자 #4');
  await a.reload();
  await see(a,'#name','관전 중 · 현자 #4');
  assert.ok(await a.locator('[data-mode=attack]').isDisabled());
  await capture(a,'watch');
  console.log('Return, shrink, personal result, spectator selection and reload passed');
  await see(a,'#watchHint','관전 대상 탈락',55000);
  await capture(a,'reselect');
  assert.equal(await a.locator('#target option[value="4"]').count(),0);
  await a.selectOption('#target','2');
  await see(a,'#name','관전 중 · 현자 #2');
  await a.setViewportSize({width:740,height:360});
  await capture(a,'landscape');
  await a.setViewportSize({width:390,height:844});
  await wall.locator('#next').waitFor({state:'visible', timeout:50000});
  const winner = await wall.locator('#winner').textContent();
  for (const phone of phones) {
    await see(phone,'#winner',winner);
    assert.ok(await phone.locator('#target').isHidden());
  }
  await capture(wall,'result-wall');
  await capture(a,'result-phone');
  await wall.locator('#next').click();
  await see(a,'#connection','새 QR');
  await wall.locator('#qr').waitFor({state:'visible'});
  const next = await decode(wall);
  assert.notEqual(next,url);
  assert.equal(next,game.url);
  await a.goto(next);
  await see(a,'#hp','300 / 300');
  await see(a,'#name','#1');
  assert.ok(await a.locator('.records').isHidden());
  assert.ok(await a.locator('[data-mode=guard]').isEnabled());
  await see(wall,'#count','1 / 1');
  assert.deepEqual(errors,[]);
  console.log('Reselection, five matching outcomes and new QR passed:',winner);
} catch (error) {
  for (const [i,context] of browser.contexts().entries()) {
    const tab=context.pages()[0];
    if (tab) await capture(tab,'failure-'+i);
  }
  throw error;
} finally {
  await browser.close();
  game.close();
}
