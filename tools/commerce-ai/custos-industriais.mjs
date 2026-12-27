// Motor puro: composição recursiva por empresa, SKU, versão e evidência.
// Não lê/escreve ERP, não aprova perfis, não é avaliação contábil de estoque.
import {COMPONENTES_CUSTO} from './rentabilidade.mjs';
import {diaOperacional} from './operacao.mjs';
export const POLITICA_INDUSTRIAL=Object.freeze({versao:'industrial-demo-1',maxNos:128,maxProfundidade:10,maxArestas:512,maxLotes:100,maxOperacoes:100});
const texto=x=>typeof x==='string'&&x.trim().length>0&&x.length<=500;
const inteiro=(x,max=1000000000)=>Number.isSafeInteger(x)&&x>=0&&x<=max;
const data=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T12:00:00Z'))&&new Date(x+'T12:00:00Z').toISOString().slice(0,10)===x;
const gcd=(a,b)=>b===0n?a:gcd(b,a%b);
const rat=(n,d=1n)=>{if(d<=0n||n<0n)throw Error('Racional inválido');const g=gcd(n,d);return [n/g,d/g];};
const soma=(a,b)=>rat(a[0]*b[1]+b[0]*a[1],a[1]*b[1]);
const mult=(a,b)=>rat(a[0]*b[0],a[1]*b[1]);
const dividir=(a,b)=>rat(a[0]*b[1],a[1]*b[0]);
const teto=x=>{const t=(x[0]+x[1]-1n)/x[1];if(t>1000000000n)throw Error('Custo excede limite do laboratório');return Number(t);};
const zero=()=>Object.fromEntries(COMPONENTES_CUSTO.map(k=>[k,rat(0n)]));
const total=x=>Object.values(x).reduce(soma,rat(0n));
// Decimal explícito, até 6 casas; nenhuma conversão ou arredondamento implícito.
function decimal(x){if(typeof x!=='string'||!/^\d{1,9}(?:\.\d{1,6})?$/.test(x))throw Error('Quantidade/fator decimal inválido');const [a,b='']=x.split('.');return rat(BigInt(a+b),10n**BigInt(b.length));}
const positivo=x=>{const r=decimal(x);if(r[0]===0n)throw Error('Quantidade/fator zero');return r;};
const chave=(empresa,produto)=>JSON.stringify([empresa,produto]);
const valido=(x,hoje,agora)=>x?.validado===true&&texto(x.versao)&&texto(x.fonte)&&texto(x.responsavel)&&data(x.validoDe)&&data(x.validoAte)&&x.validoDe<=hoje&&hoje<=x.validoAte&&Number.isFinite(Date.parse(x.validadoEm))&&Date.parse(x.validadoEm)<=agora;
function exigir(b,m){if(!b)throw Error(m);}
function mesmasChaves(a,campos){return a&&Object.keys(a).length===campos.length&&campos.every(k=>Object.hasOwn(a,k));}
const falha=erros=>({ok:false,executavel:false,erros,candidato:null});
// Cada nó possui método exclusivo: aquisição, transferência ou fabricação.
// Lotes são amostras de recebimentos reconciliados, não estoque remanescente nem CMV.
export function formarCustoIndustrial({empresaId,produtoId,nos,agora=Date.now()}={}){
  if(!texto(empresaId)||!texto(produtoId)||!Number.isFinite(agora)||!Array.isArray(nos)||nos.length>POLITICA_INDUSTRIAL.maxNos)return falha(['Identidade ou conjunto de nós inválido.']);
  const hoje=diaOperacional(agora),map=new Map(),cache=new Map(),rastros=[],pilha=new Set(),fontes=new Set(),lotesUsados=new Set();let menorValidade=null,arestas=0;
  for(const n of nos){
    if(!texto(n?.empresaId)||!texto(n?.produtoId))return falha(['Nó sem identidade por empresa.']);
    const k=chave(n.empresaId,n.produtoId);if(map.has(k))return falha(['Nó duplicado por empresa e produto.']);map.set(k,n);
  }
  const registrar=x=>{fontes.add(x.fonte);menorValidade=menorValidade===null||x.validoAte<menorValidade?x.validoAte:menorValidade;};
  function calcular(id,prof){
    exigir(prof<=POLITICA_INDUSTRIAL.maxProfundidade,'Estrutura excede profundidade permitida.');
    const k=chave(empresaId,id);exigir(!pilha.has(k),'Ciclo na estrutura: '+id);if(cache.has(k))return cache.get(k);
    const n=map.get(k);exigir(n&&n.empresaId===empresaId,'Componente sem custo da mesma empresa: '+id);
    exigir(texto(n.sku)&&texto(n.unidade)&&n.ativo===true&&valido(n,hoje,agora),'Nó sem revisão vigente, unidade ou identidade: '+id);
    registrar(n);pilha.add(k);const itens=zero();
    if(['aquisicao','transferencia'].includes(n.metodo)){
      exigir(n.componentes===undefined&&n.operacoes===undefined,'Não combinar lote recebido com estrutura ou operações: '+id);
      exigir(n.amostraCompleta===true&&n.metodoAmostra==='media_ponderada_recebimentos_revisados'&&Array.isArray(n.lotes)&&n.lotes.length>0&&n.lotes.length<=POLITICA_INDUSTRIAL.maxLotes,'Amostra de recebimentos não revisada: '+id);
      let qtd=rat(0n),valor=rat(0n);const usados=new Set();
      for(const l of n.lotes){
        exigir(l&&valido(l,hoje,agora)&&l.empresaId===empresaId&&l.produtoId===id&&l.unidade===n.unidade&&texto(l.documentoLinhaId)&&!usados.has(l.documentoLinhaId)&&!lotesUsados.has(l.documentoLinhaId)&&l.conciliado===true&&l.custoLiquidoValidado===true&&data(l.dataRecebimento)&&l.dataRecebimento<=hoje&&inteiro(l.custoLiquidoTotalCent)&&l.custoLiquidoTotalCent>0,'Lote inválido, duplicado ou sem conciliação: '+id);
        exigir(n.metodo==='transferencia'?texto(l.origemEmpresaId)&&l.origemEmpresaId!==empresaId&&l.tipo==='transferencia_documentada':l.tipo==='compra_documentada'&&!l.origemEmpresaId,'Origem do custo não corresponde ao método da empresa: '+id);
        const q=positivo(l.quantidadeLiquida);usados.add(l.documentoLinhaId);lotesUsados.add(l.documentoLinhaId);registrar(l);qtd=soma(qtd,q);valor=soma(valor,rat(BigInt(l.custoLiquidoTotalCent)));
      }
      itens.materialOuAquisicao=dividir(valor,qtd);
    }else if(n.metodo==='fabricacao'){
      exigir(n.lotes===undefined&&n.estruturaCompleta===true&&n.operacoesCompletas===true&&Array.isArray(n.componentes)&&n.componentes.length>0&&Array.isArray(n.operacoes)&&n.operacoes.length<=POLITICA_INDUSTRIAL.maxOperacoes&&texto(n.evidenciaOperacoes),'Estrutura ou operações incompletas: '+id);
      const componentes=new Set(),operacoes=new Set();
      for(const e of n.componentes){
        exigir(++arestas<=POLITICA_INDUSTRIAL.maxArestas,'Limite de arestas excedido.');
        exigir(e&&valido(e,hoje,agora)&&texto(e.produtoId)&&texto(e.id)&&!componentes.has(e.id)&&['material','embalagem','submontagem'].includes(e.funcao)&&typeof e.opcional==='boolean'&&typeof e.incluir==='boolean'&&(!e.opcional?e.incluir===true:true),'Componente não revisado ou opcional indefinido: '+id);
        componentes.add(e.id);registrar(e);if(!e.incluir)continue;
        const filho=map.get(chave(empresaId,e.produtoId));
        exigir(filho&&e.unidadeDestino===filho.unidade&&texto(e.unidadeConsumo)&&texto(e.evidenciaConversao)&&inteiro(e.perdaBps,9999)&&e.baseQuantidade==='liquida_sem_perda','Conversão, perda ou unidade não validadas: '+e.produtoId);
        const fator=positivo(e.fatorConversao);exigir(e.unidadeConsumo!==e.unidadeDestino||fator[0]===fator[1],'Conversão entre unidades iguais precisa ser 1.');
        const q=mult(positivo(e.quantidade),fator),b=calcular(e.produtoId,prof+1);
        exigir(e.funcao==='submontagem'?filho.metodo==='fabricacao':filho.metodo!=='fabricacao','Classificação do componente incompatível com seu método.');
        if(e.funcao==='submontagem'){for(const cat of COMPONENTES_CUSTO)itens[cat]=soma(itens[cat],mult(b.itens[cat],q));}
        else {const cat=e.funcao==='embalagem'?'embalagem':'materialOuAquisicao';itens[cat]=soma(itens[cat],mult(total(b.itens),q));}
        // Quantidade de entrada = quantidade líquida/(1-perda). O acréscimo fica só em perdas.
        itens.perdas=soma(itens.perdas,mult(mult(total(b.itens),q),rat(BigInt(e.perdaBps),BigInt(10000-e.perdaBps))));
      }
      for(const o of n.operacoes){
        exigir(o&&valido(o,hoje,agora)&&o.empresaId===empresaId&&texto(o.id)&&!operacoes.has(o.id)&&['maoObraVariavel','terceiros','outros'].includes(o.categoria)&&o.variavel===true&&inteiro(o.tarifaCent),'Operação sem tempo/tarifa aprovada ou duplicada: '+id);
        operacoes.add(o.id);registrar(o);let custo;
        if(o.modo==='por_unidade')custo=rat(BigInt(o.tarifaCent));
        else if(o.modo==='por_hora'){custo=mult(rat(BigInt(o.tarifaCent),60n),positivo(o.minutosPorUnidade));}
        else throw Error('Base de operação desconhecida: '+id);
        itens[o.categoria]=soma(itens[o.categoria],custo);
      }
      exigir(n.operacoes.length>0||n.semOperacoesJustificado===true,'Operações vazias sem justificativa: '+id);
    }else throw Error('Método de custo inválido: '+id);
    pilha.delete(k);const r={itens,n};cache.set(k,r);rastros.push({produtoId:id,sku:n.sku,metodo:n.metodo,unidade:n.unidade,versao:n.versao,totalCent:teto(total(itens))});return r;
  }
  try{
    const r=calcular(produtoId,0),itens=Object.fromEntries(COMPONENTES_CUSTO.map(cat=>[cat,{cent:teto(r.itens[cat]),evidencia:'Composição industrial '+POLITICA_INDUSTRIAL.versao+'; revisar trilha de fontes.'}]));
    const somaCent=Object.values(itens).reduce((s,x)=>s+x.cent,0);exigir(inteiro(somaCent)&&somaCent>0,'Custo total unitário zero ou excede limite.');
    const candidato={empresaId,produtoId,sku:r.n.sku,origemCusto:r.n.metodo,versao:POLITICA_INDUSTRIAL.versao+'-'+r.n.versao,fonte:'Composição de entradas revisadas; aprovação financeira pendente.',validoDe:hoje,validoAte:menorValidade,validado:false,itens};
    return {ok:true,executavel:false,estado:'candidato_para_revisao',totalCent:somaCent,candidato,rastros,fontes:[...fontes],nota:'Arredondamento conservador por categoria apenas no produto final. Não é custo contábil/CMV; não libera preço até revisão de perfil por empresa.'};
  }catch(e){return falha([e.message]);}
}

