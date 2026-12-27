export const PROJECT='nxgnrtwknhzpqpjftwup';
export const ROOT='https://'+PROJECT+'.supabase.co';
export const CALLBACK=ROOT+'/functions/v1/ml-oauth-callback';
export const APP='7809300947802511';
export const SELLERS=Object.freeze(['3969365664','3969441666']);
export const API='https://api.mercadolibre.com';
const enc=new TextEncoder(), dec=new TextDecoder();
export const validSeller=id=>SELLERS.includes(id);
export const b64u=bytes=>btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const unb64=s=>Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')+'='.repeat((4-s.length%4)%4)),c=>c.charCodeAt(0));
const rand=n=>crypto.getRandomValues(new Uint8Array(n));
export const nonce=()=>b64u(rand(32));
export const digest=async s=>new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(s)));
export const hash=async s=>Array.from(await digest(s),b=>b.toString(16).padStart(2,'0')).join('');
export const shape=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{43}$/.test(s);
export const secretShape=s=>typeof s==='string'&&/^[a-fA-F0-9]{64}$/.test(s);
export async function sameSecret(a,b){
 if(typeof a!=='string'||typeof b!=='string'||a.length>128||b.length>128)return false;
 const x=await digest(a),y=await digest(b);let n=0;for(let i=0;i<x.length;i++)n|=x[i]^y[i];return n===0;
}
const id=x=>typeof x==='string'&&/^[1-9][0-9]{0,19}$/.test(x)?x:Number.isSafeInteger(x)&&x>0?String(x):null;
export function testIdentity(user,token,seller){
 return validSeller(seller)&&id(token?.user_id)===seller&&id(user?.id)===seller&&user?.site_id==='MLB'&&Array.isArray(user.tags)&&user.tags.includes('test_user');
}
export async function keyFromHex(hex){
 if(!secretShape(hex))throw Error('blocked');
 return crypto.subtle.importKey('raw',Uint8Array.from(hex.match(/../g),s=>parseInt(s,16)),{name:'AES-GCM'},false,['encrypt','decrypt']);
}
export async function seal(key,value,aad){
 const iv=rand(12);const body=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(aad)},key,enc.encode(JSON.stringify(value)));
 return b64u(iv)+'.'+b64u(new Uint8Array(body));
}
export async function open(key,envelope,aad){
 const [iv,body,...rest]=envelope.split('.');if(rest.length||!iv||!body)throw Error('blocked');
 return JSON.parse(dec.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(iv),additionalData:enc.encode(aad)},key,unb64(body))));
}
export async function authorization(state,verifier){
 if(!shape(state)||!shape(verifier))throw Error('blocked');
 const u=new URL('https://auth.mercadolivre.com.br/authorization');
 u.search=new URLSearchParams({response_type:'code',client_id:APP,redirect_uri:CALLBACK,state,code_challenge:b64u(await digest(verifier)),code_challenge_method:'S256'}).toString();return u.toString();
}
export function tokenParams(code,verifier,clientSecret){
 if(typeof code!=='string'||!/^[A-Za-z0-9_-]{5,512}$/.test(code)||!shape(verifier)||!clientSecret)throw Error('blocked');
 return new URLSearchParams({grant_type:'authorization_code',client_id:APP,client_secret:clientSecret,code,redirect_uri:CALLBACK,code_verifier:verifier});
}
export function validateToken(t,seller){
 return validSeller(seller)&&id(t?.user_id)===seller&&typeof t?.access_token==='string'&&t.access_token.length>15&&t.access_token.length<4096&&typeof t?.refresh_token==='string'&&t.refresh_token.length>15&&t.refresh_token.length<4096&&Number.isInteger(t?.expires_in)&&t.expires_in>0&&t.expires_in<=86400;
}
