// Origin separado do laboratório SQLite. GET estático somente, sem API de gravação,
// sem proxy para Supabase, sem cookies, sem acesso ao ERP ou credenciais de usuário.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {dirname,join} from 'node:path';
const raiz=dirname(fileURLToPath(import.meta.url));
const arquivos=new Set(['operacoes-bancada.html','operacoes-bancada-interface.mjs','operacoes-bancada.mjs','rotina-acessos.html','rotina-acessos-demo.mjs','rotina-nativa.mjs','rotina-nativa-interface.mjs','rotina-marketplaces.html','rotina-marketplaces-interface.mjs','rotina-marketplaces.mjs','composicao-custos.html','composicao-custos-interface.mjs','composicao-custos.mjs','cobertura-marketplaces.html','cobertura-marketplaces-interface.mjs','cobertura-marketplaces.mjs','lancamentos.html','lancamentos-interface.mjs','lancamentos.mjs','engenharia.html','engenharia-interface.mjs','engenharia.mjs','validacao-fichas.html','validacao-fichas-interface.mjs','validacao-fichas.mjs','fichas-revisao.html','fichas-revisao-interface.mjs','fichas-revisao.mjs','parametrizacao.html','parametrizacao-interface.mjs','parametrizacao-industrial.mjs','parametrizacao-erp.mjs','parametrizacao-demo.mjs','pcp.html','pcp-interface.mjs','pcp-erp.mjs','pcp.mjs','pcp-demo.mjs','kits-diagnostico.mjs','disponibilidade.html','disponibilidade-interface.mjs','disponibilidade-erp.mjs','disponibilidade-industrial.mjs','disponibilidade-demo.mjs','central-real.html','central-real-interface.mjs','central-real.mjs','contratos-operacionais.mjs','homologacao.html','homologacao-interface.mjs','homologacao.mjs','leitura.mjs','comercial.mjs','operacao.mjs','decisoes.mjs','auditoria.mjs','observador.mjs','rentabilidade.mjs','custos-industriais.mjs','diretor.mjs','diretor-interface.mjs']);
const csp="default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self' https://qijeqdfhwwruhoruvvgb.supabase.co; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
export async function iniciarHomologacao({porta=8766,chavePublica=process.env.NOX_SUPABASE_PUBLISHABLE_KEY}={}){
  if(chavePublica!==undefined&&!/^sb_publishable_[A-Za-z0-9_-]+$/.test(chavePublica))throw Error('Apenas chave pública publishable é aceita; nunca secret/service_role.');
  let host;
  const server=createServer(async(req,res)=>{
    const h={'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Content-Security-Policy':csp,'Cross-Origin-Resource-Policy':'same-origin','X-Frame-Options':'DENY'};
    const send=(status,type,body)=>{res.writeHead(status,{...h,'Content-Type':type});res.end(body);};
    if(req.headers.host!==host||req.headers.origin&&req.headers.origin!=='http://'+host)return send(403,'text/plain','Somente origem local.');
    if(req.method!=='GET')return send(405,'text/plain','Homologação somente GET.');
    // URL absoluta, parâmetros ou caminhos alternativos não são aceitos.
    if(req.url==='/config-publica.json')return send(200,'application/json',JSON.stringify({chavePublica:chavePublica??null}));
    const nome=req.url==='/'?'homologacao.html':req.url.slice(1);
    if(!arquivos.has(nome)||req.url[0]!=='/')return send(404,'text/plain','Não encontrado.');
    try{const body=await readFile(join(raiz,nome));send(200,nome.endsWith('.html')?'text/html; charset=utf-8':'text/javascript; charset=utf-8',body);}catch{return send(404,'text/plain','Não encontrado.');}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(porta,'127.0.0.1',resolve);});
  host='127.0.0.1:'+server.address().port;
  return {url:'http://'+host+'/',fechar:()=>new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()))};
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
  const s=await iniciarHomologacao();console.log('NOX homologação — somente leitura: '+s.url);
  for(const sig of ['SIGINT','SIGTERM'])process.once(sig,async()=>{await s.fechar();process.exit(0);});
}
