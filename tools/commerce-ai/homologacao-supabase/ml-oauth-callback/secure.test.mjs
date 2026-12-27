import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ROOT,CALLBACK,APP,API,SELLERS,keyFromHex,seal,open,nonce,hash,testIdentity} from './secure.mjs';
let handler;
const env={SUPABASE_URL:ROOT,ML_TEST_OPERATOR_KEY:'a'.repeat(64),ML_TEST_ENCRYPTION_KEY:'b'.repeat(64),ML_TEST_CLIENT_SECRET:'fixture-client-secret',SUPABASE_SERVICE_ROLE_KEY:'fixture-service-key'};
globalThis.Deno={env:{get:k=>env[k]},serve:fn=>{handler=fn;}};
await import('./live-index.ts');
const [seller,other]=SELLERS, fixtureToken={user_id:Number(seller),access_token:'fixture-access-token-not-real',refresh_token:'fixture-refresh-token-not-real',expires_in:21600,scope:'write offline_access'};
let stateRow,tokenRow,calls=[],who,token;
function reset(){stateRow=null;tokenRow=null;calls=[];who={id:Number(seller),site_id:'MLB',tags:['test_user']};token={...fixtureToken};}
globalThis.fetch=async(url,opts)=>{
 calls.push(url);assert.equal(opts.redirect,'error');
 if(url===ROOT+'/rest/v1/rpc/nox_ml_test_start'){const a=JSON.parse(opts.body);if(stateRow)return Response.json(false);stateRow={...a};return Response.json(true);}
 if(url===ROOT+'/rest/v1/rpc/nox_ml_test_take'){const a=JSON.parse(opts.body);if(!stateRow||stateRow.used||a.p_state!==stateRow.p_state||a.p_cookie!==stateRow.p_cookie)return Response.json([]);stateRow.used=true;return Response.json([{seller_id:stateRow.p_seller,envelope:stateRow.p_envelope}]);}
 if(url===API+'/oauth/token'){assert.equal(opts.body.get('redirect_uri'),CALLBACK);assert.equal(opts.body.get('client_id'),APP);assert.equal(opts.body.get('code_verifier').length,43);return Response.json(token);}
 if(url===API+'/users/me')return Response.json(who);
 if(url===ROOT+'/rest/v1/rpc/nox_ml_test_save'){tokenRow=JSON.parse(opts.body);return Response.json(true);}
 if(url===ROOT+'/rest/v1/rpc/nox_ml_test_status')return Response.json([]);
 throw Error('unexpected route');
};
const start=(s=seller,k=env.ML_TEST_OPERATOR_KEY)=>handler(new Request(CALLBACK+'/start',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({seller:s,operator:k})}));
async function begin(){const r=await start();assert.equal(r.status,303);const u=new URL(r.headers.get('location'));assert.equal(u.searchParams.get('client_id'),APP);assert.equal(u.searchParams.get('code_challenge_method'),'S256');return {state:u.searchParams.get('state'),cookie:r.headers.get('set-cookie').split(';')[0]};}
function finish(a){return handler(new Request(CALLBACK+'?'+new URLSearchParams({code:'TG-fixture',state:a.state}),{headers:{cookie:a.cookie}}));}
test('projeto divergente bloqueado',async()=>{reset();env.SUPABASE_URL='https://other.supabase.co';assert.equal((await start()).status,423);env.SUPABASE_URL=ROOT;assert.equal(calls.length,0);});
test('secret ausente bloqueia tudo',async()=>{reset();const s=env.ML_TEST_CLIENT_SECRET;env.ML_TEST_CLIENT_SECRET='';assert.equal((await start()).status,423);env.ML_TEST_CLIENT_SECRET=s;assert.equal(calls.length,0);});
test('operador incorreto recusado',async()=>{reset();assert.equal((await start(seller,'wrong')).status,403);assert.equal(calls.length,0);});
test('comprador e contas não listadas recusados',async()=>{reset();for(const s of ['3969441668','1'])assert.equal((await start(s)).status,403);assert.equal(calls.length,0);});
test('PKCE, state e cookie gerados; secret nunca na URL',async()=>{reset();const a=await begin();assert.equal(a.state.length,43);assert.match(a.cookie,/^__Host-noxmltest=/);assert.equal(stateRow.p_state,await hash(a.state));assert.ok(!JSON.stringify(stateRow).includes(env.ML_TEST_CLIENT_SECRET));});
test('cookie divergente não chega à API ML',async()=>{reset();const a=await begin();const r=await finish({...a,cookie:'__Host-noxmltest='+nonce()});assert.match(r.headers.get('location'),/recusado$/);assert.ok(!calls.some(c=>c.startsWith(API)));});
test('state divergente não chega à API ML',async()=>{reset();const a=await begin();const r=await finish({...a,state:nonce()});assert.match(r.headers.get('location'),/recusado$/);assert.ok(!calls.some(c=>c.startsWith(API)));});
test('credencial de conta divergente recusada antes do perfil',async()=>{reset();const a=await begin();token.user_id=Number(other);const r=await finish(a);assert.match(r.headers.get('location'),/recusado$/);assert.ok(!calls.includes(API+'/users/me'));assert.equal(tokenRow,null);});
test('perfil sem tag de teste recusado',async()=>{reset();const a=await begin();who.tags=[];assert.match((await finish(a)).headers.get('location'),/recusado$/);assert.equal(tokenRow,null);});
test('autorização válida grava somente envelope e bloqueia replay',async()=>{reset();const a=await begin();const r=await finish(a);assert.match(r.headers.get('location'),/ok$/);assert.ok(!JSON.stringify(tokenRow).includes(fixtureToken.access_token));const key=await keyFromHex(env.ML_TEST_ENCRYPTION_KEY);const saved=await open(key,tokenRow.p_envelope,'token:'+seller);assert.equal(saved.access_token,fixtureToken.access_token);assert.match((await finish(a)).headers.get('location'),/recusado$/);assert.equal(calls.filter(c=>c===API+'/oauth/token').length,1);});
test('AES-GCM rejeita associação a outro vendedor',async()=>{const k=await keyFromHex(env.ML_TEST_ENCRYPTION_KEY);const s=await seal(k,{t:'secret'},'token:'+seller);await assert.rejects(open(k,s,'token:'+other));});
test('perfil de outro país recusado',()=>assert.equal(testIdentity({id:seller,tags:['test_user'],site_id:'MLA'},fixtureToken,seller),false));
