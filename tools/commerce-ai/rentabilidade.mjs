// Núcleo puro, BRL em centavos inteiros, taxas em pontos-base (1% = 100 bps).
// Não determina impostos nem consulta/escreve marketplaces. A política é exemplo de homologação.
import {diaOperacional,contextoOperacional} from './operacao.mjs';
export const POLITICA_RENTABILIDADE=Object.freeze({versao:'rentabilidade-demo-1',margemBps:1500,cooldownHoras:168,maxReajusteBps:500,idadeDadosHoras:24});
export const COMPONENTES_CUSTO=Object.freeze(['materialOuAquisicao','maoObraVariavel','terceiros','perdas','embalagem','outros']);
export const COMPONENTES_DESPESA=Object.freeze(['comissao','tarifaFixa','freteVendedor','tributos','ads','devolucoes','financeiros','outros']);
const MAX=1000000000;
const inteiro=(x,max=MAX)=>Number.isSafeInteger(x)&&x>=0&&x<=max;
const texto=x=>typeof x==='string'&&x.trim().length>0&&x.length<=500;
const data=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T12:00:00Z'))&&new Date(x+'T12:00:00Z').toISOString().slice(0,10)===x;
const campos=['empresaId','canalId','anuncioId','variacaoId','produtoId','sku'];
const idOk=x=>x&&campos.every(k=>k==='variacaoId'?typeof x[k]==='string':texto(x[k]));
const iguais=(a,b,ks=campos)=>ks.every(k=>a?.[k]===b?.[k]);
const moeda=(a,b)=>Number((BigInt(a)*BigInt(b)+9999n)/10000n);
const tetoDiv=(a,b)=>Number((a+b-1n)/b);
const recente=(s,agora)=>Number.isFinite(Date.parse(s))&&Date.parse(s)<=agora&&agora-Date.parse(s)<=POLITICA_RENTABILIDADE.idadeDadosHoras*3600000;
const vigencia=(p,agora)=>p?.validado===true&&texto(p.versao)&&texto(p.responsavel)&&texto(p.fonte)&&data(p.validoDe)&&data(p.validoAte)&&p.validoDe<=diaOperacional(agora)&&p.validoAte>=diaOperacional(agora)&&Number.isFinite(Date.parse(p.validadoEm))&&Date.parse(p.validadoEm)<=agora&&diaOperacional(Date.parse(p.validadoEm))<=diaOperacional(agora);
const componentes=(obj,chaves,fn)=>obj&&Object.keys(obj).length===chaves.length&&chaves.every(k=>Object.hasOwn(obj,k)&&fn(obj[k]));
const linhaCusto=x=>x&&inteiro(x.cent)&&texto(x.evidencia);
const linhaDespesa=x=>x&&inteiro(x.fixoCent)&&inteiro(x.bps,10000)&&x.base==='receitaProduto'&&texto(x.evidencia);
const erro=erros=>({ok:false,executavel:false,erros});
function validarPerfil({identidade,custo,perfil,agora,cenario}){
  const erros=[];
  if(!Number.isFinite(agora)||!idOk(identidade))return ['Identidade completa e data são obrigatórias.'];
  if(!iguais(custo,identidade,['empresaId','produtoId','sku'])||!vigencia(custo,agora)||!['fabricacao','aquisicao','transferencia'].includes(custo?.origemCusto)||!componentes(custo?.itens,COMPONENTES_CUSTO,linhaCusto))erros.push('Custo unitário por CNPJ/SKU não validado, completo ou vigente.');
  if(!iguais(perfil,identidade)||!vigencia(perfil,agora)||!texto(perfil.regimeDeclarado)||!texto(perfil.contextoFiscal)||perfil.cenario!==cenario||perfil.unidadeCenario!=='pedido_unitario'||perfil.baseReceita!=='receita_produto_apos_desconto_vendedor')erros.push('Perfil de despesas e tributos por CNPJ/anúncio/variação/cenário não validado ou vigente.');
  if(!Array.isArray(perfil?.faixas)||!perfil.faixas.length||perfil.faixas.length>20)erros.push('Faixas de preço não validadas.');
  else{
    let ant=0;
    for(const f of perfil.faixas){
      if(!f||!inteiro(f.minCent)||!inteiro(f.maxCent)||f.minCent<=0||f.minCent>f.maxCent||f.minCent<=ant||!componentes(f.despesas,COMPONENTES_DESPESA,linhaDespesa)){erros.push('Faixa inválida, sobreposta ou componente ausente.');break;}
      ant=f.maxCent;
    }
  }
  return erros;
}
function computar(precoCent,custoCent,f,margemBps){
  const despesa=Object.fromEntries(COMPONENTES_DESPESA.map(k=>[k,f.despesas[k].fixoCent+moeda(precoCent,f.despesas[k].bps)]));
  const despesasCent=Object.values(despesa).reduce((a,b)=>a+b,0),contribuicaoCent=precoCent-custoCent-despesasCent;
  const metaCent=moeda(precoCent,margemBps),semAds=contribuicaoCent+despesa.ads;
  return {precoCent,custoCent,despesa,despesasCent,contribuicaoCent,margem:contribuicaoCent/precoCent,metaCent,atingeMeta:contribuicaoCent>=metaCent,
    // Limite unitário de ADS para a mesma receita e outros custos, não orçamento diário.
    limiteAdsCent:semAds>=metaCent?semAds-metaCent:null,situacao:contribuicaoCent<0?'contribuicao_negativa':contribuicaoCent<metaCent?'abaixo_meta':'atinge_meta'};
}
function primeiroSeguro(custoCent,f,margemBps){
  const ds=Object.values(f.despesas),fixos=custoCent+ds.reduce((s,x)=>s+x.fixoCent,0),bps=ds.reduce((s,x)=>s+x.bps,0)+margemBps;
  if(bps>=10000){
    // Caso degenerado: 100% consumidos, nenhum custo fixo; só poderá ocorrer em preços com arredondamento exato.
    return null;
  }
  const den=BigInt(10000-bps),inicio=Math.max(f.minCent,tetoDiv(BigInt(fixos)*10000n,den));
  if(inicio>f.maxCent)return null;
  // Há saltos de centavo em taxas arredondadas, portanto busca binária não é segura.
  // Procurar desde o limite linear exato até uma faixa limitada; fallback conservador.
  const fim=Math.min(f.maxCent,inicio+10000);
  for(let p=inicio;p<=fim;p++)if(computar(p,custoCent,f,margemBps).atingeMeta)return {precoCent:p,exato:true};
  const buffer=ds.filter(d=>d.bps>0).length+(margemBps>0?1:0);
  const seguro=Math.max(inicio,tetoDiv(BigInt(fixos+buffer)*10000n,den));
  if(seguro<=f.maxCent&&computar(seguro,custoCent,f,margemBps).atingeMeta)return {precoCent:seguro,exato:false};
  if(computar(f.maxCent,custoCent,f,margemBps).atingeMeta)return {precoCent:f.maxCent,exato:false};
  return null;
}
export function calcularRentabilidade({identidade,custo,perfil,precoCent,margemBps=POLITICA_RENTABILIDADE.margemBps,cenario='normal',agora=Date.now()}={}){
  const erros=validarPerfil({identidade,custo,perfil,agora,cenario});
  if(!inteiro(precoCent)||precoCent===0||!inteiro(margemBps,9999)||!['normal','promocao'].includes(cenario))erros.push('Preço/meta/cenário inválidos.');
  if(erros.length)return erro(erros);
  const f=perfil.faixas.find(x=>x.minCent<=precoCent&&x.maxCent>=precoCent);if(!f)return erro(['Preço fora de faixa de despesas e tributação homologada.']);
  const custoCent=Object.values(custo.itens).reduce((s,x)=>s+x.cent,0);
  const faixas=perfil.faixas.map(x=>({minCent:x.minCent,maxCent:x.maxCent,pisoEquilibrio:primeiroSeguro(custoCent,x,0),pisoMeta:primeiroSeguro(custoCent,x,margemBps)}));
  return {ok:true,executavel:false,identidade:{...identidade},cenario,versoes:{custo:custo.versao,perfil:perfil.versao,politica:POLITICA_RENTABILIDADE.versao},margemBps,
    atual:computar(precoCent,custoCent,f,margemBps),faixas,nota:'Margem de contribuição unitária projetada, não lucro líquido. Cada preço precisa de recálculo na respectiva faixa.'};
}
export function avaliarReajuste({identidade,custo,perfil,precoAtualCent,precoPropostoCent,ultimoReajusteEm,precoAtualizadoEm,calendarioValidado,eventos,capacidadeValidada=false,margemBps=POLITICA_RENTABILIDADE.margemBps,cenario='normal',agora=Date.now()}={}){
  const base=calcularRentabilidade({identidade,custo,perfil,precoCent:precoPropostoCent,margemBps,cenario,agora});
  if(!base.ok)return base;
  const bloqueios=[];
  if(!inteiro(precoAtualCent)||precoAtualCent<=0||!recente(precoAtualizadoEm,agora))bloqueios.push('Preço atual não identificado ou desatualizado.');
  else if(BigInt(Math.abs(precoPropostoCent-precoAtualCent))*10000n>BigInt(precoAtualCent)*BigInt(POLITICA_RENTABILIDADE.maxReajusteBps))bloqueios.push('Reajuste supera limite ilustrativo; não fracionar automaticamente.');
  if(precoAtualCent===precoPropostoCent)bloqueios.push('Preço inalterado.');
  const t=Date.parse(ultimoReajusteEm);
  if(!Number.isFinite(t)||t>agora||agora-t<POLITICA_RENTABILIDADE.cooldownHoras*3600000)bloqueios.push('Intervalo mínimo de reajuste não cumprido ou desconhecido.');
  if(!Array.isArray(eventos)||calendarioValidado!==true)bloqueios.push('Calendário operacional não homologado.');
  else{const ctx=contextoOperacional({canal:identidade.canalId,sku:identidade.sku},eventos,agora);if(ctx.vigentes.length||ctx.indeterminado)bloqueios.push('Exceção operacional vigente ou contexto desconhecido.');}
  if(capacidadeValidada!==true)bloqueios.push('Capacidade/estoque não confirmados.');
  if(!base.atual.atingeMeta)bloqueios.push('Preço proposto não atende à margem de contribuição alvo.');
  if(cenario==='promocao'&&precoPropostoCent>=precoAtualCent)bloqueios.push('Preço promocional deve ser inferior ao preço atual.');
  return {...base,bloqueios,situacao:bloqueios.length?'bloqueado':'avaliar_com_diretor',executavel:false};
}
// Diagnóstico de cobertura real: referência global jamais satisfaz validação por empresa.
export function diagnosticarCustos({leitura,empresas=[],referencias=[],fontes={}}){
  const hoje=diaOperacional(Number.isFinite(Date.parse(leitura?.consultadoEm))?Date.parse(leitura.consultadoEm):Date.now());
  const e=new Map(empresas.map(x=>[String(x.id),x])),r=new Map(referencias.map(x=>[String(x.id),x])),contas=new Map();
  for(const x of leitura?.linhas??[]){
    const k=String(x.canal),g=contas.get(k)??{conta:x.conta,canal:k,empresaId:x.empresaId??null,regime:null,anuncios:0,comReferencia:0,semReferencia:0,indisponiveis:0,pendencias:[]};
    g.anuncios++;const empresa=e.get(String(x.empresaId)),ref=r.get(String(x.produtoId));
    g.regime=empresa?.ativa===true&&typeof empresa.regime==='string'?empresa.regime:null;
    const valor=ref?.custo_referencia,temValor=(typeof valor==='number'||typeof valor==='string'&&valor.trim()!=='')&&Number.isFinite(Number(valor))&&Number(valor)>0;
    if(fontes.referencias?.situacao!=='lida'||!x.produtoId||!ref)g.indisponiveis++;
    else if(temValor&&data(ref.custo_referencia_em)&&ref.custo_referencia_em<=hoje)g.comReferencia++;
    else{g.semReferencia++;if(g.pendencias.length<5)g.pendencias.push({sku:x.sku,anuncio:x.anuncio,variacao:x.variacao});}
    contas.set(k,g);
  }
  return [...contas.values()].map(x=>({...x,precosLiberados:0,contabilidadeValidada:false,motivo:'Custo de referência global não comprova custo por CNPJ. Tributos, tarifas e despesas unitárias ainda não homologados.'}));
}

