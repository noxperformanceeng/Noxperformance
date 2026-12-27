// Inteligência comercial determinística, somente leitura. Nenhuma política de execução.
import {diaOperacional,contextoOperacional,avaliarJanela} from './operacao.mjs';
export const POLITICA_COMERCIAL=Object.freeze({versao:'comercial-demo-1',semanas:8,minVisitas:500,minUnidades:10,quedaRelativa:.20,quedaTaxaAbsoluta:.005,minGastoAds:50,acosAlvo:.02,acosTolerancia:.025,roasReferencia:30,maxPorFrente:3});
const num=x=>(typeof x==='number'||typeof x==='string'&&x.trim()!=='')&&Number.isFinite(Number(x))&&Number(x)>=0?Number(x):null;
const id=x=>String(x??'');
const chave=(c,i)=>JSON.stringify([id(c),id(i)]);
const somar=(xs,k)=>xs.reduce((s,x)=>s+x[k],0);
const mover=(dia,n)=>new Date(Date.parse(dia+'T12:00:00Z')+n*86400000).toISOString().slice(0,10);
export function semanasComerciais(agora=Date.now()){
  const hoje=diaOperacional(agora),d=new Date(hoje+'T12:00:00Z'),segunda=mover(hoje,-(d.getUTCDay()+6)%7);
  return Array.from({length:8},(_,i)=>mover(segunda,(i-8)*7));
}
function agregar(xs){
  const visitas=somar(xs,'visitas'),unidades=somar(xs,'unidades'),receita=somar(xs,'receita'),adsGasto=somar(xs,'adsGasto'),adsReceita=somar(xs,'adsReceita');
  if(![visitas,unidades,receita,adsGasto,adsReceita].every(Number.isFinite))return null;
  return {visitas,unidades,receita,adsGasto,adsReceita,taxa:visitas>0?unidades/visitas:null,acos:adsReceita>0?adsGasto/adsReceita:null,roas:adsGasto>0?adsReceita/adsGasto:null};
}
const registro=(r,semana,agora)=>{
  // Histórico finalizado presumido apenas quando a foto foi atualizada DEPOIS do fechamento civil da semana.
  const t=Date.parse(r.atualizado_em);
  if(!Number.isFinite(t)||t>agora||diaOperacional(t)<mover(semana,7)||r.situacao!=='active')return null;
  const m={visitas:num(r.visitas),unidades:num(r.vendas_qtd),receita:num(r.vendas_valor),adsGasto:num(r.ads_custo),adsReceita:num(r.ads_receita)};
  if(Object.values(m).some(x=>x===null)||!Number.isInteger(m.visitas)||!Number.isInteger(m.unidades)||m.visitas===0&&m.unidades>0||m.adsGasto===0&&m.adsReceita>0)return null;
  return m;
};
const variacao=(atual,antes)=>antes>0?(atual-antes)/antes:null;
const sinal=(codigo,frente,prioridade,titulo,motivo,evidencia,alternativa)=>({codigo,frente,prioridade,titulo,motivo,evidencia,alternativa,executavel:false});
function sinais(a,b){
  const p=POLITICA_COMERCIAL,r=[],dVis=variacao(b.visitas,a.visitas),dUni=variacao(b.unidades,a.unidades);
  const amostra=a.visitas>=p.minVisitas&&b.visitas>=p.minVisitas;
  const taxaCai=amostra&&a.unidades>=p.minUnidades&&a.taxa!==null&&b.taxa!==null&&a.taxa-b.taxa>=p.quedaTaxaAbsoluta&&b.taxa<=a.taxa*(1-p.quedaRelativa);
  if(taxaCai||b.visitas>=p.minVisitas&&b.unidades===0){
    const diferenca=taxaCai?Math.max(0,Math.floor(b.visitas*a.taxa-b.unidades)):null;
    r.push(sinal('conversao','conversao',1,'Investigar queda de unidades por visita','Revisar compatibilidade, título, fotos, descrição, oferta, estoque e experiência; preço não é causa presumida.',{taxaAnterior:a.taxa,taxaAtual:b.taxa,visitas:b.visitas,unidades:b.unidades,unidadesCenario:diferenca},'Testar melhoria de conteúdo antes de mexer no preço.'));
  }
  if(amostra&&dVis!==null&&dVis<=-p.quedaRelativa&&dUni!==null&&dUni<=-p.quedaRelativa&&!taxaCai&&b.taxa!==null&&a.taxa!==null&&a.unidades>=p.minUnidades&&b.taxa>=a.taxa*(1-p.quedaRelativa)){
    r.push(sinal('trafego','crescimento',1,'Recuperar visibilidade','Visitas e unidades caíram, sem deterioração relativa relevante da taxa de unidades por visita.',{quedaVisitas:dVis,quedaUnidades:dUni,unidadesPerdidas:a.unidades-b.unidades,visitas:b.visitas,taxaAtual:b.taxa},'Investigar indexação, qualidade do anúncio, demanda e disponibilidade.'));
  }
  if(amostra&&b.unidades>=p.minUnidades&&dUni!==null&&dUni>=p.quedaRelativa&&b.taxa!==null&&a.taxa!==null&&b.taxa>=a.taxa&&dVis!==null&&dVis<=p.quedaRelativa){
    r.push(sinal('demanda','crescimento',2,'Produto com demanda em evolução','Unidades aumentaram mesmo sem crescimento equivalente das visitas. Sinal para estudar expansão, não prova de potencial futuro.',{crescimentoUnidades:dUni,variacaoVisitas:dVis,taxaAtual:b.taxa,unidades:b.unidades,unidadesAdicionais:b.unidades-a.unidades},'Verificar capacidade, margem e cobertura antes de testar exposição.'));
  }
  if(b.adsGasto>=p.minGastoAds){
    if(b.adsReceita===0)r.push(sinal('ads_sem_receita','ads',1,'Investigar ADS sem receita atribuída','Gasto observado; receita atribuída zero. Conferir atraso de atribuição, termos e campanha antes de decidir.',{gasto:b.adsGasto,receitaAtribuida:b.adsReceita},'Auditar atribuição e segmentação; não presumir desperdício integral.'));
    else if(b.acos>p.acosTolerancia)r.push(sinal('ads_acos','ads',1,'Investigar ACOS acima da referência','Comparar gasto e receita atribuída; referência interna não equivale a margem de equilíbrio.',{gasto:b.adsGasto,receitaAtribuida:b.adsReceita,acos:b.acos,roas:b.roas,excessoReferencia:Math.max(0,b.adsGasto-b.adsReceita*p.acosTolerancia)},'Revisar campanhas e termos; não reduzir verba automaticamente.'));
    else if(b.roas>=p.roasReferencia&&b.unidades>=p.minUnidades&&amostra&&!taxaCai&&a.taxa!==null&&b.taxa!==null&&b.taxa>=a.taxa*(1-p.quedaRelativa))r.push(sinal('ads_eficiente','ads',2,'Estudar expansão controlada dos ADS','ROAS e ACOS observados favoráveis à referência; a atribuição não demonstra vendas incrementais.',{gasto:b.adsGasto,receitaAtribuida:b.adsReceita,acos:b.acos,roas:b.roas},'Só testar com custo, margem, capacidade, incrementalidade e calendário validados.'));
  }
  return r;
}
// Entrada: inventário consolidado e histórico bruto; não recebe decisões humanas ou memória.
export function analisarComercial({leitura,linhasHistorico=[],fontesHistorico={},linhasShopeeAds=[],fontesShopeeAds={},eventos=null,calendariosValidados=[],agora=Date.now()}){
  const semanas=semanasComerciais(agora),inicio=semanas[0],fim=mover(semanas[7],6);
  const grupos=new Map(),historico=new Map(),contas=new Map();
  for(const x of leitura?.linhas??[]){
    if(!id(x.canal)||!id(x.anuncio))continue;
    const c=contas.get(id(x.canal))??{canal:id(x.canal),conta:x.conta,plataforma:x.plataforma,anuncios:0,analisados:0,bloqueados:0,provisorios:0,semSinal:0,motivos:{},sinais:[]};contas.set(c.canal,c);
    const k=chave(x.canal,x.anuncio),g=grupos.get(k)??[];g.push(x);grupos.set(k,g);
  }
  for(const x of linhasHistorico){const k=chave(x.canal_id,x.item_id);if(!grupos.has(k)||!semanas.includes(x.semana))continue;const m=historico.get(k)??new Map(),v=m.get(x.semana)??[];v.push(x);m.set(x.semana,v);historico.set(k,m);}
  const bloquear=(c,m)=>{c.bloqueados++;c.motivos[m]=(c.motivos[m]??0)+1;};
  for(const [k,g] of grupos){
    const x=g[0],c=contas.get(id(x.canal));c.anuncios++;
    if(x.plataforma!=='mercado_livre'){bloquear(c,'Shopee: histórico periódico e ADS ainda não homologados');continue;}
    if(!['lida'].includes(fontesHistorico[c.canal]?.situacao)){bloquear(c,'Histórico da conta indisponível/incompleto');continue;}
    if(g.some(a=>!a.empresaId||!a.sku||a.situacao!=='ativo'||!Number.isFinite(Date.parse(a.situacaoEm))||Date.parse(a.situacaoEm)>agora||agora-Date.parse(a.situacaoEm)>86400000||!Array.isArray(a.pendencias)||a.pendencias.some(p=>/cadastro|produto|SKU|não revisado|empresa do canal/i.test(p)))||new Set(g.map(a=>id(a.empresaId))).size!==1||new Set(g.map(a=>id(a.variacao))).size!==g.length){bloquear(c,'Identidade, vínculo ou situação atual não validados');continue;}
    const valido=Array.isArray(eventos)&&calendariosValidados.includes(c.canal);
    // Uma exceção conhecida bloqueia o grupo inteiro, inclusive se o restante do calendário for desconhecido.
    if(Array.isArray(eventos)&&g.some(a=>contextoOperacional(a,eventos,agora).vigentes.length||contextoOperacional(a,eventos,agora).indeterminado||!avaliarJanela(a,eventos,inicio,fim,agora).comparavel)){bloquear(c,'Exceção operacional vigente ou na janela');continue;}
    const m=historico.get(k),sem=semanas.map(s=>m?.get(s)?.length===1?registro(m.get(s)[0],s,agora):null);
    if(sem.some(x=>!x)){bloquear(c,'Oito semanas fechadas únicas e válidas não confirmadas');continue;}
    const a=agregar(sem.slice(0,4)),b=agregar(sem.slice(4));if(!a||!b){bloquear(c,'Métricas inválidas');continue;}
    c.analisados++;if(!valido)c.provisorios++;
    const lista=sinais(a,b);if(!lista.length)c.semSinal++;
    for(const s of lista)c.sinais.push({...s,canal:c.canal,anuncio:x.anuncio,tituloAnuncio:x.titulo,skus:[...new Set(g.map(y=>y.sku))],qualidade:valido?'janela_sem_excecoes_registradas':'provisorio_calendario_nao_validado',acao:'investigar',bloqueios:['Custos e margem reais não homologados; nenhuma decisão financeira.',...(valido?[]:['Calendário não validado; confirmar antes de interpretar.'])]});
  }
  return {modo:'observador',politica:POLITICA_COMERCIAL.versao,executavel:false,janelas:{anterior:{de:inicio,ate:mover(semanas[3],6)},atual:{de:semanas[4],ate:fim}},contas:[...contas.values()].map(c=>{
    const grupos={crescimento:[],conversao:[],ads:[]};
    for(const s of c.sinais)grupos[s.frente].push(s);
    const frentes=Object.fromEntries(Object.entries(grupos).map(([k,v])=>[k,{total:v.length,prioridades:v.sort((a,b)=>a.prioridade-b.prioridade||impacto(b)-impacto(a)||a.anuncio.localeCompare(b.anuncio)||a.codigo.localeCompare(b.codigo)).slice(0,POLITICA_COMERCIAL.maxPorFrente)}]));
    const {sinais:_,...resumo}=c;return {...resumo,frentes,adsConta:c.plataforma==='shopee'?analisarAdsShopee(c,{linhasShopeeAds,fontesShopeeAds,semanas,eventos,calendariosValidados,agora}):null};
  })};
}

