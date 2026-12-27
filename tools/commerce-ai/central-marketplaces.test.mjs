import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {catalogoDemo,prepararOperacao,previa,estadoCentral,evoluirCentral} from './central-marketplaces.mjs';
import {abrirMemoria} from './banco-memoria.mjs';
import {iniciarServidor} from './servidor-memoria.mjs';
const esc={empresa:'EMP-DEMO-A',canal:'ML-DEMO-A',anuncio:'DEMO-001'},motivo='Teste operacional documentado';
const op=(extra={})=>({...esc,id:randomUUID(),acao:'pausar',valor:null,motivo,...extra});
const draft=(extra={})=>({...esc,id:randomUUID(),tipo:'rascunho',motivo,titulo:'Intake demonstrativo',descricao:'Descrição demonstrativa completa',sku:'DEMO-A',categoria:'intakes',precoCent:79900,estoque:2,prazo:3,...extra});
test('central separa as três contas fictícias; intenção não é contrato de API',()=>{
 assert.equal(catalogoDemo().length,3);
 assert.equal(prepararOperacao(op({empresa:'EMP-DEMO-B'})).ok,false);
 assert.equal(prepararOperacao(op({anuncio:'MLB123456'})).ok,false);
 assert.equal(prepararOperacao(op({acao:'preco',valor:799.123})).ok,false);
 assert.equal(prepararOperacao(op({acao:'estoque',valor:-1})).ok,false);
 const p=prepararOperacao(op({acao:'preco',valor:799.90}));assert.equal(p.comando.agente,'rentabilidade');assert.equal(p.executada,false);
 const v=previa(op({acao:'preco',valor:799.90}));assert.equal(v.alteracao.precoCent,79990);assert.equal(v.executada,false);assert.equal(v.contratoApi,'pendente_de_validacao');
});
test('rascunhos e exceções não publicam; revisão e arquivamento são distintos',()=>{
 let s=estadoCentral();const d=draft({anuncio:null});let r=evoluirCentral(s,d);assert.ok(r.ok);s=r.estado;
 assert.equal(s.registros[0].estado,'rascunho');assert.equal(s.registros[0].executada,false);
 assert.equal(evoluirCentral(s,draft({publicar:true})).ok,false);
 assert.equal(evoluirCentral(s,draft({empresa:'EMP-DEMO-B'})).ok,false);
 r=evoluirCentral(s,{...esc,id:randomUUID(),tipo:'excecao',categoria:'full',motivo});assert.ok(r.ok);s=r.estado;assert.equal(s.registros[1].detalhes.responsavel,'Logística');
 r=evoluirCentral(s,{id:randomUUID(),tipo:'revisar',registro:d.id,motivo});assert.ok(r.ok);s=r.estado;assert.equal(s.registros[0].estado,'revisado_sem_execucao');
 r=evoluirCentral(s,{id:randomUUID(),tipo:'arquivar',registro:d.id,motivo});assert.ok(r.ok);assert.equal(r.estado.registros[0].executada,false);
});
test('diário local idempotente, versionado e isolado da autonomia',()=>{
 const b=abrirMemoria(':memory:');try{const d=draft();assert.ok(b.registrarCentral(d,0).ok);assert.equal(b.registrarCentral(d,0).repetida,true);assert.equal(b.registrarCentral({...d,titulo:'Outro título'},1).conflito,true);assert.equal(b.registrarCentral(draft(),0).conflito,true);assert.equal(b.lerCentral().registros.length,1);assert.equal(b.lerAutonomia().versao,0);}finally{b.fechar();}
});
test('servidor central só local: exige origem, valida escopo e reutiliza autorização',async()=>{
 const s=await iniciarServidor({porta:0,caminho:':memory:'});try{
 const origin=new URL(s.url).origin;
 const post=async(path,comando,versao=0,origem=origin)=>{const r=await fetch(origin+path,{method:'POST',headers:{Origin:origem,'Content-Type':'application/json'},body:JSON.stringify({comando,versao})});return {status:r.status,...await r.json()};};
 const page=await fetch(origin+'/pages/comercial/central-marketplaces.html');assert.equal(page.status,200);assert.match(page.headers.get('content-security-policy'),/connect-src 'self'/);
 for(const f of ['central-interface.mjs','central-marketplaces.mjs','autonomia.mjs','rentabilidade.mjs','cenarios-observador.mjs','decisoes.mjs','operacao.mjs'])assert.equal((await fetch(origin+'/tools/commerce-ai/'+f)).status,200,f);
 assert.equal((await post('/api/central',draft(),0,'https://example.com')).status,403);
 assert.equal((await post('/api/central',draft())).status,200);
 assert.equal((await post('/api/central-operacao',op({url:'https://example.com'}))).status,400);
 assert.equal((await post('/api/central-operacao',op())).status,400); // no autonomy permission
 const grant={tipo:'conceder',papel:'diretor',motivo,empresa:esc.empresa,canal:esc.canal,acao:'pausar',agente:'operacao',nivel:3};
 assert.equal((await post('/api/autonomia',{id:randomUUID(),comando:grant})).status,200);
 // choose normal case with operational rule evidence; pause is allowed for supervisor
 const p=op();const q=await post('/api/central-operacao',p,1);
 assert.equal(q.status,200,JSON.stringify(q));assert.equal(q.estado.solicitacoes[0].executada,false);
 const approval=await post('/api/autonomia',{id:randomUUID(),comando:{tipo:'aprovar',papel:'operador',id:p.id,motivo}},2);assert.equal(approval.status,200);
 const sim=await post('/api/autonomia',{id:randomUUID(),comando:{tipo:'simular',papel:'agente',id:p.id,motivo}},3);assert.equal(sim.estado.solicitacoes[0].estado,'simulada_sem_execucao');assert.equal(sim.estado.solicitacoes[0].executada,false);
 const snapshot=await (await fetch(origin+'/api/central')).json();assert.equal(snapshot.estado.catalogo[0].situacao,'ativo');assert.equal(snapshot.estado.registros.length,1);
 }finally{await s.fechar();}
});
