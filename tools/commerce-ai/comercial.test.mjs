import test from 'node:test';
import assert from 'node:assert/strict';
import {analisarComercial,semanasComerciais} from './comercial.mjs';
import {consultar} from './leitura.mjs';
import {iniciarServidor} from './servidor-memoria.mjs';
import {registrarEvento} from './operacao.mjs';
const agora=Date.parse('2026-12-26T12:00:00Z'),em=new Date(agora).toISOString(),semanas=semanasComerciais(agora);
const item=(canal='1',anuncio='X',extra={})=>({canal,conta:'Conta '+canal,empresaId:canal,plataforma:'mercado_livre',anuncio,variacao:'',sku:'SKU-'+anuncio,situacao:'ativo',situacaoEm:em,pendencias:[],...extra});
const hist=(canal='1',anuncio='X',antes=[250,12,20,1500],depois=[250,4,20,1500])=>semanas.map((semana,i)=>{const [visitas,vendas_qtd,ads_custo,ads_receita]=i<4?antes:depois;return {canal_id:canal,item_id:anuncio,semana,situacao:'active',visitas,vendas_qtd,vendas_valor:vendas_qtd*500,ads_custo,ads_receita,atualizado_em:em};});
const rodar=(linhas,linhasHistorico,extra={})=>analisarComercial({leitura:{linhas},linhasHistorico,fontesHistorico:{1:{situacao:'lida'},2:{situacao:'lida'}},eventos:[],calendariosValidados:['1','2'],agora,...extra});
test('janelas de 4+4 semanas fechadas, sem semana corrente',()=>{assert.equal(semanas.length,8);assert.equal(semanas[0],'2026-10-26');assert.equal(semanas.at(-1),'2026-12-14');const r=rodar([item()],hist());assert.equal(r.janelas.atual.ate,'2026-12-20');});
test('queda de taxa e cenário contrafactual descritivo; não presume preço ou receita',()=>{const c=rodar([item()],hist()).contas[0],s=c.frentes.conversao.prioridades[0];assert.equal(s.codigo,'conversao');assert.equal(s.evidencia.unidadesCenario,32);assert.equal(s.executavel,false);assert.equal(s.acao,'investigar');assert.ok(s.bloqueios[0].includes('Custos'));});
test('queda de tráfego separada de taxa e demanda crescente',()=>{
 const r=rodar([item('1','A'),item('1','B')],[...hist('1','A',[500,20,10,1000],[300,12,10,1000]),...hist('1','B',[200,10,3,600],[210,15,3,800])]).contas[0];
 assert.deepEqual(r.frentes.crescimento.prioridades.map(x=>x.codigo),['trafego','demanda']);
});
test('ADS alto, sem atribuição e eficiente são distintos; sem sugestão de verba, margem ou economia',()=>{
 const r=rodar([item('1','A'),item('1','B'),item('1','C')],[...hist('1','A',[200,8,35,500],[200,8,60,500]),...hist('1','B',[200,8,20,400],[200,8,40,0]),...hist('1','C',[200,8,20,900],[200,9,20,1000])]).contas[0];
 assert.deepEqual(r.frentes.ads.prioridades.map(x=>x.codigo),['ads_acos','ads_sem_receita','ads_eficiente']);
 assert.equal(r.frentes.ads.prioridades[0].evidencia.excessoReferencia,190);assert.ok(r.frentes.ads.prioridades.every(x=>x.acao==='investigar'&&!x.executavel));
});
test('não soma variações nem mistura CNPJs, mesmo item ID',()=>{
 const a=item('1','X',{variacao:'V1'}),b=item('1','X',{variacao:'V2',sku:'V2'}),c=item('2','X');
 const r=rodar([a,b,c],[...hist(),...hist('2','X',[200,8,35,500],[200,8,60,500])]);
 assert.equal(r.contas[0].anuncios,1);assert.equal(r.contas[0].frentes.conversao.total,1);assert.equal(r.contas[1].frentes.ads.total,1);
});
test('semana ausente, duplicada, negativa, parcial, pausada e fonte truncada bloqueiam',()=>{
 const h=hist();for(const hs of [h.slice(1),[...h,h[0]],[{...h[0],visitas:-1},...h.slice(1)],[{...h[0],atualizado_em:'2026-10-27T12:00:00Z'},...h.slice(1)],[{...h[0],situacao:'paused'},...h.slice(1)]])assert.equal(rodar([item()],hs).contas[0].bloqueados,1);
 assert.equal(rodar([item()],h,{fontesHistorico:{1:{situacao:'incompleta'}}}).contas[0].bloqueados,1);
 assert.equal(rodar([item('1','X',{pendencias:['sem produto vinculado']})],h).contas[0].bloqueados,1);
});
test('calendário desconhecido torna sinal provisório; férias bloqueiam SKU/conta relevante',()=>{
 const h=hist(),x=item();assert.equal(rodar([x],h,{eventos:null,calendariosValidados:[]}).contas[0].provisorios,1);
 const e=registrarEvento({tipo:'ferias',escopo:'sku',referencia:x.sku,inicio:'2026-12-05',motivo:'Férias em homologação',agora}).evento;
 assert.equal(rodar([x],h,{eventos:[e]}).contas[0].bloqueados,1);
 const outro={...e,escopo:'canal',referencia:'2'};assert.equal(rodar([x],h,{eventos:[outro]}).contas[0].analisados,1);
});
test('Shopee: ADS exclusivamente conta, nunca atribui a item ou usa contador visitas',()=>{
 const x=item('3','Y',{plataforma:'shopee'}),dias=Array.from({length:56},(_,i)=>new Date(Date.parse(semanas[0]+'T12:00:00Z')+i*86400000).toISOString().slice(0,10));
 const linhasShopeeAds=dias.map((dia,i)=>({canal_id:3,dia,gasto:i<28?3:5,vendas:100,atualizado_em:em}));
 const extra={linhasShopeeAds,fontesShopeeAds:{3:{situacao:'lida'}},eventos:null,calendariosValidados:[]};
 let c=rodar([x],[],extra).contas[0];assert.equal(c.adsConta.escopo,'conta');assert.equal(c.adsConta.atual.gasto,140);assert.equal(c.adsConta.situacao,'provisorio_calendario_nao_validado');assert.equal(c.frentes.conversao.total,0);
 c=rodar([x],[],{...extra,linhasShopeeAds:linhasShopeeAds.slice(1)}).contas[0];assert.equal(c.adsConta.situacao,'bloqueado');
});
test('consulta histórica opt-in, exclusivamente GET, conta e períodos explícitos',async()=>{
 const token='e30.'+Buffer.from(JSON.stringify({role:'authenticated',iss:'https://qijeqdfhwwruhoruvvgb.supabase.co/auth/v1',exp:agora/1000+600})).toString('base64url')+'.fake';
 const chamadas=[],fetchFn=async(url,opts)=>{const u=new URL(url),t=u.pathname.split('/').at(-1);chamadas.push(u);assert.equal(opts.method,'GET');assert.equal(opts.redirect,'error');let rows=[];
 if(t==='canais_venda')rows=[{id:1,plataforma:'mercado_livre'},{id:3,plataforma:'shopee'}];
 if(t==='ml_anuncio_semana'&&u.searchParams.get('semana')?.startsWith('in.')){let s=u.searchParams.get('semana').slice(4,-1).split(',');rows=hist().filter(x=>s.includes(x.semana));assert.equal(u.searchParams.get('canal_id'),'eq.1');}
 if(t==='shopee_ads_dia'){assert.equal(u.searchParams.get('canal_id'),'eq.3');assert.ok(u.searchParams.get('dia').startsWith('in.'));rows=[{canal_id:3,dia:semanas[0]}];}
 return {ok:true,json:async()=>rows};};
 const args={token,chavePublica:'sb_publishable_teste',agora,fetchFn};const basico=await consultar(args);assert.equal(basico.comercial,null);assert.ok(!chamadas.some(x=>x.pathname.endsWith('/shopee_ads_dia')));
 const r=await consultar({...args,historicoComercial:true});assert.equal(r.comercial.linhasHistorico.length,8);assert.equal(r.comercial.fontesHistorico['1'].situacao,'lida');assert.equal(r.comercial.linhasShopeeAds.length,1);
});
test('laboratório serve demonstração e módulos sem escrita externa',async()=>{const s=await iniciarServidor({porta:0,caminho:':memory:'});try{for(const f of ['comercial-demo.html','comercial.mjs','comercial-interface.mjs','comercial-demo.mjs'])assert.equal((await fetch(s.url+f)).status,200);}finally{await s.fechar();}});
