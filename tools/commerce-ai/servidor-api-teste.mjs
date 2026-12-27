// Serviço HTTP local de teste de permissões, separado do executor e da produção.
// Tokens abaixo são rótulos fictícios, nunca tokens OAuth; não há proxy.
import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';
import {OPERACOES_TESTE} from './homologacao-api.mjs';
const cenarios=['permitido','somente_leitura','expirado','limite','falha','erro_funcional','releitura_divergente'];
export async function iniciarAPITeste({porta=8768}={}){
 let host;
 const servidor=createServer(async(req,res)=>{
  const send=(status,obj)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(obj));};
  if(req.headers.host!==host||req.headers.origin&&req.headers.origin!=='http://'+host)return send(403,{erro:'origem'});
  const m=/^\/fixture\/(ml1|ml2|sh)\/(pausar|reativar|estoque|prazo)\/(permitido|somente_leitura|expirado|limite|falha|erro_funcional|releitura_divergente)$/.exec(req.url);
  if(!m)return send(404,{erro:'rota_fixture'});
  if(req.method!=='POST')return send(405,{erro:'metodo'});
  const [,loja,acao,cenario]=m;
  if(!OPERACOES_TESTE.includes(acao)||!cenarios.includes(cenario))return send(400,{erro:'fixture'});
  if(req.headers.authorization!=='Bearer DEMO-ONLY-'+loja)return send(401,{erro:'autenticacao_fixture'});
  if(cenario==='expirado')return send(401,{error:'fixture_expired'});
  if(cenario==='somente_leitura')return send(403,{error:'fixture_forbidden'});
  if(cenario==='limite')return send(429,{error:'fixture_rate_limit'});
  if(cenario==='falha')return send(503,{error:'fixture_unavailable'});
  if(loja==='sh')return send(200,cenario==='erro_funcional'?{error:'fixture_product_permission'}:{error:'',response:{fixture:true}});
  if(cenario==='erro_funcional')return send(400,{error:'fixture_business_rule'});
  // Não é servidor do marketplace nem comprovação da permissão.
  if(cenario==='releitura_divergente')return send(200,{fixture:true,releitura:'divergente'});
  return send(200,{fixture:true,releitura:'necessaria'});
 });
 await new Promise((ok,fail)=>{servidor.once('error',fail);servidor.listen(porta,'127.0.0.1',ok);});host='127.0.0.1:'+servidor.address().port;
 return {url:'http://'+host,fechar:()=>new Promise((ok,fail)=>servidor.close(e=>e?fail(e):ok()))};
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
 const s=await iniciarAPITeste();console.log('Fixture de permissões sem rede externa: '+s.url);
 for(const sig of ['SIGINT','SIGTERM'])process.once(sig,async()=>{await s.fechar();process.exit(0);});
}
