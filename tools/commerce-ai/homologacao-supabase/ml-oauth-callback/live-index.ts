import {PROJECT,ROOT,CALLBACK,SELLERS,API,nonce,hash,shape,secretShape,sameSecret,validSeller,keyFromHex,seal,open,authorization,tokenParams,validateToken,testIdentity} from './secure.mjs';

const base='/functions/v1/ml-oauth-callback';
const cookie='__Host-noxmltest';
const headers={'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"};
const reply=(message:string,status=200)=>new Response(message,{status,headers:{...headers,'Content-Type':'text/plain; charset=utf-8'}});
const redirect=(url:string,setCookie:string)=>new Response(null,{status:303,headers:{...headers,Location:url,'Set-Cookie':setCookie}});
const clearCookie=cookie+'=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0';
const fail=()=>redirect(CALLBACK+'/result/recusado',clearCookie);
function cookieFrom(req:Request){
 const matches=(req.headers.get('cookie')||'').split(';').map(v=>v.trim()).filter(v=>v.startsWith(cookie+'='));
 return matches.length===1?matches[0].slice(cookie.length+1):'';
}
async function safeFetch(url:string,opts:RequestInit){
 return fetch(url,{...opts,redirect:'error',signal:AbortSignal.timeout(15000)});
}
Deno.serve(async(req:Request)=>{
 const url=new URL(req.url);
 if(Deno.env.get('SUPABASE_URL')!==ROOT)return reply('Ambiente não autorizado.',423);
 // Do not enable without all three independently chosen secrets.
 const operator=Deno.env.get('ML_TEST_OPERATOR_KEY')||'', cryptoKey=Deno.env.get('ML_TEST_ENCRYPTION_KEY')||'', client=Deno.env.get('ML_TEST_CLIENT_SECRET')||'', service=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')||'';
 const configured=secretShape(operator)&&secretShape(cryptoKey)&&operator!==cryptoKey&&client.length>=16&&service.length>0;
 if(!configured)return reply('Homologação bloqueada: configuração segura pendente.',423);
 async function rpc(name:string,args:Record<string,unknown>={}){
  const r=await safeFetch(ROOT+'/rest/v1/rpc/'+name,{method:'POST',headers:{apikey:service,Authorization:'Bearer '+service,'Content-Type':'application/json'},body:JSON.stringify(args)});
  if(!r.ok)throw Error('rpc recusada');return r.json();
 }
 const path=url.pathname.replace(/^\/functions\/v1/,'');
 try{
  if(req.method==='POST'&&(path==='/ml-oauth-callback/start'||path==='/ml-oauth-callback/status')){
   // Form body only, not query or ambient auth; no CORS, never log submitted fields.
   if(!/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers.get('content-type')||''))return reply('Formato inválido.',415);
   const raw=await req.text();if(raw.length>4096)return reply('Requisição inválida.',400);
   const form=new URLSearchParams(raw);
   if(form.getAll('operator').length!==1||!await sameSecret(form.get('operator'),operator))return reply('Acesso recusado.',403);
   if(path.endsWith('/status')){
    const data=await rpc('nox_ml_test_status');
    return new Response(JSON.stringify(data),{headers:{...headers,'Content-Type':'application/json'}});
   }
   const seller=form.get('seller');if(form.getAll('seller').length!==1||!validSeller(seller))return reply('Conta não autorizada.',403);
   const state=nonce(),verifier=nonce(),browser=nonce(),stateHash=await hash(state);
   const key=await keyFromHex(cryptoKey);
   const envelope=await seal(key,{verifier},'state:'+seller+':'+stateHash);
   if(await rpc('nox_ml_test_start',{p_seller:seller,p_state:stateHash,p_cookie:await hash(browser),p_envelope:envelope})!==true)return reply('Conta já autorizada ou tentativa em andamento. Aguarde cinco minutos.',409);
   return redirect(await authorization(state,verifier),cookie+'='+browser+'; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=300');
  }
  if(req.method==='GET'&&path==='/ml-oauth-callback/result/ok')return reply('Vendedor de teste autenticado. Identidade verificada. Feche esta janela. Nenhum anúncio foi criado.');
  if(req.method==='GET'&&path==='/ml-oauth-callback/result/recusado')return reply('Autorização recusada ou incompleta. Nenhuma credencial foi liberada para operações. Feche esta janela.',403);
  if(req.method==='GET'&&path==='/ml-oauth-callback'){
   const state=url.searchParams.get('state'),code=url.searchParams.get('code'),browser=cookieFrom(req);
   if(url.searchParams.has('error')||url.searchParams.getAll('state').length!==1||url.searchParams.getAll('code').length!==1||!shape(state)||!shape(browser)||typeof code!=='string'||!/^[A-Za-z0-9_-]{5,512}$/.test(code))return fail();
   const sh=await hash(state);
   const rows=await rpc('nox_ml_test_take',{p_state:sh,p_cookie:await hash(browser)});
   if(!Array.isArray(rows)||rows.length!==1||!validSeller(rows[0].seller_id))return fail();
   const seller=rows[0].seller_id, key=await keyFromHex(cryptoKey);
   const data=await open(key,rows[0].envelope,'state:'+seller+':'+sh);
   const res=await safeFetch(API+'/oauth/token',{method:'POST',headers:{accept:'application/json','content-type':'application/x-www-form-urlencoded'},body:tokenParams(code,data.verifier,client)});
   if(!res.ok)return fail();
   const token=await res.json();if(!validateToken(token,seller))return fail();
   const me=await safeFetch(API+'/users/me',{method:'GET',headers:{accept:'application/json',Authorization:'Bearer '+token.access_token}});
   if(!me.ok||!testIdentity(await me.json(),token,seller))return fail();
   const envelope=await seal(key,{access_token:token.access_token,refresh_token:token.refresh_token,scope:typeof token.scope==='string'?token.scope:'',seller},'token:'+seller);
   if(await rpc('nox_ml_test_save',{p_seller:seller,p_envelope:envelope,p_seconds:token.expires_in})!==true)return fail();
   return redirect(CALLBACK+'/result/ok',clearCookie);
  }
  return reply('Rota não disponível.',404);
 }catch{ return req.method==='GET'?fail():reply('Não foi possível concluir a operação com segurança.',503); }
});
