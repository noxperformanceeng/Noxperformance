import test from 'node:test';
import assert from 'node:assert/strict';
import { registrarEvento, encerrarEvento, cancelarEvento, diaOperacional, situacaoEvento, contextoOperacional, guardaOperacional, avaliarJanela } from './operacao.mjs';
import { propor, decidir } from './decisoes.mjs';
const agora=Date.parse('2026-12-26T15:00:00Z');
const a={canal:'SHOPEE-DEMO',anuncio:'X',sku:'KIT-A',variacao:'',vinculoValidado:true,produtoAtivo:true,atualizadoEm:new Date(agora-1000).toISOString(),situacao:'ativo',estoque:3,estoqueFisico:5,prazo:2,preco:100,ads:10,promocao:null,custosValidados:true,custo:40,taxasPct:.2,ultimoReajusteEm:new Date(agora-8*86400000).toISOString()};
const e=(extra={})=>registrarEvento({tipo:'ferias',escopo:'canal',referencia:a.canal,inicio:'2026-12-20',fimPrevisto:'2026-12-26',motivo:'Pausa planejada na expedição',agora,...extra}).evento;
const req=(extra={})=>propor({anuncio:a,tipo:'prazo',valor:3,motivo:'Atraso confirmado pela produção',modo:'supervisionado',agora,eventos:[],...extra});
test('calendário usa data civil SP e valida intervalo real',()=>{
 assert.equal(diaOperacional(Date.parse('2026-12-27T02:59:59Z')),'2026-12-26');
 assert.equal(diaOperacional(Date.parse('2026-12-27T03:00:00Z')),'2026-12-27');
 assert.equal(registrarEvento({tipo:'ferias',escopo:'global',inicio:'2026-02-30',motivo:'Motivo suficiente',agora}).ok,false);
 assert.equal(registrarEvento({tipo:'ferias',escopo:'global',inicio:'2026-12-26',fimPrevisto:'2026-12-25',motivo:'Motivo suficiente',agora}).ok,false);
});
test('apenas diretor registra exceção e conta precisa de referência',()=>{
 assert.equal(registrarEvento({tipo:'ferias',escopo:'canal',referencia:'',inicio:'2026-12-26',motivo:'Motivo suficiente',agora}).ok,false);
 assert.equal(registrarEvento({tipo:'ferias',escopo:'global',inicio:'2026-12-26',motivo:'Motivo suficiente',papel:'operador',agora}).ok,false);
});
test('férias restritas à própria conta; outra conta continua normal',()=>{
 const ev=e();assert.equal(contextoOperacional(a,[ev],agora).vigentes.length,1);
 assert.equal(contextoOperacional({...a,canal:'ML-DEMO'},[ev],agora).vigentes.length,0);
 assert.ok(req({tipo:'preco',valor:103,anuncio:{...a,canal:'ML-DEMO'},eventos:[ev]}).ok);
});
test('escopos globais e SKU podem se sobrepor sem liberar bloqueio',()=>{
 const feriado=e({tipo:'feriado',escopo:'global'}),atraso=e({tipo:'atraso_producao',escopo:'sku',referencia:'kit-a'});
 assert.equal(contextoOperacional(a,[feriado,atraso],agora).vigentes.length,2);
 assert.equal(contextoOperacional({...a,sku:'OUTRO'},[feriado,atraso],agora).vigentes.length,1);
 assert.equal(contextoOperacional({...a,sku:null},[atraso],agora).indeterminado,true);
});
test('exceção bloqueia preço, promoção, reativação e aumentos de demanda',()=>{
 const eventos=[e()];for(const [tipo,valor] of [['preco',103],['promocao',90],['reativar',null],['ads',15],['estoque',4],['prazo',1]])assert.equal(req({tipo,valor,eventos}).ok,false,tipo);
});
test('ações protetivas supervisionadas exigem aprovação do diretor',()=>{
 const eventos=[e()];for(const [tipo,valor] of [['pausar',null],['ads',5],['estoque',1],['prazo',4]]){
  const r=req({tipo,valor,eventos});assert.ok(r.ok,tipo);assert.equal(r.decisao.exige,'diretor');
  assert.equal(decidir(r.decisao,{acao:'aprovar',papel:'operador',eventos,agora}).ok,false);
  assert.ok(decidir(r.decisao,{acao:'aprovar',papel:'diretor',eventos,agora}).ok);
 }
 assert.equal(req({tipo:'pausar',modo:'simulador',eventos}).ok,false);
});
test('fim previsto vencido não libera ação nem dispensa confirmação',()=>{
 const ev=e(),depois=Date.parse('2026-12-27T15:00:00Z');
 assert.equal(situacaoEvento(ev,depois),'retomada_pendente');
 assert.equal(guardaOperacional({anuncio:a,tipo:'preco',valor:103,modo:'supervisionado',eventos:[ev],agora:depois}).erros.length>0,true);
 assert.equal(encerrarEvento(ev,{papel:'diretor',confirmado:false,motivo:'Retomada conferida',agora:depois}).ok,false);
 const encerrado=encerrarEvento(ev,{papel:'diretor',confirmado:true,motivo:'Retomada conferida',agora:depois});
 assert.ok(encerrado.ok);assert.equal(situacaoEvento(encerrado.evento,depois),'encerrado');
 assert.equal(contextoOperacional(a,[encerrado.evento],depois).vigentes.length,0);
});
test('prazo indeterminado continua ativo; evento futuro não bloqueia antes do início',()=>{
 const ev=e({fimPrevisto:null}),futuro=e({inicio:'2026-12-28',fimPrevisto:null});
 assert.equal(situacaoEvento(ev,Date.parse('2027-02-01T15:00:00Z')),'ativo');
 assert.equal(situacaoEvento(futuro,agora),'programado');
 assert.ok(req({tipo:'preco',valor:103,eventos:[futuro]}).ok);
 const cancel=cancelarEvento(futuro,{papel:'diretor',motivo:'Feriado foi cancelado',agora});assert.ok(cancel.ok);
 assert.equal(situacaoEvento(cancel.evento,agora),'encerrado');
});
test('aprovação antiga exige nova decisão se a exceção mudou, inclusive se já encerrou',()=>{
 const d=req().decisao;const ev=e();
 assert.equal(decidir(d,{acao:'aprovar',papel:'diretor',eventos:[ev],agora}).ok,false);
 assert.equal(decidir(d,{acao:'aprovar',papel:'diretor',agora}).ok,false);
 const enc=encerrarEvento(ev,{papel:'diretor',confirmado:true,motivo:'Retomada conferida',agora}).evento;
 assert.equal(decidir(d,{acao:'aprovar',papel:'diretor',eventos:[enc],agora}).ok,false);
});
test('períodos excepcionais não viram referência comercial durante ou depois da retomada',()=>{
 const ev=e(),depois=Date.parse('2026-12-27T15:00:00Z');
 const enc=encerrarEvento(ev,{papel:'diretor',confirmado:true,motivo:'Retomada conferida',agora:depois}).evento;
 assert.equal(avaliarJanela(a,[enc],'2026-12-19','2026-12-25',depois).comparavel,false);
 assert.equal(avaliarJanela(a,[enc],'2026-12-10','2026-12-19',depois).comparavel,true);
 assert.equal(avaliarJanela(a,[enc],'2026-12-27','2026-12-28',depois).comparavel,false);
 assert.equal(req({tipo:'ads',valor:5,janelaAnalise:{de:'2026-12-21',ate:'2026-12-25'},eventos:[ev]}).ok,false);
 assert.ok(req({tipo:'ads',valor:5,eventos:[ev]}).ok); // proteção manual, não inferida de métrica anômala
});
