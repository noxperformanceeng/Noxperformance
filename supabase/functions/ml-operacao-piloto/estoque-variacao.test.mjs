import test from 'node:test';
import assert from 'node:assert/strict';
import {modeloConta,planoVariacao,pedidoVariacao} from './estoque-variacao.mjs';
const v={id:10,available_quantity:1212,user_product_id:'MLBU123'};
const item={variations:[v,{id:11,available_quantity:1219,user_product_id:'MLBU124'},{id:12,available_quantity:1137,user_product_id:'MLBU125'}]};
const direto=async()=>({ausente:true});
const deposito={type:'seller_warehouse',store_id:'A',network_node_id:'B',quantity:1212};
const armazem=async()=>({locais:[deposito],versao:'99'});
test('identifica modelo e titularidade nas duas contas',()=>{
  for(const id of [94932308,392799893]){
    assert.equal(modeloConta({id,tags:[]},String(id)),'direto');
    assert.equal(modeloConta({id,tags:['warehouse_management']},String(id)),'armazem');
    assert.equal(modeloConta({id,tags:[]},'0'),null);
  }
});
test('variação vinculada direta preserva outras duas',async()=>{
  const p=await planoVariacao(item,v,'direto',direto);
  assert.equal(p.pode,true);assert.equal(p.vinculado,true);
  assert.deepEqual(pedidoVariacao(item,v,p,1200),{esperado:[{id:'10',quantidade:1200},{id:'11',quantidade:1219},{id:'12',quantidade:1137}],body:{variations:[{id:10,available_quantity:1200},{id:11},{id:12}]}});
});
test('estoque direto com saldo identificado e variação simples',async()=>{
  assert.equal((await planoVariacao(item,v,'direto',async()=>({locais:[{type:'selling_address',quantity:1212}]}))).pode,true);
  const simples={id:1,available_quantity:5};
  assert.equal((await planoVariacao({variations:[simples]},simples,'direto',()=>{throw Error('não consultar')})).pode,true);
});
test('depósito único com versão e carga restrita ao local',async()=>{
  const p=await planoVariacao(item,v,'armazem',armazem);
  assert.equal(p.pode,true);assert.equal(p.versao,'99');
  assert.deepEqual(pedidoVariacao(item,v,p,7).body,{locations:[{store_id:'A',network_node_id:'B',quantity:7}]});
  assert.notEqual(p.chave,(await planoVariacao(item,v,'armazem',async()=>({locais:[deposito],versao:'100'}))).chave);
});
test('bloqueia Full, divergência, múltiplos locais e falha de consulta',async()=>{
  for(const [variation,model,query] of [
    [{...v,inventory_id:'ABC'},'direto',direto],
    [v,'armazem',async()=>({locais:[deposito,{...deposito,store_id:'C'}],versao:'99'})],
    [v,'armazem',async()=>({locais:[deposito],versao:null})],
    [v,'direto',async()=>({locais:[{type:'selling_address',quantity:1213}]})],
    [v,'direto',async()=>({locais:[{type:'meli_facility',quantity:1212}]})],
    [v,'direto',async()=>({erro:true})],
    [v,null,direto],
    [{...v,stock_locations:[deposito]},'direto',direto]
  ]) assert.equal((await planoVariacao(item,variation,model,query)).pode,false);
});
test('bloqueia produto duplicado e quantidade inválida ou zerar tudo',async()=>{
  assert.equal((await planoVariacao({variations:[v,{...v,id:2}]},v,'direto',direto)).pode,false);
  const p=await planoVariacao(item,v,'direto',direto);
  for(const n of [-1,10000,1.5,1212,NaN])assert.equal(pedidoVariacao(item,v,p,n),null);
  assert.equal(pedidoVariacao({variations:[v]},v,p,0),null);
  assert.ok(pedidoVariacao(item,v,p,0));
});

