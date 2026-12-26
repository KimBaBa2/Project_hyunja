import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {request} from 'node:http';
import {WebSocket} from 'ws';
import {serve} from '../src/server.js';
import {Match} from '../src/match.js';
import {createPortal,portalUrl} from '../src/portal.js';
import {peer,ticket} from '../tools/peer.js';

async function fixture(t, options={}) {
  const adminCode = randomBytes(10).toString('hex');
  const game = await serve({port:0,screenPort:0,adminCode,standby:true,...options});
  t.after(game.close);
  const post = (command,headers={}) => fetch(game.local + '/host', {
    method:'POST', headers:{'Content-Type':'application/json',Authorization:'Bearer '+adminCode,...headers},
    body:typeof command === 'string' ? command : JSON.stringify(command)
  });
  async function admin(command={action:'status'}) {
    const res = await post(command);
    assert.equal(res.status,200);
    assert.equal(res.headers.get('cache-control'),'no-store');
    return res.json();
  }
  return {game,admin,post,adminCode};
}

test('only authenticated server requests can manage a hosted game',async t=>{
  const {game,post,admin,adminCode} = await fixture(t);
  const status = {action:'status'};
  assert.equal((await fetch(game.local+'/host')).status,405);
  assert.equal((await post(status,{Authorization:''})).status,401);
  assert.equal((await post(status,{Authorization:'Bearer '+randomBytes(10).toString('hex')})).status,401);
  assert.equal((await post(status,{Origin:'https://other.invalid'})).status,403);
  assert.equal((await post(status,{Origin:portalUrl})).status,200);
  assert.equal((await post(status,{'Content-Type':'text/plain'})).status,415);
  assert.equal((await post('x'.repeat(513))).status,413);
  assert.equal((await post('{')).status,400);
  assert.equal((await post({action:'shutdown'})).status,400);
  const {round,phase,required} = await admin();
  assert.equal(phase,'standby');
  assert.equal(required,150);
  for (const bad of [1,151,2.5,'5',null])
    assert.equal((await post({action:'open',round,required:bad})).status,400);
  assert.equal((await post({action:'open'})).status,409);
  assert.equal((await post({action:'start',round})).status,409);
  assert.equal((await post({action:'next',round})).status,409);
  assert.equal((await fetch(game.url)).status,404);
  assert.equal(await (await fetch(game.local+'/host-ready')).text(),'ready');
  const ws = new WebSocket(game.url.replace('http:','ws:')+'/play',{
    origin:game.local,headers:{Cookie:'hyunja='+'a'.repeat(32)}
  });
  const [error] = await once(ws,'error');
  assert.match(error.message,/403/);
  const wall = peer(game.screen);
  const welcome = await wall.ready;
  assert.notEqual(round,welcome.key);
  assert.equal(JSON.stringify(welcome).includes(adminCode),false);
  const waiting = await wall.until(s=>s.standby);
  assert.equal(waiting.phase,'waiting');
  assert.equal(waiting.canJoin,false);
  const host = request(game.local+'/host',{method:'POST',headers:{
    Host:'wrong.invalid',Authorization:'Bearer '+adminCode,'Content-Type':'application/json'
  }});
  host.end(JSON.stringify(status));
  const [res] = await once(host,'response');
  assert.equal(res.statusCode,404);
  res.resume();
});

test('open, join and start share one roster and one countdown across the wall and Site',async t=>{
  const {game,post,admin} = await fixture(t);
  const wall = peer(game.screen);
  const welcome = await wall.ready;
  const initial = await admin();
  const open = {action:'open',round:initial.round,required:3};
  const lobby = await admin(open);
  assert.notEqual(lobby.round,initial.round);
  assert.equal(lobby.phase,'waiting');
  assert.equal((await post(open)).status,409);
  const state = await wall.until(s=>s.canJoin);
  assert.equal(state.required,3);
  assert.equal(welcome.url,game.url);
  const start = {action:'start',round:lobby.round};
  for (const name of ['하나','둘','셋']) {
    assert.equal((await post(start)).status,409);
    const phone = peer(game.url,await ticket(game.url));
    await phone.ready;
    assert.equal(await phone.profile(name,'비공개'), 'saved');
    if (name==='둘') await phone.close();
  }
  const roster = await admin();
  assert.equal(roster.count,3);
  assert.equal(JSON.stringify(roster).includes('비공개'),false);
  assert.deepEqual(roster.roster.map(p=>p.nickname),['하나','둘','셋']);
  assert.equal(roster.roster[1].online,false);
  assert.deepEqual(Object.keys(roster.roster[0]).sort(),['id','nickname','online']);
  const requests = await Promise.all([post(start),post(start)]);
  assert.deepEqual(requests.map(r=>r.status).sort(),[200,409]);
  await wall.until(s=>s.phase==='countdown');
  assert.equal((await admin()).phase,'countdown');
  assert.equal((await post({action:'next',round:lobby.round})).status,409);
  await wall.until(s=>s.phase==='selection',7000);
  const selection = await admin();
  assert.equal(selection.phase,'selection');
  assert.equal(selection.alive,3);
  assert.equal(selection.roster.length,3);
  assert.deepEqual(Object.keys(selection.roster[0]).sort(),['id','nickname','online']);
});

test('only a finished round can rotate and stale controls never open another round',async t=>{
  const match = new Match();
  const {game,post,admin} = await fixture(t,{match,standby:false});
  const {round,phase} = await admin();
  assert.equal(phase,'waiting');
  assert.equal((await post({action:'open',round})).status,409);
  const next = {action:'next',round,required:150};
  assert.equal((await post(next)).status,409);
  match.result={winner:1,nickname:'별',victoryLine:'비공개'};
  const result = await admin();
  assert.equal(result.phase,'finished');
  assert.equal(result.winner,'별');
  assert.equal(JSON.stringify(result).includes('비공개'),false);
  const replies = await Promise.all([post(next),post(next)]);
  assert.deepEqual(replies.map(r=>r.status).sort(),[200,409]);
  const lobby = await admin();
  assert.notEqual(lobby.round,round);
  assert.equal(lobby.required,150);
  assert.equal(lobby.count,0);
  assert.equal(lobby.phase,'waiting');
  assert.equal((await post(next)).status,409);
  assert.equal((await post({action:'start',round})).status,409);
  assert.equal((await peer(game.screen).ready).allowBots,false);
});

test('PC restart keeps the minimum count and local-only launches expose no management API',async t=>{
  const match = new Match();
  const {game,admin} = await fixture(t,{match});
  const {round} = await admin();
  await admin({action:'open',round,required:47});
  match.result={winner:0};
  assert.ok(await game.restart());
  assert.equal((await admin()).required,47);
  const local = await serve({port:0,screenPort:0});
  t.after(local.close);
  assert.equal((await fetch(local.local+'/host-ready')).status,404);
  assert.equal((await fetch(local.local+'/host',{method:'POST'})).status,404);
  await assert.rejects(serve({standby:true}),/관리자 코드/);
});

test('signed standby announcement exposes capability but never the operator code',async t=>{
  const messages=[];
  const portal = await createPortal(async ()=>'stub',async (_,options)=>{
    messages.push(options.body);
    return {status:204};
  });
  const {game,adminCode} = await fixture(t,{portal,publicOrigin:'https://test.invalid'});
  const wall = peer(game.screen);
  await wall.ready;
  await wall.until(s=>s.standby);
  assert.equal(messages.length,1);
  assert.equal(messages[0].includes(adminCode),false);
  assert.equal(JSON.parse(messages[0]).admin,true);
  assert.equal(JSON.parse(messages[0]).mode,'standby');
});
