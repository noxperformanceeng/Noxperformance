import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {recomendar,triagemLeitura,compararIntencao} from './observador.mjs';
import {cenarios} from './cenarios-observador.mjs';
import {prepararObservacao} from './captura-observador.mjs';
import {abrirMemoria} from './banco-memoria.mjs';
import {registrarEvento} from './operacao.mjs';
import {iniciarServidor} from './servidor-memoria.mjs';
const agora=Date.parse('2026-12-26T12:00:00Z'), [a,b,c]=cenarios(agora);
const opts={eventos:[],agora};
const intencao=(extra={})=>({id:crypto.randomUUID(),canal:a.canal,anuncio:a.anuncio,sku:a.sku,variacao:'',tipo:'pausar',valor:null,motivo:'Intenção humana fictícia',papel:'operador',modo:'observador',...extra});
test('motor independente recomenda manter, não copia pausa humana',()=>{
 const x=prepararObservacao(intencao(),[],agora).observacao,y=prepararObservacao(intencao({tipo:'preco',valor:999,motivo:'Outra intenção'}),[],agora).observacao;
 assert.deepEqual(x.analise,y.analise);assert.equal(x.analise.recomendacoes[0].acao,'manter');assert.equal(x.comparacao,'divergente');assert.equal(x.executada,false);assert.equal(x.resultado,null);assert.equal(compararIntencao(x.analise,{tipo:'manter'}),'alinhada');
});
test('vínculo inválido, foto antiga e calendário desconhecido bloqueiam recomendações comerciais',()=>{
 for(const [x,op,codigo] of [[b,opts,'cadastro'],[c,opts,'sincronizacao'],[a,{agora},'calendario']]){const r=recomendar(x,op);assert.equal(r.recomendacoes[0].codigo,codigo);assert.equal(r.executavel,false);}
});
test('modo férias afeta só conta relevante e janela anterior excepcional bloqueia otimização',()=>{
 const e=registrarEvento({tipo:'ferias',escopo:'canal',referencia:a.canal,inicio:'2026-12-25',motivo:'Férias no laboratório',agora}).evento;
 assert.equal(recomendar(a,{eventos:[e],agora}).recomendacoes[0].codigo,'excecao');
 const outro={...e,referencia:'ML-DEMO-B'};assert.equal(recomendar(a,{eventos:[outro],agora}).recomendacoes[0].codigo,'estabilidade');
 const passado={...e,inicio:'2026-12-01',encerradoEm:'2026-12-03T12:00:00Z'};assert.equal(recomendar(a,{eventos:[passado],agora}).recomendacoes[0].codigo,'historico');
});
test('risco de estoque só com saldo confirmado e atualizado, não por falta de dado',()=>{
 const risco={...a,estoqueFisico:0};assert.equal(recomendar(risco,opts).recomendacoes[0].acao,'pausar');
 assert.notEqual(recomendar({...risco,capacidadeConfirmada:false},opts).recomendacoes[0].acao,'pausar');
 assert.notEqual(recomendar({...risco,capacidadeEm:'2020-01-01'},opts).recomendacoes[0].acao,'pausar');
});
test('ADS com ACOS alto gera diagnóstico, não mudança; custos ausentes destacados',()=>{
 const x={...a,custosValidados:false,metricas:{...a.metricas,adsGasto:400}};const r=recomendar(x,opts);
 assert.equal(r.recomendacoes[0].codigo,'ads_diagnostico');assert.equal(r.recomendacoes[0].acao,'investigar');assert.ok(r.pendencias.some(p=>p.includes('Custo real')));assert.equal(r.executavel,false);
});
test('métricas negativas, parciais, acumuladas, de variação e curta duração são insuficientes',()=>{
 for(const x of [{...a,metricas:{...a.metricas,visitas:-1}},{...a,metricas:{...a.metricas,completas:false}},{...a,metricas:{...a.metricas,escopo:'acumulado'}},{...a,variacao:'ABC'},{...a,metricas:{...a.metricas,de:'2026-12-24'}},{...a,metricas:{...a.metricas,ate:'2026-12-26'}}])assert.equal(recomendar(x,opts).recomendacoes[0].codigo,'historico');
});
test('triagem real não mistura contas, sobreposição explícita, máximo cinco exemplos',()=>{
 const linhas=Array.from({length:8},(_,i)=>({canal:'30',conta:'A',anuncio:String(i),pendencias:['sem produto vinculado','métricas ausentes']}));
 const r=triagemLeitura({linhas:[...linhas,{canal:'37',conta:'B',anuncio:'1',pendencias:['foto antiga']}]});
 assert.equal(r[0].cadastro,8);assert.equal(r[0].metricas,8);assert.equal(r[0].prioridades.length,5);assert.equal(r[1].sincronizacao,1);assert.equal(r[1].cadastro,0);
});
test('captura local persistente, idempotente, sem criar decisão; reenvio alterado rejeitado',()=>{
 const d=mkdtempSync(join(tmpdir(),'nox-observ-'));try{
 const p=join(d,'lab.sqlite');let db=abrirMemoria(p);const i=intencao();assert.ok(db.observar(i,0,agora).ok);assert.equal(db.ler().decisoes.length,0);assert.equal(db.observar(i,0,agora).repetida,true);assert.equal(db.observar({...i,motivo:'Alteração'},0,agora).conflito,true);assert.equal(db.observar(intencao({canal:'REAL'}),0,agora).ok,false);assert.equal(db.observar(intencao(),1,agora).conflito,true);db.fechar();db=abrirMemoria(p);assert.equal(db.observacoes().length,1);assert.equal(db.observacoes()[0].comparacao,'divergente');db.fechar();
 }finally{rmSync(d,{recursive:true,force:true});}
});
test('endpoint observador somente origem local, mantém memória de decisão intacta',async()=>{
 const s=await iniciarServidor({porta:0,caminho:':memory:'});try{const origin=new URL(s.url).origin,u=origin+'/api/observador',body=JSON.stringify({comando:intencao(),versao:0});
 assert.equal((await fetch(u,{method:'POST',headers:{Origin:'https://externo.test','Content-Type':'application/json'},body})).status,403);
 assert.equal((await fetch(u,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body})).status,200);
 assert.equal((await (await fetch(u)).json()).estado.length,1);
 assert.equal((await (await fetch(origin+'/api/memoria')).json()).estado.versao,0);
 assert.equal((await fetch(s.url+'observador.mjs')).status,200);
 }finally{await s.fechar();}
});
