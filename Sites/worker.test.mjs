import {test,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {handle} from './worker.mjs';

beforeEach(t => {
  t.mock.method(globalThis,'fetch',async()=>new Response('<input id="nickname">'));
});

const algorithm = {name:'ECDSA',namedCurve:'P-256'};
const keys = await crypto.subtle.generateKey(algorithm,true,['sign','verify']);
const publicKey = Buffer.from(await crypto.subtle.exportKey('raw',keys.publicKey)).toString('hex');
const matchUrl = 'https://match.trycloudflare.com/join/'+'ab'.repeat(12);
const now = Date.now();
const base = {url:matchUrl,mode:'join',start:now,seq:1,signedAt:now};

function setup() {
  let state,etag = 0;
  const env = {ARENA_OWNER_EMAIL:'owner@example.test',ARENA_PUBLIC_KEY:publicKey,BUCKET:{
    async get() {
      if (!state) return null;
      const data = state;
      return {etag:String(etag),json:async()=>JSON.parse(data)};
    },
    async put(key,body,{onlyIf}) {
      if (state ? onlyIf.etagMatches !== String(etag) : onlyIf.etagDoesNotMatch !== '*') return null;
      state = body;
      return {etag:String(++etag)};
    }
  }};
  const call = (path,options) => handle(new Request('https://site.test'+path,options),env,{});
  return {
    async put(fields={},tamper=false) {
      const body = JSON.stringify({...base,...fields});
      const signature = await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},keys.privateKey,Buffer.from(body));
      const res = await call('/api/match',{method:'PUT',headers:{
        'x-arena-signature':Buffer.from(signature).toString('hex'),'content-length':String(body.length)
      },body:tamper ? body.replace('join','fake') : body});
      return res.status;
    },
    async host(input, email='owner@example.test', origin='https://site.test') {
      const body = JSON.stringify(input);
      return call('/api/admin',{method:'POST',body,headers:{origin,
        ...(email ? {'oai-authenticated-user-id':'local-test-user','oai-authenticated-user-email':email} : {}),
        'content-type':'application/json','content-length':String(body.length)}});
    },
    async mode() { return (await (await call('/api/match')).json()).mode; },
    async target() { return (await call('/join?url=https://bad.invalid')).headers.get('location'); },
    expire() { state = JSON.stringify({...JSON.parse(state),expires:Date.now()-1}); }
  };
}
test('only signed fresh game URLs can become redirect targets',async()=>{
  const site = setup();
  assert.equal(await site.mode(),'offline');
  assert.equal(await site.target(),'/?closed');
  assert.equal(await site.put({},true),403);
  for (const url of [matchUrl+'?x',matchUrl+'/..',matchUrl.replace('match','evil@match'),
    matchUrl.replace('https','http'),matchUrl.replace('.com','.com.evil.invalid')]) {
    assert.equal(await site.put({url}),400);
  }
  assert.equal(await site.put({start:now-100000,signedAt:now-40000}),400);
  assert.equal(await site.put(),204);
  assert.equal(await site.target(),matchUrl);
  assert.equal(await site.mode(),'join');
  site.expire();
  assert.equal(await site.mode(),'offline');
  assert.equal(await site.target(),'/?closed');
});
test('concurrent writes, round rotation, new servers and shutdown preserve the latest state',async()=>{
  const site = setup();
  await Promise.all([site.put(),site.put({seq:2,mode:'watch'})]);
  assert.equal(await site.mode(),'watch');
  assert.equal(await site.put({seq:2,mode:'offline'}),409);
  const next = matchUrl.replace('ab','cc');
  assert.equal(await site.put({url:next,seq:3}),204);
  assert.equal(await site.target(),next);
  assert.equal(await site.put({start:now-1,seq:42,mode:'offline'}),409);
  assert.equal(await site.put({seq:4,mode:'result'}),204);
  assert.equal(await site.mode(),'result');
  assert.equal(await site.put({seq:5,mode:'offline'}),204);
  assert.equal(await site.target(),'/?closed');
  assert.equal(await site.put({seq:4}),409);
});
test('new address stays hidden until the remote lobby responds',async()=>{
  const site = setup();
  fetch.mock.mockImplementationOnce(async()=>{throw Error('DNS unavailable');});
  assert.equal(await site.put(),503);
  fetch.mock.mockImplementationOnce(async()=>new Response('Starting'));
  assert.equal(await site.put({seq:2}),503);
  assert.equal(await site.mode(),'offline');
  assert.equal(await site.put({seq:3}),204);
  assert.equal(await site.target(),matchUrl);
});

test('only the signed-in owner can relay commands to the current PC',async()=>{
  const site=setup();
  const grant = 'ab'.repeat(32);
  const status = {action:'status'};
  assert.equal((await site.host(status)).status,503);
  assert.equal(await site.put({mode:'standby'}),400);
  assert.equal(await site.put({mode:'standby',admin:true}),400);
  let calls=0;
  fetch.mock.mockImplementation(async (url,opts)=>{
    if (url.endsWith('/host-ready')) return new Response('ready');
    if (url.includes('/join/')) return new Response('<input id="nickname">');
    calls++;
    if (url!=='https://match.trycloudflare.com/host' || opts.redirect!=='error') return new Response(null,{status:400});
    if (opts.headers.Authorization !== 'Bearer '+grant) return new Response(null,{status:401});
    const input=JSON.parse(opts.body);
    if (input.round==='stale') return new Response(null,{status:409});
    return Response.json({phase:'standby',round:'1',roster:[],input});
  });
  const standby={mode:'standby',admin:true,grant};
  assert.equal(await site.put(standby),204);
  assert.equal(await site.mode(),'offline');
  assert.equal(await site.target(),'/?closed');
  assert.equal((await site.host({...status,email:'owner@example.test'},null)).status,401);
  assert.equal((await site.host(status,'visitor@example.test')).status,403);
  assert.equal((await site.host(status,undefined,'https://other.test')).status,403);
  assert.equal((await site.host({action:'login'})).status,400);
  assert.equal(calls,0);
  const response=await site.host(status,'OWNER@example.test');
  assert.equal(response.status,200);
  assert.equal(response.headers.get('set-cookie'),null);
  assert.ok(!(await response.text()).includes(grant));
  const open={action:'open',round:'1',required:5};
  assert.equal((await site.host({...open,required:151})).status,400);
  assert.equal((await site.host({...open,round:'stale'})).status,409);
  assert.deepEqual((await (await site.host({...open,url:'https://untrusted.test'})).json()).input,open);
  assert.equal(await site.put({seq:2,admin:true,grant}),204);
  assert.equal(await site.target(),matchUrl);
  assert.equal((await site.host({action:'close',round:'1'})).status,200);
  site.expire();
  assert.equal((await site.host(status)).status,503);
  assert.equal(await site.put({seq:3,mode:'offline'}),204);
  assert.equal((await site.host(status)).status,503);
});
