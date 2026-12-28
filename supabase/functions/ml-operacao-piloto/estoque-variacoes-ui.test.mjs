import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const html=readFileSync(new URL('../../../pages/comercial/operacoes-ml2.html',import.meta.url),'utf8');
const js=html.split('<script>').at(-1).split('</script>')[0].split("if(qs.has('ocorrencia')){document.body.dataset.moduloAlt='estoque';}")[0];
function harness({falha=false,conflito=false}={}){
 const els=new Map(),calls=[],confirmacoes=[],render=[],msgs=[];
 const elem=()=>({disabled:false,style:{},dataset:{},textContent:'',children:[],attributes:{},addEventListener(){},setAttribute(k,v){this.attributes[k]=v},querySelectorAll(){return this.children},replaceChildren(){this.children=[]},append(x){this.children.push(x)}});
 const document={getElementById(id){if(!els.has(id))els.set(id,elem());return els.get(id)},createElement:elem};
 const grupo=document.getElementById('opcoesMotivo');for(const m of ['falta_componente','reposicao','ajuste_disponibilidade','outro']){const b=elem();b.dataset.motivo=m;grupo.append(b);}
 const base={canal_id:2,item:{id:'MLB1955213429',status:'active',ultima_alteracao:'t',detalhes_variacoes:[1212,1219,1137].map((quantidade,k)=>({id:String(k+1),nome:'V'+(k+1),quantidade,operacao:{pode:true,quantidade,chave:'chave'+k,vinculado:true}}))}};
 const snapshot=structuredClone(base),ctx=vm.createContext({document,location:{search:''},URLSearchParams,confirm:s=>{confirmacoes.push(s);return true},snapshot,base,calls,render,msgs,falha,conflito,structuredClone});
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
 return {ctx,calls,confirmacoes,render,msgs};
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
test('falta de componente exige ID e contagem',async()=>{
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
test('componente selecionado por botão, aceita contagem zero e descarta seleção obsoleta',()=>{
 const h=harness();
 const r=vm.runInContext(`escolherMotivo('falta_componente');mostrarComponentes([{id:42,codigo:'MANG',descricao:'Mangote'}],true);el('opcoesComponente').children[0].onclick();el('contagemFisica').valueAsNumber=0;justificativa()`,h.ctx);
 assert.equal(r.componente_id,42);assert.equal(r.contagem,0);
 vm.runInContext("mostrarComponentes([],true)",h.ctx);assert.equal(vm.runInContext("el('componente').value",h.ctx),'');
});
