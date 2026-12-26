import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {request} from 'node:http';
import {WebSocket} from 'ws';
import {serve} from '../src/server.js';
import {Match} from '../src/match.js';
import {createPortal,hostGrant,portalUrl} from '../src/portal.js';
import {peer,ticket} from '../tools/peer.js';

async function fixture(t, options={}) {
  const adminCode = options.adminCode || randomBytes(32).toString('hex');
  const game = await serve({port:0,screenPort:0,adminCode,standby:true,...options});
  t.after(game.close);
  const post = (command,headers={}) => fetch(game.local + '/host', {
    method:'POST', headers:{'Content-Type':'application/json',Authorization:'Bearer '+hostGrant(adminCode),...headers},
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
  assert.equal((await post(status,{Authorization:'Bearer '+adminCode})).status,401);
  assert.equal((await post(status,{Authorization:'Bearer '+hostGrant(adminCode,Date.now()-60000)})).status,401);
  assert.equal((await post(status,{Authorization:'Bearer '+hostGrant(adminCode,Date.now()-30000)})).status,200);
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
  assert.equal((await post({action:'status',extra:true})).status,400);
  assert.equal((await post({action:'open',round:[round]})).status,400);
  assert.equal((await post({action:'close',round,required:2})).status,400);
  assert.equal((await post({action:'close',round})).status,409);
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
  assert.equal('key' in welcome,false);
  assert.equal(JSON.stringify(welcome).includes(adminCode),false);
  const waiting = await wall.until(s=>s.standby);
  assert.equal(waiting.phase,'waiting');
  assert.equal(waiting.canJoin,false);
  const host = request(game.local+'/host',{method:'POST',headers:{
    Host:'wrong.invalid',Authorization:'Bearer '+hostGrant(adminCode),'Content-Type':'application/json'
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
  wall.ws.send(JSON.stringify({type:'start',key:game.url.split('/').pop()}));
  await wall.until(s=>s.type==='state');
  assert.equal((await admin()).phase,'waiting');
  const requests = await Promise.all([post(start),post(start)]);
  assert.deepEqual(requests.map(r=>r.status).sort(),[200,409]);
  await wall.until(s=>s.phase==='countdown');
  assert.equal((await admin()).phase,'countdown');
  assert.equal((await post({action:'next',round:lobby.round})).status,409);
  assert.equal((await post({action:'close',round:lobby.round})).status,409);
  await wall.until(s=>s.phase==='selection',7000);
  assert.equal((await post({action:'close',round:lobby.round})).status,409);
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
  const wall = peer(game.screen);
  await wall.ready;
  const previous = game.url;
  wall.ws.send(JSON.stringify({type:'next',key:previous.split('/').pop()}));
  await wall.until(s=>s.type==='state');
  assert.equal(game.url,previous);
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
  await assert.rejects(serve({standby:true}),/서버 인증 키/);
  await assert.rejects(serve({adminCode:randomBytes(10).toString('hex')}),/서버 인증 키/);
});

test('signed standby announcement exposes capability but never the operator code',async t=>{
  const adminCode = randomBytes(32).toString('hex');
  const messages=[];
  const portal = await createPortal(async ()=>'stub',async (_,options)=>{
    messages.push(options.body);
    return {status:204};
  },adminCode);
  const {game} = await fixture(t,{adminCode,portal,publicOrigin:'https://test.invalid'});
  const wall = peer(game.screen);
  await wall.ready;
  await wall.until(s=>s.standby);
  assert.equal(messages.length,1);
  assert.equal(messages[0].includes(adminCode),false);
  assert.equal(JSON.parse(messages[0]).admin,true);
  const {grant,signedAt} = JSON.parse(messages[0]);
  assert.equal(grant,hostGrant(adminCode,signedAt));
  assert.equal(JSON.parse(messages[0]).mode,'standby');
});


test('failed host grants are throttled independently of legitimate requests',async t=>{
  const {post,admin} = await fixture(t);
  const bad = {Authorization:'Bearer '+randomBytes(32).toString('hex')};
  for (let i=0;i<20;i++) assert.equal((await post({action:'status'},bad)).status,401);
  const limited = await post({action:'status'},bad);
  assert.equal(limited.status,429);
  assert.ok(Number(limited.headers.get('retry-after'))>0);
  assert.equal((await admin()).phase,'standby');
});

test('closing a waiting or finished lobby revokes old links and preserves the configured minimum',async t=>{
  const {game,post,admin} = await fixture(t);
  const lobby = await admin({action:'open',round:(await admin()).round,required:3});
  const previous = game.url;
  const phone = peer(previous,await ticket(previous));
  const hello = await phone.ready;
  assert.equal('key' in hello,false);
  assert.equal(await phone.profile('참가자'),'saved');
  const closed = once(phone.ws,'close');
  const close = {action:'close',round:lobby.round};
  const standby = await admin(close);
  assert.equal((await closed)[0],4005);
  assert.equal(standby.phase,'standby');
  assert.equal(standby.count,0);
  assert.notEqual(standby.round,lobby.round);
  assert.notEqual(game.url,previous);
  assert.equal((await post(close)).status,409);
  assert.equal((await fetch(previous)).status,404);
  assert.equal((await fetch(game.url)).status,404);
  assert.equal(await (await fetch(game.local+'/host-ready')).text(),'ready');
  const fresh = await admin({action:'open',round:standby.round});
  assert.equal(fresh.phase,'waiting');
  assert.equal(fresh.required,3);
  assert.equal((await post(close)).status,409);
  assert.equal((await fetch(previous)).status,404);
  const next = peer(game.url,await ticket(game.url));
  assert.notEqual((await next.ready).lobbyId,hello.lobbyId);
  assert.equal(await next.profile('재참가자'),'saved');
  assert.equal((await post({action:'start',round:fresh.round})).status,409);
  const result = new Match();
  const finished = await fixture(t,{match:result,standby:false});
  result.result={winner:0};
  assert.equal((await finished.admin({action:'close',round:(await finished.admin()).round})).phase,'standby');
});

test('managed Quick Tunnel renewal preserves the fixed QR and active match',async t=>{
  const updates = [];
  const portal = {update:(...args)=>updates.push(args),close(){}};
  const {game} = await fixture(t,{standby:false,portal,openTunnel:async ()=>'https://old.trycloudflare.com'});
  const wall = peer(game.screen);
  const hello = await wall.ready;
  const path = new URL(game.url).pathname;
  const ws = new WebSocket(game.local.replace('http:','ws:')+path+'/play',{
    origin:'https://old.trycloudflare.com',headers:{Host:'old.trycloudflare.com',Cookie:'hyunja='+'a'.repeat(32)}
  });
  await once(ws,'open');
  for (const bad of ['http://new.trycloudflare.com','https://new.trycloudflare.com.invalid','https://new.trycloudflare.com/path'])
    assert.throws(()=>game.reconnectTunnel(bad),/Quick Tunnel/);
  assert.equal(game.url,hello.url);
  const closed = once(wall.ws,'close');
  game.reconnectTunnel('https://new.trycloudflare.com');
  assert.equal((await closed)[0],4004);
  assert.equal(game.url,'https://new.trycloudflare.com'+path);
  assert.equal(updates.at(-1)[0],game.url);
  assert.equal(updates.at(-1)[1].phase,'waiting');
  assert.equal(updates.at(-1)[2],true);
  const fresh = await peer(game.screen).ready;
  assert.equal(fresh.qr,hello.qr);
  assert.equal(fresh.url,game.url);
  assert.equal(ws.readyState,WebSocket.OPEN);
});

test('connection limits keep a registered player’s seat and bound display sockets',async t=>{
  const {game} = await fixture(t,{standby:false});
  const cookie = await ticket(game.url);
  const registered = peer(game.url,cookie);
  await registered.ready;
  assert.equal(await registered.profile('현자'),'saved');
  await registered.close();
  const guests = [];
  // Limit concurrent handshakes to stay below the OS listen backlog.
  while (guests.length < 299) {
    const batch = Array.from({length:Math.min(15,299-guests.length)},()=>
      peer(game.url,'hyunja='+randomBytes(24).toString('base64url')));
    await Promise.all(batch.map(p=>p.ready));
    guests.push(...batch);
  }
  const extra = new WebSocket(game.url.replace('http:','ws:')+'/play',{
    origin:game.local,headers:{Cookie:'hyunja='+randomBytes(24).toString('base64url')}
  });
  assert.match((await once(extra,'error'))[0].message,/503/);
  const back = peer(game.url,cookie);
  assert.equal((await back.ready).nickname,'현자');
  assert.equal(back.id,registered.id);
  const walls = Array.from({length:8},()=>peer(game.screen));
  await Promise.all(walls.map(w=>w.ready));
  assert.match((await once(new WebSocket(game.screen),'error'))[0].message,/503/);
  const closed = once(guests[0].ws,'close');
  guests[0].ws.send('x'.repeat(513));
  assert.equal((await closed)[0],1009);
  const fresh = peer(game.url,await ticket(game.url));
  await fresh.ready;
  assert.equal(await fresh.profile('신규'),'saved');
});
