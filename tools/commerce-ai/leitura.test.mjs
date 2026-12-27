import test from 'node:test';
import assert from 'node:assert/strict';
import {consultar,consolidar} from './leitura.mjs';
const agora=Date.parse('2026-12-26T12:00:00Z'), t=new Date(agora).toISOString();
const token=(role='authenticated',exp=agora/1000+600)=>'e30.'+Buffer.from(JSON.stringify({role,iss:'https://qijeqdfhwwruhoruvvgb.supabase.co/auth/v1',exp})).toString('base64url')+'.fake';
const canais=[{id:1,nome:'ML A',plataforma:'mercado_livre',empresa_id:10},{id:2,nome:'ML B',plataforma:'mercado_livre',empresa_id:20},{id:3,nome:'Shopee',plataforma:'shopee',empresa_id:20}];
const a=(c,i,v='',extra={})=>({canal_id:c,anuncio_id:i,variacao_id:v,sku:'ABC',produto_id:5,situacao:'ativo',titulo:'Kit',revisado_em:t,...extra});
const produto={id:5,codigo:'ABC',descricao:'Kit',situacao:'ativo'};
const fonte=(c,i,extra={})=>({canal_id:c,item_id:i,situacao:'active',atualizado_em:t,...extra});
const base={canais,produtos:[produto],anuncios:[a(1,'X'),a(2,'X'),a(3,'Y','V')],ml:[fonte(1,'X'),fonte(2,'X',{situacao:'paused'})],mlSemana:[fonte(1,'X',{semana:'2026-12-21',preco:100,visitas:-3,vendas_qtd:2,ads_custo:5,ads_receita:50})],full:[],shopee:[fonte(3,'Y',{dia:'2026-12-26',situacao:'NORMAL',preco:90,visitas_total:40})]};
const juntar=dados=>consolidar({dados,fontes:{},consultadoEm:t},agora).linhas;
test('consulta GET usa apenas tabelas permitidas, filtros de conta e campos explícitos',async()=>{
 const chamadas=[];const db={canais_venda:canais,anuncios:base.anuncios,produtos:[produto],ml_itens:base.ml,ml_anuncio_semana:base.mlSemana,ml_full_estoque:[],shopee_item_dia:base.shopee};
 const r=await consultar({token:token(),chavePublica:'sb_publishable_teste',agora,tamanhoPagina:2,fetchFn:async(url,opts)=>{
  const u=new URL(url), tabela=u.pathname.split('/').at(-1);chamadas.push([u,opts]);assert.equal(opts.method,'GET');assert.equal(u.origin,'https://qijeqdfhwwruhoruvvgb.supabase.co');assert.equal(opts.redirect,'error');assert.ok(u.searchParams.get('select'));assert.ok(db[tabela]);const off=Number(u.searchParams.get('offset'));return {ok:true,json:async()=>db[tabela].slice(off,off+2)};
 }});
 assert.equal(r.dados.canais.length,3);assert.ok(chamadas.some(([u])=>u.pathname.endsWith('/shopee_item_dia')&&u.searchParams.get('canal_id')==='in.(3)'));assert.ok(chamadas.some(([u])=>u.pathname.endsWith('/produtos')&&u.searchParams.get('id')==='in.(5)'));
});
test('papel serviço, anônimo, token expirado e chave de serviço são rejeitados antes de rede',async()=>{
 for(const opts of [{token:token('service_role')},{token:token('anon')},{token:token('authenticated',agora/1000-1)},{chavePublica:'sb_secret_teste'}])await assert.rejects(()=>consultar({token:token(),chavePublica:'sb_publishable_teste',agora,fetchFn:async()=>assert.fail('rede'),...opts}));
});
test('página truncada não produz catálogo aparentemente completo',async()=>{const r=await consultar({token:token(),chavePublica:'sb_publishable_teste',agora,tamanhoPagina:1,maxPaginas:1,fetchFn:async()=>({ok:true,json:async()=>[canais[0]]})});assert.equal(r.fontes.canais.situacao,'incompleta');assert.equal(r.dados.canais.length,0);});
test('falha ou RLS vazio fica explicitamente indisponível ou vazio',async()=>{for(const ok of [false,true]){const r=await consultar({token:token(),chavePublica:'sb_publishable_teste',agora,fetchFn:async()=>({ok,status:403,json:async()=>[]})});assert.equal(r.fontes.canais.situacao,ok?'vazia':'indisponivel');}});
test('não mistura anúncio entre contas nem usa preço agregado da variação',()=>{const l=juntar(base),x=l.find(x=>x.canal==='1'),y=l.find(x=>x.canal==='2'),z=l.find(x=>x.canal==='3');assert.equal(l.length,3);assert.equal(x.preco,100);assert.equal(y.preco,null);assert.equal(y.situacao,'pausado');assert.equal(z.preco,null);assert.equal(z.visitasAcumuladas,40);assert.equal(x.visitasSemana,null);assert.equal(x.custosValidados,false);});
test('catálogo inativo não equivale a pausa remota, vínculo ausente não vira validado',()=>{const l=juntar({canais,produtos:[],anuncios:[a(1,'Z','',{situacao:'inativo',produto_id:9,revisado_em:null})]});assert.equal(l[0].situacao,null);assert.ok(l[0].pendencias.includes('produto não disponível à consulta'));assert.ok(l[0].pendencias.includes('não revisado'));});
test('item da Shopee sem cadastro é listado com pendência e sem associar produto errado',()=>{const l=juntar({...base,shopee:[...base.shopee,fonte(3,'NOVO',{dia:'2026-12-26',situacao:'NORMAL',preco:60})]});const novo=l.find(x=>x.anuncio==='NOVO');assert.ok(novo.pendencias.includes('sem cadastro de anúncio'));assert.equal(novo.produto,null);});
test('preço e estoque específicos da variação têm data independente',()=>{const l=juntar({...base,anuncios:[a(1,'Q','2')],ml:[],mlSemana:[],shopee:[],full:[fonte(1,'Q',{variacao_id:'2',ativo:true,preco:75,disponivel:2,estoque_anuncio:4})]});assert.equal(l[0].preco,75);assert.equal(l[0].estoqueFull,2);assert.equal(l[0].estoqueAnuncio,4);assert.equal(l[0].precoFonte,'Full');});