import { assinaturaEstoqueVariacoes, conferirVariacao } from './estoque-variacao.mjs';
test('assinatura de estoque ignora atualização de título, preço, ordem e timestamp, não quantidade/identidade',()=>{
 const i={...item,id:'MLB123456',seller_id:392799893,status:'active',sub_status:[],shipping:{logistic_type:'xd_drop_off'},catalog_listing:false,last_updated:'antes',title:'original'};
 assert.equal(assinaturaEstoqueVariacoes(i),assinaturaEstoqueVariacoes({...i,last_updated:'depois',title:'novo',price:3,variations:[...i.variations].reverse()}));
 for(const alterado of [{...i,status:'paused'},{...i,seller_id:94932308},{...i,variations:[{...v,available_quantity:5},...i.variations.slice(1)]}])assert.notEqual(assinaturaEstoqueVariacoes(i),assinaturaEstoqueVariacoes(alterado));
});
test('reconcilia propagação atrasada em depósito e anúncio, sem reenviar escrita',async()=>{
 let leituras=0,saldos=0;const atrasos=[];
 const p=await planoVariacao(item,v,'armazem',armazem);
 const r=await conferirVariacao({ler:async()=>({saldo:++leituras>=3?20:1212}),consultarSaldo:async()=>({locais:[{...deposito,quantity:++saldos>=2?20:1212}]}),plano:p,quantidade:20,verificar:i=>i.saldo===20,aceito:true,esperar:async ms=>atrasos.push(ms)});
 assert.equal(r.confirmado,true);assert.equal(leituras,3);assert.equal(saldos,3);assert.deepEqual(atrasos,[750,1500]);
});
test('recusa ou timeout não produz confirmação fictícia; leitura limitada',async()=>{
 let leituras=0;
 const r=await conferirVariacao({ler:async()=>{leituras++;throw Error('timeout');},consultarSaldo:null,plano:{},quantidade:20,verificar:()=>true,aceito:false,esperar:async()=>{}});
 assert.equal(r.confirmado,false);assert.equal(leituras,1);
});
test('saldo no depósito confirmado mas anúncio atrasado não declara confirmação completa',async()=>{
 let leituras=0;const p=await planoVariacao(item,v,'armazem',armazem);
 const r=await conferirVariacao({ler:async()=>{leituras++;return {saldo:1212}},consultarSaldo:async()=>({locais:[{...deposito,quantity:20}]}),plano:p,quantidade:20,verificar:i=>i.saldo===20,aceito:true,esperar:async()=>{}});
 assert.equal(r.localOk,true);assert.equal(r.confirmado,false);assert.equal(leituras,5);
});

import {diagnosticarComponente,apuracaoAindaValida} from './estoque-variacao.mjs';
const saldoComponente={fisico:5,reservado:0,fora_local:0,disponivel:5,almoxarifado:5,movimentos:8};
test('falta declarada com cinco unidades abre divergência sem contagem do comercial',()=>{
 const d=diagnosticarComponente(saldoComponente,true);assert.equal(d.divergencia,true);assert.match(d.motivo,/almoxarifado: 5/);
});
test('saldo zerado documentado permite operação, vínculo ausente é cadastral e histórico ausente bloqueia',()=>{
 const s={...saldoComponente,fisico:0,disponivel:0,almoxarifado:0};
 assert.equal(diagnosticarComponente(s,true).divergencia,false);
 assert.equal(diagnosticarComponente(s,false).divergencia,false);
 assert.equal(diagnosticarComponente(s,false).pendencia_cadastro,true);
 assert.equal(diagnosticarComponente({...s,movimentos:0},true).divergencia,true);
 assert.equal(diagnosticarComponente({...s,almoxarifado:null},true).divergencia,true);
});
test('saldo físico positivo mesmo reservado requer apuração',()=>{
 assert.equal(diagnosticarComponente({...saldoComponente,reservado:5,disponivel:0},true).divergencia,true);
});
test('encerramento só vale se apuração e saldo atual reconciliados, sem alteração posterior',()=>{
 const o={estado:'encerrada',apuracao:{contagem:5},conclusao:{saldo:saldoComponente}};
 assert.equal(apuracaoAindaValida(o,saldoComponente,true),true);
 assert.equal(apuracaoAindaValida(o,{...saldoComponente,movimentos:9},true),false);
 assert.equal(apuracaoAindaValida(o,saldoComponente,false),false);
 assert.equal(apuracaoAindaValida({...o,estado:'aberta'},saldoComponente,true),false);
});

import {filtroBuscaComponente,priorizarCodigoComponente} from './estoque-variacao.mjs';
test('busca defletor astra requer ambas as palavras, em qualquer ordem',()=>{
 const b=filtroBuscaComponente('defletor astra');
 assert.deepEqual(b.termos,['defletor','astra']);
 assert.equal(b.filtro,'and(or(codigo.ilike.%defletor%,descricao.ilike.%defletor%),or(codigo.ilike.%astra%,descricao.ilike.%astra%))');
 assert.deepEqual(filtroBuscaComponente('ASTRA Defletor').termos,['astra','defletor']);
 assert.deepEqual(filtroBuscaComponente(' defletor  astra  8v  defletor ').termos,['defletor','astra','8v']);
});
test('busca preserva SKU e exclui caracteres de sintaxe de consultas',()=>{
 assert.equal(filtroBuscaComponente('ITKFD028').exato,'ITKFD028');
 assert.equal(filtroBuscaComponente('2000059').exato,'2000059');
 assert.equal(filtroBuscaComponente('A-12.3').exato,'A-12.3');
 assert.deepEqual(filtroBuscaComponente('defletor,(astra)%*').termos,['defletor','astra']);
 assert.equal(filtroBuscaComponente('%_*(),'),null);
 assert.equal(filtroBuscaComponente('x'.repeat(81)),null);
 const rows=priorizarCodigoComponente([{id:42}],Array.from({length:31},(_,i)=>({id:i+1})));
 assert.equal(rows[0].id,42);assert.equal(rows.length,30);
 assert.deepEqual(priorizarCodigoComponente([{id:2}],[{id:1},{id:2}]).map(p=>p.id),[2,1]);
});
