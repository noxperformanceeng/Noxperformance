import test from 'node:test';
import assert from 'node:assert/strict';
import {criarBancada,CONTAS_BANCADA,validarIntencao} from './operacoes-bancada.mjs';
import {iniciarHomologacao} from './servidor-homologacao.mjs';
function preparar(b,canal,acao,valor,id='DEMO-OP-1'){
 const alvo=b.listar().find(r=>r.canal===canal&&r.anuncio===(acao==='reativar'?'DEMO-PAUSADO':'DEMO-INTAKE'));
 const r=b.rascunhar({id,alvo,acao,valor,motivo:'Teste do operador fictício'});assert.ok(r.ok,r.motivo);return r.operacao;
}
for(const c of CONTAS_BANCADA)for(const [acao,valor] of [['pausar',null],['reativar',null],['estoque',7],['prazo',5]]){
 test(c.canal+' '+acao+' aplica estado emulado e confirma pela releitura',()=>{
  const b=criarBancada(),o=preparar(b,c.canal,acao,valor);
  assert.equal(b.despachar(o.id).ok,false);
  assert.ok(b.aprovar(o.id).ok);const r=b.despachar(o.id);
  assert.equal(r.operacao.estado,'confirmado_ficticio');assert.equal(r.operacao.tentativas,1);
  assert.equal(r.operacao.executavel,false);assert.equal(b.despachar(o.id).ok,false);
  const remoto=b.listar().find(x=>x.canal===c.canal&&x.anuncio===o.alvo.anuncio);
  assert.equal(remoto.estado.versao,2);for(const [k,v] of Object.entries(o.esperado))assert.equal(remoto.estado[k],v);
  assert.ok(b.listar().filter(x=>x.canal!==c.canal).every(x=>x.estado.versao===1));
 });
}
test('timeout após aplicação não reenvia: releitura confirma e libera alvo',()=>{
 const b=criarBancada(),o=preparar(b,'DEMO-ML1','estoque',7);b.aprovar(o.id);
 assert.equal(b.despachar(o.id,'timeout_depois').operacao.estado,'incerto');
 assert.equal(b.rascunhar({id:'DEMO-OP-2',alvo:o.alvo,acao:'prazo',valor:5,motivo:'Outro teste de alteração'}).ok,false);
 assert.equal(b.despachar(o.id).ok,false);assert.equal(b.reconciliar(o.id).operacao.estado,'confirmado_ficticio');
 assert.equal(b.registros()[0].tentativas,1);assert.equal(b.listar().find(r=>r.canal==='DEMO-ML1'&&r.anuncio==='DEMO-INTAKE').estado.versao,2);
});
test('timeout antes: versão permanece anterior e resultado não é fabricado',()=>{
 const b=criarBancada(),o=preparar(b,'DEMO-ML1','prazo',5);b.aprovar(o.id);b.despachar(o.id,'timeout_antes');
 assert.equal(b.reconciliar(o.id).operacao.estado,'incerto');assert.equal(b.despachar(o.id).ok,false);
});
test('efeito colateral fica divergente mesmo depois de reler',()=>{
 const b=criarBancada(),o=preparar(b,'DEMO-ML1','estoque',7);b.aprovar(o.id);
 assert.equal(b.despachar(o.id,'efeito_colateral').operacao.estado,'divergente');assert.equal(b.reconciliar(o.id).operacao.estado,'divergente');
});
test('mudança concorrente impede tentativa; outra conta não sofre alteração',()=>{
 const b=criarBancada(),o=preparar(b,'DEMO-ML1','prazo',5);b.aprovar(o.id);
 assert.equal(b.despachar(o.id,'mudanca_concorrente').ok,false);assert.equal(b.registros()[0].tentativas,0);assert.equal(b.registros()[0].estado,'obsoleto');
 assert.ok(b.listar().filter(x=>x.canal==='DEMO-ML2').every(x=>x.estado.versao===1));
});
test('rejeição e releitura indisponível são diferenciadas',()=>{
 const b=criarBancada(),o=preparar(b,'DEMO-ML1','prazo',5);b.aprovar(o.id);assert.equal(b.despachar(o.id,'rejeitado').operacao.estado,'rejeitado');
 const q=preparar(b,'DEMO-ML2','prazo',5,'DEMO-OP-2');b.aprovar(q.id);assert.equal(b.despachar(q.id,'leitura_indisponivel').operacao.estado,'incerto');assert.equal(b.reconciliar(q.id).operacao.estado,'confirmado_ficticio');
});
test('estoque alocado, reservas, modo férias, variantes, Full, prazo e zero ML bloqueados',()=>{
 const b=criarBancada(),ml=b.listar().find(x=>x.canal==='DEMO-ML1'&&x.anuncio==='DEMO-INTAKE'),sh=b.listar().find(x=>x.canal==='DEMO-SH'&&x.anuncio==='DEMO-INTAKE');
 for(const [r,a,v] of [[ml,'estoque',0],[ml,'estoque',13],[{...ml,reservaPromocao:4},'estoque',3],[ml,'prazo',46],[ml,'prazo',1],[{...ml,ferias:true},'pausar',null],[{...sh,preVenda:false},'prazo',5],[sh,'prazo',16],[{...ml,anuncio:'MLB123'},'pausar',null]])assert.equal(validarIntencao(r,a,v).ok,false);
 for(const r of b.listar().filter(x=>x.temVariacoes||x.logistica==='full'))assert.equal(validarIntencao(r,'estoque',2).ok,false);
});
test('identidade de vendedor, empresa e canal não podem ser trocadas',()=>{
 const b=criarBancada(),r=b.listar()[0];
 for(const patch of [{vendedor:'DEMO-V2'},{empresa:'DEMO-E2'},{canal:'DEMO-ML2'},{variacao:'DEMO-NAO-EXISTE'}])assert.equal(b.rascunhar({id:'DEMO-OP-X',alvo:{...r,...patch},acao:'pausar',valor:null,motivo:'Teste de identidade'}).ok,false);
});
test('parada de emergência invalida aprovações e permite somente reconciliar',()=>{
 const b=criarBancada(),o=preparar(b,'DEMO-ML1','pausar',null),q=preparar(b,'DEMO-ML2','pausar',null,'DEMO-OP-2');b.aprovar(o.id);b.aprovar(q.id);b.despachar(o.id,'timeout_depois');b.parar();assert.equal(b.despachar(q.id).ok,false);assert.equal(b.reconciliar(o.id).operacao.estado,'confirmado_ficticio');
});
test('aprovação expira; dados externos retornados não podem mutar emulador',()=>{
 let n=0;const b=criarBancada({relogio:()=>n}),o=preparar(b,'DEMO-ML1','pausar',null);b.aprovar(o.id);b.listar()[0].estado.estoque=100;n=300001;assert.equal(b.despachar(o.id).ok,false);assert.equal(b.listar()[0].estado.estoque,5);
});
test('bancada publicada apenas GET e sem transporte de marketplace',async()=>{
 const s=await iniciarHomologacao({porta:0});try{assert.equal((await fetch(s.url+'operacoes-bancada.html')).status,200);assert.equal((await fetch(s.url+'operacoes-bancada.mjs')).status,200);assert.equal((await fetch(s.url+'operacoes-bancada.html',{method:'POST'})).status,405);}finally{await s.fechar();}
});
