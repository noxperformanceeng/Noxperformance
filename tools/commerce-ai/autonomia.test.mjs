import test from 'node:test';
import assert from 'node:assert/strict';
import {estadoAutonomia,evoluirAutonomia,avaliarAutonomia,ESCOPO_DEMO,POLITICA_AUTONOMIA} from './autonomia.mjs';
import {abrirMemoria} from './banco-memoria.mjs';
import {iniciarServidor} from './servidor-memoria.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const agora=Date.parse('2026-12-27T12:00:00Z'),ex={eventos:[],tarefas:[]},motivo='Justificativa artificial de homologação';
const {empresa,canal,anuncio}=ESCOPO_DEMO[0],scope={empresa,canal};
const cmd=(tipo,extra={})=>({tipo,papel:'diretor',motivo,...extra});
const grant=(acao,nivel,agente='operacao',extra={})=>cmd('conceder',{...scope,acao,nivel,agente,...extra});
const req=(acao,valor=null,agente='operacao',extra={})=>cmd('solicitar',{papel:'agente',...scope,acao,valor,agente,id:crypto.randomUUID(),...extra});
const step=(s,c,externo=ex,t=agora)=>{const r=evoluirAutonomia(s,c,externo,t);assert.ok(r.ok,r.erros?.join('; '));assert.equal(r.executavel,false);return r.estado;};
const last=s=>s.solicitacoes.at(-1);
test('negado por padrão, observação N0, matriz agente/ação e escopo exato',()=>{
 const s=estadoAutonomia(),r=avaliarAutonomia(s,{...scope,anuncio,variacao:'',agente:'observador',acao:'consultar',valor:null,motivo},ex,agora);assert.equal(r.estado,'observacao_permitida');
 for(const c of [req('pausar'),grant('preco',4,'rentabilidade'),grant('pausar',4,'comercial'),grant('pausar',4,'operacao',{empresa:'EMP-DEMO-B'}),req('cancelar_pedido'),grant('pausar',4,'operacao',{papel:'agente'})])assert.equal(evoluirAutonomia(s,c,ex,agora).ok,false);
});
test('N2 cria somente simulação interna, não tarefa real, e não autoriza marketplace',()=>{
 let s=step(estadoAutonomia(),grant('criar_pendencia',2,'auditoria'));s=step(s,req('criar_pendencia',null,'auditoria'));
 assert.equal(last(s).estado,'pronta_simulacao');s=step(s,cmd('simular',{papel:'agente',id:last(s).id}));assert.equal(last(s).estado,'simulada_sem_execucao');assert.equal(last(s).executada,false);
 assert.equal(evoluirAutonomia(s,req('pausar'),ex,agora).ok,false);assert.equal(evoluirAutonomia(s,req('criar_pendencia',null,'auditoria'),ex,agora).ok,false);
});
test('N3 exige aprovação do operador, N4 só protege risco confirmado; sem autopromoção de agente',()=>{
 let s=step(estadoAutonomia(),grant('pausar',4));s=step(s,req('pausar'));assert.deepEqual(last(s).papeis,['operador']);
 assert.equal(evoluirAutonomia(s,cmd('simular',{papel:'agente',id:last(s).id}),ex,agora).ok,false);
 s=step(s,cmd('aprovar',{papel:'operador',id:last(s).id}));s=step(s,cmd('simular',{papel:'agente',id:last(s).id}));assert.equal(last(s).estado,'simulada_sem_execucao');
 let t=step(estadoAutonomia(),grant('pausar',4));t=step(t,cmd('cenario',{...scope,caso:'risco'}));t=step(t,req('pausar'));assert.equal(last(t).condicionada,true);assert.deepEqual(last(t).papeis,[]);t=step(t,cmd('simular',{papel:'agente',id:last(t).id}));assert.equal(last(t).executada,false);
});
test('preço e promoção nunca N4; preço válido exige financeiro e diretor, dupla aprovação não se repete',()=>{
 let s=step(estadoAutonomia(),grant('preco',3,'rentabilidade'));s=step(s,req('preco',800,'rentabilidade'));const id=last(s).id;
 assert.deepEqual(last(s).papeis,['financeiro','diretor']);assert.equal(evoluirAutonomia(s,cmd('aprovar',{papel:'operador',id}),ex,agora).ok,false);
 s=step(s,cmd('aprovar',{papel:'financeiro',id}));assert.equal(last(s).estado,'aguarda_aprovacao');assert.equal(evoluirAutonomia(s,cmd('aprovar',{papel:'financeiro',id}),ex,agora).ok,false);
 s=step(s,cmd('aprovar',{id}));assert.equal(last(s).estado,'pronta_simulacao');s=step(s,cmd('simular',{papel:'agente',id}));assert.equal(last(s).executada,false);
 assert.equal(evoluirAutonomia(s,req('preco',801,'rentabilidade'),ex,agora).ok,false);
 assert.equal(evoluirAutonomia(s,grant('promocao',4,'rentabilidade'),ex,agora).ok,false);
});
test('sem custo, dados antigos, férias, auditoria crítica ou ADS não validado bloqueiam',()=>{
 for(const caso of ['sem_custo','desatualizado','ferias']){
 let s=step(estadoAutonomia(),grant('preco',3,'rentabilidade'));s=step(s,cmd('cenario',{...scope,caso}));assert.equal(evoluirAutonomia(s,req('preco',800,'rentabilidade'),ex,agora).ok,false);
 }
 let s=step(estadoAutonomia(),grant('ads',3,'comercial'));assert.equal(evoluirAutonomia(s,req('ads',13,'comercial'),ex,agora).ok,false);
 s=step(s,grant('pausar',3));assert.equal(evoluirAutonomia(s,req('pausar'),{...ex,tarefas:[{estado:'encaminhada_simulada',prioridade:1,escopo:{empresaId:empresa,canal},chave:'demo',evidencia:'Crítica'}]},agora).ok,false);
 assert.equal(evoluirAutonomia(s,req('pausar'),{eventos:null,tarefas:[]},agora).ok,false);
});
test('parada global revoga aprovações, somente diretor retoma explicitamente; pausa de conta não libera outra',()=>{
 let s=step(estadoAutonomia(),grant('pausar',3));s=step(s,req('pausar'));const id=last(s).id;s=step(s,cmd('aprovar',{papel:'operador',id}));s=step(s,cmd('pausar',{papel:'financeiro',empresa:null,canal:null}));assert.equal(last(s).estado,'invalidada');assert.equal(evoluirAutonomia(s,cmd('simular',{papel:'agente',id}),ex,agora).ok,false);
 assert.equal(evoluirAutonomia(s,cmd('retomar',{empresa:null,canal:null}),ex,agora).ok,false);assert.equal(evoluirAutonomia(s,cmd('retomar',{papel:'operador',empresa:null,canal:null,confirmado:true}),ex,agora).ok,false);
 s=step(s,cmd('pausar',scope));s=step(s,cmd('retomar',{empresa:null,canal:null,confirmado:true}));assert.equal(s.pausaGlobal,false);assert.equal(s.pausas.length,1);assert.equal(evoluirAutonomia(s,req('pausar'),ex,agora).ok,false);
 s=step(s,cmd('retomar',{...scope,confirmado:true}));assert.equal(s.pausas.length,0);
});
test('aprovação expira, mudança externa de calendário invalida, política nova invalida imediatamente',()=>{
 let s=step(estadoAutonomia(),grant('pausar',3));s=step(s,req('pausar'));let id=last(s).id;
 let p=step(s,cmd('aprovar',{papel:'operador',id}),ex,agora+POLITICA_AUTONOMIA.validadeMin*60000);assert.equal(last(p).estado,'invalidada');
 p=step(s,cmd('aprovar',{papel:'operador',id}),{...ex,eventos:[{id:'FERIAS',tipo:'ferias',escopo:'canal',referencia:canal,inicio:'2026-12-27',fimPrevisto:null,encerradoEm:null}]},agora+1000);assert.equal(last(p).estado,'invalidada');
 p=step(s,grant('pausar',4));assert.equal(last(p).estado,'invalidada');
});
test('férias bloqueia promoção, protege apenas com humano; teto diário de proteção',()=>{
 let s=step(estadoAutonomia(),grant('pausar',4));s=step(s,cmd('cenario',{...scope,caso:'ferias'}));s=step(s,req('pausar'));assert.deepEqual(last(s).papeis,['operador','diretor']);
 let t=estadoAutonomia();for(const acao of ['pausar','prazo','estoque'])t=step(t,grant(acao,4));t=step(t,cmd('cenario',{...scope,caso:'risco'}));
 for(const [a,v] of [['pausar',null],['prazo',3],['estoque',1]]){t=step(t,req(a,v));assert.ok(last(t).condicionada);t=step(t,cmd('simular',{papel:'agente',id:last(t).id}));}
 assert.equal(evoluirAutonomia(t,req('prazo',4),ex,agora).ok,false);
});
test('diário local persistente, idempotência, concorrência e isolamento de outras memórias',()=>{
 const dir=mkdtempSync(join(tmpdir(),'nox-aut-')),path=join(dir,'test.sqlite');let b=abrirMemoria(path);
 try{const entrada={id:crypto.randomUUID(),comando:grant('pausar',3)},m=b.ler(),a=b.lerAuditoria();assert.ok(b.registrarAutonomia(entrada,0,agora).ok);assert.ok(b.registrarAutonomia(entrada,0,agora).repetida);assert.equal(b.registrarAutonomia({...entrada,comando:grant('pausar',4)},1,agora).ok,false);assert.equal(b.registrarAutonomia({id:crypto.randomUUID(),comando:grant('pausar',4)},0,agora).conflito,true);b.fechar();b=abrirMemoria(path);assert.equal(b.lerAutonomia().permissoes.length,1);assert.deepEqual(b.ler(),m);assert.deepEqual(b.lerAuditoria(),a);}finally{b.fechar();rmSync(dir,{recursive:true,force:true});}
});
test('endpoint e página localhost sem acesso externo; comandos arbitrários recusados',async()=>{
 const s=await iniciarServidor({porta:0,caminho:':memory:'});try{const o=new URL(s.url).origin,r=await fetch(o+'/api/autonomia');assert.equal(r.status,200);assert.equal((await r.json()).estado.versao,0);const p=await fetch(s.url+'autonomia-demo.html');assert.equal(p.status,200);assert.match(p.headers.get('content-security-policy'),/connect-src 'self'/);
 for(const [origin,status] of [['https://example.org',403],[o,400]]){const r=await fetch(o+'/api/autonomia',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({comando:{id:crypto.randomUUID(),comando:cmd('executar')},versao:0})});assert.equal(r.status,status);}
 }finally{await s.fechar();}
});
test('recusas registradas sem payload, mesma requisição não passa após concessão posterior',()=>{
 const b=abrirMemoria(':memory:');try{const entrada={id:crypto.randomUUID(),comando:req('pausar')};assert.equal(b.registrarAutonomia(entrada,0,agora).ok,false);assert.equal(b.recusasAutonomia().length,1);assert.equal(b.lerAutonomia().versao,0);assert.ok(b.registrarAutonomia({id:crypto.randomUUID(),comando:grant('pausar',3)},0,agora).ok);const r=b.registrarAutonomia(entrada,1,agora);assert.equal(r.ok,false);assert.equal(r.repetida,true);assert.equal(b.recusasAutonomia().length,1);}finally{b.fechar();}
});
