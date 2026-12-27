import {formarCustoIndustrial} from './custos-industriais.mjs';
import {diaOperacional} from './operacao.mjs';
const agora=Date.now(),hoje=diaOperacional(agora),em=new Date(agora).toISOString(),el=id=>document.getElementById(id);
const meta={validado:true,versao:'DEMO-v1',fonte:'Evidência fictícia — não é registro da NOX',responsavel:'Revisor fictício',validoDe:hoje,validoAte:hoje,validadoEm:em};
const compra=(empresaId,produtoId,unidade,quantidadeLiquida,custoLiquidoTotalCent,metodo='aquisicao')=>({...meta,empresaId,produtoId,sku:produtoId,unidade,ativo:true,metodo,amostraCompleta:true,metodoAmostra:'media_ponderada_recebimentos_revisados',lotes:[{...meta,empresaId,produtoId,unidade,documentoLinhaId:empresaId+'-'+produtoId,conciliado:true,custoLiquidoValidado:true,dataRecebimento:hoje,custoLiquidoTotalCent,quantidadeLiquida,tipo:metodo==='transferencia'?'transferencia_documentada':'compra_documentada',origemEmpresaId:metodo==='transferencia'?'DEMO-A':null}]});
const aresta=(id,produtoId,funcao,quantidade,unidadeConsumo,unidadeDestino,fatorConversao,perdaBps)=>({...meta,id,produtoId,funcao,quantidade,unidadeConsumo,unidadeDestino,fatorConversao,perdaBps,baseQuantidade:'liquida_sem_perda',evidenciaConversao:'Conversão fictícia revisada',opcional:false,incluir:true});
const operacao=(id,empresaId,categoria,modo,tarifaCent,minutosPorUnidade)=>({...meta,id,empresaId,categoria,modo,tarifaCent,minutosPorUnidade,variavel:true});
function montar(empresaId,perda){
  if(empresaId==='DEMO-B')return [compra(empresaId,'INTAKE','un','10',510000,'transferencia')];
  const fabrica=(produtoId,componentes,operacoes)=>({...meta,empresaId,produtoId,sku:produtoId,unidade:'un',ativo:true,metodo:'fabricacao',estruturaCompleta:true,operacoesCompletas:true,evidenciaOperacoes:'Operações fictícias completas',componentes,operacoes});
  return [
    compra(empresaId,'TUBO','m','10',120000),
    compra(empresaId,'FILTRO','un','10',190000),
    compra(empresaId,'CAIXA','un','20',18000),
    fabrica('TUBO-CURVADO',[aresta('a','TUBO','material','800','mm','m','0.001',perda)],[operacao('curvar',empresaId,'maoObraVariavel','por_hora',4500,'18'),operacao('energia',empresaId,'outros','por_hora',1200,'18')]),
    fabrica('INTAKE',[aresta('b','TUBO-CURVADO','submontagem','1','un','un','1',0),aresta('c','FILTRO','material','1','un','un','1',0),aresta('d','CAIXA','embalagem','1','un','un','1',0)],[operacao('montar',empresaId,'maoObraVariavel','por_hora',4500,'25'),operacao('pintura',empresaId,'terceiros','por_unidade',3500)])
  ];
}
const labels={materialOuAquisicao:'Material / aquisição',maoObraVariavel:'Mão de obra variável',terceiros:'Serviços terceiros',perdas:'Perdas',embalagem:'Embalagem',outros:'Outros variáveis'};
const brl=cent=>(cent/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
const no=(tag,text)=>{const e=document.createElement(tag);e.textContent=text;return e;};
function render(e){e?.preventDefault();const empresaId=el('empresa').value,perda=Math.round(el('perda').valueAsNumber*100);el('perda').disabled=empresaId==='DEMO-B';
 const dest=el('resultado');dest.replaceChildren();const r=formarCustoIndustrial({empresaId,produtoId:'INTAKE',nos:montar(empresaId,perda),agora});
 if(!r.ok){dest.append(no('p',r.erros.join(' ')));return;}
 dest.append(no('h2','Custo unitário candidato'),no('strong',brl(r.totalCent)),no('p',r.estado+' — não aprovado para preços.'));
 const l=no('ul','');for(const [k,v] of Object.entries(r.candidato.itens))l.append(no('li',labels[k]+': '+brl(v.cent)));dest.append(l,no('h3','Trilha de composição'));
 const q=no('ul','');for(const x of r.rastros)q.append(no('li',x.sku+' · '+x.metodo+' · '+brl(x.totalCent)+' / '+x.unidade));dest.append(q,no('p',r.nota));
}
el('form').onsubmit=render;el('empresa').onchange=render;render();
