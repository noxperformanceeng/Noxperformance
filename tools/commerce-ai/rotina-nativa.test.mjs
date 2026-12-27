import test from 'node:test';
import assert from 'node:assert/strict';
import {montarRotinaNativa,prepararNavegacaoNativa,criarAdaptadorRotina} from './rotina-nativa.mjs';
import {iniciarHomologacao} from './servidor-homologacao.mjs';
const nivel={ver:1,criar:2,alterar:3,editar:4};
const ctx=(perms,ativo=true)=>({usuario:{ativo},pode:(m,n='ver')=>(nivel[perms[m]]||0)>=nivel[n]});
const base={raiz:'https://erp.example.test/Noxperformance/',origem:'https://erp.example.test'};
test('sem contexto ativo, nenhuma fila, conta ou contagem',()=>{
 for(const c of [null,ctx({reclamacoes:'editar'},false),{usuario:{ativo:'true'},pode:()=>true}])
  assert.deepEqual(montarRotinaNativa(c,{contagens:{'1:reclamacao':99}}),{autenticado:false,linhas:[],lacunas:[]});
});
test('contagem negada omitida, consulta não se torna autorização de resposta',()=>{
 const m=montarRotinaNativa(ctx({reclamacoes:'ver',perguntas_ml:'alterar'}),{canal:1,contagens:{'1:reclamacao':6,'1:mensagem':7,'1:pergunta':0},acaoPosVenda:true});
 const r=id=>m.linhas.find(x=>x.tarefa===id);
 assert.equal(r('reclamacao').acesso,'consulta');assert.equal(r('reclamacao').autorizacaoPosVenda,'cadastrada');assert.equal(r('reclamacao').quantidade,6);
 assert.equal(r('mensagem').quantidade,null);assert.equal(r('mensagem').acesso,'sem_acesso');
 assert.equal(r('pergunta').acesso,'acao_cadastrada');assert.equal(r('pergunta').quantidade,0);
 assert.ok(m.linhas.every(x=>x.executavel===false));assert.ok(m.lacunas.some(x=>x.tarefa==='reclamacao'));
});
test('chat restrito não concede acesso ao chat completo nem revela pendência',()=>{
 const m=montarRotinaNativa(ctx({chat_shopee_pos:'editar'}),{canal:3,contagens:{'3:chat':4}});
 assert.equal(m.linhas.find(x=>x.tarefa==='chat').acesso,'sem_acesso');assert.equal(m.linhas.find(x=>x.tarefa==='chat').quantidade,null);
});
test('expedição exige leitura do próprio módulo e condição de ação existente',()=>{
 const a=montarRotinaNativa(ctx({separacao:'ver',pedidos:'alterar'}),{canal:1});
 assert.equal(a.linhas.find(x=>x.tarefa==='expedicao').acesso,'acao_cadastrada');
 const b=montarRotinaNativa(ctx({pedidos:'alterar'}),{canal:1});
 assert.equal(b.linhas.find(x=>x.tarefa==='expedicao').acesso,'sem_acesso');
});
test('links internos preservam subdiretório da instalação e filtro confirmado',()=>{
 const out=prepararNavegacaoNativa({...base,ctx:ctx({perguntas_ml:'ver'}),tarefa:'pergunta',canal:'2'});
 assert.equal(out.url,'https://erp.example.test/Noxperformance/pages/comercial/perguntas-ml.html?conta=2');assert.equal(out.executavel,false);
});
test('rota sem filtro exige confirmação exata de conta, sem presumir filtro de destino',()=>{
 const opt={...base,ctx:ctx({reclamacoes:'ver'}),tarefa:'reclamacao',canal:'2'};
 assert.equal(prepararNavegacaoNativa(opt).motivo,'confirmar_conta');
 assert.equal(prepararNavegacaoNativa({...opt,contaConfirmada:'1'}).ok,false);
 assert.equal(prepararNavegacaoNativa({...opt,contaConfirmada:'2'}).url,'https://erp.example.test/Noxperformance/pages/comercial/reclamacoes.html');
});
test('origem divergente, caminho arbitrário, conta inválida e permissão negada bloqueiam',()=>{
 const opt={...base,ctx:ctx({perguntas_ml:'ver'}),tarefa:'pergunta',canal:'1'};
 for(const patch of [{raiz:'https://outro.test/'},{raiz:'https://erp.example.test/Noxperformance/?a=1'},{raiz:'https://user@erp.example.test/'},{tarefa:'https://outro.test/'},{canal:'3'},{ctx:ctx({})}])
  assert.equal(prepararNavegacaoNativa({...opt,...patch}).ok,false);
});
test('por padrão zero navegação; host de teste recebe mensagem apenas após rechecagem',()=>{
 let permis=true, chamadas=[];
 const c={usuario:{ativo:true},pode:()=>permis};
 assert.equal(criarAdaptadorRotina({...base,ctx:c}).abrir('pergunta','1').motivo,'homologacao_bloqueada');
 const a=criarAdaptadorRotina({...base,ctx:c,despachar:(...v)=>chamadas.push(v)});
 assert.equal(a.abrir('pergunta','1').ok,true);
 permis=false;assert.equal(a.abrir('pergunta','1').ok,false);
 assert.equal(chamadas.length,1);assert.equal(chamadas[0][0].nox,'abrir');assert.equal(chamadas[0][1],base.origem);
});
test('laboratório publica demo sem acesso a telas ERP e sem métodos de escrita',async()=>{
 const s=await iniciarHomologacao({porta:0});try{
  const r=await fetch(s.url+'rotina-acessos.html');assert.equal(r.status,200);assert.match(await r.text(),/perfis fictícios/);
  assert.equal((await fetch(s.url+'rotina-nativa-interface.mjs')).status,200);
  assert.equal((await fetch(s.url+'rotina-acessos.html',{method:'POST'})).status,405);
  assert.equal((await fetch(s.url+'pages/comercial/reclamacoes.html')).status,404);
 }finally{await s.fechar();}
});
