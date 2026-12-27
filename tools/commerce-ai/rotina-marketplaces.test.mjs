import test from 'node:test';
import assert from 'node:assert/strict';
import {consultarRotina,filaRotina,destinoRotina,ROTINA} from './rotina-marketplaces.mjs';
import {iniciarHomologacao} from './servidor-homologacao.mjs';
const agora=Date.parse('2026-12-27T12:00:00Z');
const token='x.'+Buffer.from(JSON.stringify({role:'authenticated',iss:'https://qijeqdfhwwruhoruvvgb.supabase.co/auth/v1',exp:agora/1000+600})).toString('base64url')+'.x';
const canais=[{id:1,empresa_id:1,plataforma:'mercado_livre'},{id:2,empresa_id:2,plataforma:'mercado_livre'},{id:3,empresa_id:2,plataforma:'shopee'}];
const opts={token,chavePublica:'sb_publishable_mock',agora};
test('rotas fixas, conta e permissão; não concede chat completo a perfil restrito',()=>{
 assert.deepEqual(destinoRotina('pergunta',1,m=>m==='perguntas_ml'),{rota:'/pages/comercial/perguntas-ml.html?conta=1',modulo:'perguntas_ml',canal:'1',empresa:'1',escopo:'filtrado'});
 assert.equal(destinoRotina('chat',3,m=>m==='chat_shopee_pos'),null);
 assert.equal(destinoRotina('pergunta',3,()=>true),null);
 assert.equal(destinoRotina('pergunta','1&conta=3',()=>true),null);
 assert.equal(destinoRotina('https://externo',1,()=>true),null);
 assert.equal(destinoRotina('mensagem',2,()=>true).escopo,'selecionar-conta-na-tela');
});
test('fila por conta, zero distinto de indisponível, ordenação e sem execução',()=>{
 const f=filaRotina({'1:reclamacao':7,'1:mensagem':0,'1:pergunta':-1},1);
 assert.equal(f[0].tarefa,'reclamacao');assert.equal(f[0].quantidade,7);
 assert.equal(f.find(x=>x.tarefa==='mensagem').quantidade,0);
 assert.equal(f.find(x=>x.tarefa==='pergunta').quantidade,null);
 assert.ok(f.every(x=>x.canal==='1'&&!x.executavel));
 assert.equal(filaRotina({},3).some(x=>x.tarefa==='full'),false);
 assert.equal(ROTINA.length,11);
});
test('consulta somente GET, campos mínimos, contas distintas e contagens exatas',async()=>{
 const urls=[];
 const res=await consultarRotina({...opts,fetchFn:async(url,o)=>{
  urls.push(new URL(url));assert.equal(o.method,'GET');assert.equal(o.credentials,'omit');assert.equal(o.redirect,'error');
  if(url.includes('/canais_venda?'))return Response.json(canais);
  assert.equal(o.headers.Prefer,'count=exact');assert.equal(o.headers.Range,'0-0');
  assert.equal(new URL(url).searchParams.get('select'),'canal_id');
  return new Response('[]',{headers:{'content-range':'*/0'}});
 }});
 assert.equal(Object.keys(res.contagens).length,11);assert.ok(Object.values(res.contagens).every(n=>n===0));
 assert.equal(urls.length,12);assert.equal(res.executavel,false);
 assert.ok(urls.some(u=>u.pathname.endsWith('reclamacoes')&&u.searchParams.get('or').includes('andamento.eq.nova')));
 assert.ok(urls.filter(u=>u.pathname.endsWith('shopee_conversas')).every(u=>u.searchParams.get('canal_id')==='eq.3'));
});
test('escopo incorreto cancela leitura antes de contagens',async()=>{
 let calls=0;await assert.rejects(consultarRotina({...opts,fetchFn:async()=>{calls++;return Response.json(canais.map(x=>({...x,empresa_id:1})));}}),/Escopo/);assert.equal(calls,1);
});
test('sem contagem exata não falsifica zero',async()=>{
 const r=await consultarRotina({...opts,fetchFn:async u=>u.includes('/canais_venda?')?Response.json(canais):new Response('[]')});
 assert.equal(r.falhas.length,11);assert.deepEqual(r.contagens,{});
});
test('chave privilegiada rejeitada sem transporte',async()=>{
 await assert.rejects(consultarRotina({...opts,chavePublica:'sb_secret_test',fetchFn:()=>{throw Error('não chamar');}}),/pública/);
});
test('servidor publica fila apenas GET e módulos ERP não são servidos',async()=>{
 const s=await iniciarHomologacao({porta:0});try{
  const r=await fetch(s.url+'rotina-marketplaces.html');assert.equal(r.status,200);assert.match(await r.text(),/rotina do Caio/);
  assert.equal((await fetch(s.url+'rotina-marketplaces.mjs')).status,200);
  assert.equal((await fetch(s.url+'rotina-marketplaces.html',{method:'POST'})).status,405);
  assert.equal((await fetch(s.url+'pages/comercial/perguntas-ml.html')).status,404);
 }finally{await s.fechar();}
});
test('atalhos nativos usam somente permissões do contexto e não elevam escopo',async()=>{
 const {atalhosNativos}=await import('./rotina-marketplaces.mjs');
 assert.deepEqual(atalhosNativos(null,1),[]);
 const lista=atalhosNativos({pode:m=>['perguntas_ml','pedidos'].includes(m)},1);
 assert.deepEqual(lista.map(x=>x.tarefa).sort(),['pedidos','pergunta']);
 assert.ok(lista.every(x=>x.rota.startsWith('/pages/')&&x.empresa==='1'));
 assert.equal(atalhosNativos({pode:m=>m==='chat_shopee_pos'},3).length,0);
});
