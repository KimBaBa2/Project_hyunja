import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {operators,verifier} from '../src/operators.js';

const password=randomBytes(24).toString('hex');
const config=await verifier(password);
const minute=60_000;

test('operator verification rejects malformed configuration and limits retries',async()=>{
  assert.throws(()=>operators({version:1}));
  await assert.rejects(verifier('short'));
  let now=0;
  const auth=operators(config,()=>now);
  assert.deepEqual(await auth.login('x'.repeat(129),'a'),{status:400});
  for(let n=0;n<5;n++) assert.deepEqual(await auth.login('wrong','a'),{status:401});
  assert.deepEqual(await auth.login(password,'a'),{status:429});
  now+=minute;
  const login=auth.login(password,'a');
  assert.equal((await auth.login(password,'b')).status,429);
  assert.equal((await login).status,200);
});

test('polls cannot renew a login and logging out invalidates just that session',async()=>{
  let now=0;
  const auth=operators(config,()=>now);
  const {token}=await auth.login(password);
  const other=(await auth.login(password)).token;
  assert.match(token,/^[a-f0-9]{64}$/);
  assert.notEqual(token,other);
  assert.equal(auth.authorize(undefined,'open'),401);
  assert.equal(auth.authorize(other,'logout'),204);
  assert.equal(auth.authorize(other,'status'),401);
  now+=14*minute;
  assert.equal(auth.authorize(token,'status'),200);
  now+=minute;
  assert.equal(auth.authorize(token,'open'),401);
});

test('active operator must log in again after four hours',async()=>{
  let now=0;
  const auth=operators(config,()=>now);
  const {token}=await auth.login(password);
  for(now=10*minute;now<240*minute;now+=10*minute)
    assert.equal(auth.authorize(token,'open'),200);
  assert.equal(auth.authorize(token,'status'),401);
});
