// Laboratório local: sem credenciais, sem persistência e sem transporte padrão.
// Não importar em nenhuma Edge Function ativa antes de revisar o armazenamento seguro.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
export const PROJECT='nxgnrtwknhzpqpjftwup';
export const CLIENT_ID='7809300947802511';
export const REDIRECT='https://'+PROJECT+'.supabase.co/functions/v1/ml-oauth-callback';
const AUTH='https://auth.mercadolivre.com.br/authorization';
const API='https://api.mercadolibre.com';
const TTL=5*60*1000;
const digits=x=>typeof x==='string'&&/^[1-9][0-9]{0,19}$/.test(x);
const canonicalId=x=>typeof x==='string'&&digits(x)?x:Number.isSafeInteger(x)&&x>0?String(x):null;
const deny=()=>{throw new Error('Autorização de homologação recusada');};
const bytes=()=>randomBytes(32).toString('base64url');
const hash=x=>createHash('sha256').update(x).digest('base64url');
const equal=(a,b)=>typeof a==='string'&&typeof b==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
export function identityIsTest(profile,tokenUserId,expectedId,allowedIds){
  return digits(expectedId)&&allowedIds instanceof Set&&allowedIds.has(expectedId)&&
    canonicalId(profile?.id)===expectedId&&canonicalId(tokenUserId)===expectedId&&
    profile?.site_id==='MLB'&&Array.isArray(profile?.tags)&&profile.tags.includes('test_user');
}
// Store local de referência; nunca utilizar em Edge Functions distribuídas.
export function makeLocalOAuth({project,allowedIds,now=Date.now,transport}={}){
  if(project!==PROJECT||!Array.isArray(allowedIds)||allowedIds.length===0||!allowedIds.every(digits)||typeof transport!=='function')deny();
  const allowed=new Set(allowedIds),pending=new Map();
  function start({sellerId,operatorSession}={}){
    if(!allowed.has(sellerId)||typeof operatorSession!=='string'||operatorSession.length<32)deny();
    for(const [k,v] of pending)if(v.exp<=now())pending.delete(k);
    if(pending.size>=20)deny();
    const state=bytes(),verifier=bytes();
    pending.set(hash(state),{sellerId,sessionHash:hash(operatorSession),verifier,exp:now()+TTL});
    const u=new URL(AUTH);u.search=new URLSearchParams({response_type:'code',client_id:CLIENT_ID,redirect_uri:REDIRECT,state,code_challenge:hash(verifier),code_challenge_method:'S256'}).toString();
    return u.toString();
  }
  async function finish({state,code,operatorSession,clientSecret}={}){
    if(typeof state!=='string'||!/^[-_A-Za-z0-9]{43}$/.test(state)||typeof code!=='string'||!/^[A-Za-z0-9_-]{5,512}$/.test(code)||typeof operatorSession!=='string'||typeof clientSecret!=='string'||!clientSecret)deny();
    const k=hash(state),record=pending.get(k);
    if(!record||record.exp<=now()||!equal(record.sessionHash,hash(operatorSession)))deny();
    pending.delete(k); // atomicidade apenas local: antes de qualquer await
    try{
      const form=new URLSearchParams({grant_type:'authorization_code',client_id:CLIENT_ID,client_secret:clientSecret,code,redirect_uri:REDIRECT,code_verifier:record.verifier});
      const res=await transport(API+'/oauth/token',{method:'POST',headers:{accept:'application/json','content-type':'application/x-www-form-urlencoded'},body:form,redirect:'error'});
      if(!res.ok)deny();const token=await res.json();
      if(typeof token?.access_token!=='string'||!token.access_token||canonicalId(token.user_id)!==record.sellerId)deny();
      const me=await transport(API+'/users/me',{method:'GET',headers:{accept:'application/json',Authorization:'Bearer '+token.access_token},redirect:'error'});
      if(!me.ok||!identityIsTest(await me.json(),token.user_id,record.sellerId,allowed))deny();
      // Nenhum token devolvido, impresso, guardado ou utilizado para escrita nesta fase.
      return {ok:true,vendedorTeste:record.sellerId,estado:'identidade_verificada_sem_persistencia',escrita:false};
    }catch{deny();}
  }
  return {start,finish};
}
