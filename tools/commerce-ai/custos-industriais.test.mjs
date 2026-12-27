import test from 'node:test';
import assert from 'node:assert/strict';
import {formarCustoIndustrial,diagnosticarIndustrial} from './custos-industriais.mjs';
import {calcularRentabilidade} from './rentabilidade.mjs';
import {consultar} from './leitura.mjs';
import {iniciarServidor} from './servidor-memoria.mjs';
const agora=Date.parse('2026-12-26T12:00:00Z'),em=new Date(agora).toISOString(),dia='2026-12-26';
const meta={validado:true,versao:'v1',fonte:'Fonte fictícia',responsavel:'Revisor fictício',validoDe:dia,validoAte:dia,validadoEm:em};
const compra=(id,unidade='un',quantidadeLiquida='10',custoLiquidoTotalCent=10000,empresaId='A',metodo='aquisicao')=>({...meta,empresaId,produtoId:id,sku:id,unidade,ativo:true,metodo,amostraCompleta:true,metodoAmostra:'media_ponderada_recebimentos_revisados',lotes:[{...meta,empresaId,produtoId:id,unidade,documentoLinhaId:empresaId+'-'+id,conciliado:true,custoLiquidoValidado:true,dataRecebimento:dia,custoLiquidoTotalCent,quantidadeLiquida,tipo:metodo==='transferencia'?'transferencia_documentada':'compra_documentada',origemEmpresaId:metodo==='transferencia'?'A':null}]});
const edge=(id,produtoId,extra={})=>({...meta,id,produtoId,funcao:'material',quantidade:'1',unidadeConsumo:'un',unidadeDestino:'un',fatorConversao:'1',perdaBps:0,baseQuantidade:'liquida_sem_perda',evidenciaConversao:'Unidade revisada',opcional:false,incluir:true,...extra});
const op=(extra={})=>({...meta,id:'op',empresaId:'A',categoria:'maoObraVariavel',modo:'por_hora',tarifaCent:6000,minutosPorUnidade:'15',variavel:true,...extra});
const fab=(id,componentes,operacoes=[op()])=>({...meta,empresaId:'A',produtoId:id,sku:id,unidade:'un',ativo:true,metodo:'fabricacao',estruturaCompleta:true,operacoesCompletas:true,evidenciaOperacoes:'Tempo e custo revisados',componentes,operacoes,semOperacoesJustificado:true});
const tubo=compra('T','m','10',10000),caixa=compra('C','un','10',5000),sub=fab('S',[edge('a','T',{quantidade:'900',unidadeConsumo:'mm',unidadeDestino:'m',fatorConversao:'0.001',perdaBps:1000})]),raiz=fab('R',[edge('b','S',{funcao:'submontagem'}),edge('c','C',{funcao:'embalagem'})],[op({id:'pintura',categoria:'terceiros',modo:'por_unidade',tarifaCent:300})]);
const rodar=(nos,extra={})=>formarCustoIndustrial({empresaId:'A',produtoId:'R',nos,agora,...extra});
test('estrutura multinível, mm/m, perdas de rendimento, trabalho, terceiros e embalagem sem dupla contagem',()=>{
 const r=rodar([tubo,caixa,sub,raiz]);assert.ok(r.ok);assert.equal(r.totalCent,3300);
 assert.deepEqual(Object.fromEntries(Object.entries(r.candidato.itens).map(([k,v])=>[k,v.cent])),{materialOuAquisicao:900,maoObraVariavel:1500,terceiros:300,perdas:100,embalagem:500,outros:0});
 assert.equal(r.candidato.validado,false);assert.equal(r.executavel,false);assert.equal(r.rastros.length,4);
});
test('média de recebimentos ponderada pela quantidade, não por média simples',()=>{
 const n=compra('R','un','2',2000);n.lotes.push({...n.lotes[0],documentoLinhaId:'outro',quantidadeLiquida:'8',custoLiquidoTotalCent:16000});
 assert.equal(rodar([n]).totalCent,1800);
});
test('transferência tem custo documentado exclusivo no destinatário; compra de outro CNPJ não é substituto',()=>{
 const b=compra('R','un','2',9000,'B','transferencia');assert.equal(rodar([b],{empresaId:'B'}).totalCent,4500);assert.equal(rodar([b]).ok,false);
 assert.equal(rodar([tubo,sub,raiz,{...caixa,empresaId:'B'}]).ok,false);
 assert.equal(rodar([{...b,componentes:[]}],{empresaId:'B'}).ok,false);
});
test('bloqueia ciclos, duplicação do nó, unidade incoerente, perda desconhecida e opcionais sem decisão',()=>{
 for(const rs of [{...raiz,componentes:[edge('loop','R',{funcao:'submontagem'})]},{...raiz,componentes:[edge('c','C',{fatorConversao:'2'})]},{...raiz,componentes:[edge('c','C',{perdaBps:null})]},{...raiz,componentes:[edge('c','C',{opcional:true,incluir:null})]}])assert.equal(rodar([tubo,caixa,sub,rs]).ok,false);
 assert.equal(rodar([tubo,caixa,sub,raiz,raiz]).ok,false);
});
test('opcional explicitamente excluído não entra, operação incompleta e fonte vencida bloqueiam',()=>{
 const r={...raiz,componentes:[...raiz.componentes,edge('opcional','DESCONHECIDO',{opcional:true,incluir:false})]};
 assert.equal(rodar([tubo,caixa,sub,r]).totalCent,3300);
 assert.equal(rodar([tubo,caixa,sub,{...raiz,operacoesCompletas:false}]).ok,false);
 assert.equal(rodar([tubo,caixa,sub,{...raiz,validoAte:'2026-12-25'}]).ok,false);
});
test('lote duplicado, não conciliado ou custo líquido não aprovado bloqueia',()=>{
 const n=compra('R');
 for(const lotes of [[...n.lotes,n.lotes[0]],[{...n.lotes[0],conciliado:false}],[{...n.lotes[0],custoLiquidoValidado:false}],[{...n.lotes[0],empresaId:'B'}]])assert.equal(rodar([{...n,lotes}]).ok,false);
});
test('candidato não pode liberar preço no núcleo anterior',()=>{
 const r=rodar([tubo,caixa,sub,raiz]);assert.ok(r.ok);
 const p=calcularRentabilidade({identidade:{empresaId:'A',produtoId:'R',sku:'R',canalId:'ML-A',anuncioId:'X',variacaoId:''},custo:r.candidato,perfil:null,precoCent:80000,agora});assert.equal(p.ok,false);
});
test('diagnóstico real distingue dupla evidência, conflito CNPJ e ausência; nenhum aprovado',()=>{
 const data={raiz:1,empresas:[10,20],produtos:[{id:1,codigo:'R',unidade:'un'},{id:2,codigo:'C',unidade:'un'}],estrutura:[{produto_id:1,componente_id:2,ativo:true}],movimentos:[{id:1,produto_id:2,tipo:'entrada_compra',data:em,quantidade:5,custo_unitario:20,unidade:'un',pedido_compra_id:10,nfe_entrada_id:12},{id:2,produto_id:2,tipo:'entrada_compra',data:em,quantidade:5,custo_unitario:20,unidade:'un',pedido_compra_id:20,nfe_entrada_id:12}],notas:[{id:12,empresa_id:10,pedido_compra_id:10}],pedidos:[{id:10,empresa_id:10},{id:20,empresa_id:20}],completo:true,fonteMovimentos:'lida'};
 const r=diagnosticarIndustrial(data);assert.equal(r.empresas[0].folhasComCandidato,1);assert.equal(r.empresas[1].folhasComCandidato,0);assert.equal(r.movimentosIdentidadeIndefinida,1);assert.ok(r.empresas.every(e=>e.custosAprovados===0));assert.equal(diagnosticarIndustrial({...data,completo:false}).empresas[0].folhasComCandidato,0);
});
test('consulta industrial opt-in e GET, raiz vinculada, sem dados pessoais ou documentos integrais',async()=>{
 const token='e30.'+Buffer.from(JSON.stringify({role:'authenticated',iss:'https://qijeqdfhwwruhoruvvgb.supabase.co/auth/v1',exp:agora/1000+600})).toString('base64url')+'.fake';const chamadas=[];
 const fetchFn=async(url,opts)=>{const u=new URL(url),t=u.pathname.split('/').at(-1);chamadas.push(t);assert.equal(opts.method,'GET');let rows=[];
 if(t==='canais_venda')rows=[{id:1,plataforma:'mercado_livre',empresa_id:10}];
 if(t==='anuncios')rows=[{id:1,canal_id:1,anuncio_id:'X',produto_id:7,sku:'R'}];
 if(t==='produtos')rows=u.searchParams.get('id')==='in.(7,8)'?[{id:7,codigo:'R',unidade:'un'},{id:8,codigo:'C',unidade:'un'}]:[{id:7,codigo:'R',situacao:'ativo'}];
 if(t==='produto_estrutura'&&u.searchParams.get('produto_id')==='in.(7)')rows=[{id:1,produto_id:7,componente_id:8,ativo:true}];
 if(t==='estoque_movimentos')rows=[{id:2,produto_id:8,tipo:'entrada_compra',data:em,quantidade:1,custo_unitario:10,unidade:'un',nfe_entrada_id:5,pedido_compra_id:6}];
 if(t==='nfe_entrada'){assert.equal(u.searchParams.get('empresa_id'),'in.(10)');assert.ok(!u.searchParams.get('select').includes('xml'));rows=[{id:5,empresa_id:10,pedido_compra_id:6}];}
 if(t==='pedidos_compra'){assert.equal(u.searchParams.get('empresa_id'),'in.(10)');rows=[{id:6,empresa_id:10}];}
 return {ok:true,json:async()=>rows};};
 const args={token,chavePublica:'sb_publishable_teste',agora,fetchFn};const a=await consultar(args);assert.equal(a.industrial,null);assert.ok(!chamadas.includes('produto_estrutura'));
 const b=await consultar({...args,produtoIndustrial:'7'});assert.ok(b.industrial.completo);assert.equal(b.industrial.produtos.length,2);assert.equal(diagnosticarIndustrial(b.industrial).empresas[0].folhasComCandidato,1);
 const c=await consultar({...args,produtoIndustrial:'999'});assert.equal(c.industrial.completo,false);
});
test('servidor serve o laboratório industrial sem alterar endpoints de produção',async()=>{const s=await iniciarServidor({porta:0,caminho:':memory:'});try{for(const f of ['custos-industriais-demo.html','custos-industriais-demo.mjs','custos-industriais.mjs'])assert.equal((await fetch(s.url+f)).status,200);}finally{await s.fechar();}});
