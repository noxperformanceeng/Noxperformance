import {diaOperacional} from './operacao.mjs';
import {calcularRentabilidade,avaliarReajuste,COMPONENTES_CUSTO,COMPONENTES_DESPESA} from './rentabilidade.mjs';
const agora=Date.now(),em=new Date(agora).toISOString(),hoje=diaOperacional(agora);
const el=id=>document.getElementById(id);
const brl=x=>x===null?'indisponível':(x/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
const pct=x=>(x*100).toLocaleString('pt-BR',{maximumFractionDigits:2})+'%';
const evid='Hipótese artificial, sem relação com tarifas/tributos reais';
const meta={validado:true,versao:'DEMO-v1',responsavel:'Revisor fictício',fonte:evid,validoDe:hoje,validoAte:hoje,validadoEm:em};
const custoItem=cent=>({cent,evidencia:evid});
const desp=(fixoCent,bps)=>({fixoCent,bps,evidencia:evid,base:'receitaProduto'});
const nomeC={materialOuAquisicao:'Material ou aquisição',maoObraVariavel:'Mão de obra variável',terceiros:'Terceiros',perdas:'Perdas',embalagem:'Embalagem',outros:'Outros custos'};
const nomeD={comissao:'Comissão',tarifaFixa:'Tarifa fixa',freteVendedor:'Frete vendedor',tributos:'Tributos (fictícios)',ads:'ADS',devolucoes:'Reserva de devoluções',financeiros:'Financeiros',outros:'Outras despesas'};
const node=(tag,t)=>{const n=document.createElement(tag);n.textContent=t;return n;};
function dados(empresa,cenario){
  const a=empresa==='DEMO-A',identidade={empresaId:empresa,canalId:a?'ML-DEMO-A':'ML-DEMO-B',anuncioId:'DEMO-INTAKE',variacaoId:'',produtoId:'PROD-DEMO-1',sku:'INTAKE-DEMO'};
  const custo={...meta,empresaId:empresa,produtoId:identidade.produtoId,sku:identidade.sku,origemCusto:a?'fabricacao':'transferencia',itens:Object.fromEntries(COMPONENTES_CUSTO.map((k,i)=>[k,custoItem((a?[24000,6500,1800,900,1200,600]:[39000,0,0,500,1300,700])[i])]))};
  const despesas=fixo=>Object.fromEntries(COMPONENTES_DESPESA.map((k,i)=>[k,desp(...[[0,1200],[fixo,0],[1500,0],[0,a?650:950],[0,250],[0,120],[0,100],[100,0]][i])]));
  const perfil={...identidade,...meta,cenario,regimeDeclarado:a?'Regime fictício A':'Regime fictício B',contextoFiscal:'Operação e bases hipotéticas',unidadeCenario:'pedido_unitario',baseReceita:'receita_produto_apos_desconto_vendedor',faixas:[{minCent:100,maxCent:69999,despesas:despesas(cenario==='promocao'?1100:900)},{minCent:70000,maxCent:200000,despesas:despesas(cenario==='promocao'?600:400)}]};
  return {identidade,custo,perfil,cenario,agora};
}
function render(e){
  e?.preventDefault();const empresa=el('empresa').value,cenario=el('cenario').value,precoCent=Math.round(el('preco').valueAsNumber*100),margemBps=Math.round(el('meta').valueAsNumber*100);
  const d=dados(empresa,cenario),r=calcularRentabilidade({...d,precoCent,margemBps}),out=el('resultado');out.replaceChildren();
  if(!r.ok){out.append(node('p',r.erros.join(' ')));return;}
  const atual=r.atual;
  out.append(node('h2','Resultado unitário projetado'),node('p','Custo: '+brl(atual.custoCent)+' · Despesas: '+brl(atual.despesasCent)),node('strong','Contribuição: '+brl(atual.contribuicaoCent)+' ('+pct(atual.margem)+')'),node('p',atual.atingeMeta?'Margem-alvo atingida no cenário.':'Abaixo da margem-alvo no cenário.'),node('p','Limite unitário total de ADS para a meta: '+brl(atual.limiteAdsCent)));
  const lista=node('ul','');for(const [k,x] of Object.entries(d.custo.itens))lista.append(node('li',nomeC[k]+': '+brl(x.cent)));out.append(node('h3','Custo por empresa fictícia'),lista);
  const l=node('ul','');for(const [k,v] of Object.entries(atual.despesa))l.append(node('li',nomeD[k]+': '+brl(v)));out.append(node('h3','Despesas do cenário'),l);
  out.append(node('h3','Pisos por faixa validada na demonstração'));
  for(const f of r.faixas)out.append(node('p',brl(f.minCent)+' – '+brl(f.maxCent)+' | equilíbrio: '+brl(f.pisoEquilibrio?.precoCent??null)+' | meta: '+brl(f.pisoMeta?.precoCent??null)+(f.pisoMeta&&!f.pisoMeta.exato?' (conservador)':'')));
  const a=avaliarReajuste({...d,precoAtualCent:79900,precoPropostoCent:precoCent,precoAtualizadoEm:em,ultimoReajusteEm:new Date(agora-10*86400000).toISOString(),calendarioValidado:true,eventos:[],capacidadeValidada:true,margemBps});
  out.append(node('h3','Comparação com preço fictício atual de R$ 799,00'),node('p',a.situacao==='avaliar_com_diretor'?'Apenas avaliar com o diretor — não executável.':(a.bloqueios??a.erros??[]).join(' ')),node('small',r.nota));
}
el('form').onsubmit=render;
for(const k of ['empresa','cenario'])el(k).onchange=render;
render();
