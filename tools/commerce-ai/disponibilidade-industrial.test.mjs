import {test} from 'node:test';
import assert from 'node:assert/strict';
import {avaliarDisponibilidade,agruparPendencias,somarUteis} from './disponibilidade-industrial.mjs';
import {fixtureDisponibilidade,simularDisponibilidade} from './disponibilidade-demo.mjs';
import {consultarDisponibilidadeERP} from './disponibilidade-erp.mjs';
import {iniciarHomologacao} from './servidor-homologacao.mjs';
const agora=Date.parse('2026-12-28T13:00:00Z'),em=new Date(agora).toISOString();
const f=x=>fixtureDisponibilidade({agora,...x});
test('defletor zero: componente limitante, aviso PCP e nenhuma promessa',()=>{
 const r=simularDisponibilidade({agora});assert.ok(r.ok,JSON.stringify(r));assert.equal(r.prontos,0);assert.equal(r.limiteMontagem,0);assert.equal(r.faltas[0].produto,'DEFLETOR-DEMO');assert.equal(r.pendencias[0].area,'PCP');assert.equal(r.prazoDias,null);assert.equal(r.recomendacoes[0].acao,'avaliar_pausa_preventiva');assert.equal(r.executavel,false);
});
test('reposição confirmada, quantidade suficiente e dias úteis: prefere aumento de prazo',()=>{
 const x=f({previsao:'2026-12-31',quantidadeReposicao:1});x.calendario.fechados=['2027-01-01'];const r=avaliarDisponibilidade(x);
 assert.equal(r.dataPronta,'2027-01-05');assert.equal(r.prazoDias,8);assert.equal(r.recomendacoes[0].acao,'aumentar_prazo');assert.equal(r.recomendacoes[0].dias,8);
});
test('sem prazo confirmado, vencido, quantidade insuficiente ou dupla previsão não autoriza promessa',()=>{
 for(const x of [f({previsao:'2026-12-27'}),f({previsao:'2026-12-31',quantidadeReposicao:0})])assert.equal(avaliarDisponibilidade(x).prazoDias,null);
 const x=f({previsao:'2026-12-31'});x.previsoes.push({...x.previsoes[0],referencia:'Outra previsão'});assert.equal(avaliarDisponibilidade(x).prazoDias,null);
});
test('saldo de kit pronto restabelece prazo normal só com validação',()=>{
 const x=f({defletores:10,prontos:1}),r=avaliarDisponibilidade(x);assert.equal(r.prontos,1);assert.equal(r.limiteMontagem,11);assert.equal(r.recomendacoes[0].acao,'reduzir_prazo');assert.equal(r.recomendacoes[0].dias,2);
 x.anuncios[0].restauracaoValidada=false;assert.equal(avaliarDisponibilidade(x).recomendacoes[0].acao,'manter');
});
test('saldo líquido desconta reservas, material fora, compromissos e segurança; capacidade não é presumida',()=>{
 const x=f({defletores:8});Object.assign(x.saldos.find(s=>s.produto==='DEFLETOR-DEMO'),{reservado:2,fora:1,comprometido:1,seguranca:1});x.capacidade.confirmada=false;
 const r=avaliarDisponibilidade(x);assert.equal(r.limiteMontagem,3);assert.equal(r.prazoDias,null);
});
test('kit com submontagem pronta e componente compartilhado: evita dupla contagem',()=>{
 const x=f({defletores:3});const root=x.nos[0];
 const sub={...root,id:'SUB-DEMO',componentes:[{id:'sub-def',produto:'DEFLETOR-DEMO',quantidade:1,unidade:'UN',opcional:false,incluir:true,conversaoValidada:true}]};
 x.nos.push(sub);x.saldos.push({...x.saldos[0],produto:'SUB-DEMO',fisico:1});
 root.componentes.push({id:'rel-sub',produto:'SUB-DEMO',quantidade:1,unidade:'UN',opcional:false,incluir:true,conversaoValidada:true});
 const r=avaliarDisponibilidade(x);assert.ok(r.ok,JSON.stringify(r));assert.equal(r.limiteMontagem,2); // 1 subassembly ready + 3 deflectors, 2 kits
});
test('estrutura com ciclo, falta de saldo, CNPJ trocado e opcional indefinido falha fechado',()=>{
 for(const mutate of [x=>x.saldos.pop(),x=>x.saldos[1].empresa='OUTRA',x=>x.saldos[1].em='2026-12-20T00:00:00Z',x=>{x.nos[0].componentes[0].produto=x.raiz;},x=>{x.nos[0].componentes[0].opcional=true;delete x.nos[0].componentes[0].incluir;},x=>x.nos[0].estruturaCompleta=false,x=>x.nos[0].componentes[0].conversaoValidada=false]){
  const x=f({defletores:5});mutate(x);const r=avaliarDisponibilidade(x);assert.equal(r.ok,false);assert.equal(r.prontos,null);assert.equal(r.executavel,false);
 }
});
test('Full, férias e limite de prazo não geram alteração; agrupamento não soma propostas compartilhadas',()=>{
 const x=f({previsao:'2026-12-31'});x.anuncios.push({...x.anuncios[0],canal:'ML-DEMO-C',anuncio:'DEMO-OTHER',logistica:'full'});
 x.anuncios[0].maxPrazo=2;let r=avaliarDisponibilidade(x);
 assert.equal(r.recomendacoes[0].acao,'avaliar_pausa_preventiva');assert.equal(r.recomendacoes[1].acao,'revisar');
 const a=agruparPendencias([r,r]);assert.equal(a.length,1);assert.equal(a[0].quantidadeMaxIsolada,1);assert.equal(a[0].impactos.length,2);
 x.anuncios[0].ferias=true;r=avaliarDisponibilidade(x);assert.equal(r.recomendacoes[0].acao,'revisar');
});
test('calendário respeita feriados e não presume calendário inválido',()=>{
 assert.equal(somarUteis('2026-12-31',1,{validado:true,fechados:['2027-01-01']}),'2027-01-04');
 assert.throws(()=>somarUteis('2026-12-31',1,{validado:false,fechados:[]}));
});
const token='a.'+Buffer.from(JSON.stringify({role:'authenticated',iss:'https://qijeqdfhwwruhoruvvgb.supabase.co/auth/v1',exp:agora/1000+3600})).toString('base64url')+'.b';
const dados={
 canais_venda:[{id:1,empresa_id:1,plataforma:'mercado_livre',situacao:'ativo'},{id:2,empresa_id:2,plataforma:'mercado_livre',situacao:'ativo'},{id:3,empresa_id:2,plataforma:'shopee',situacao:'ativo'}],
 anuncios:[{id:1,canal_id:1,produto_id:10,anuncio_id:'MLB123',situacao:'ativo',quantidade:1},{id:2,canal_id:3,produto_id:20,anuncio_id:'1234',situacao:'ativo',quantidade:1}],
 produto_estrutura:[{id:1,produto_id:10,componente_id:11,quantidade:1,ativo:true,opcional:false}],
 produtos:[{id:10,codigo:'KIT',tipo:'kit',unidade:'UN'},{id:11,codigo:'DEF',tipo:'componente',unidade:'UN'},{id:20,codigo:'SEM',tipo:'acabado',unidade:'UN'}],
 estoque_disponivel:[{produto_id:10,fisico:0,reservado:0,disponivel:0,pedidos:0},{produto_id:11,fisico:3,reservado:3,disponivel:0,pedidos:2}],
 almox_sem_estoque:[{id:1,produto_id:11,liberado_em:null}],
 producao_ordens:[{id:1,produto_id:11,situacao:'aberto',prazo:'2026-12-31'}],
 pedidos_compra:[{id:1,empresa_id:1,situacao:'enviado',data_entrega_prevista:'2027-01-02'}],
 pedidos_compra_itens:[{id:1,pedido_id:1,produto_id:11,unidade:'UN',quantidade:3,quantidade_recebida:0,quantidade_cancelada:0}]
};
function mock(modify){const calls=[];return {calls,fetchFn:async(u,op)=>{const url=new URL(u),name=url.pathname.split('/').at(-1);calls.push({url,op});let rows=structuredClone(dados[name]??[]);if(modify)rows=modify(name,rows);return {ok:true,json:async()=>rows};}};}
const read=(m,produto='10')=>consultarDisponibilidadeERP({token,chavePublica:'sb_publishable_test',agora,produto,fetchFn:m.fetchFn});
test('ERP lê estrutura, RPC de saldo STABLE específico, reserva e previsões por GET; não cria prazo real',async()=>{
 const m=mock();const r=await read(m);assert.ok(r.ok,JSON.stringify(r));assert.equal(r.indicadores.comEstrutura,1);assert.equal(r.indicadores.semEstrutura,1);assert.equal(r.detalhe.componentes.find(c=>c.id==='11').saldoERP.reservado,3);assert.equal(r.detalhe.componentes.find(c=>c.id==='11').compras[0].empresa,'1');assert.equal(r.detalhe.impactos.length,1);assert.equal(r.executavel,false);
 assert.ok(m.calls.every(x=>x.op.method==='GET'&&x.op.body===undefined&&x.op.credentials==='omit'&&x.op.redirect==='error'&&x.url.hostname==='qijeqdfhwwruhoruvvgb.supabase.co'));
 const rpc=m.calls.find(x=>x.url.pathname.includes('/rpc/'));assert.equal(rpc.url.pathname,'/rest/v1/rpc/estoque_disponivel');assert.equal(rpc.url.searchParams.get('p_produtos'),'{10,11}');
});
test('ERP nunca interpreta dados fora do escopo e saldo ausente como zero',async()=>{
 let m=mock((name,rows)=>name==='canais_venda'?rows.map(x=>({...x,empresa_id:9})):rows);assert.equal((await read(m)).ok,false);
 m=mock((name,rows)=>name==='estoque_disponivel'?[...rows,{produto_id:999,fisico:1,reservado:0,disponivel:1,pedidos:0}]:rows);let r=await read(m);assert.equal(r.detalhe.componentes[0].saldoERP,null);
 m=mock((name,rows)=>name==='estoque_disponivel'?rows.filter(x=>x.produto_id!==11):rows);r=await read(m);assert.equal(r.detalhe.componentes.find(x=>x.id==='11').saldoERP,null);
 m=mock((name,rows)=>name==='produto_estrutura'?[...rows,rows[0]]:rows);assert.equal((await read(m)).ok,false);
});
test('catálogo geral não consulta saldos/RPC; detalhe sem vínculo não amplia escopo',async()=>{
 let m=mock();const r=await read(m,null);assert.ok(r.ok);assert.equal(r.detalhe,null);assert.ok(!m.calls.some(x=>x.url.pathname.includes('/rpc/')));
 m=mock();const v=await read(m,'999');assert.ok(v.detalhe.motivo);assert.ok(!m.calls.some(x=>x.url.pathname.includes('/rpc/')));
});
test('servidor de agente industrial é GET somente e sem rota de alterações',async()=>{
 const s=await iniciarHomologacao({porta:0});try{
 for(const name of ['disponibilidade.html','disponibilidade-interface.mjs','disponibilidade-industrial.mjs','disponibilidade-erp.mjs','disponibilidade-demo.mjs'])assert.equal((await fetch(s.url+name)).status,200);
 assert.equal((await fetch(s.url+'api/disponibilidade',{method:'POST'})).status,405);
 }finally{await s.fechar();}
});
