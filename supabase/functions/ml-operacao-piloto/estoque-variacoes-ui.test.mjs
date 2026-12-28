import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const html=readFileSync(new URL('../../../pages/comercial/operacoes-ml2.html',import.meta.url),'utf8');
const js=html.split('<script>').at(-1).split('</script>')[0].split("if(qs.has('ocorrencia')){document.body.dataset.moduloAlt='estoque';}")[0];
function harness({falha=false,conflito=false}={}){
 const els=new Map(),calls=[],confirmacoes=[],render=[],msgs=[],timers=new Map();
 let timerId=0;
 const setTimeout=(fn,ms)=>{timers.set(++timerId,{fn,ms});return timerId;};
 const clearTimeout=id=>timers.delete(id);
 const rodarTimers=async()=>{for(const [id,t] of [...timers]){if(timers.delete(id))await t.fn();}};
 const elem=()=>({disabled:false,style:{},dataset:{},textContent:'',children:[],attributes:{},addEventListener(){},focus(){this.focused=true},setAttribute(k,v){this.attributes[k]=v},querySelectorAll(){return this.children},replaceChildren(){this.children=[]},append(x){this.children.push(x)}});
 const document={getElementById(id){if(!els.has(id))els.set(id,elem());return els.get(id)},createElement:elem};
 const grupo=document.getElementById('opcoesMotivo');for(const m of ['falta_componente','reposicao','ajuste_disponibilidade','outro']){const b=elem();b.dataset.motivo=m;grupo.append(b);}
 const base={canal_id:2,item:{id:'MLB1955213429',status:'active',ultima_alteracao:'t',detalhes_variacoes:[1212,1219,1137].map((quantidade,k)=>({id:String(k+1),nome:'V'+(k+1),quantidade,operacao:{pode:true,quantidade,chave:'chave'+k,vinculado:true}}))}};
 const snapshot=structuredClone(base),ctx=vm.createContext({document,location:{search:''},URLSearchParams,confirm:s=>{confirmacoes.push(s);return true},snapshot,base,calls,render,msgs,falha,conflito,structuredClone,setTimeout,clearTimeout});
 vm.runInContext(js.replace('const msg=','let msg='),ctx);
 vm.runInContext(`
 el('motivoAlteracao').value='ajuste_disponibilidade';el('observacaoAlteracao').value='Conferência de disponibilidade';
 atual=snapshot;
 camposVariacoes=new Map(snapshot.item.detalhes_variacoes.map(v=>[v.id,{v,input:{value:'20',valueAsNumber:20}}]));
 msg=s=>msgs.push(s);
 renderizarConsulta=(j,rascunhos)=>{atual=j;render.push([...rascunhos]);};
 executar=async b=>{
  calls.push(structuredClone(b));
  if(b.acao==='consultar'){
    const x=structuredClone(base);
    if(conflito&&calls.some(c=>c.variacao_id==='1')){x.item.detalhes_variacoes[1].operacao.chave='mudou';}
    return x;
  }
  if(falha&&b.variacao_id==='2')throw Error('Resposta não confirmada');
  const v=base.item.detalhes_variacoes.find(v=>v.id===b.variacao_id);
  v.quantidade=v.operacao.quantidade=b.quantidade;
  return {resultado:'confirmado',registro:b.variacao_id};
 };`,ctx);
 return {ctx,calls,confirmacoes,render,msgs,timers,rodarTimers};
}
test('uma confirmação, três alterações individuais verificadas, rascunho limpo',async()=>{
 const h=harness();await vm.runInContext('salvarVariacoes()',h.ctx);
 assert.equal(h.confirmacoes.length,1);assert.deepEqual(h.calls.filter(c=>c.acao!=='consultar').map(c=>c.variacao_id),['1','2','3']);assert.equal(h.render[0].length,0);assert.match(h.msgs.at(-1),/3 de 3/);
});
test('erro na segunda interrompe terceiro e preserva rascunhos',async()=>{
 const h=harness({falha:true});await vm.runInContext('salvarVariacoes()',h.ctx);
 assert.deepEqual(h.calls.filter(c=>c.acao!=='consultar').map(c=>c.variacao_id),['1','2']);assert.equal(h.render[0].length,2);assert.match(h.msgs.at(-1),/1 de 3/);
});
test('mudança de versão após primeira impede envio de outra quantidade',async()=>{
 const h=harness({conflito:true});await vm.runInContext('salvarVariacoes()',h.ctx);
 assert.deepEqual(h.calls.filter(c=>c.acao!=='consultar').map(c=>c.variacao_id),['1']);assert.equal(h.render[0].length,2);
});
test('botão individual preserva demais quantidades digitadas',async()=>{
 const h=harness();await vm.runInContext("salvarVariacoes('2')",h.ctx);
 assert.deepEqual(h.calls.filter(c=>c.acao!=='consultar').map(c=>c.variacao_id),['2']);assert.equal(h.render[0].length,2);
});