// Dados reais: candidatos documentais e lacunas, não custo autoaprovado.
// As fontes globais (BOM/usinagem) não provam a empresa responsável.
export function diagnosticarIndustrial({raiz,empresas=[],produtos=[],estrutura=[],movimentos=[],notas=[],pedidos=[],usinagem=[],completo=false,fonteMovimentos='indisponivel'}={}){
  const id=x=>String(x??''),p=new Map(produtos.map(x=>[id(x.id),x])),nf=new Map(notas.map(x=>[id(x.id),x])),pc=new Map(pedidos.map(x=>[id(x.id),x]));
  const emp=[...new Set(empresas.map(id).filter(Boolean))];
  const candidatos=new Map(emp.map(x=>[x,new Map()])),indefinidos=new Set(),contagens=new Map();
  for(const m of movimentos)contagens.set(id(m.id),(contagens.get(id(m.id))??0)+1);
  const positivo=x=>(typeof x==='number'||typeof x==='string'&&x.trim()!=='')&&Number.isFinite(Number(x))&&Number(x)>0;
  for(const m of movimentos){
    if(m.tipo!=='entrada_compra'||!positivo(m.quantidade)||!positivo(m.custo_unitario)||!p.has(id(m.produto_id)))continue;
    const k=id(m.id);if(!k||contagens.get(k)!==1||!Number.isFinite(Date.parse(m.data))||Date.parse(m.data)>Date.now()){indefinidos.add(k);continue;}
    const n=nf.get(id(m.nfe_entrada_id)),o=pc.get(id(m.pedido_compra_id));
    const empresa=id(n?.empresa_id);
    // Dupla concordância é evidência de origem, não confirmação de propriedade, custo líquido ou status fiscal.
    if(!completo||!n||!o||!candidatos.has(empresa)||empresa!==id(o.empresa_id)||id(n.pedido_compra_id)!==id(o.id)||!m.unidade||m.unidade!==p.get(id(m.produto_id))?.unidade){indefinidos.add(k);continue;}
    const c=candidatos.get(empresa),q=c.get(id(m.produto_id))??0;c.set(id(m.produto_id),q+1);
  }
  const ativos=estrutura.filter(x=>x.ativo===true),folhas=[...p.keys()].filter(k=>!ativos.some(x=>id(x.produto_id)===k));
  return {raiz:id(raiz),completo,fonteMovimentos,produtosMapeados:p.size,componentesAtivos:ativos.length,opcionais:ativos.filter(x=>x.opcional===true).length,
    servicosReferencia:usinagem.length,movimentosIdentidadeIndefinida:indefinidos.size,
    empresas:emp.map(empresaId=>({empresaId,folhasComCandidato:folhas.filter(k=>candidatos.get(empresaId).has(k)).length,folhasSemCandidato:folhas.filter(k=>!candidatos.get(empresaId).has(k)).map(k=>({produtoId:k,sku:p.get(k)?.codigo??null})),movimentosComDuplaEvidencia:[...candidatos.get(empresaId).values()].reduce((s,n)=>s+n,0),custosAprovados:0})),nota:'Estrutura e movimentos são indícios de revisão. Compras/Notas concordantes não certificam custo líquido, estoque disponível, propriedade, retorno ou transferência. Nenhum perfil aprovado.'};
}
