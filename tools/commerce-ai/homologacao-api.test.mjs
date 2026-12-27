import test from 'node:test';
import assert from 'node:assert/strict';
import {validarIsolamento,classificarResposta,matrizPermissoes,METADADOS_DEMO,OPERACOES_TESTE,PRODUCAO,EXTERNO_HABILITADO} from './homologacao-api.mjs';
import {iniciarAPITeste} from './servidor-api-teste.mjs';
const manifesto={modo:'homologacao',projeto:'abcdefghijklmnopqrst',semDadosReais:true,semCredenciaisReais:true,semAgendamentos:true,semFuncoesCopiadas:true,producaoDenylistConfirmada:true,contas:METADADOS_DEMO.map(c=>({...c,vendedor:String(c.canal),tipo:c.plataforma==='mercado_livre'?'usuario_teste_ml':'loja_sandbox_shopee',verificadoEmPortal:true,appTeste:true,appId:'999',host:'sandbox_confirmado_no_portal'}))};
test('produção, configuração incompleta e duplicata bloqueadas; manifesto nunca autoriza execução',()=>{
 assert.equal(validarIsolamento({...manifesto,projeto:PRODUCAO}).ok,false);
 for(const key of ['semDadosReais','semCredenciaisReais','semAgendamentos','semFuncoesCopiadas','producaoDenylistConfirmada'])assert.equal(validarIsolamento({...manifesto,[key]:false}).ok,false);
 assert.equal(validarIsolamento({...manifesto,contas:manifesto.contas.map(c=>({...c,vendedor:'1'}))}).ok,false);
 assert.equal(validarIsolamento(manifesto).executavel,false);assert.equal(EXTERNO_HABILITADO,false);
});
test('12 operações por conta; aprovação de teste não eleva permissão do cadastro',()=>{
 const m=matrizPermissoes(METADADOS_DEMO,{'1:pausar':true});
 assert.equal(m.length,12);assert.equal(m.filter(r=>r.estado==='publicacao_somente_leitura').length,8);
 assert.equal(m.filter(r=>r.estado==='grant_endpoint_pendente').length,4);
 assert.ok(m.every(r=>!r.permissaoRemotaComprovada&&!r.executavel));assert.equal(m[0].simulacao,'aprovada_local');
 assert.equal(matrizPermissoes([...METADADOS_DEMO,METADADOS_DEMO[0]])[0].estado,'cadastro_nao_confirmado');
});
test('releitura verifica titularidade, estado e campos não-alterados',()=>{
 const esperado={status:'paused',available_quantity:5,manufacturing_days:3};
 const x={plataforma:'mercado_livre',status:200,corpo:{fixture:true},esperado,vendedor:'123',anuncio:'MLB789',substatusConfirmado:true,releitura:{...esperado,id:'MLB789',seller_id:123}};
 assert.equal(classificarResposta(x),'confirmado_somente_fixture');
 assert.equal(classificarResposta({...x,releitura:{...x.releitura,available_quantity:4}}),'divergencia');
 assert.equal(classificarResposta({...x,releitura:{...x.releitura,seller_id:456}}),'identidade_divergente');
 assert.equal(classificarResposta({...x,releitura:null}),'aguarda_releitura');
 assert.equal(classificarResposta({...x,releitura:{id:'MLB789',seller_id:123,status:'paused'}}),'releitura_incompleta');
});
test('Shopee 200 com erro funcional não é sucesso; envelope sem erro também não homologa',()=>{
 assert.equal(classificarResposta({plataforma:'shopee',status:200,corpo:{error:'product.permission'}}),'erro_funcional_shopee');
 assert.equal(classificarResposta({plataforma:'shopee',status:200,corpo:{error:'',response:{}}}),'contrato_shopee_pendente');
 assert.equal(classificarResposta({plataforma:'shopee',status:200,corpo:{}}),'resposta_incompleta');
});
for(const loja of ['ml1','ml2','sh'])for(const acao of OPERACOES_TESTE)test(loja+' '+acao+' autenticação, grant, rate limit e indisponibilidade em HTTP local',async()=>{
 const s=await iniciarAPITeste({porta:0});try{
  const plataforma=loja==='sh'?'shopee':'mercado_livre';
  for(const [cenario,estado] of [['expirado','autenticacao_nao_confirmada'],['somente_leitura','permissao_ou_regra_negada'],['limite','limite_de_requisicoes'],['falha','incerto_transporte'],['permitido',loja==='sh'?'contrato_shopee_pendente':'aguarda_releitura']]){
   const r=await fetch(s.url+'/fixture/'+loja+'/'+acao+'/'+cenario,{method:'POST',headers:{Authorization:'Bearer DEMO-ONLY-'+loja}});
   assert.equal(classificarResposta({plataforma,status:r.status,corpo:await r.json()}),estado);
  }
  assert.equal((await fetch(s.url+'/fixture/'+loja+'/'+acao+'/permitido',{method:'POST',headers:{Authorization:'Bearer DEMO-ONLY-outra'}})).status,401);
  assert.equal((await fetch(s.url+'/api/v2/product/update_item',{method:'POST'})).status,404);
 }finally{await s.fechar();}
});