// Ordena apenas dentro da mesma frente: ADS por gasto observado; demais por unidades observadas ou cenário.
function impacto(s){return s.frente==='ads'?s.evidencia.gasto??0:s.evidencia.unidadesCenario??s.evidencia.unidadesPerdidas??s.evidencia.unidadesAdicionais??s.evidencia.unidades??0;}
function analisarAdsShopee(c,{linhasShopeeAds,fontesShopeeAds,semanas,eventos,calendariosValidados,agora}){
  const falha=motivo=>({situacao:'bloqueado',motivo,executavel:false});
  if(fontesShopeeAds[c.canal]?.situacao!=='lida')return falha('Histórico diário de ADS da conta não confirmado.');
  const de=semanas[0],ate=mover(semanas[7],6),a={canal:c.canal,sku:''};
  if(Array.isArray(eventos)&&(contextoOperacional(a,eventos,agora).vigentes.length||!avaliarJanela(a,eventos,de,ate,agora).comparavel))return falha('Exceção operacional vigente ou na janela.');
  const dias=Array.from({length:56},(_,i)=>mover(de,i)),m=new Map();
  for(const x of linhasShopeeAds){if(id(x.canal_id)!==c.canal||!dias.includes(x.dia))continue;const l=m.get(x.dia)??[];l.push(x);m.set(x.dia,l);}
  const rows=dias.map(d=>{const l=m.get(d);if(l?.length!==1)return null;const x=l[0],t=Date.parse(x.atualizado_em),g=num(x.gasto),v=num(x.vendas);
    if(!Number.isFinite(t)||t>agora||diaOperacional(t)<=d||g===null||v===null||g===0&&v>0)return null;return {g,v};});
  if(rows.some(x=>!x))return falha('56 dias fechados, únicos e válidos não confirmados.');
  const resumo=l=>{const gasto=somar(l,'g'),vendas=somar(l,'v');return {gasto,vendas,acos:vendas>0?gasto/vendas:null,roas:gasto>0?vendas/gasto:null};};
  const anterior=resumo(rows.slice(0,28)),atual=resumo(rows.slice(28));
  if(![anterior.gasto,anterior.vendas,atual.gasto,atual.vendas].every(Number.isFinite))return falha('Valores inválidos.');
  const valido=Array.isArray(eventos)&&calendariosValidados.includes(c.canal);
  const alerta=atual.gasto>=POLITICA_COMERCIAL.minGastoAds&&(atual.vendas===0||atual.acos>POLITICA_COMERCIAL.acosTolerancia);
  return {situacao:valido?'janela_sem_excecoes_registradas':'provisorio_calendario_nao_validado',escopo:'conta',anterior,atual,executavel:false,titulo:alerta?'Revisar eficiência e atribuição de ADS da conta':'Monitorar ADS da conta',motivo:'Valores informados pela tabela de ADS; validar definição de receita atribuída. Nenhuma atribuição por anúncio, aumento ou redução de verba. Confirmar férias e custos antes de interpretar.'};
}