test('métricas semanais desatualizadas são identificadas mesmo com catálogo recente',()=>{const l=juntar({...base,mlSemana:[fonte(1,'X',{semana:'2026-12-14',atualizado_em:'2026-12-20T12:00:00Z',preco:100})]});const x=l.find(x=>x.canal==='1');assert.equal(x.semanaValida,false);assert.ok(x.pendencias.includes('métricas semanais ausentes ou desatualizadas'));assert.ok(x.semanaEm);});
test('foto Shopee anterior à última da conta não confirma situação atual',()=>{const l=juntar({...base,shopee:[fonte(3,'Y',{dia:'2026-12-25',situacao:'NORMAL',preco:90}),fonte(3,'NOVO',{dia:'2026-12-26',situacao:'NORMAL'})]});const x=l.find(x=>x.anuncio==='Y');assert.equal(x.situacao,null);assert.equal(x.fotoAtual,false);assert.ok(x.pendencias.includes('ausente da foto mais recente ou foto antiga'));});
test('queda em contador Shopee vira alerta, não visita negativa',()=>{const l=juntar({...base,shopee:[fonte(3,'Y',{dia:'2026-12-25',situacao:'NORMAL',visitas_total:60}),fonte(3,'Y',{dia:'2026-12-26',situacao:'NORMAL',visitas_total:20})]});const x=l.find(x=>x.anuncio==='Y');assert.equal(x.visitasAcumuladas,20);assert.ok(x.pendencias.includes('contador de visitas diminuiu; período não confiável'));});
