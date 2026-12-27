// Exclusivamente local. A sessão e os participantes são fictícios. Não instala Edge Function.
import {createServer} from 'node:http';
import {mkdir,chmod} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {abrirExecutor} from './executor-fila.mjs';
export async function iniciarExecutor({porta=8767,caminho=join(homedir(),'.nox-commerce-ai','executor.sqlite')}={}){
 if(caminho!==':memory:')await mkdir(dirname(caminho),{recursive:true,mode:0o700});
 const b=abrirExecutor(caminho);
 if(caminho!==':memory:')await chmod(caminho,0o600);
 let host,origem;
 const s=createServer(async(req,res)=>{
  const enviar=(status,dado)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"});res.end(JSON.stringify(dado));};
  try{
   if(req.headers.host!==host||req.headers.origin&&req.headers.origin!==origem)return enviar(403,{ok:false,motivo:'origem_invalida'});
   if(req.url!=='/api/executor')return enviar(404,{ok:false,motivo:'rota_invalida'});
   if(req.method==='GET')return enviar(200,{ok:true,modo:'ficticio',fila:b.listar(),catalogo:b.catalogo(),parada:b.parada(),historico:b.historico(),executavel:false});
   if(req.method!=='POST')return enviar(405,{ok:false,motivo:'metodo_invalido'});
   if(req.headers.origin!==origem||!/^application\/json(?:;|$)/i.test(req.headers['content-type']??''))return enviar(403,{ok:false,motivo:'origem_ou_tipo_invalido'});
   let n=0;const chunks=[];for await(const c of req){n+=c.length;if(n>16000)return enviar(413,{ok:false,motivo:'corpo_excessivo'});chunks.push(c);}
   let x;try{x=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return enviar(400,{ok:false,motivo:'json_invalido'});}
   const campos={criar:['tipo','id','alvo','acao','valor','motivo'],aprovar:['tipo','id','versao'],executar:['tipo','id','versao','cenario'],reconciliar:['tipo','id'],descartar:['tipo','id','versao'],parar:['tipo']};
   if(!x||typeof x!=='object'||!Object.hasOwn(campos,x.tipo)||Object.keys(x).some(k=>!campos[x.tipo].includes(k)))return enviar(400,{ok:false,motivo:'campos_nao_permitidos'});
   if(x.tipo==='criar'&&(!x.alvo||typeof x.alvo!=='object'||Object.keys(x.alvo).some(k=>!['empresa','canal','plataforma','vendedor','anuncio','variacao'].includes(k))))return enviar(400,{ok:false,motivo:'alvo_invalido'});
   const r=x.tipo==='criar'?b.criar(x):x.tipo==='aprovar'?b.aprovar(x.id,x.versao):x.tipo==='executar'?b.executar(x.id,x.versao,x.cenario):x.tipo==='reconciliar'?b.reconciliar(x.id):x.tipo==='descartar'?b.descartar(x.id,x.versao):b.parar();
   return enviar(r.ok?200:409,r);
  }catch{return enviar(500,{ok:false,motivo:'falha_local_sem_confirmacao'});}
 });
 await new Promise((ok,fail)=>{s.once('error',fail);s.listen(porta,'127.0.0.1',ok);});host='127.0.0.1:'+s.address().port;origem='http://'+host;
 return {url:origem+'/api/executor',fechar:async()=>{await new Promise((ok,fail)=>s.close(e=>e?fail(e):ok()));b.fechar();}};
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
 const s=await iniciarExecutor();console.log('Executor fictício persistente: '+s.url);
 for(const sig of ['SIGINT','SIGTERM'])process.once(sig,async()=>{await s.fechar();process.exit(0);});
}
