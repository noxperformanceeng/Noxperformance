import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {makeLocalOAuth,identityIsTest,PROJECT,CLIENT_ID,REDIRECT} from './ml-oauth.mjs';
const sid='s'.repeat(43),seller='900001',other='900002',secret='fixture-only',code='TG-fixture';
const profile={id:Number(seller),site_id:'MLB',tags:['test_user']};
const response=value=>({ok:true,json:async()=>value});
function fixture({userId=seller,me=profile,tokenOK=true,clock=()=>0}={}){
 const calls=[]; const flow=makeLocalOAuth({project:PROJECT,allowedIds:[seller,other],now:clock,transport:async(url,opts)=>{
  calls.push({url,opts});if(url.endsWith('/oauth/token'))return tokenOK?response({access_token:'fixture',user_id:userId}):{ok:false};return response(me);
 }});
 const u=new URL(flow.start({sellerId:seller,operatorSession:sid}));
 const args={state:u.searchParams.get('state'),code,operatorSession:sid,clientSecret:secret};return {flow,u,args,calls};
}
test('recusa produção',()=>assert.throws(()=>makeLocalOAuth({project:'qijeqdfhwwruhoruvvgb',allowedIds:[seller],transport:async()=>{}})));
test('recusa allowlist vazia',()=>assert.throws(()=>makeLocalOAuth({project:PROJECT,allowedIds:[],transport:async()=>{}})));
test('recusa transporte ausente',()=>assert.throws(()=>makeLocalOAuth({project:PROJECT,allowedIds:[seller]})));
test('redirect, client e challenge S256 fixos',async()=>{const f=fixture();assert.equal(f.u.searchParams.get('redirect_uri'),REDIRECT);assert.equal(f.u.searchParams.get('client_id'),CLIENT_ID);assert.equal(f.u.searchParams.get('code_challenge_method'),'S256');await f.flow.finish(f.args);const v=f.calls[0].opts.body.get('code_verifier');assert.equal(f.u.searchParams.get('code_challenge'),createHash('sha256').update(v).digest('base64url'));assert.equal(f.calls[0].opts.redirect,'error');});
test('estados aleatórios',()=>{const f=fixture();assert.notEqual(f.args.state,new URL(f.flow.start({sellerId:seller,operatorSession:sid})).searchParams.get('state'));});
test('recusa seller desconhecido',()=>{const f=fixture();assert.throws(()=>f.flow.start({sellerId:'800001',operatorSession:sid}));});
test('recusa sessão curta',()=>{const f=fixture();assert.throws(()=>f.flow.start({sellerId:seller,operatorSession:'a'}));});
test('recusa state substituído antes de rede',async()=>{const f=fixture();await assert.rejects(f.flow.finish({...f.args,state:'z'.repeat(43)}));assert.equal(f.calls.length,0);});
test('recusa sessão divergente',async()=>{const f=fixture();await assert.rejects(f.flow.finish({...f.args,operatorSession:'x'.repeat(43)}));assert.equal(f.calls.length,0);});
test('expira state',async()=>{let t=0;const f=fixture({clock:()=>t});t=300001;await assert.rejects(f.flow.finish(f.args));assert.equal(f.calls.length,0);});
test('replay e corrida',async()=>{const f=fixture();const a=await Promise.allSettled([f.flow.finish(f.args),f.flow.finish(f.args)]);assert.equal(a.filter(x=>x.status==='fulfilled').length,1);assert.equal(f.calls.length,2);});
test('recusa token de outra conta sem consultar perfil',async()=>{const f=fixture({userId:other});await assert.rejects(f.flow.finish(f.args));assert.equal(f.calls.length,1);});
test('recusa perfil real sem tag',async()=>{const f=fixture({me:{...profile,tags:[]}});await assert.rejects(f.flow.finish(f.args));});
test('recusa perfil de país diferente',async()=>{const f=fixture({me:{...profile,site_id:'MLA'}});await assert.rejects(f.flow.finish(f.args));});
test('recusa perfil divergente',async()=>{const f=fixture({me:{...profile,id:Number(other)}});await assert.rejects(f.flow.finish(f.args));});
test('recusa token rejeitado',async()=>{const f=fixture({tokenOK:false});await assert.rejects(f.flow.finish(f.args));});
test('retorna apenas evidência, sem token nem escrita',async()=>{const f=fixture();assert.deepEqual(await f.flow.finish(f.args),{ok:true,vendedorTeste:seller,estado:'identidade_verificada_sem_persistencia',escrita:false});});
test('recusa ID numérico impreciso',()=>assert.equal(identityIsTest({...profile,id:9007199254740992},seller,seller,new Set([seller])),false));