test('justificativa obrigatória bloqueia envio e confirmação',async()=>{
 const h=harness();vm.runInContext("el('observacaoAlteracao').value=''",h.ctx);await vm.runInContext('salvarVariacoes()',h.ctx);
 assert.equal(h.calls.length,0);assert.equal(h.confirmacoes.length,0);assert.match(h.msgs.at(-1),/observação/);
});
test('justificativa acompanha cada variação',async()=>{
 const h=harness();await vm.runInContext('salvarVariacoes()',h.ctx);for(const c of h.calls.filter(c=>c.acao!=='consultar'))assert.equal(c.justificativa.observacao,'Conferência de disponibilidade');
});
test('falta de componente exige ID',async()=>{
 const h=harness();vm.runInContext("el('motivoAlteracao').value='falta_componente';el('componente').value='';",h.ctx);await vm.runInContext('salvarVariacoes()',h.ctx);assert.equal(h.calls.length,0);assert.match(h.msgs.at(-1),/componente/);
});

test('motivos são botões visíveis, clicáveis sem menu nativo em ambas as contas',()=>{
 assert.doesNotMatch(html,/<select\s+id="(?:motivoAlteracao|componente)"/);
 for(const canal of [1,2]){
 const h=harness();
 const r=vm.runInContext(`canalId=${canal};el('opcoesMotivo').children[0].onclick(); ({motivo:el('motivoAlteracao').value,hidden:el('dadosComponente').hidden,pressed:el('opcoesMotivo').children[0].attributes['aria-pressed']})`,h.ctx);
 assert.equal(r.motivo,'falta_componente');assert.equal(r.hidden,false);assert.equal(r.pressed,'true');
 vm.runInContext("el('opcoesMotivo').children[2].onclick()",h.ctx);
 assert.equal(vm.runInContext("el('dadosComponente').hidden",h.ctx),true);assert.equal(vm.runInContext("el('opcoesMotivo').children[0].attributes['aria-pressed']",h.ctx),'false');
 }
});
test('componente selecionado por botão, sem contagem comercial e descarta seleção obsoleta',()=>{
 const h=harness();
 const r=vm.runInContext(`escolherMotivo('falta_componente');mostrarComponentes([{id:42,codigo:'MANG',descricao:'Mangote'}],true);el('opcoesComponente').children[0].onclick();justificativa()`,h.ctx);
 assert.equal(r.componente_id,42);assert.equal('contagem' in r,false);assert.doesNotMatch(html,/id="contagemFisica"/);
 vm.runInContext("mostrarComponentes([],true)",h.ctx);assert.equal(vm.runInContext("el('componente').value",h.ctx),'');
});

