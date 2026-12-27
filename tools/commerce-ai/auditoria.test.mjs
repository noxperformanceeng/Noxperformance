import test from 'node:test';
import assert from 'node:assert/strict';
import {auditarERP} from './auditoria.mjs';
import {estadoAuditoria,evoluirAuditoria,resumoAuditoria} from './auditoria-fluxo.mjs';
import {abrirMemoria} from './banco-memoria.mjs';
import {iniciarServidor} from './servidor-memoria.mjs';
import {consultar} from './leitura.mjs';
import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
const agora=Date.parse('2026-12-26T12:00:00Z'),f={situacao:'lida'};
const row=(canal,empresaId,p=[])=>({canal,empresaId,anuncio:'X',variacao:'',produtoId:'P',sku:'SKU',plataforma:'mercado_livre',pendencias:p,custosValidados:false});
test('regras separam CNPJ/conta, custos por empresa, e não assumem ausência de RLS como correção',()=>{
 const leitura={linhas:[row('1','A',['sem produto vinculado']),row('2','B',['sem produto vinculado'])],fontes:{canais:f,anuncios:f,produtos:f,ml:{situacao:'indisponivel'},mlSemana:f}};
 const r=auditarERP({leitura,custos:{referencias:[],fontes:{referencias:{situacao:'vazia'}}},agora});
 assert.equal(r.pendencias.filter(x=>x.regra==='vinculo').length,2);assert.equal(new Set(r.pendencias.filter(x=>x.regra==='vinculo').map(x=>x.chave)).size,2);
 assert.equal(r.pendencias.filter(x=>x.regra==='custo').length,0);assert.equal(r.incertas.filter(x=>x.regra==='custo').length,2);
 assert.equal(r.pendencias.filter(x=>x.regra==='custo_cnpj').length,2);assert.ok(r.incertas.some(x=>x.regra==='sincronizacao'));assert.equal(r.executavel,false);
});
test('duplicatas brutas não desaparecem com consolidação e eventos não misturam contas',()=>{
 const leitura={linhas:[row('1','A')],fontes:{canais:f,anuncios:f,produtos:f,ml:f,mlSemana:f}};
 const dados={canais:[{id:1}],anuncios:[{canal_id:1,anuncio_id:'X'},{canal_id:1,anuncio_id:'X'}]};
 const r=auditarERP({leitura,dados,extra:{eventos:[{canal:'1',empresaId:'A',situacao:'lida',antigos:2},{canal:'2',empresaId:'B',situacao:'vazia',antigos:0}],encargos:[{id:1,codigo:'X',revisado_em:null}],fiscal:[{empresa_id:'A',competencia:'2026-11-01',faltando:['campo']}]},agora});
 assert.ok(r.pendencias.some(x=>x.regra==='duplicidade'));assert.equal(r.pendencias.filter(x=>x.regra==='eventos').length,1);assert.ok(r.incertas.some(x=>x.regra==='eventos'));assert.ok(r.pendencias.some(x=>x.regra==='encargos'));assert.ok(r.pendencias.some(x=>x.regra==='fiscal'));
});
const varrer=(s,cenario='pendencias',t=agora)=>evoluirAuditoria(s,{tipo:'varrer',cenario},t).estado;
test('encaminhamento fictício automático, dedupe, prazo e responsável por função',()=>{
 const a=varrer(estadoAuditoria()),b=varrer(a);assert.ok(a.tarefas.length>0);assert.equal(a.tarefas.length,b.tarefas.length);assert.ok(b.tarefas.every(x=>x.estado==='encaminhada_simulada'&&!x.notificacaoEnviada&&x.ocorrencias===1));assert.ok(resumoAuditoria(b,agora+200*3600000).vencidas>0);
});
test('sem encerramento manual ou por leitura parcial; só releitura positiva após tratamento, reabertura',()=>{
 let s=varrer(estadoAuditoria()),t=s.tarefas.find(x=>x.regra==='sincronizacao');
 const cmd=(tipo,area=t.area)=>({tipo,chave:t.chave,area,motivo:'Correção demonstrativa'});
 assert.equal(evoluirAuditoria(s,cmd('resolver'),agora).ok,false);assert.equal(evoluirAuditoria(s,cmd('iniciar','financeiro'),agora).ok,false);
 s=evoluirAuditoria(s,cmd('iniciar'),agora).estado;s=evoluirAuditoria(s,cmd('solicitar_verificacao'),agora).estado;
 s=varrer(s,'parcial');assert.equal(s.tarefas.find(x=>x.chave===t.chave).estado,'aguardando_verificacao');
 s=varrer(s,'corrigida');assert.equal(s.tarefas.find(x=>x.chave===t.chave).estado,'resolvida');
 s=varrer(s,'pendencias',agora+86400000);assert.equal(s.tarefas.find(x=>x.chave===t.chave).estado,'encaminhada_simulada');assert.equal(s.tarefas.find(x=>x.chave===t.chave).ocorrencias,2);
});
test('correção observada sem tratamento não fecha automaticamente, falha na releitura retorna ao tratamento',()=>{
 let s=varrer(estadoAuditoria()),t=s.tarefas.find(x=>x.regra==='vinculo');s=varrer(s,'corrigida');assert.equal(s.tarefas.find(x=>x.chave===t.chave).estado,'encaminhada_simulada');
 for(const tipo of ['iniciar','solicitar_verificacao'])s=evoluirAuditoria(s,{tipo,chave:t.chave,area:t.area,motivo:'Revisão simulada'},agora).estado;
 s=varrer(s);assert.equal(s.tarefas.find(x=>x.chave===t.chave).estado,'em_tratamento');
});
test('diário simulado persistente, idempotência e concorrência',()=>{
 const dir=mkdtempSync(join(tmpdir(),'nox-aud-'));try{const p=join(dir,'db');let b=abrirMemoria(p);const e={id:crypto.randomUUID(),comando:{tipo:'varrer',cenario:'pendencias'}};assert.ok(b.registrarAuditoria(e,0,agora).ok);assert.equal(b.registrarAuditoria(e,0,agora).repetida,true);assert.equal(b.registrarAuditoria({...e,comando:{tipo:'varrer',cenario:'corrigida'}},0,agora).conflito,true);assert.equal(b.registrarAuditoria({id:crypto.randomUUID(),comando:e.comando},0,agora).conflito,true);b.fechar();b=abrirMemoria(p);assert.equal(b.lerAuditoria().versao,1);assert.ok(b.lerAuditoria().tarefas.length);assert.equal(b.ler().versao,0);b.fechar();}finally{rmSync(dir,{recursive:true,force:true});}
});
test('auditoria adicional opt-in usa GET e não lê payload, tokens ou CPFs',async()=>{
 const token='e30.'+Buffer.from(JSON.stringify({role:'authenticated',iss:'https://qijeqdfhwwruhoruvvgb.supabase.co/auth/v1',exp:agora/1000+600})).toString('base64url')+'.fake';const calls=[];
 const fetchFn=async(url,opts)=>{const u=new URL(url),t=u.pathname.split('/').at(-1);calls.push(t);assert.equal(opts.method,'GET');let rows=[];
 if(t==='canais_venda')rows=[{id:1,plataforma:'mercado_livre',empresa_id:10}];
 if(t==='ml_contas'){assert.equal(u.searchParams.get('canal_id'),'in.(1)');assert.equal(u.searchParams.get('select'),'canal_id,ml_user_id');rows=[{canal_id:1,ml_user_id:77}];}
 if(t==='ml_eventos'){assert.equal(u.searchParams.get('ml_user_id'),'eq.77');assert.equal(u.searchParams.get('processado_em'),'is.null');assert.ok(!u.searchParams.get('select').includes('payload'));rows=[{id:1,ml_user_id:77,processado_em:null,recebido_em:'2026-12-25T12:00:00Z'}];}
 if(t==='impostos_mes'){assert.equal(u.searchParams.get('empresa_id'),'in.(10)');rows=[{empresa_id:10,competencia:'2026-11-01',faltando:[]}];}
 return {ok:true,json:async()=>rows};};
 const args={token,chavePublica:'sb_publishable_teste',agora,fetchFn};assert.equal((await consultar(args)).auditoria,null);assert.ok(!calls.includes('ml_eventos'));const r=await consultar({...args,auditoriaERP:true});assert.equal(r.auditoria.eventos[0].antigos,1);assert.equal(r.auditoria.eventos[0].verificacaoCompleta,false);
});
test('endpoint aceita somente loopback e comandos fictícios',async()=>{
 const s=await iniciarServidor({porta:0,caminho:':memory:'});try{const origin=new URL(s.url).origin,u=origin+'/api/auditoria',body=JSON.stringify({comando:{id:crypto.randomUUID(),comando:{tipo:'varrer',cenario:'pendencias'}},versao:0});assert.equal((await fetch(u,{method:'POST',headers:{Origin:'https://externo.test','Content-Type':'application/json'},body})).status,403);assert.equal((await fetch(u,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body})).status,200);assert.ok((await (await fetch(u)).json()).estado.tarefas.length);assert.equal((await fetch(s.url+'auditoria-demo.html')).status,200);}finally{await s.fechar();}
});
