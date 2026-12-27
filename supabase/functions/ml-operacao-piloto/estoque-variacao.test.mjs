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
