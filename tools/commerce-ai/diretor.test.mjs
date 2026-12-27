import test from 'node:test';
import assert from 'node:assert/strict';
import {coordenar,validarDiretriz} from './diretor.mjs';
import {evoluirAuditoria,estadoAuditoria} from './auditoria-fluxo.mjs';
import {estadoVazio} from './memoria.mjs';
import {registrarEvento} from './operacao.mjs';
import {propor} from './decisoes.mjs';
import {cenarios} from './cenarios-observador.mjs';
import {abrirMemoria} from './banco-memoria.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {iniciarServidor} from './servidor-memoria.mjs';
const agora=Date.parse('2026-12-27T15:00:00Z'),hora=3600000;
const varrer=(em=agora)=>evoluirAuditoria(estadoAuditoria(),{tipo:'varrer',cenario:'pendencias'},em).estado;
const report=(s,extra={})=>coordenar({modo:'laboratorio',estadoAuditoria:s,agora,...extra});
const entrada=d=>({id:crypto.randomUUID(),chave:d.chave,versao:d.versao,escolha:'priorizar',motivo:''});
test('fila curta, pendências comuns delegadas; criticidade sem atraso não escala',()=>{
 const a=report(varrer());assert.equal(a.totalDecisoes,0);assert.ok(a.delegadas.length);
 const b=report(varrer(agora-72*hora));assert.ok(b.totalDecisoes>0);assert.ok(b.decisoes.length<=3);assert.equal(b.executavel,false);assert.ok(b.decisoes.every(x=>!x.executavel));
});
test('escopos de CNPJ, conta e área não misturam; limite não descarta excedentes',()=>{
 const s=varrer(agora-72*hora),orig=s.tarefas.find(x=>x.prioridade===1);
 for(let i=0;i<5;i++)s.tarefas.push({...orig,chave:'outra-'+i,escopo:{...orig.escopo,empresaId:'EMP-'+i,canal:'CANAL-'+i}});
 const b=report(s);assert.ok(b.totalDecisoes>3);assert.equal(b.decisoes.length,3);assert.equal(b.outrasDecisoes,b.totalDecisoes-3);assert.equal(new Set(b.decisoes.map(d=>d.chave)).size,3);
});
test('orientação é temporária, escopo e evidência alterados invalidam resposta',()=>{
 const s=varrer(agora-72*hora),a=report(s),e=entrada(a.decisoes[0]),v=validarDiretriz(a,e,agora);assert.ok(v.ok);assert.equal(v.diretriz.executada,false);
 const b=report(s,{diretrizes:[v.diretriz]});assert.equal(b.totalDecisoes,a.totalDecisoes-1);
 assert.equal(report(s,{diretrizes:[v.diretriz],agora:agora+25*hora}).totalDecisoes,a.totalDecisoes);
 const t=s.tarefas.find(t=>a.decisoes[0].versao.includes(t.chave.replaceAll('"','\\"')))||s.tarefas.find(t=>t.prioridade===1);
 // Alterar todas as falhas garante alteração de assinatura sem alterar escopo.
 for(const t of s.tarefas)t.evidencia+=' nova evidência';
 assert.equal(validarDiretriz(report(s),e,agora).ok,false);assert.ok(t);
});
test('devolução exige motivo; não aceita ações reais ou fora do laboratório',()=>{
 const r=report(varrer(agora-72*hora)),e=entrada(r.decisoes[0]);
 assert.equal(validarDiretriz(r,{...e,escolha:'devolver'},agora).ok,false);
 assert.ok(validarDiretriz(r,{...e,escolha:'devolver',motivo:'Revisar com engenharia'},agora).ok);
 assert.equal(validarDiretriz(r,{...e,escolha:'executar'},agora).ok,false);
 assert.equal(validarDiretriz({...r,modo:'leitura'},e,agora).ok,false);
});
test('retomada vencida não desbloqueia; financeiro sempre volta ao especialista',()=>{
 const m=estadoVazio(),ev=registrarEvento({tipo:'ferias',escopo:'canal',referencia:'SHOPEE-DEMO',inicio:'2026-12-20',fimPrevisto:'2026-12-25',motivo:'Férias do laboratório',agora}).evento;m.eventos=[ev];
 const a=cenarios(agora)[0],p=propor({anuncio:a,tipo:'preco',valor:800,motivo:'Teste revisão comercial',modo:'supervisionado',eventos:m.eventos,agora});
 assert.ok(p.ok);m.decisoes=[p.decisao];
 const r=report(estadoAuditoria(),{memoria:m});assert.equal(r.totalDecisoes,1);assert.equal(r.decisoes[0].tipo,'retomada');assert.ok(r.delegadas.some(x=>x.area==='Rentabilidade / Marketplace'));assert.equal(m.eventos[0].encerradoEm,null);
});
test('proposta operacional supervisionada perde elegibilidade com auditoria crítica ou contexto antigo',()=>{
 const m=estadoVazio(),ev=registrarEvento({tipo:'paralisacao',escopo:'canal',referencia:'ML-DEMO-A',inicio:'2026-12-27',motivo:'Parada planejada laboratório',agora}).evento;m.eventos=[ev];
 const p=propor({anuncio:cenarios(agora)[0],tipo:'pausar',motivo:'Proteção da capacidade',modo:'supervisionado',eventos:m.eventos,agora});assert.ok(p.ok);m.decisoes=[p.decisao];
 assert.equal(report(estadoAuditoria(),{memoria:m}).decisoes[0].tipo,'proposta');
 assert.equal(report(varrer(),{memoria:m}).decisoes.some(x=>x.tipo==='proposta'),false);
 assert.equal(report(estadoAuditoria(),{memoria:m,agora:agora+25*hora}).decisoes.some(x=>x.tipo==='proposta'),false);
});
test('consulta real agrega diagnósticos sem criar fila, sem somar sobreposições ou simulações',()=>{
 const r=coordenar({modo:'leitura',memoria:{eventos:[],decisoes:[]},triagem:[{canal:'ML',prioridades:[{}]}],auditoria:{em:new Date(agora).toISOString(),pendencias:[{area:'cadastro',titulo:'Revisar',escopo:{empresaId:'A',canal:'ML'}}],incertas:[{}]},custos:[{empresaId:'B',canal:'ML2',anuncios:8}],comercial:{contas:[{canal:'ML2',frentes:{ads:{total:3}},bloqueados:2}]},industrial:{completo:false,empresas:[{empresaId:'A',folhasSemCandidato:['X']}]},agora});
 assert.equal(r.totalDecisoes,0);assert.equal(r.executavel,false);assert.equal(r.cobertura.memoria,'não consultado');assert.equal(r.delegadas.filter(x=>x.area==='Cadastro / Engenharia').length,1);assert.ok(!r.delegadas.some(x=>x.motivo.includes('Triagem observador')));assert.ok(r.bloqueios.some(x=>x.includes('inconclusiva')));
});
test('diário persistente local e idempotente; não fecha tarefa nem modifica memória',()=>{
 const b=abrirMemoria(':memory:');try{
 b.registrarAuditoria({id:crypto.randomUUID(),comando:{tipo:'varrer',cenario:'pendencias'}},0,agora-72*hora);
 const ant=b.lerAuditoria(),m=b.ler(),r=b.lerDiretor(agora),e=entrada(r.relatorio.decisoes[0]);
 const v=b.registrarDiretor(e,agora);assert.ok(v.ok);assert.ok(b.registrarDiretor(e,agora).repetida);assert.equal(b.registrarDiretor({...e,motivo:'Diferente'},agora).ok,false);
 assert.equal(b.registrarDiretor({...e,id:crypto.randomUUID()},agora).ok,false);assert.deepEqual(b.lerAuditoria(),ant);assert.deepEqual(b.ler(),m);assert.equal(b.lerDiretor(agora).historico.length,1);
 }finally{b.fechar();}
});
test('servidor local expõe fila e recusa postagem externa/ação arbitrária',async()=>{
 const s=await iniciarServidor({porta:0,caminho:':memory:'});try{
 const origin=new URL(s.url).origin,r=await fetch(origin+'/api/diretor');assert.equal(r.status,200);assert.equal((await r.json()).estado.relatorio.executavel,false);
 const p=await fetch(s.url+'diretor-demo.html');assert.equal(p.status,200);assert.match(p.headers.get('content-security-policy'),/connect-src 'self'/);
 for(const [o,expected] of [['https://example.org',403],[origin,400]]){const x=await fetch(origin+'/api/diretor',{method:'POST',headers:{Origin:o,'Content-Type':'application/json'},body:JSON.stringify({comando:{id:crypto.randomUUID(),escolha:'executar'}})});assert.equal(x.status,expected);}
 }finally{await s.fechar();}
});

test('diretriz sobrevive a reinício sem reexecutar nem gravar em produção',()=>{
 const dir=mkdtempSync(join(tmpdir(),'nox-diretor-')),path=join(dir,'lab.sqlite');let b=abrirMemoria(path);
 try{
  b.registrarAuditoria({id:crypto.randomUUID(),comando:{tipo:'varrer',cenario:'pendencias'}},0,agora-72*hora);
  const e=entrada(b.lerDiretor(agora).relatorio.decisoes[0]);assert.ok(b.registrarDiretor(e,agora).ok);
  b.fechar();b=abrirMemoria(path);
  assert.equal(b.lerDiretor(agora).historico[0].id,e.id);assert.ok(b.registrarDiretor(e,agora).repetida);
 }finally{b.fechar();rmSync(dir,{recursive:true,force:true});}
});
