import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {abrirHistoricoContinuo} from './continua-historico.mjs';
import {executarRodada,resumoContinuo,horarioDeColeta} from './homologacao-continua.mjs';
import {validarManifesto,validarTokenDedicado,PROJETO_OBSERVADOR} from './continua-identidade.mjs';
const agora=Date.parse('2026-12-27T12:00:00Z'),dia=86400000;
const sub='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const escopo=[{canal:'11',empresa:'101',plataforma:'mercado_livre'},{canal:'22',empresa:'202',plataforma:'mercado_livre'},{canal:'33',empresa:'202',plataforma:'shopee'}];
const man=(em=agora)=>({projeto:PROJETO_OBSERVADOR,papel:'nox_observer_readonly',sub,escopo,chavePublica:'sb_publishable_demo',atestado:{verificadoEm:new Date(em-dia).toISOString(),validoAte:new Date(em+3*dia).toISOString(),referencia:'Revisão fictícia testes',somenteSelect:true,rlsPorEscopo:true,semRolesPrivilegiados:true,semRpcDeEscrita:true,semAcessoSegredos:true,revogacaoEExpiracao:true}});
const jwt=(em=agora,extra={})=>'x.'+Buffer.from(JSON.stringify({iss:PROJETO_OBSERVADOR+'/auth/v1',sub,role:'nox_observer_readonly',exp:em/1000+600,...extra})).toString('base64url')+'.x';
const cs=escopo.map(x=>({id:Number(x.canal),empresa_id:Number(x.empresa),plataforma:x.plataforma,nome:'Conta fictícia'}));
const fetchMock=(calls,contas=cs)=>async(url,op)=>{calls.push({url,op});const t=new URL(url).pathname.split('/').at(-1);return {ok:true,json:async()=>t==='canais_venda'?contas:t==='anuncios'?[{id:9,canal_id:11,anuncio_id:'SEGREDO-FICTICIO-EXEMPLO',variacao_id:null,produto_id:null,sku:null}]:[]};};
function mem(){return abrirHistoricoContinuo(':memory:',randomBytes(32));}
test('manifesto exige papel exclusivo e atestado vigente, rejeita token do ERP comum ou subject diferente',()=>{
 const m=man(),i=validarManifesto(m,agora);assert.equal(validarTokenDedicado(jwt(),i,agora),jwt());
 for(const x of [jwt(agora,{role:'authenticated'}),jwt(agora,{role:'service_role'}),jwt(agora,{sub:'bbbb'}),jwt(agora,{exp:agora/1000+1}),jwt(agora,{exp:agora/1000+7200})])assert.throws(()=>validarTokenDedicado(x,i,agora));
 assert.throws(()=>validarManifesto({...m,atestado:{...m.atestado,semRpcDeEscrita:false}},agora));
 assert.throws(()=>validarManifesto(m,agora+4*dia));
});
test('rodada recorrente com token dedicado: GET somente, idempotência diária, histórico mínimo',async()=>{
 const h=mem(),calls=[];try{
 const args={manifesto:man(),lerToken:async()=>jwt(),historico:h,fetchFn:fetchMock(calls),agora,relogio:()=>agora+1000};
 const r=await executarRodada(args);assert.equal(r.estado,'observada');assert.ok(calls.length>0);assert.ok(calls.every(c=>c.op.method==='GET'&&c.op.headers.Authorization==='Bearer '+jwt()));
 const n=calls.length;assert.equal((await executarRodada(args)).estado,'ja_registrada');assert.equal(calls.length,n);
 const x=h.lerRodada(r.slot);assert.ok(x.relatorio.achados.length);assert.equal(x.relatorio.indicadores.precosLiberados,0);assert.ok(!JSON.stringify(x).includes(jwt()));assert.ok(!JSON.stringify(x).includes('SEGREDO-FICTICIO-EXEMPLO'));
 const resumo=resumoContinuo(h,agora+2000);assert.equal(resumo.observadas,1);assert.equal(resumo.autonomiaLiberada,false);
 }finally{h.fechar();}
});
test('token comum não inicia rede; tentativa bloqueada fica registrada',async()=>{
 const h=mem(),calls=[];try{const r=await executarRodada({manifesto:man(),lerToken:()=>jwt(agora,{role:'authenticated'}),historico:h,fetchFn:fetchMock(calls),agora,relogio:()=>agora});assert.equal(r.estado,'bloqueada');assert.equal(calls.length,0);assert.equal(resumoContinuo(h,agora).bloqueadas,1);}finally{h.fechar();}
});
test('mapeamento de CNPJ trocado impede consulta de anúncios mesmo com contagem correta',async()=>{
 const h=mem(),calls=[];try{const r=await executarRodada({manifesto:man(),lerToken:()=>jwt(),historico:h,fetchFn:fetchMock(calls,cs.map(c=>({...c,empresa_id:c.empresa_id===101?202:101}))),agora,relogio:()=>agora});assert.equal(r.estado,'bloqueada');assert.equal(calls.length,1);}finally{h.fechar();}
});
test('criptografia persiste após reinício, chave errada recusada, parecer não altera rodada',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'nox-cont-')),path=join(dir,'hist.sqlite'),key=randomBytes(32);let h=abrirHistoricoContinuo(path,key);
 try{
 const x=await executarRodada({manifesto:man(),lerToken:()=>jwt(),historico:h,fetchFn:fetchMock([]),agora,relogio:()=>agora});const r=h.lerRodada(x.slot),achado=r.relatorio.achados[0].id;
 assert.ok(h.avaliar(x.slot,{achado,resultado:'procedente',referencia:'Documento fictício',justificativa:'TEXTO-PARECER-FICTICIO'},agora+10).ok);
 assert.equal(h.avaliar(x.slot,{achado,resultado:'improcedente',referencia:'Documento fictício',justificativa:'Outro parecer fictício'},agora+20).ok,false);
 assert.deepEqual(h.lerRodada(x.slot),r);h.fechar();h=null;
 assert.ok(!readFileSync(path).includes(Buffer.from('TEXTO-PARECER-FICTICIO')));assert.throws(()=>abrirHistoricoContinuo(path,randomBytes(32)),/chave incorreta/);
 h=abrirHistoricoContinuo(path,key);assert.equal(h.pareceres().length,1);assert.equal(resumoContinuo(h,agora+100).pareceres.procedentes,1);
 assert.equal(h.limpar(agora+91*dia),1);assert.equal(h.listar().length,0);assert.equal(h.pareceres().length,0);
 }finally{h?.fechar();rmSync(dir,{recursive:true,force:true});}
});
test('histórico não mistura escopos; rodada em andamento impede concorrência e resgate não duplica',()=>{
 const h=mem();try{const i=validarManifesto(man(),agora);h.vincular(i);assert.throws(()=>h.vincular({...i,sub:'outro'}));assert.ok(h.reservar('2026-12-27',agora));assert.equal(h.reservar('2026-12-27',agora),false);assert.equal(h.reservar('2026-12-28',agora+1000),false);assert.equal(h.reservar('2026-12-27',agora+400000),false);}finally{h.fechar();}
});
test('horário civil São Paulo: daemon só após 8h e nenhuma autonomia pelo parecer',()=>{
 assert.equal(horarioDeColeta(Date.parse('2026-12-27T10:59:00Z')),false);assert.ok(horarioDeColeta(Date.parse('2026-12-27T11:00:00Z')));
 const h=mem();try{assert.equal(resumoContinuo(h,agora).autonomiaLiberada,false);assert.equal(resumoContinuo(h,agora).minimoRevisaoAtingido,false);}finally{h.fechar();}
});