test('selecionar componente recolhe busca e resultados nas duas contas; trocar reabre e limpa dados dependentes',()=>{
 for(const canal of [1,2]){
  const h=harness();
  const r=vm.runInContext(`canalId=${canal};escolherMotivo('falta_componente');mostrarComponentes([{id:42,codigo:'M1',descricao:'Mangote 1'},{id:43,codigo:'M2',descricao:'Mangote 2'}],true);
  el('opcoesComponente').children[0].onclick();
  ({id:el('componente').value,lista:el('opcoesComponente').hidden,busca:el('linhaBuscaComponente').hidden,resumo:el('componenteEscolhido').hidden,nome:el('nomeComponenteEscolhido').textContent})`,h.ctx);
  assert.equal(r.id,'42');assert.equal(r.lista,true);assert.equal(r.busca,true);assert.equal(r.resumo,false);assert.match(r.nome,/M1 · Mangote 1/);
  const t=vm.runInContext(`el('ocorrenciaId').value='123';el('observacaoAlteracao').value='Falta mangote';el('trocarComponente').onclick();
  ({id:el('componente').value,lista:el('opcoesComponente').hidden,busca:el('linhaBuscaComponente').hidden,resumo:el('componenteEscolhido').hidden,oc:el('ocorrenciaId').value,obs:el('observacaoAlteracao').value,focus:el('buscaComponente').focused})`,h.ctx);
  assert.equal(t.id,'');assert.equal(t.lista,false);assert.equal(t.busca,false);assert.equal(t.resumo,true);assert.equal(t.oc,'');assert.equal(t.obs,'Falta mangote');assert.equal(t.focus,true);
  vm.runInContext("el('opcoesComponente').children[1].onclick()",h.ctx);
  assert.equal(vm.runInContext("el('componente').value",h.ctx),'43');assert.equal(vm.runInContext("el('opcoesComponente').hidden",h.ctx),true);
 }
});
test('reconsulta preserva seleção e ocorrência se componente permanece disponível',()=>{
 const h=harness();
 const r=vm.runInContext(`mostrarComponentes([{id:42,codigo:'M1',descricao:'Mangote'}],true);escolherComponente(42);el('ocorrenciaId').value='123';mostrarComponentes([{id:42,codigo:'M1',descricao:'Mangote'}],true);
 ({id:el('componente').value,oc:el('ocorrenciaId').value,lista:el('opcoesComponente').hidden})`,h.ctx);
 assert.equal(r.id,'42');assert.equal(r.oc,'123');assert.equal(r.lista,true);
});

