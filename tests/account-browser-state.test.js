import test from 'node:test';
import assert from 'node:assert/strict';

test('browser account keeps only CSRF in readable state and 429/network errors do not discard session',async()=>{
 const auth=await import('../account-auth.js?state-test');const previous=globalThis.fetch;const calls=[];
 try{
  const states=[];const stop=auth.onAccountSessionChange(s=>states.push(s.csrfToken));
  auth.acceptAccountSession({authenticated:true,user:{id:'fixture',role:'student'},csrfToken:'csrf-fixture'});
  globalThis.fetch=async(url,options)=>{calls.push({url,options});return new Response(JSON.stringify({error:'Wait',code:'API_MINUTE'}),{status:429,headers:{'Retry-After':'42'}});};
  await assert.rejects(auth.accountRequest('sessions/revoke',{sessionId:'fixture'}),e=>e.status===429&&e.retryAfter===42&&e.code==='API_MINUTE');
  assert.equal(auth.accountState().authenticated,true);assert.equal(calls[0].options.headers['X-CSRF-Token'],'csrf-fixture');assert.equal(calls[0].options.credentials,'same-origin');assert.equal(calls[0].options.headers.Authorization,undefined);
  globalThis.fetch=async()=>{throw new Error('offline');};await assert.rejects(auth.accountRequest('session'),/Нет связи/);assert.equal(auth.accountState().authenticated,true);
  auth.acceptAccountSession({authenticated:false});assert.equal(auth.accountState().csrfToken,null);assert.deepEqual(states,['csrf-fixture',null]);stop();
 }finally{globalThis.fetch=previous;}
});

test('late anonymous session response cannot replace a newer successful browser login',async()=>{
 const auth=await import('../account-auth.js?race-test'),previous=globalThis.fetch;let finish;
 try{
  globalThis.fetch=()=>new Promise(resolve=>finish=resolve);const pending=auth.loadAccountSession(true);
  auth.acceptAccountSession({authenticated:true,user:{id:'new-login',role:'student'},csrfToken:'new-csrf'});
  finish(new Response(JSON.stringify({authenticated:false,user:null,csrfToken:null})));await pending;
  assert.equal(auth.accountState().user.id,'new-login');assert.equal(auth.accountState().csrfToken,'new-csrf');
 }finally{globalThis.fetch=previous;}
});