// Contrato para realizado futuro: valores conciliados e rateados por linha de pedido.
// Não confundir líquido bancário com contribuição: partir da receita e deduzir uma única vez.
const REAL_RECEITAS=['produtoAposDesconto','freteRecebido','creditosConfirmados'];
const REAL_DESPESAS=['comissao','tarifaFixa','freteVendedor','tributos','adsRateado','reembolso','financeiros','outros'];
export function calcularRealizado(linha){
  const m=linha?.identidade;
  if(!idOk(m)||!texto(linha.pedidoId)||!texto(linha.linhaId)||linha.moeda!=='BRL'||linha.estado!=='liquidado_conciliado'||linha.rateioValidado!==true||!texto(linha.metodoRateio)||!texto(linha.versaoCusto)||!linhaCusto(linha.custoLiquido)||!iguais(linha.custoLiquido,m,['empresaId','produtoId','sku'])||!data(linha.dataVenda)||!componentes(linha.receitas,REAL_RECEITAS,linhaCusto)||!componentes(linha.despesas,REAL_DESPESAS,linhaCusto))return erro(['Linha de venda, custo histórico, rateios e conciliação completos são obrigatórios.']);
  const receitaCent=Object.values(linha.receitas).reduce((s,x)=>s+x.cent,0),despesasCent=Object.values(linha.despesas).reduce((s,x)=>s+x.cent,0),contribuicaoCent=receitaCent-despesasCent-linha.custoLiquido.cent;
  return {ok:true,executavel:false,identidade:{...m},pedidoId:linha.pedidoId,linhaId:linha.linhaId,receitaCent,despesasCent,custoCent:linha.custoLiquido.cent,contribuicaoCent,margem:receitaCent>0?contribuicaoCent/receitaCent:null,nota:'Contribuição da linha conciliada conforme fontes e rateios declarados; não lucro líquido.'};
}
export function consolidarRealizado(linhas){
  const grupos=new Map(),ocorrencias=new Map();let semIdentidade=0;
  for(const x of linhas??[]){
    const m=x?.identidade;if(!idOk(m)||!texto(x.pedidoId)||!texto(x.linhaId))continue;
    const k=JSON.stringify([m.empresaId,m.canalId,x.pedidoId,x.linhaId]);ocorrencias.set(k,(ocorrencias.get(k)??0)+1);
  }
  for(const x of linhas??[]){
    const m=x?.identidade;if(!idOk(m)){semIdentidade++;continue;}
    const k=JSON.stringify([m.empresaId,m.canalId]),g=grupos.get(k)??{empresaId:m.empresaId,canalId:m.canalId,validas:0,bloqueadas:0,receitaCent:0,contribuicaoCent:0};
    const r=calcularRealizado(x),id=JSON.stringify([m.empresaId,m.canalId,x.pedidoId,x.linhaId]);
    if(!r.ok||ocorrencias.get(id)!==1)g.bloqueadas++;
    else{g.validas++;g.receitaCent+=r.receitaCent;g.contribuicaoCent+=r.contribuicaoCent;}
    grupos.set(k,g);
  }
  return {semIdentidade,grupos:[...grupos.values()].map(x=>({...x,parcial:x.bloqueadas>0,margem:x.receitaCent>0?x.contribuicaoCent/x.receitaCent:null,nota:'Somente linhas válidas fornecidas; não comprova cobertura integral da conta.'}))};
}
