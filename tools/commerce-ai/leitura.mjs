import {semanasComerciais} from './comercial.mjs';
// Consulta de dados já sincronizados no ERP. Somente GET; sem RPC, Edge Functions, autenticação ou escrita.
const PROJETO = 'https://qijeqdfhwwruhoruvvgb.supabase.co';
const FONTES = Object.freeze({
  auditEncargos:{tabela:'encargos_tipos',campos:'id,plataforma,codigo,categoria_financeira_id,revisado_em',ordem:'id'},
  auditFiscal:{tabela:'impostos_mes',campos:'empresa_id,competencia,faltando',ordem:'empresa_id,competencia'},
  auditMLContas:{tabela:'ml_contas',campos:'canal_id,ml_user_id',ordem:'canal_id'},
  auditMLEventos:{tabela:'ml_eventos',campos:'id,ml_user_id,recebido_em,processado_em',ordem:'id'},
  canais: { tabela:'canais_venda', campos:'id,nome,plataforma,empresa_id,situacao', ordem:'id', filtros:{plataforma:'in.(mercado_livre,shopee)'} },
  estruturaIndustrial:{tabela:'produto_estrutura',campos:'id,produto_id,componente_id,quantidade,opcional,ativo,compra_obrigatoria',ordem:'id'},
  produtosIndustrial:{tabela:'produtos',campos:'id,codigo,unidade,situacao,tipo',ordem:'id'},
  usinagemIndustrial:{tabela:'produto_usinagem',campos:'produto_id,comprimento_mm,perda_mm,preco_servico,material_produto_id',ordem:'produto_id'},
  movimentosIndustrial:{tabela:'estoque_movimentos',campos:'id,produto_id,data,tipo,quantidade,unidade,custo_unitario,pedido_compra_id,nfe_entrada_id',ordem:'id'},
  notasIndustrial:{tabela:'nfe_entrada',campos:'id,empresa_id,pedido_compra_id,situacao,situacao_sefaz',ordem:'id'},
  pedidosIndustrial:{tabela:'pedidos_compra',campos:'id,empresa_id,situacao',ordem:'id'},
  empresasCustos: {tabela:'empresas',campos:'id,regime,ativa',ordem:'id'},
  produtosCustos: {tabela:'produtos',campos:'id,custo_referencia,custo_referencia_em',ordem:'id'},
  anuncios: { tabela:'anuncios', campos:'id,canal_id,anuncio_id,variacao_id,sku,titulo,produto_id,situacao,revisado_em,atualizado_em', ordem:'id' },
  produtos: { tabela:'produtos', campos:'id,codigo,descricao,situacao', ordem:'id' },
  ml: { tabela:'ml_itens', campos:'canal_id,item_id,titulo,situacao,atualizado_em', ordem:'canal_id,item_id' },
  mlSemana: { tabela:'ml_anuncio_semana', campos:'canal_id,item_id,semana,preco,situacao,visitas,vendas_qtd,vendas_valor,ads_custo,ads_receita,atualizado_em', ordem:'canal_id,item_id,semana', data:'semana' },
  mlHistorico: {tabela:'ml_anuncio_semana',campos:'canal_id,item_id,semana,situacao,visitas,vendas_qtd,vendas_valor,ads_custo,ads_receita,atualizado_em',ordem:'canal_id,item_id,semana'},
  shopeeAdsHistorico: {tabela:'shopee_ads_dia',campos:'canal_id,dia,gasto,vendas,atualizado_em',ordem:'canal_id,dia'},
  full: { tabela:'ml_full_estoque', campos:'canal_id,item_id,variacao_id,preco,situacao,disponivel,estoque_anuncio,ativo,atualizado_em', ordem:'canal_id,item_id,variacao_id' },
  shopee: { tabela:'shopee_item_dia', campos:'canal_id,item_id,dia,titulo,preco,situacao,visitas_total,vendas_total,atualizado_em', ordem:'canal_id,dia,item_id', data:'dia' }
});
export function selecaoConhecida(tabela,campos){return Object.values(FONTES).some(f=>f.tabela===tabela&&f.campos===campos);}
const diasAntes = (agora,dias)=>new Date(agora-dias*86400000).toISOString().slice(0,10);
const num = x => x===null||x===undefined||x===''||!Number.isFinite(Number(x))?null:Number(x);
const id = x => String(x??'');
const chave = (c,i,v='')=>JSON.stringify([id(c),id(i),id(v)]);
const dataMs = x=>Number.isFinite(Date.parse(x))?Date.parse(x):-Infinity;
const sku = s => String(s??'').trim().toUpperCase();
const diaSP = agora => new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(agora));
function segundaSP(agora){
  const d=new Date(diaSP(agora)+'T12:00:00Z');d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);return d.toISOString().slice(0,10);
}
const recente=(d,agora)=>dataMs(d)<=agora&&agora-dataMs(d)<=86400000;
function diagnosticarShopee(linhas){
  const ultimas=new Map(), series=new Map(), quedas=new Set();
  for(const x of linhas??[]){
    const c=id(x.canal_id),k=chave(c,x.item_id);
    if(typeof x.dia==='string'&&x.dia>(ultimas.get(c)??''))ultimas.set(c,x.dia);
    const a=series.get(k)??[];a.push(x);series.set(k,a);
  }
  for(const [k,a] of series){
    a.sort((x,y)=>String(x.dia).localeCompare(String(y.dia)));
    for(let i=1;i<a.length;i++){
      const antes=num(a[i-1].visitas_total),depois=num(a[i].visitas_total);
      if(antes!==null&&depois!==null&&depois<antes){quedas.add(k);break;}
    }
  }
  return {ultimas,quedas};
}
export const PAPEL_OBSERVADOR="nox_observer_readonly";
export function validarToken(token, agora, identidade=null) {
  try {
    const partes=token.split('.');
    if(partes.length!==3)throw Error();
    const payload=JSON.parse(atob(partes[1].replace(/-/g,'+').replace(/_/g,'/')));
    if(payload.role!==(identidade?PAPEL_OBSERVADOR:'authenticated')||identidade&&payload.sub!==identidade.sub||payload.is_anonymous===true||payload.iss!==PROJETO+'/auth/v1'||!Number.isFinite(payload.exp)||payload.exp*1000<=agora)throw Error();
  } catch { throw new Error('Use apenas um token de sessão vigente do usuário autenticado deste ERP; nunca uma chave de serviço.'); }
}
// O JWT é validado de verdade pelo Supabase. O teste local só impede configuração indevida.
// fetchFn existe para testes: nenhum endpoint pode ser fornecido pelo usuário.
export async function consultar({token, chavePublica, agora=Date.now(), fetchFn=fetch, tamanhoPagina=500, maxPaginas=24, sinal, historicoComercial=false,diagnosticoCustos=false,produtoIndustrial=null,auditoriaERP=false,contasPermitidas=null,identidadeObservador=null}) {
  validarToken(token,agora,identidadeObservador);
  if(identidadeObservador&&(!identidadeObservador.sub||!Array.isArray(identidadeObservador.escopo)||identidadeObservador.escopo.length!==3||!contasPermitidas))throw Error('Identidade exclusiva exige manifesto de escopo.');
  if(typeof chavePublica!=='string'||!chavePublica.startsWith('sb_publishable_')) throw new Error('Chave pública do projeto inválida.');
  if(!Number.isInteger(tamanhoPagina)||tamanhoPagina<1||tamanhoPagina>500||!Number.isInteger(maxPaginas)||maxPaginas<1||maxPaginas>24)throw Error('Limite de paginação inválido.');
  const dados={}, fontes={};
  async function ler(nome, filtroExtra={}) {
    if(sinal?.aborted)throw Error("Consulta cancelada.");
    const f=FONTES[nome];const linhas=[];
    try {
      for(let p=0;p<maxPaginas;p++){
        const u=new URL(PROJETO+'/rest/v1/'+f.tabela);
        u.searchParams.set('select',f.campos);
        u.searchParams.set('order',f.ordem);
        u.searchParams.set('limit',String(tamanhoPagina));
        u.searchParams.set('offset',String(linhas.length));
        for(const [k,v] of Object.entries({...f.filtros,...filtroExtra}))u.searchParams.set(k,v);
        if(f.data)u.searchParams.set(f.data,'gte.'+diasAntes(agora,nome==='shopee'?3:14));
        const r=await fetchFn(u.toString(),{method:'GET',headers:{apikey:chavePublica,Authorization:'Bearer '+token,Accept:'application/json'},cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal:sinal});
        if(!r.ok)throw Error('HTTP '+r.status);
        const lote=await r.json();
        if(!Array.isArray(lote)||lote.length>tamanhoPagina)throw Error('Resposta inesperada');
        linhas.push(...lote);
        if(lote.length<tamanhoPagina){dados[nome]=linhas;fontes[nome]={situacao:linhas.length?'lida':'vazia',linhas:linhas.length};return;}
      }
      // Não interpretar catálogo truncado como completo.
      dados[nome]=[];fontes[nome]={situacao:'incompleta',linhas:linhas.length};
    }catch(e){if(sinal?.aborted)throw Error("Consulta cancelada.");dados[nome]=[];fontes[nome]={situacao:'indisponivel',linhas:0,erro:/^HTTP \d+$/.test(e.message)?e.message:'Falha de leitura'};}
  }
  if(contasPermitidas!==null&&(!Array.isArray(contasPermitidas)||contasPermitidas.length!==3||new Set(contasPermitidas.map(id)).size!==3||contasPermitidas.some(x=>!/^\d+$/.test(id(x)))))throw Error('Escopo de contas inválido.');
  await ler('canais',contasPermitidas?{id:'in.('+contasPermitidas.map(id).join(',')+')'}:{});
  // A identidade da conta vem do canal existente no ERP, nunca de nomes inferidos.
  const canais=(dados.canais??[]).filter(c=>['mercado_livre','shopee'].includes(c.plataforma)&&/^\d+$/.test(id(c.id)));
  if(contasPermitidas&&(fontes.canais.situacao!=='lida'||dados.canais.length!==3||canais.length!==3||new Set(canais.map(c=>id(c.id))).size!==3||canais.some(c=>!contasPermitidas.map(id).includes(id(c.id))||!/^\d+$/.test(id(c.empresa_id)))||new Set(canais.map(c=>id(c.empresa_id))).size!==2||canais.filter(c=>c.plataforma==='mercado_livre').length!==2||canais.filter(c=>c.plataforma==='shopee').length!==1)){fontes.canais={situacao:'incompleta',linhas:0};dados.canais=[];return {dados,fontes,consultadoEm:new Date(agora).toISOString()};}
  if(identidadeObservador&&canais.some(c=>!identidadeObservador.escopo.some(e=>id(e.canal)===id(c.id)&&id(e.empresa)===id(c.empresa_id)&&e.plataforma===c.plataforma))){fontes.canais={situacao:'incompleta',linhas:0};dados.canais=[];return {dados,fontes,consultadoEm:new Date(agora).toISOString()};}
  if(!canais.length)return {dados,fontes,consultadoEm:new Date(agora).toISOString()};
  const filtros=(lista)=>({canal_id:'in.('+lista.map(c=>id(c.id)).join(',')+')'});
  const ml=canais.filter(c=>c.plataforma==='mercado_livre'), shopee=canais.filter(c=>c.plataforma==='shopee');
  await ler('anuncios',filtros(canais));
  // Apenas produtos vinculados: consulta em lotes pequenos, sem trazer cadastro inteiro.
  const produtos=[...new Set((dados.anuncios??[]).map(a=>id(a.produto_id)).filter(x=>/^\d+$/.test(x)))];
  const lista=[];let falha=false;
  if(produtos.length>4000){fontes.produtos={situacao:'incompleta',linhas:0};dados.produtos=[];}
  else if(!produtos.length){fontes.produtos={situacao:'vazia',linhas:0};dados.produtos=[];}
  else {
    for(let i=0;i<produtos.length;i+=100){
      await ler('produtos',{id:'in.('+produtos.slice(i,i+100).join(',')+')'});
      if(!['lida','vazia'].includes(fontes.produtos.situacao)){falha=true;break;}
      lista.push(...dados.produtos);
    }
    dados.produtos=falha?[]:lista;fontes.produtos={situacao:falha?'indisponivel':lista.length?'lida':'vazia',linhas:falha?0:lista.length};
  }
  for(const nome of ['ml','mlSemana','full'])if(ml.length)await ler(nome,filtros(ml));
  if(shopee.length)await ler('shopee',filtros(shopee));
  let custos=null;
  if(diagnosticoCustos===true){
    const empresas=[...new Set(canais.map(c=>id(c.empresa_id)).filter(x=>/^\d+$/.test(x)))];
    if(empresas.length)await ler('empresasCustos',{id:'in.('+empresas.join(',')+')'});
    const refs=[];let falha=produtos.length>4000;
    if(!falha)for(let i=0;i<produtos.length;i+=100){
      const lote=produtos.slice(i,i+100);
      await ler('produtosCustos',{id:'in.('+lote.join(',')+')'});
      if(!['lida','vazia'].includes(fontes.produtosCustos.situacao)||dados.produtosCustos.some(x=>!lote.includes(id(x.id)))){falha=true;break;}
      refs.push(...dados.produtosCustos);
    }
    custos={empresas:(dados.empresasCustos??[]).filter(x=>empresas.includes(id(x.id))),referencias:falha?[]:refs,fontes:{empresas:fontes.empresasCustos??{situacao:'vazia'},referencias:{situacao:falha?'incompleta':refs.length?'lida':'vazia'}}};
    delete dados.empresasCustos;delete fontes.empresasCustos;delete dados.produtosCustos;delete fontes.produtosCustos;
  }
  let auditoria=null;
  if(auditoriaERP===true){
    const fontesAudit={},encargos=[],fiscal=[],eventos=[];
    const empresas=[...new Set(canais.map(c=>id(c.empresa_id)).filter(x=>/^\d+$/.test(x)))];
    await ler('auditEncargos');fontesAudit.encargos=fontes.auditEncargos;if(fontes.auditEncargos.situacao==='lida')encargos.push(...dados.auditEncargos);
    if(empresas.length){await ler('auditFiscal',{empresa_id:'in.('+empresas.join(',')+')',competencia:'gte.'+diasAntes(agora,180)});fontesAudit.fiscal=fontes.auditFiscal;if(fontes.auditFiscal.situacao==='lida'&&dados.auditFiscal.every(x=>empresas.includes(id(x.empresa_id))))fiscal.push(...dados.auditFiscal);else if(fontes.auditFiscal.situacao==='lida')fontesAudit.fiscal={situacao:'incompleta'};}
    if(ml.length){
      await ler('auditMLContas',filtros(ml));fontesAudit.mlContas=fontes.auditMLContas;
      for(const c of ml){
        const matches=(dados.auditMLContas??[]).filter(x=>id(x.canal_id)===id(c.id)),m=matches[0],uid=id(m?.ml_user_id);
        if(fontes.auditMLContas.situacao!=='lida'||matches.length!==1||!/^\d+$/.test(uid)||(dados.auditMLContas??[]).filter(x=>id(x.ml_user_id)===uid).length!==1||!c.empresa_id){
          eventos.push({canal:id(c.id),empresaId:c.empresa_id??null,situacao:'indisponivel'});continue;
        }
        await ler('auditMLEventos',{ml_user_id:'eq.'+uid,processado_em:'is.null',recebido_em:'lt.'+new Date(agora-7200000).toISOString()});
        const f=fontes.auditMLEventos,rows=dados.auditMLEventos??[],ok=f.situacao==='lida'&&rows.every(x=>id(x.ml_user_id)===uid&&x.processado_em===null&&Number.isFinite(Date.parse(x.recebido_em))&&Date.parse(x.recebido_em)<agora-7200000)&&new Set(rows.map(x=>id(x.id))).size===rows.length;
        fontesAudit['mlEventos:'+id(c.id)]=ok?f:{situacao:f.situacao==='lida'?'incompleta':f.situacao};
        eventos.push({canal:id(c.id),empresaId:c.empresa_id,situacao:ok?'lida':fontesAudit['mlEventos:'+id(c.id)].situacao,antigos:ok?rows.length:null,verificacaoCompleta:false});
      }
    }
    auditoria={fontes:fontesAudit,encargos,fiscal,eventos};
    for(const n of ['auditEncargos','auditFiscal','auditMLContas','auditMLEventos']){delete dados[n];delete fontes[n];}
  }
  let industrial=null;
  if(produtoIndustrial!==null&&produtoIndustrial!==''){
    const raiz=id(produtoIndustrial),vinculos=(dados.anuncios??[]).filter(x=>id(x.produto_id)===raiz);
    const cs=new Set(vinculos.map(x=>id(x.canal_id))),empresas=[...new Set(canais.filter(c=>cs.has(id(c.id))).map(c=>id(c.empresa_id)).filter(x=>/^\d+$/.test(x)))];
    const ids=new Set([raiz]),estrutura=[],ps=[],movimentos=[],notas=[],pedidos=[],usinagem=[];
    let completo=/^\d+$/.test(raiz)&&vinculos.length>0&&empresas.length>0,frente=[raiz];
    const good=nome=>['lida','vazia'].includes(fontes[nome]?.situacao);
    const limparFontes=['estruturaIndustrial','produtosIndustrial','usinagemIndustrial','movimentosIndustrial','notasIndustrial','pedidosIndustrial'];
    // Uma raiz vinculada, no máximo 100 produtos, 8 níveis, consulta somente GET.
    for(let nivel=0;completo&&frente.length;nivel++){
      if(nivel>=8){completo=false;break;}
      await ler('estruturaIndustrial',{produto_id:'in.('+frente.join(',')+')',ativo:'eq.true'});
      if(!good('estruturaIndustrial')||dados.estruturaIndustrial.some(x=>!frente.includes(id(x.produto_id))||!/^\d+$/.test(id(x.componente_id)))){completo=false;break;}
      estrutura.push(...dados.estruturaIndustrial);const prox=[];
      for(const x of dados.estruturaIndustrial){const k=id(x.componente_id);if(!ids.has(k)){ids.add(k);prox.push(k);}}
      if(ids.size>100||estrutura.length>512){completo=false;break;}frente=prox;
    }
    let fonteMovimentos='indisponivel';
    if(completo){
      const all=[...ids],f={id:'in.('+all.join(',')+')'};
      await ler('produtosIndustrial',f);
      if(!good('produtosIndustrial')||dados.produtosIndustrial.length!==all.length||new Set(dados.produtosIndustrial.map(x=>id(x.id))).size!==all.length||dados.produtosIndustrial.some(x=>!ids.has(id(x.id))))completo=false;else ps.push(...dados.produtosIndustrial);
      if(completo){
        await ler('usinagemIndustrial',{produto_id:'in.('+all.join(',')+')'});
        if(good('usinagemIndustrial')&&dados.usinagemIndustrial.every(x=>ids.has(id(x.produto_id))))usinagem.push(...dados.usinagemIndustrial);else completo=false;
        await ler('movimentosIndustrial',{produto_id:'in.('+all.join(',')+')',tipo:'eq.entrada_compra',data:'gte.'+diasAntes(agora,180)});
        fonteMovimentos=fontes.movimentosIndustrial.situacao;
        if(good('movimentosIndustrial')&&dados.movimentosIndustrial.every(x=>ids.has(id(x.produto_id))&&x.tipo==='entrada_compra'))movimentos.push(...dados.movimentosIndustrial);else completo=false;
        for(const [nome,field,destino] of [['notasIndustrial','nfe_entrada_id',notas],['pedidosIndustrial','pedido_compra_id',pedidos]]){
          const docs=[...new Set(movimentos.map(x=>id(x[field])).filter(x=>/^\d+$/.test(x)))];
          if(docs.length>500){completo=false;break;}
          for(let i=0;i<docs.length;i+=100){const lote=docs.slice(i,i+100);
            await ler(nome,{id:'in.('+lote.join(',')+')',empresa_id:'in.('+empresas.join(',')+')'});
            if(!good(nome)||dados[nome].some(x=>!lote.includes(id(x.id))||!empresas.includes(id(x.empresa_id)))){completo=false;break;}
            destino.push(...dados[nome]);
          }
        }
      }
    }
    industrial={raiz,empresas,produtos:ps,estrutura,movimentos,notas,pedidos,usinagem,completo,fonteMovimentos};
    for(const n of limparFontes){delete dados[n];delete fontes[n];}
  }
  let comercial=null;
  if(historicoComercial===true){
    const semanas=semanasComerciais(agora),fontesHistorico={},fontesShopeeAds={},linhasHistorico=[],linhasShopeeAds=[];
    // Dois blocos de quatro semanas por conta, cap de paginação mantido; falha não vira zero.
    for(const c of ml){
      const lote=[];let status='lida';
      for(const ss of [semanas.slice(0,4),semanas.slice(4)]){
        await ler('mlHistorico',{canal_id:'eq.'+id(c.id),semana:'in.('+ss.join(',')+')'});
        if(fontes.mlHistorico.situacao!=='lida'){status=fontes.mlHistorico.situacao;break;}
        if(dados.mlHistorico.some(x=>id(x.canal_id)!==id(c.id)||!ss.includes(x.semana))){status='incompleta';break;}
        lote.push(...dados.mlHistorico);
      }
      fontesHistorico[id(c.id)]={situacao:status,linhas:status==='lida'?lote.length:0};
      if(status==='lida')linhasHistorico.push(...lote);
    }
    const dias=Array.from({length:56},(_,i)=>new Date(Date.parse(semanas[0]+'T12:00:00Z')+i*86400000).toISOString().slice(0,10));
    for(const c of shopee){
      await ler('shopeeAdsHistorico',{canal_id:'eq.'+id(c.id),dia:'in.('+dias.join(',')+')'});
      const ok=fontes.shopeeAdsHistorico.situacao==='lida'&&dados.shopeeAdsHistorico.every(x=>id(x.canal_id)===id(c.id)&&dias.includes(x.dia));
      fontesShopeeAds[id(c.id)]={situacao:ok?'lida':fontes.shopeeAdsHistorico.situacao==='lida'?'incompleta':fontes.shopeeAdsHistorico.situacao};
      if(ok)linhasShopeeAds.push(...dados.shopeeAdsHistorico);
    }
    delete dados.mlHistorico;delete fontes.mlHistorico;delete dados.shopeeAdsHistorico;delete fontes.shopeeAdsHistorico;
    comercial={linhasHistorico,fontesHistorico,linhasShopeeAds,fontesShopeeAds};
  }
  return {dados,fontes,comercial,custos,industrial,auditoria,consultadoEm:new Date(agora).toISOString()};
}
function maisRecente(l,campos,por){
  const m=new Map();
  for(const x of l??[]){
    const k=chave(x.canal_id,x.item_id,por==='variacao'?x.variacao_id:'');
    const ant=m.get(k);
    const dt=campos.map(c=>dataMs(x[c]));const antes=campos.map(c=>dataMs(ant?.[c]));
    if(!ant||dt.some((v,i)=>v>antes[i]&&dt.slice(0,i).every((p,j)=>p===antes[j])))m.set(k,x);
  }return m;
}
const estado = (p,s) => p==='mercado_livre'?({active:'ativo',paused:'pausado',closed:'encerrado',under_review:'em revisão'}[s]??null):({NORMAL:'ativo',UNLIST:'não listado',BANNED:'bloqueado',DELETED:'excluído'}[s]??null);
export function consolidar({dados={},fontes={},consultadoEm}, agora=Date.parse(consultadoEm)){
  if(!Number.isFinite(agora))throw Error('Data de consulta inválida.');
  const canais=new Map((dados.canais??[]).filter(x=>['mercado_livre','shopee'].includes(x.plataforma)).map(c=>[id(c.id),c]));
  const produtos=new Map((dados.produtos??[]).map(p=>[id(p.id),p]));
  const ml=maisRecente(dados.ml,['atualizado_em']);
  const sem=maisRecente(dados.mlSemana,['semana','atualizado_em']);
  const ful=maisRecente(dados.full,['atualizado_em'],'variacao');
  const sh=maisRecente(dados.shopee,['dia','atualizado_em']);
  const diagnostico=diagnosticarShopee(dados.shopee);const semanaAtual=segundaSP(agora);
  const cad=new Map();
  for(const a of dados.anuncios??[])if(canais.has(id(a.canal_id)))cad.set(chave(a.canal_id,a.anuncio_id,a.variacao_id),a);
  const itensCadastrados=new Set([...cad.values()].map(a=>chave(a.canal_id,a.anuncio_id)));
  const itensComVariacao=new Set([...ful.values()].filter(f=>id(f.variacao_id)).map(f=>chave(f.canal_id,f.item_id)));
  for(const x of [...ml.values(),...sem.values(),...sh.values(),...ful.values()]){
    if(!canais.has(id(x.canal_id)))continue;
    const k=chave(x.canal_id,x.item_id,x.variacao_id);
    // Só cria linha de anúncio sem variação quando não há cadastro do item (evita duplicação do pai).
    if(!cad.has(k)&&(x.variacao_id||(!itensCadastrados.has(chave(x.canal_id,x.item_id))&&!itensComVariacao.has(chave(x.canal_id,x.item_id)))))
      cad.set(k,{canal_id:x.canal_id,anuncio_id:x.item_id,variacao_id:x.variacao_id??'',titulo:x.titulo,semCadastro:true});
  }
  const saida=[];
  for(const a of cad.values()){
    const c=canais.get(id(a.canal_id)), k=chave(a.canal_id,a.anuncio_id), v=chave(a.canal_id,a.anuncio_id,a.variacao_id);
    const p=produtos.get(id(a.produto_id)), m=ml.get(k), w=sem.get(k), f=ful.get(v), s=sh.get(k);
    const e=c.plataforma==='mercado_livre'?[m,w,f].filter(x=>x?.situacao).sort((a,b)=>dataMs(b.atualizado_em)-dataMs(a.atualizado_em))[0]:s;
    // Preço agregado não vira preço da variação; ml_itens pode atualizar data sem consultar preço.
    const fotoAtual=c.plataforma==='shopee'&&s?.dia===diagnostico.ultimas.get(id(c.id))&&recente(s?.atualizado_em,agora);
    const semanaValida=Boolean(w&&w.semana===semanaAtual&&recente(w.atualizado_em,agora));
    const pr=c.plataforma==='mercado_livre'?(a.variacao_id?f:[f,w].filter(x=>num(x?.preco)!==null).sort((a,b)=>dataMs(b.atualizado_em)-dataMs(a.atualizado_em))[0]):a.variacao_id?null:s;
    const pendencias=[];
    if(a.semCadastro)pendencias.push('sem cadastro de anúncio');
    if(!a.produto_id)pendencias.push('sem produto vinculado');
    else if(!p)pendencias.push('produto não disponível à consulta');
    else if(p.situacao!=='ativo')pendencias.push('produto inativo');
    if(a.produto_id&&p&&(!sku(a.sku)||!sku(p.codigo)||sku(a.sku)!==sku(p.codigo)))pendencias.push('SKU ausente ou divergente');
    if(!a.revisado_em)pendencias.push('não revisado');
    if(!c.empresa_id)pendencias.push('empresa do canal não identificada');
    if(!e||agora-dataMs(e.atualizado_em)>86400000||dataMs(e.atualizado_em)>agora)pendencias.push('situação remota sem leitura recente');
    if(c.plataforma==='mercado_livre'&&!semanaValida)pendencias.push('métricas semanais ausentes ou desatualizadas');
    if(c.plataforma==='shopee'&&!fotoAtual)pendencias.push('ausente da foto mais recente ou foto antiga');
    if(c.plataforma==='shopee'&&diagnostico.quedas.has(k))pendencias.push('contador de visitas diminuiu; período não confiável');
    if(num(pr?.preco)===null)pendencias.push('preço sem leitura específica');
    else if(agora-dataMs(pr.atualizado_em)>86400000)pendencias.push('preço sem leitura recente');
    saida.push({chave:v,canal:id(c.id),conta:c.nome,plataforma:c.plataforma,empresaId:c.empresa_id??null,anuncio:id(a.anuncio_id),variacao:id(a.variacao_id),titulo:a.titulo??e?.titulo??s?.titulo??m?.titulo??id(a.anuncio_id),
      sku:a.sku??null,produtoId:p?id(p.id):null,produto:p?.descricao??null,situacaoCadastro:a.situacao??null,situacao:c.plataforma==='shopee'&&!fotoAtual?null:estado(c.plataforma,e?.situacao),situacaoEm:e?.atualizado_em??null,
      preco:num(pr?.preco),precoEm:pr?.atualizado_em??null,precoFonte:pr?(pr===f?'Full':pr===w?'Painel ML semanal':'Foto diária Shopee'):null,
      estoqueFull:f?.ativo===true?num(f.disponivel):null,estoqueAnuncio:f?.ativo===true?num(f.estoque_anuncio):null,estoqueEm:f?.ativo===true?f.atualizado_em:null,
      semana:w?.semana??null,semanaEm:w?.atualizado_em??null,semanaValida,fotoAtual,vendasSemana:num(w?.vendas_qtd),visitasSemana:num(w?.visitas)>=0?num(w?.visitas):null,adsGastoSemana:num(w?.ads_custo),adsReceitaSemana:num(w?.ads_receita),
      visitasAcumuladas:num(s?.visitas_total)>=0?num(s?.visitas_total):null,diaShopee:s?.dia??null,
      pendencias,custosValidados:false,prazo:null,estoqueFisico:null});
  }
  return {consultadoEm,fontes,linhas:saida.sort((a,b)=>a.conta.localeCompare(b.conta)||a.titulo.localeCompare(b.titulo)||a.chave.localeCompare(b.chave))};
}
