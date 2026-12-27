import test from 'node:test';
import assert from 'node:assert/strict';
import {rodarHomologacao,avaliarSnapshot,transporteObservador,avaliarCandidata,metricasValidacao,escopoConfirmado} from './homologacao.mjs';
import {iniciarHomologacao} from './servidor-homologacao.mjs';
const agora=Date.parse('2026-12-27T12:00:00Z'),em=new Date(agora).toISOString();
const canais=[{id:11,nome:'ML A',plataforma:'mercado_livre',empresa_id:101},{id:22,nome:'ML B',plataforma:'mercado_livre',empresa_id:202},{id:33,nome:'SH',plataforma:'shopee',empresa_id:202}],contas=canais.map(c=>String(c.id));
const token='x.'+Buffer.from(JSON.stringify({role:'authenticated',iss:'https://qijeqdfhwwruhoruvvgb.supabase.co/auth/v1',exp:agora/1000+600})).toString('base64url')+'.x';
const chavePublica='sb_publishable_demo';
const snapshot=()=>({consultadoEm:em,dados:{canais,anuncios:[{id:9,canal_id:11,anuncio_id:'DEMO',variacao_id:null,produto_id:null,sku:null}]},fontes:{canais:{situacao:'lida'},anuncios:{situacao:'lida'}}});
test('escopo exige 3 contas distintas, exatamente 2 ML, 1 Shopee, 2 empresas',()=>{
 assert.ok(escopoConfirmado(canais,contas));assert.ok(!escopoConfirmado(canais.slice(0,2),contas));assert.ok(!escopoConfirmado(canais,['11','22','22']));assert.ok(!escopoConfirmado(canais.map(c=>({...c,empresa_id:1})),contas));
});
test('transporte bloqueia métodos, hosts, serviço RPC, select de segredo, cookies e redirects',async()=>{
 const base='https://qijeqdfhwwruhoruvvgb.supabase.co/rest/v1/canais_venda?select=id,nome,plataforma,empresa_id,situacao',opt={method:'GET',credentials:'omit',redirect:'error',cache:'no-store'};
 let n=0;const t=transporteObservador({maxGET:1,fetchFn:async()=>{n++;return {};}});await t.buscar(base,opt);
 for(const [u,o] of [[base,{...opt,method:'POST'}],[base,{...opt,body:'x'}],[base,{...opt,credentials:'include'}],[base,{...opt,redirect:'follow'}],[base.replace('supabase.co','example.org'),opt],[base.replace('canais_venda','rpc/foo'),opt],[base.replace('canais_venda?select=id,nome,plataforma,empresa_id,situacao','ml_contas?select=access_token'),opt],[base,opt]])await assert.rejects(()=>t.buscar(u,o));
 assert.equal(n,1);assert.equal(t.contagem(),1);
});
test('consulta completa usa só GET com escopo: histórico, custo e auditoria solicitados',async()=>{
 const calls=[];const fetchFn=async(url,o)=>{calls.push({url,o});const tab=new URL(url).pathname.split('/').at(-1);return {ok:true,json:async()=>tab==='canais_venda'?canais:tab==='anuncios'?snapshot().dados.anuncios:[]};};
 const r=await rodarHomologacao({token,chavePublica,contas,agora,fetchFn});
 assert.equal(r.estado,'observado_com_restricoes');assert.equal(r.executavel,false);assert.equal(r.indicadores.precosLiberados,0);assert.equal(r.diretor.totalDecisoes,0);assert.ok(r.bloqueios.some(b=>b.includes('Calendário')));
 assert.ok(calls.every(c=>c.o.method==='GET'&&c.o.redirect==='error'));assert.equal(new URL(calls[0].url).searchParams.get('id'),'in.(11,22,33)');assert.ok(calls.some(c=>c.url.includes('encargos_tipos')));assert.ok(calls.some(c=>c.url.includes('empresas')));assert.ok(calls.some(c=>c.url.includes('shopee_ads_dia')));
});
test('RLS parcial/conta inesperada bloqueia antes de coletar anúncios',async()=>{
 for(const cs of [canais.slice(0,2),[...canais,{id:44}]]){
 let n=0;const r=await rodarHomologacao({token,chavePublica,contas,agora,fetchFn:async()=>{n++;return {ok:true,json:async()=>cs};}});
 assert.equal(r.estado,'bloqueado');assert.equal(n,1);
 }
});
test('snapshot antigo ou escopo inválido não produz fila; dado cruzado é recusado',()=>{
 let r=avaliarSnapshot(snapshot(),{contas,agora:agora+3600001});assert.equal(r.estado,'bloqueado');
 const s=snapshot();s.dados.anuncios.push({canal_id:999});assert.throws(()=>avaliarSnapshot(s,{contas,agora}),/fora do escopo/);
 const a=snapshot();a.comercial={linhasHistorico:[{canal_id:999}]};assert.throws(()=>avaliarSnapshot(a,{contas,agora}),/fora do escopo/);
});
test('amostra SQL não valida sessão ou parecer; sessão real permite parecer independente, sem decisão',()=>{
 const s=snapshot(),a=avaliarSnapshot(s,{contas,agora,origem:'amostra_sql'}),r=avaliarSnapshot(s,{contas,agora,origem:'rest_autenticada'});
 assert.ok(a.bloqueios.some(x=>x.includes('RLS')));assert.ok(r.candidatas.length>0);const inp={chave:r.candidatas[0].chave,resultado:'procedente',justificativa:'Evidência conferida manualmente',referencia:'documento de controle'};
 assert.equal(avaliarCandidata(a,[],inp,agora).ok,false);assert.equal(avaliarCandidata(r,[],{...inp,justificativa:'ok'},agora).ok,false);
 const v=avaliarCandidata(r,[],inp,agora);assert.ok(v.ok);assert.equal(v.avaliacao.executavel,false);assert.equal(avaliarCandidata(r,[v.avaliacao],inp,agora).ok,false);assert.equal(metricasValidacao([v.avaliacao]).procedentes,1);assert.equal(metricasValidacao([]).taxaParecerFavoravel,null);
});
test('servidor isolado sem SQLite, endpoint de memória ou arquivos de configuração privada',async()=>{
 const s=await iniciarHomologacao({porta:0,chavePublica});try{
 const r=await fetch(s.url);assert.equal(r.status,200);assert.match(r.headers.get('content-security-policy'),/connect-src 'self' https:\/\/qijeqdfhwwruhoruvvgb.supabase.co/);
 assert.ok((await r.text()).includes('Homologação dos agentes NOX'));
 for(const path of ['api/memoria','api/auditoria','api/diretor','banco-memoria.mjs','assets/js/supabase.js','laboratorio.sqlite'])assert.equal((await fetch(s.url+path)).status,404);
 assert.equal((await fetch(s.url,{method:'POST'})).status,405);assert.equal((await fetch(s.url,{headers:{Origin:'https://example.org'}})).status,403);
 assert.equal((await fetch(s.url+'config-publica.json').then(x=>x.json())).chavePublica,chavePublica);
 }finally{await s.fechar();}
 await assert.rejects(()=>iniciarHomologacao({porta:0,chavePublica:'sb_secret_nunca'}));
});
