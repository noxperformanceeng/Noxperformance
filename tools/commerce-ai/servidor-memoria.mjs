import {catalogoKits} from './kits-fluxo.mjs';
// Servidor isolado para homologação: somente loopback, SQLite local, nenhuma integração externa.
import {createServer} from 'node:http';
import {readFile,mkdir,chmod} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join,dirname} from 'node:path';
import {homedir} from 'node:os';
import {catalogoDemo,prepararOperacao} from './central-marketplaces.mjs';
import {abrirMemoria} from './banco-memoria.mjs';
const raiz=dirname(fileURLToPath(import.meta.url));
const arquivos=new Set(['kits-demo.html','kits-demo-interface.mjs','index.html','interface.mjs','decisoes.mjs','operacao.mjs','memoria.mjs','memoria-client.mjs','observador.mjs','cenarios-observador.mjs','consulta.html','consulta-interface.mjs','leitura.mjs','comercial.mjs','comercial-demo.mjs','comercial-interface.mjs','comercial-demo.html','rentabilidade.mjs','rentabilidade-demo.mjs','rentabilidade-demo.html','custos-industriais.mjs','custos-industriais-demo.mjs','custos-industriais-demo.html','auditoria.mjs','auditoria-fluxo.mjs','auditoria-demo.html','auditoria-demo.mjs','diretor.mjs','diretor-demo.html','diretor-demo.mjs','diretor-interface.mjs','autonomia.mjs','autonomia-demo.html','autonomia-demo.mjs','central-marketplaces.mjs','central-interface.mjs']);
const json=(res,codigo,obj)=>{res.writeHead(codigo,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(obj));};
export async function iniciarServidor({porta=8765,caminho=join(homedir(),'.nox-commerce-ai','laboratorio.sqlite')}={}){
  if(caminho!==':memory:'){await mkdir(dirname(caminho),{recursive:true,mode:0o700});}
  const banco=abrirMemoria(caminho);if(caminho!==':memory:')await chmod(caminho,0o600);
  let host,origem;
  const server=createServer(async(req,res)=>{
    try{
      if(req.headers.host!==host)return json(res,403,{ok:false,erros:['Host local inválido.']});
      const url=new URL(req.url,origem);
      if(['/api/kits','/api/memoria','/api/observador','/api/auditoria','/api/diretor','/api/autonomia','/api/central','/api/central-operacao','/api/conector'].includes(url.pathname)){
        const kits=url.pathname==='/api/kits',conector=url.pathname==='/api/conector',central=url.pathname==='/api/central',centralOperacao=url.pathname==='/api/central-operacao';
        const observador=url.pathname==='/api/observador',auditoria=url.pathname==='/api/auditoria',diretor=url.pathname==='/api/diretor',autonomia=url.pathname==='/api/autonomia';
        if(req.method==='GET')return json(res,200,{ok:true,estado:kits?{...banco.lerKits(),catalogo:catalogoKits()}:conector?banco.lerConector():central?{...banco.lerCentral(),catalogo:catalogoDemo(),autonomia:banco.lerAutonomia(),conector:banco.lerConector()}:centralOperacao?null:autonomia?{...banco.lerAutonomia(),recusas:banco.recusasAutonomia()}:diretor?banco.lerDiretor():auditoria?banco.lerAuditoria():observador?banco.observacoes():banco.ler()});
        if(req.method!=='POST')return json(res,405,{ok:false,erros:['Método não permitido.']});
        if(req.headers.origin!==origem||!/^application\/json(?:;|$)/i.test(req.headers['content-type']??''))return json(res,403,{ok:false,erros:['Somente a interface local pode registrar memória.']});
        let tam=0;const chunks=[];
        for await(const chunk of req){tam+=chunk.length;if(tam>100000){json(res,413,{ok:false,erros:['Registro muito grande.']});return;}chunks.push(chunk);}
        let dado;try{dado=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return json(res,400,{ok:false,erros:['JSON inválido.']});}
        if(centralOperacao){
          if(!dado?.comando||Object.keys(dado.comando).some(k=>!['empresa','canal','anuncio','acao','valor','id','motivo'].includes(k)))return json(res,400,{ok:false,erros:['Campos de operação não permitidos.']});
          const p=prepararOperacao(dado.comando);if(!p.ok)return json(res,400,p);
          const r=banco.registrarAutonomia({id:p.comando.id,comando:p.comando},dado.versao);return json(res,r.ok?200:r.conflito?409:400,r);
        }
        const r=kits?banco.registrarKits(dado.comando,dado.versao):conector?banco.registrarConector(dado.comando,dado.versao):central?banco.registrarCentral(dado.comando,dado.versao):autonomia?banco.registrarAutonomia(dado.comando,dado.versao):diretor?banco.registrarDiretor(dado.comando):auditoria?banco.registrarAuditoria(dado.comando,dado.versao):observador?banco.observar(dado.comando,dado.versao):banco.registrar(dado.comando,dado.versao);
        return json(res,r.ok?200:r.conflito?409:400,r);
      }
      if(req.method!=='GET')return json(res,405,{ok:false,erros:['Método não permitido.']});
      if(url.pathname==='/'){res.writeHead(302,{Location:'/tools/commerce-ai/'});res.end();return;}
      let nome=url.pathname==='/tools/commerce-ai/'?'index.html':url.pathname.replace(/^\/tools\/commerce-ai\//,'');
      let path;
      if(url.pathname==='/pages/comercial/central-marketplaces.html'){nome='central-marketplaces.html';path=join(raiz,'../../pages/comercial/central-marketplaces.html');}
      else if(arquivos.has(nome))path=join(raiz,nome);
      else if(url.pathname==='/assets/js/supabase.js')path=join(raiz,'../../assets/js/supabase.js'); // somente configuração pública já existente, nunca executada pelo laboratório
      else return json(res,404,{ok:false,erros:['Arquivo não encontrado.']});
      let body;try{body=await readFile(path);}catch{return json(res,404,{ok:false,erros:['Arquivo não encontrado.']});}
      const html=nome.endsWith('.html');
      const h={'Content-Type':html?'text/html; charset=utf-8':'text/javascript; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
      if(nome==='kits-demo.html'||nome==='central-marketplaces.html'||nome==='index.html'||nome==='comercial-demo.html'||nome==='rentabilidade-demo.html'||nome==='custos-industriais-demo.html'||nome==='auditoria-demo.html'||nome==='diretor-demo.html'||nome==='autonomia-demo.html')h['Content-Security-Policy']="default-src 'self'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
      res.writeHead(200,h);res.end(body);
    }catch{return json(res,500,{ok:false,erros:['Falha da memória local; nenhum êxito confirmado.']});}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(porta,'127.0.0.1',resolve);});
  host='127.0.0.1:'+server.address().port;origem='http://'+host;
  return {url:origem+'/tools/commerce-ai/',fechar:async()=>{await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));banco.fechar();}};
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
  const s=await iniciarServidor();console.log('Laboratório da memória local: '+s.url);
  for(const sig of ['SIGINT','SIGTERM'])process.once(sig,async()=>{await s.fechar();process.exit(0);});
}
