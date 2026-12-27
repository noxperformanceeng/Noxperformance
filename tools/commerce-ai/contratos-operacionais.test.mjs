import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {estadoAutonomia,evoluirAutonomia,ESCOPO_DEMO} from './autonomia.mjs';
import {estadoConector,evoluirConector} from './conector-seguro.mjs';
import {contratoML,candidatoShopee,planejarDemo,conferirReleitura} from './contratos-operacionais.mjs';
import {iniciarServidor} from './servidor-memoria.mjs';
const agora=Date.parse('2026-12-27T12:00:00Z'),motivo='Homologação fictícia de operação',externo={eventos:[],tarefas:[]};
function autorizado(esc,acao,valor){
 let s=estadoAutonomia(),id=randomUUID();
 const apply=c=>{const r=evoluirAutonomia(s,c,externo,agora);assert.ok(r.ok,JSON.stringify(r));s=r.estado;};
 const {empresa,canal}=esc,papel=acao==='reativar'?'diretor':'operador';
 apply({tipo:'cenario',papel:'diretor',motivo,empresa,canal,caso:acao==='reativar'?'homologacao_pausado':'homologacao_ativo'});
 apply({tipo:'conceder',papel:'diretor',motivo,empresa,canal,acao,agente:'operacao',nivel:3});
 apply({tipo:'solicitar',papel:'agente',motivo,empresa,canal,acao,agente:'operacao',valor,id});
 apply({tipo:'aprovar',papel,motivo,id});apply({tipo:'simular',papel:'agente',motivo,id});return {s,t:s.solicitacoes[0],id};
}
const cmd=(id,cenario,tipo='testar')=>({id:randomUUID(),solicitacao:id,tipo,cenario});
const op=(a,c,estado=estadoConector(),ext=externo)=>evoluirConector(estado,c,a.s,agora,ext);
for(const esc of ESCOPO_DEMO)for(const [acao,valor] of [['pausar',null],['reativar',null],['estoque',2],['prazo',4]]){
 test(esc.canal+' '+acao+' — aprovação, teste, releitura sem execução (sucesso, timeout, rejeição)',()=>{
  const a=autorizado(esc,acao,valor);const r=op(a,cmd(a.id,'confirmar'));assert.ok(r.ok,JSON.stringify(r));assert.equal(r.registro.estado,'confirmado_ficticio');assert.deepEqual(r.registro.esperado,r.registro.observado);assert.equal(r.registro.executada,false);
  const chave=acao==='estoque'?'estoque':acao==='prazo'?'prazo':'situacao';assert.equal(r.registro.esperado[chave],valor??(acao==='pausar'?'pausado':'ativo'));
  for(const k of ['situacao','estoque','prazo'].filter(x=>x!==chave))assert.equal(r.registro.antes[k],r.registro.esperado[k]);
  for(const caso of ['timeout','ack_sem_releitura','alvo_trocado','efeito_colateral','divergir']){
    const inci=op(a,cmd(a.id,caso));assert.ok(inci.ok);assert.ok(['incerto','divergente'].includes(inci.registro.estado),caso);assert.equal(inci.registro.tentativas,1);
    assert.equal(op(a,cmd(a.id,'confirmar'),inci.estado).ok,false);
    const rec=op(a,cmd(a.id,'confirmar','reconciliar'),inci.estado);assert.equal(rec.registro.estado,'confirmado_por_releitura_ficticia');assert.equal(rec.registro.tentativas,1);assert.equal(rec.registro.executada,false);
  }
  const rej=op(a,cmd(a.id,'rejeitar'));assert.equal(rej.registro.estado,'rejeitado_ficticio');
 });
}
test('contratos documentais ML preservam unidade e remoção; Shopee continua candidato sem corpo',()=>{
 assert.deepEqual(contratoML({anuncio:'MLB123',acao:'estoque',valor:4}).corpo,{available_quantity:4});
 assert.deepEqual(contratoML({anuncio:'MLB123',acao:'prazo',valor:4}).corpo,{sale_terms:[{id:'MANUFACTURING_TIME',value_name:'4 dias'}]});
 assert.deepEqual(contratoML({anuncio:'MLB123',acao:'prazo',valor:0}).corpo,{sale_terms:[{id:'MANUFACTURING_TIME',value_id:null,value_name:null}]});
 assert.equal(contratoML({anuncio:'MLB123',acao:'prazo',valor:46}),null);assert.equal(contratoML({anuncio:'../../x',acao:'pausar',valor:null}),null);
 for(const acao of ['pausar','reativar','estoque','prazo']){const c=candidatoShopee(acao);assert.equal(c.executavel,false);assert.equal(c.corpo,undefined);}
});
test('bloqueios estoque: reservas, saldo, variação, Full, multi-origem e status implícito',()=>{
 const {t}=autorizado(ESCOPO_DEMO[0],'estoque',2),e=t.evidenciaConector;
 for(const patch of [{saldoLiquido:1},{reservaPromocao:3},{temVariacoes:true},{logistica:'full'},{modeloEstoque:'user_products'},{modeloEstoque:'multiorigem'}, {ferias:true}])assert.equal(planejarDemo({...t,evidenciaConector:{...e,...patch}}).ok,false,JSON.stringify(patch));
 assert.equal(planejarDemo({...t,valor:0}).ok,false);assert.equal(planejarDemo({...t,evidenciaConector:{...e,situacao:'pausado',estoque:0}}).ok,false);
 assert.equal(planejarDemo({...t,evidenciaConector:null}).ok,false);
});
test('bloqueios prazo ML e Shopee: categoria, Full/Flex, capacidade e pré-venda',()=>{
 const {t}=autorizado(ESCOPO_DEMO[0],'prazo',4);
 for(const patch of [{logistica:'flex'},{logistica:'full'},{prazoCategoriaConfirmado:false},{maxPrazoCategoria:3},{prazoSeguro:5},{capacidadeConfirmada:false}])assert.equal(planejarDemo({...t,evidenciaConector:{...t.evidenciaConector,...patch}}).ok,false);
 assert.equal(planejarDemo({...t,valor:46}).ok,false);
 const sh=autorizado(ESCOPO_DEMO[2],'prazo',4).t;
 assert.equal(planejarDemo({...sh,evidenciaConector:{...sh.evidenciaConector,preVenda:false}}).ok,false);
 assert.equal(planejarDemo({...sh,valor:16}).ok,false);
});
test('revalida contexto após aprovação e rejeita efeito colateral, leitura velha ou parcial',()=>{
 const a=autorizado(ESCOPO_DEMO[0],'estoque',2),p=planejarDemo(a.t);
 const ext={eventos:[{id:'FERIAS',tipo:'ferias',escopo:'canal',referencia:a.t.canal,inicio:'2026-12-27',fimPrevisto:null,encerradoEm:null,motivo:'Teste férias'}],tarefas:[]};
 assert.equal(op(a,cmd(a.id,'confirmar'),estadoConector(),ext).ok,false);
 const leitura={empresa:a.t.empresa,canal:a.t.canal,anuncio:a.t.anuncio,variacao:'',estado:p.esperado,observadoEm:new Date(agora).toISOString()};
 const desde=new Date(agora).toISOString();
 assert.equal(conferirReleitura(a.t,p.esperado,leitura,agora,desde).estado,'confirmado');
 assert.equal(conferirReleitura(a.t,p.esperado,{...leitura,canal:'ML-DEMO-B'},agora,desde).estado,'incerto');
 assert.equal(conferirReleitura(a.t,p.esperado,{...leitura,observadoEm:new Date(agora-1).toISOString()},agora,desde).estado,'incerto');
 assert.equal(conferirReleitura(a.t,p.esperado,{...leitura,estado:{estoque:2}},agora,desde).estado,'incerto');
 assert.equal(conferirReleitura(a.t,p.esperado,{...leitura,estado:{...p.esperado,situacao:'pausado'}},agora,desde).estado,'divergente');
});
test('fluxo HTTP local: estoque e prazo aprovados, idempotentes e sem chamada externa',async()=>{
 const s=await iniciarServidor({porta:0,caminho:':memory:'});try{
 const origin=new URL(s.url).origin;
 const post=async(path,comando,versao)=>{const r=await fetch(origin+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({comando,versao})});const j=await r.json();assert.equal(r.status,200,JSON.stringify(j));return j;};
 let av=0,cv=0;const aut=c=>post('/api/autonomia',{id:randomUUID(),comando:c},av++);
 for(const [esc,acao,valor] of [[ESCOPO_DEMO[0],'estoque',2],[ESCOPO_DEMO[2],'prazo',4]]){
  const {empresa,canal}=esc,id=randomUUID();
  await aut({tipo:'cenario',papel:'diretor',motivo,empresa,canal,caso:'homologacao_ativo'});
  await aut({tipo:'conceder',papel:'diretor',motivo,empresa,canal,acao,agente:'operacao',nivel:3});
  await post('/api/central-operacao',{...esc,id,acao,valor,motivo},av++);
  await aut({tipo:'aprovar',id,papel:'operador',motivo});await aut({tipo:'simular',id,papel:'agente',motivo});
  const c=cmd(id,'ack_sem_releitura'),r=await post('/api/conector',c,cv++);assert.equal(r.registro.estado,'incerto');
  assert.equal((await post('/api/conector',c,cv-1)).repetida,true);
  const re=await post('/api/conector',cmd(id,'confirmar','reconciliar'),cv++);assert.equal(re.registro.executada,false);assert.equal(re.registro.tentativas,1);
 }
 }finally{await s.fechar();}
});
test('resultado pendente bloqueia outras ações no mesmo anúncio mas não outra conta; legado não é confirmado',()=>{
 const a=autorizado(ESCOPO_DEMO[0],'estoque',2),b=autorizado(ESCOPO_DEMO[0],'prazo',4),c=autorizado(ESCOPO_DEMO[2],'prazo',4);
 const r=op(a,cmd(a.id,'timeout'));assert.equal(r.registro.estado,'incerto');
 assert.equal(op(b,cmd(b.id,'confirmar'),r.estado).ok,false);
 assert.ok(op(c,cmd(c.id,'confirmar'),r.estado).ok);
 const legado=structuredClone(r.estado);delete legado.registros[0].versaoConector;legado.registros[0].esperado='paused';
 assert.equal(op(a,cmd(a.id,'confirmar','reconciliar'),legado).ok,false);
});
