import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {abrirExecutor} from './executor-fila.mjs';
import {iniciarExecutor} from './servidor-executor.mjs';
import {CONTAS_BANCADA} from './operacoes-bancada.mjs';
import {avaliarGrant,contratoLeitura,planejarML,enviarReal,ESCRITA_REAL_HABILITADA} from '../../supabase/functions/_shared/nox-executor-contratos.mjs';
const alvo=(b,canal='DEMO-ML1',anuncio='DEMO-INTAKE')=>b.catalogo().find(x=>x.canal===canal&&x.anuncio===anuncio);
const criar=(b,acao='estoque',valor=7,canal='DEMO-ML1',id='DEMO-JOB-1')=>b.criar({id,alvo:alvo(b,canal,acao==='reativar'?'DEMO-PAUSADO':'DEMO-INTAKE'),acao,valor,motivo:'Teste operação durável'});
const aprovar=(b,op)=>b.aprovar(op.operacao.id,op.operacao.versao);
for(const c of CONTAS_BANCADA)for(const [acao,valor] of [['pausar',null],['reativar',null],['estoque',7],['prazo',5]])test(c.canal+' '+acao+' fluxo durável e leitura independente',()=>{
 const b=abrirExecutor();try{
  const o=criar(b,acao,valor,c.canal);assert.ok(o.ok,o.motivo);assert.equal(b.executar(o.operacao.id,1).ok,false);
  const a=aprovar(b,o);assert.ok(a.ok);assert.equal(b.executar(o.operacao.id,a.operacao.versao).operacao.estado,'confirmado_ficticio');
  assert.equal(b.executar(o.operacao.id,a.operacao.versao).ok,false);
  assert.equal(b.listar()[0].tentativas,1);
 }finally{b.fechar();}
});
test('sobrevive reinício após aplicação e reconcilia sem duplicar',()=>{
 const dir=mkdtempSync(join(tmpdir(),'nox-executor-'));let b;
 try{const path=join(dir,'fila.sqlite');b=abrirExecutor(path);const a=aprovar(b,criar(b));const id=a.operacao.id;
 assert.equal(b.executar(id,a.operacao.versao,'crash_depois').operacao.estado,'em_envio');b.fechar();b=abrirExecutor(path);
 assert.equal(b.executar(id,a.operacao.versao).ok,false);assert.equal(b.reconciliar(id).operacao.estado,'confirmado_ficticio');
 assert.equal(b.listar()[0].tentativas,1);assert.equal(alvo(b).estado.versao,2);
 }finally{b?.fechar();rmSync(dir,{recursive:true,force:true});}
});
test('crash antes da aplicação e conflito de alvo permanecem incertos',()=>{
 const b=abrirExecutor();try{const a=aprovar(b,criar(b));b.executar(a.operacao.id,a.operacao.versao,'crash_antes');
 assert.equal(b.reconciliar(a.operacao.id).operacao.estado,'incerto');assert.equal(criar(b,'prazo',5,'DEMO-ML1','DEMO-JOB-2').ok,false);assert.equal(alvo(b).estado.versao,1);
 }finally{b.fechar();}
});
test('idempotência por conteúdo, versão e escopo',()=>{
 const b=abrirExecutor();try{const o=criar(b);assert.equal(criar(b).repetida,true);assert.equal(criar(b,'estoque',8).ok,false);assert.equal(b.aprovar(o.operacao.id,2).ok,false);
 assert.equal(b.criar({id:'DEMO-JOB-2',alvo:{...alvo(b),anuncio:'MLB123'},acao:'pausar',valor:null,motivo:'Operação inválida'}).ok,false);
 }finally{b.fechar();}
});
test('parada e aprovação expirada bloqueiam envio',()=>{
 let agora=1000;const b=abrirExecutor(':memory:',{relogio:()=>agora});try{const a=aprovar(b,criar(b));agora+=300001;assert.equal(b.executar(a.operacao.id,a.operacao.versao).ok,false);
 b.parar();assert.equal(b.listar()[0].estado,'descartado');assert.equal(criar(b,'prazo',5,'DEMO-ML2','DEMO-JOB-2').ok,false);
 }finally{b.fechar();}
});
test('efeito colateral bloqueia confirmação; rejeição não muda emulador',()=>{
 const b=abrirExecutor();try{const a=aprovar(b,criar(b));assert.equal(b.executar(a.operacao.id,a.operacao.versao,'efeito_colateral').operacao.estado,'divergente');
 const z=aprovar(b,criar(b,'prazo',5,'DEMO-ML2','DEMO-JOB-2'));assert.equal(b.executar(z.operacao.id,z.operacao.versao,'rejeitado').operacao.estado,'rejeitado');assert.equal(alvo(b,'DEMO-ML2').estado.versao,1);
 }finally{b.fechar();}
});
const grant={canal:1,empresa:1,plataforma:'mercado_livre',identidadeIgual:true,canalAtivo:true,integracaoAtiva:true,tokenVigente:true};
test('write genérico não substitui escopo funcional; Shopee não presume grant',()=>{
 assert.equal(avaliarGrant({...grant,escopos:'read write urn:ml:mktp:publish-sync:/read-only'}).estado,'bloqueado_publicacao_somente_leitura');
 const g=avaliarGrant({...grant,escopos:'read write urn:ml:mktp:publish-sync:/read-write'});assert.equal(g.estado,'grant_cadastrado_requer_teste');assert.equal(g.escritaComprovada,false);
 assert.equal(avaliarGrant({...grant,canal:3,empresa:2,plataforma:'shopee'}).estado,'pendente_grant_por_endpoint');
 assert.equal(avaliarGrant({...grant,identidadeIgual:false}).estado,'bloqueado_identidade_ou_vigencia');
});
test('contrato de leitura fixo e payload ML condicionado à titularidade, capacidade e grant',()=>{
 const a={canal:1,empresa:1,plataforma:'mercado_livre',vendedor:'123',anuncio:'MLB1234',variacao:''};
 assert.equal(contratoLeitura(a).caminho,'/items/MLB1234');
 assert.equal(contratoLeitura({...a,anuncio:'https://evil.test'}),null);
 const r={id:a.anuncio,seller_id:123,status:'active',sub_status:[],variations:[],available_quantity:4};
 const e={modelo:'legado_item',logistica:'propria',capacidadeConfirmada:true,saldoAlocado:8,reservaPromocao:0,categoriaPrazo:true,prazoSeguro:2,maxPrazo:45};
 const g=avaliarGrant({...grant,escopos:'urn:ml:mktp:publish-sync:/read-write'});
 const x={alvo:a,remoto:r,grant:g,evidencia:e,acao:'estoque',valor:6};
 assert.deepEqual(planejarML(x).corpo,{available_quantity:6});assert.equal(planejarML(x).executavel,false);
 for(const patch of [{valor:0},{remoto:{...r,seller_id:456}},{remoto:{...r,variations:[{}]}},{grant:avaliarGrant({...grant,escopos:'write'})}])assert.equal(planejarML({...x,...patch}).ok,false);
 assert.equal(ESCRITA_REAL_HABILITADA,false);assert.throws(enviarReal,/desabilitada/);
});
test('API loopback: fluxo persistente, campos extras e origem externa rejeitados',async()=>{
 const s=await iniciarExecutor({porta:0,caminho:':memory:'});try{
  const origem=new URL(s.url).origin;const req=async x=>fetch(s.url,{method:'POST',headers:{Origin:origem,'Content-Type':'application/json'},body:JSON.stringify(x)});
  const j=await (await fetch(s.url)).json();const a=j.catalogo.find(x=>x.canal==='DEMO-ML1'&&x.anuncio==='DEMO-INTAKE');
  const target=Object.fromEntries(['empresa','canal','plataforma','vendedor','anuncio','variacao'].map(k=>[k,a[k]]));
  const p={tipo:'criar',id:'DEMO-API',alvo:target,acao:'pausar',valor:null,motivo:'Teste API local'};
  assert.equal((await req({...p,token:'fake'})).status,400);
  assert.equal((await fetch(s.url,{method:'POST',headers:{Origin:'https://evil.test','Content-Type':'application/json'},body:JSON.stringify(p)})).status,403);
  const o=await (await req(p)).json();const ap=await (await req({tipo:'aprovar',id:o.operacao.id,versao:o.operacao.versao})).json();
  const done=await (await req({tipo:'executar',id:o.operacao.id,versao:ap.operacao.versao})).json();assert.equal(done.operacao.estado,'confirmado_ficticio');
 }finally{await s.fechar();}
});
test('pré-leitura candidata checa dono do token e item antes de gerar intenção',async()=>{
 const {preflightML}=await import('../../supabase/functions/_shared/nox-executor-contratos.mjs');
 const a={canal:1,empresa:1,plataforma:'mercado_livre',vendedor:'123',anuncio:'MLB1234',variacao:''};
 const calls=[], ler=async path=>{calls.push(path);return path==='/users/me'?{id:123}:{id:'MLB1234',seller_id:123,available_quantity:5,status:'active',sub_status:[],variations:[],access_token:'should-not-leak'};};
 assert.equal((await preflightML({alvo:a,registro:{...grant,escopos:'read write urn:ml:mktp:publish-sync:/read-only'},ler})).ok,false);assert.equal(calls.length,0);
 const registro={...grant,escopos:'urn:ml:mktp:publish-sync:/read-write'};
 const r=await preflightML({alvo:a,registro,ler});assert.ok(r.ok);assert.deepEqual(calls,['/users/me','/items/MLB1234']);assert.equal(Object.hasOwn(r.remoto,'access_token'),false);
 assert.equal((await preflightML({alvo:a,registro,ler:async()=>({id:999})})).motivo,'vendedor_do_token_divergente');
 assert.equal((await preflightML({alvo:a,registro:{...registro,canal:2},ler})).ok,false);
});
test('duas conexões não conseguem reservar o mesmo alvo nem duplicar envio',()=>{
 const dir=mkdtempSync(join(tmpdir(),'nox-executor-race-'));let a,b;
 try{const path=join(dir,'fila.sqlite');a=abrirExecutor(path);b=abrirExecutor(path);const o=criar(a);assert.equal(criar(b,'prazo',5,'DEMO-ML1','DEMO-JOB-2').ok,false);const p=aprovar(b,o);
 assert.equal(a.executar(p.operacao.id,p.operacao.versao,'crash_depois').operacao.estado,'em_envio');
 assert.equal(b.executar(p.operacao.id,p.operacao.versao).ok,false);assert.equal(b.reconciliar(p.operacao.id).operacao.estado,'confirmado_ficticio');
 }finally{a?.fechar();b?.fechar();rmSync(dir,{recursive:true,force:true});}
});