test('ocorrência usa um único alerta de resultado no modal',()=>{
 const h=harness();const r=vm.runInContext(`retornoOperacaoErro({message:'Componente consta em estoque: 5. Alteração bloqueada. Ocorrência #1 aberta.',resposta:{ocorrencia:1,enviado:false,registro:123}})`,h.ctx);
 assert.match(r.texto,/5.*bloqueada.*Ocorrência #1/);assert.equal(r.tipo,'erro');
 assert.doesNotMatch(html,/id="alertaOcorrencia"/);assert.equal((html.match(/id="resultadoDetalhe"/g)||[]).length,1);
});

test('formulário inicial não exibe código da ocorrência nem antecipação da conferência; mantém alertas após tentativa',()=>{
 const form=html.split('<section class="justifica">')[1].split('</section>')[0];
 assert.match(form,/<input id="ocorrenciaId" type="hidden" value="">/);
 assert.doesNotMatch(form,/id="alertaOcorrencia"/);
 assert.doesNotMatch(form,/Número da ocorrência anterior|Se houver divergência|Ao salvar, o ERP consulta|vinculoComponente/);
 assert.doesNotMatch(js,/A apuração e regularização do vínculo serão obrigatórias/);
 for(const canal of [1,2]){
  const h=harness();
  const novo=vm.runInContext(`canalId=${canal};escolherMotivo('falta_componente');mostrarComponentes([{id:42,codigo:'M1',descricao:'Mangote'}],true);escolherComponente(42);justificativa()`,h.ctx);
  assert.equal('ocorrencia_id' in novo,false);
  const retomado=vm.runInContext("el('ocorrenciaId').value='123';justificativa()",h.ctx);
  assert.equal(retomado.ocorrencia_id,123);
  const invalido=vm.runInContext("el('ocorrenciaId').value='123.5';justificativa()",h.ctx);
  assert.equal('ocorrencia_id' in invalido,false);
 }
});

test('cada pesquisa substitui resultados anteriores; busca vazia restaura componentes vinculados',async()=>{
 for(const canal of [1,2]){
 const h=harness();
 await vm.runInContext(`canalId=${canal};escolherMotivo('falta_componente');atual.contexto={componentes:[{id:3,codigo:'KIT',descricao:'Componente vinculado'}]};executar=async b=>({componentes:b.busca==='defletor'?[{id:1,codigo:'P',descricao:'Defletor Polo'},{id:2,codigo:'A',descricao:'Defletor Astra'}]:b.busca==='defletor astra'?[{id:2,codigo:'A',descricao:'Defletor Astra'}]:[],total:b.busca==='defletor'?2:b.busca==='defletor astra'?1:0});
 el('buscaComponente').value='defletor';el('buscarComponente').onclick()`,h.ctx);
 assert.equal(vm.runInContext("componenteOpcoes.size",h.ctx),2);
 await vm.runInContext("el('buscaComponente').value='defletor astra';el('buscaComponente').oninput();el('buscarComponente').onclick()",h.ctx);
 assert.equal(vm.runInContext("componenteOpcoes.size",h.ctx),1);
 assert.equal(vm.runInContext("componenteOpcoes.has('1')",h.ctx),false);
 await vm.runInContext("el('buscaComponente').value='inexistente';el('buscarComponente').onclick()",h.ctx);
 assert.equal(vm.runInContext("componenteOpcoes.size",h.ctx),0);
 assert.match(vm.runInContext("el('opcoesComponente').children[0].textContent",h.ctx),/Nenhum componente/);
 await vm.runInContext("el('buscaComponente').value='';el('buscarComponente').onclick()",h.ctx);
 assert.equal(vm.runInContext("componenteOpcoes.has('3')",h.ctx),true);
 }
});
test('resposta antiga não repõe lista depois de digitar mais palavras',async()=>{
 const h=harness();
 const pending=vm.runInContext("escolherMotivo('falta_componente');executar=()=>new Promise(resolve=>{globalThis.resolverBusca=resolve});el('buscaComponente').value='defletor';el('buscarComponente').onclick()",h.ctx);
 vm.runInContext("el('buscaComponente').value='defletor astra';el('buscaComponente').oninput();resolverBusca({componentes:[{id:1,codigo:'P',descricao:'Defletor Polo'}],total:1})",h.ctx);
 await pending;
 assert.equal(vm.runInContext("componenteOpcoes.size",h.ctx),0);
 assert.match(vm.runInContext("el('opcoesComponente').children[0].textContent",h.ctx),/Buscando/);
});


test('busca dinâmica refina automaticamente por palavras e SKU, sem clicar, nas duas contas',async()=>{
 for(const canal of [1,2]){
  const h=harness();
  vm.runInContext(`canalId=${canal};escolherMotivo('falta_componente');atual.contexto={componentes:[{id:4,codigo:'KIT',descricao:'Componente vinculado'}]};
  executar=async (b,c)=>{calls.push({...b,c});const todos=[{id:1,codigo:'P',descricao:'Defletor Polo'},{id:2,codigo:'A',descricao:'Defletor Astra 16V'},{id:3,codigo:'12345',descricao:'Defletor Astra 8V'}];const componentes=todos.filter(p=>b.busca.split(' ').every(t=>(p.codigo+' '+p.descricao).toLowerCase().includes(t)));return {componentes,total:componentes.length};}`,h.ctx);
  const digitar=txt=>vm.runInContext(`el('buscaComponente').value=${JSON.stringify(txt)};el('buscaComponente').oninput()`,h.ctx);
  digitar('d');assert.equal(h.timers.size,0);
  digitar('de');digitar('defletor');assert.equal(h.calls.length,0);assert.equal(h.timers.size,1);assert.equal([...h.timers.values()][0].ms,250);
  await h.rodarTimers();assert.equal(vm.runInContext('componenteOpcoes.size',h.ctx),3);
  digitar('defletor astra');await h.rodarTimers();assert.equal(vm.runInContext('componenteOpcoes.size',h.ctx),2);
  digitar('defletor astra 8v');await h.rodarTimers();assert.equal(vm.runInContext("componenteOpcoes.has('3')&&componenteOpcoes.size===1",h.ctx),true);
  digitar('12345');await h.rodarTimers();assert.equal(vm.runInContext("componenteOpcoes.has('3')",h.ctx),true);
  assert.deepEqual(h.calls.map(b=>[b.busca,b.c]),[['defletor',canal],['defletor astra',canal],['defletor astra 8v',canal],['12345',canal]]);
  digitar('astra');digitar('');assert.equal(h.timers.size,0);assert.equal(vm.runInContext("componenteOpcoes.has('4')",h.ctx),true);
 }
});
test('botão manual cancela a pesquisa agendada e não duplica chamadas',async()=>{
 const h=harness();
 await vm.runInContext("escolherMotivo('falta_componente');executar=async b=>{calls.push(b);return {componentes:[]}};el('buscaComponente').value='astra';el('buscaComponente').oninput();el('buscarComponente').onclick()",h.ctx);
 await h.rodarTimers();assert.equal(h.calls.length,1);
});
test('mudança de motivo invalida pesquisa pendente e ao voltar refaz a busca',async()=>{
 const h=harness();
 vm.runInContext("escolherMotivo('falta_componente');executar=async b=>{calls.push(b);return {componentes:[]}};el('buscaComponente').value='astra';el('buscaComponente').oninput();escolherMotivo('outro')",h.ctx);
 await h.rodarTimers();assert.equal(h.calls.length,0);
 vm.runInContext("escolherMotivo('falta_componente')",h.ctx);await h.rodarTimers();assert.equal(h.calls.length,1);
});
test('consulta trocada invalida busca programada mesmo na mesma conta e anúncio',async()=>{
 const h=harness();
 vm.runInContext("escolherMotivo('falta_componente');el('buscaComponente').value='astra';el('buscaComponente').oninput();atual=structuredClone(atual)",h.ctx);
 await h.rodarTimers();assert.equal(h.calls.length,0);
});

test('bloqueio técnico e recusa têm mensagens claras, com número da auditoria',()=>{
 const h=harness();
 const r=vm.runInContext(`retornoOperacaoErro({message:'Saldo indisponível.',resposta:{resultado:'bloqueado',enviado:false,registro:987}})`,h.ctx);
 assert.equal(r.tipo,'erro');assert.match(r.texto,/Alteração não enviada.*Auditoria #987/);
 const desconhecido=vm.runInContext("retornoOperacaoErro({message:'Falha de conexão'})",h.ctx);
 assert.equal(desconhecido.tipo,'aviso');assert.match(desconhecido.texto,/Resultado não confirmado/);
 const recusado=vm.runInContext("retornoOperacaoErro({message:'HTTP 400',resposta:{resultado:'recusado',enviado:true}})",h.ctx);
 assert.equal(recusado.tipo,'erro');assert.match(recusado.texto,/recusada pelo Mercado Livre/);
 assert.match(html,/resultado\{position:sticky/);
});
test('alteração de prazo bloqueada apresenta resultado explícito nas duas contas',async()=>{
 for(const canal of [1,2]){
  const h=harness();
  await vm.runInContext(`canalId=${canal};atual.pode_prazo=true;atual.item.prazo_dias=22;el('prazo').valueAsNumber=30;
  executar=async b=>{calls.push(b);throw Object.assign(Error('Falha técnica consultando reservas'),{resposta:{resultado:'bloqueado',enviado:false,registro:123456}})};
  alterar('prazo')`,h.ctx);
  assert.equal(h.calls.length,1);assert.equal(h.calls[0].dias,30);assert.match(h.msgs.at(-1),/Alteração não enviada.*Auditoria #123456/);
  assert.equal(vm.runInContext("el('alterarPrazo').disabled",h.ctx),true);
 }
});
