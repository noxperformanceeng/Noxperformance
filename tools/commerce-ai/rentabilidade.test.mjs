import test from 'node:test';
import assert from 'node:assert/strict';
import {calcularRentabilidade,avaliarReajuste,calcularRealizado,consolidarRealizado,diagnosticarCustos,COMPONENTES_CUSTO,COMPONENTES_DESPESA} from './rentabilidade.mjs';
import {registrarEvento} from './operacao.mjs';
import {consultar,consolidar} from './leitura.mjs';
import {iniciarServidor} from './servidor-memoria.mjs';
const agora=Date.parse('2026-12-26T12:00:00Z'),em=new Date(agora).toISOString(),dia='2026-12-26';
const identidade={empresaId:'DEMO-A',canalId:'ML-DEMO-A',anuncioId:'X',variacaoId:'V',produtoId:'P',sku:'SKU-X'};
const meta={validado:true,validadoEm:em,versao:'demo',responsavel:'Revisor fictício',fonte:'Fonte fictícia',validoDe:dia,validoAte:dia};
const c=cent=>({cent,evidencia:'Hipótese explícita'}),d=(fixoCent,bps)=>({fixoCent,bps,base:'receitaProduto',evidencia:'Hipótese explícita'});
const custo={...meta,...identidade,origemCusto:'fabricacao',itens:Object.fromEntries(COMPONENTES_CUSTO.map((k,i)=>[k,c([30000,5000,2000,1000,1000,1000][i])]))};
const despesas=Object.fromEntries(COMPONENTES_DESPESA.map((k,i)=>[k,d(...[[0,1000],[500,0],[1500,0],[0,500],[0,200],[0,100],[0,100],[100,0]][i])]));
const perfil={...meta,...identidade,cenario:'normal',regimeDeclarado:'Fictício',contextoFiscal:'Base fictícia',unidadeCenario:'pedido_unitario',baseReceita:'receita_produto_apos_desconto_vendedor',faixas:[{minCent:1,maxCent:200000,despesas}]};
const base={identidade,custo,perfil,precoCent:80000,margemBps:1500,agora};
test('calcula centavos, componentes, contribuição e limite ADS sem confundir com lucro',()=>{
 const r=calcularRentabilidade(base);assert.ok(r.ok);const a=r.atual;assert.equal(a.custoCent,40000);assert.equal(a.despesasCent,17300);assert.equal(a.contribuicaoCent,22700);assert.equal(a.metaCent,12000);assert.equal(a.limiteAdsCent,12300);assert.equal(a.atingeMeta,true);assert.equal(r.executavel,false);
});
test('piso de equilíbrio e piso meta são verificados, incluindo arredondamento',()=>{
 const r=calcularRentabilidade(base);const f=r.faixas[0];for(const [p,m] of [[f.pisoEquilibrio,0],[f.pisoMeta,1500]]){
 assert.ok(p.exato);assert.ok(calcularRentabilidade({...base,precoCent:p.precoCent,margemBps:m}).atual.atingeMeta);assert.equal(calcularRentabilidade({...base,precoCent:p.precoCent-1,margemBps:m}).atual.atingeMeta,false);}
 const pequeno=calcularRentabilidade({...base,precoCent:1});assert.equal(pequeno.atual.despesa.comissao,1);assert.equal(pequeno.atual.despesa.tributos,1);
});
test('faixas descontínuas exigem recálculo e não extrapolam',()=>{
 const p={...perfil,faixas:[{minCent:1,maxCent:69999,despesas},{minCent:71000,maxCent:200000,despesas:{...despesas,tarifaFixa:d(0,0)}}]};
 assert.equal(calcularRentabilidade({...base,perfil:p,precoCent:70000}).ok,false);
 assert.equal(calcularRentabilidade({...base,perfil:p,precoCent:71000}).atual.despesa.tarifaFixa,0);
 assert.equal(calcularRentabilidade({...base,perfil:{...p,faixas:[...p.faixas,{minCent:100000,maxCent:200000,despesas}]}}).ok,false);
});
test('mesmo SKU em outro CNPJ não reaproveita custo ou tributos, nem variação',()=>{
 const i={...identidade,empresaId:'DEMO-B',canalId:'ML-DEMO-B'};
 assert.equal(calcularRentabilidade({...base,identidade:i}).ok,false);
 assert.equal(calcularRentabilidade({...base,identidade:{...identidade,variacaoId:'V2'}}).ok,false);
 const r=calcularRentabilidade({...base,identidade:i,custo:{...custo,empresaId:i.empresaId,itens:{...custo.itens,materialOuAquisicao:c(35000)}},perfil:{...perfil,...i}});assert.ok(r.ok);assert.equal(r.atual.custoCent,45000);
});
test('bloqueia custo, despesa ou taxa faltante/negativa, data inválida, vencimento e falso perfil de promoção',()=>{
 const op=[{custo:null},{perfil:null},{custo:{...custo,validado:false}},{custo:{...custo,validoAte:'2026-12-25'}},{custo:{...custo,validadoEm:'2026-12-27T00:00:00Z'}},{custo:{...custo,itens:{...custo.itens,perdas:c(-1)}}},{custo:{...custo,itens:{...custo.itens,perdas:{cent:0}}}},{perfil:{...perfil,faixas:[{...perfil.faixas[0],despesas:{...despesas,tributos:d(0,-1)}}]}},{cenario:'promocao'}];
 for(const o of op)assert.equal(calcularRentabilidade({...base,...o}).ok,false);
});
test('ausência de faixa viável e contribuição negativa não inventam piso',()=>{
 const r=calcularRentabilidade({...base,precoCent:10000,perfil:{...perfil,faixas:[{...perfil.faixas[0],despesas:{...despesas,tributos:d(0,9000)}}]}});assert.ok(r.ok);assert.equal(r.atual.situacao,'contribuicao_negativa');assert.equal(r.faixas[0].pisoMeta,null);assert.equal(r.atual.limiteAdsCent,null);
});
test('cooldown, limite de preço, férias, margem e aprovação são bloqueios independentes',()=>{
 const args={...base,precoAtualCent:80000,precoPropostoCent:81000,precoAtualizadoEm:em,ultimoReajusteEm:'2026-12-15T12:00:00Z',calendarioValidado:true,eventos:[],capacidadeValidada:true};
 assert.equal(avaliarReajuste(args).situacao,'avaliar_com_diretor');assert.equal(avaliarReajuste(args).executavel,false);
 for(const o of [{ultimoReajusteEm:em},{precoPropostoCent:85000},{calendarioValidado:false},{precoAtualizadoEm:'2020-01-01'},{capacidadeValidada:false},{margemBps:9000}])assert.equal(avaliarReajuste({...args,...o}).situacao,'bloqueado');
 const evento=registrarEvento({tipo:'ferias',escopo:'canal',referencia:identidade.canalId,inicio:dia,motivo:'Férias demonstrativas',agora}).evento;
 assert.equal(avaliarReajuste({...args,eventos:[evento]}).situacao,'bloqueado');
});
test('promoção exige perfil próprio e preço inferior',()=>{
 const args={...base,perfil:{...perfil,cenario:'promocao'},cenario:'promocao',precoAtualCent:80000,precoPropostoCent:81000,precoAtualizadoEm:em,ultimoReajusteEm:'2026-12-15T12:00:00Z',calendarioValidado:true,eventos:[],capacidadeValidada:true};
 assert.equal(avaliarReajuste(args).situacao,'bloqueado');
});
const linha={identidade,pedidoId:'PED-1',linhaId:'1',dataVenda:dia,moeda:'BRL',estado:'liquidado_conciliado',rateioValidado:true,metodoRateio:'Método fictício documentado',versaoCusto:'DEMO',custoLiquido:{...c(40000),...identidade},receitas:{produtoAposDesconto:c(80000),freteRecebido:c(0),creditosConfirmados:c(1000)},despesas:{comissao:c(8000),tarifaFixa:c(500),freteVendedor:c(1500),tributos:c(4000),adsRateado:c(1600),reembolso:c(0),financeiros:c(800),outros:c(900)}};
test('realizado exige conciliação, custo histórico por empresa, reembolso e rateio',()=>{
 const r=calcularRealizado(linha);assert.ok(r.ok);assert.equal(r.contribuicaoCent,23700);
 assert.equal(calcularRealizado({...linha,rateioValidado:false}).ok,false);
 assert.equal(calcularRealizado({...linha,custoLiquido:{...linha.custoLiquido,empresaId:'OUTRO'}}).ok,false);
 assert.equal(calcularRealizado({...linha,despesas:{...linha.despesas,reembolso:null}}).ok,false);
});
test('realizado não soma duplicadas nem mistura empresas; cobertura parcial explícita',()=>{
 const i={...identidade,empresaId:'DEMO-B',canalId:'ML-DEMO-B'},b={...linha,identidade:i,custoLiquido:{...linha.custoLiquido,...i}};
 const r=consolidarRealizado([linha,linha,b,{}]);assert.equal(r.semIdentidade,1);assert.equal(r.grupos[0].validas,0);assert.equal(r.grupos[0].bloqueadas,2);assert.ok(r.grupos[0].parcial);assert.equal(r.grupos[1].validas,1);
});
test('custo de referência nunca libera preço, mesmo com empresa e regime encontrados',()=>{
 const linhas=[{canal:'1',conta:'A',empresaId:1,produtoId:'7',sku:'X'},{canal:'2',conta:'B',empresaId:2,produtoId:'7',sku:'X'}];
 const r=diagnosticarCustos({leitura:{linhas},empresas:[{id:1,ativa:true,regime:'A'},{id:2,ativa:true,regime:'B'}],referencias:[{id:7,custo_referencia:123,custo_referencia_em:dia}],fontes:{referencias:{situacao:'lida'}}});
 assert.equal(r.length,2);assert.ok(r.every(x=>x.comReferencia===1&&x.precosLiberados===0&&!x.contabilidadeValidada));
});
test('consulta adicional é opt-in, GET e escopo por empresas/produtos; não usa campos de custo na consulta básica',async()=>{
 const token='e30.'+Buffer.from(JSON.stringify({role:'authenticated',iss:'https://qijeqdfhwwruhoruvvgb.supabase.co/auth/v1',exp:agora/1000+600})).toString('base64url')+'.fake';
 const chamadas=[];const fetchFn=async(url,opts)=>{const u=new URL(url),t=u.pathname.split('/').at(-1);chamadas.push(u);assert.equal(opts.method,'GET');let rows=[];
 if(t==='canais_venda')rows=[{id:1,plataforma:'mercado_livre',empresa_id:10}];
 if(t==='anuncios')rows=[{id:1,canal_id:1,anuncio_id:'X',produto_id:7,sku:'X'}];
 if(t==='produtos'){assert.equal(u.searchParams.get('id'),'in.(7)');rows=u.searchParams.get('select').includes('custo_referencia')?[{id:7,custo_referencia:200,custo_referencia_em:dia}]:[{id:7,codigo:'X',situacao:'ativo'}];}
 if(t==='empresas'){assert.equal(u.searchParams.get('id'),'in.(10)');rows=[{id:10,regime:'Fictício',ativa:true}];}
 return {ok:true,json:async()=>rows};};
 const args={token,chavePublica:'sb_publishable_teste',agora,fetchFn};const a=await consultar(args);assert.equal(a.custos,null);assert.ok(!chamadas.some(u=>u.searchParams.get('select').includes('custo_referencia')));
 const r=await consultar({...args,diagnosticoCustos:true});assert.equal(r.custos.referencias.length,1);assert.equal(r.custos.empresas[0].id,10);assert.equal(consolidar(r).linhas[0].produtoId,'7');
});
test('servidor disponibiliza demonstração de rentabilidade isolada',async()=>{const s=await iniciarServidor({porta:0,caminho:':memory:'});try{for(const f of ['rentabilidade-demo.html','rentabilidade-demo.mjs','rentabilidade.mjs'])assert.equal((await fetch(s.url+f)).status,200);}finally{await s.fechar();}});
