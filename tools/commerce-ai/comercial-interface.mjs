// Apresentação somente DOM local; nunca envia ou persiste dados.
const no=(tag,t)=>{const e=document.createElement(tag);e.textContent=t;return e;};
const moeda=x=>Number(x).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
const numero=x=>Number(x).toLocaleString('pt-BR',{maximumFractionDigits:1});
const pct=x=>x===null?'indisponível':numero(x*100)+'%';
const labels={taxaAnterior:'Unidades/100 visitas anterior',taxaAtual:'Unidades/100 visitas atual',visitas:'Visitas',unidades:'Unidades',unidadesPerdidas:'Redução observada em unidades',unidadesAdicionais:'Aumento observado em unidades',unidadesCenario:'Unidades adicionais em cenário hipotético',quedaVisitas:'Variação visitas',quedaUnidades:'Variação unidades',crescimentoUnidades:'Variação unidades',variacaoVisitas:'Variação visitas',gasto:'Gasto ADS',receitaAtribuida:'Receita atribuída',acos:'ACOS',roas:'ROAS',excessoReferencia:'Diferença aritmética para referência (não economia)'};
const fmt=(k,x)=>x===null?'indisponível':['taxaAnterior','taxaAtual','quedaVisitas','quedaUnidades','crescimentoUnidades','variacaoVisitas','acos'].includes(k)?pct(x):['gasto','receitaAtribuida','excessoReferencia'].includes(k)?moeda(x):numero(x)+(k==='roas'?'×':'');
export function renderComercial(destino,relatorio){
  destino.replaceChildren();
  if(!relatorio){destino.append(no('p','Selecione a consulta adicional de oito semanas para calcular sinais.'));return;}
  const {anterior,atual}=relatorio.janelas;
  destino.append(no('p',anterior.de+' a '+anterior.ate+' × '+atual.de+' a '+atual.ate),no('p','Somente investigação. Sem alteração de preços, campanhas, promoções, estoque ou prazo. Sem estimativa de lucro.'));
  const nomes={crescimento:'Crescimento',conversao:'Conversão (unidades por visita)',ads:'Publicidade'};
  for(const c of relatorio.contas){
    const box=no('section','');box.className='card';box.append(no('h3',c.conta??c.canal),no('p',c.analisados+' de '+c.anuncios+' anúncios analisados · '+c.bloqueados+' bloqueados · '+c.provisorios+' provisórios'));
    for(const [m,n] of Object.entries(c.motivos))box.append(no('p',n+' · '+m));
    for(const [k,v] of Object.entries(c.frentes)){
      if(!v.total)continue;
      box.append(no('h4',nomes[k]+' · '+v.total+' sinais (até 3 exibidos)'));
      for(const s of v.prioridades){
        const article=no('article','');article.append(no('strong',s.titulo+' — '+s.anuncio+' / '+(s.tituloAnuncio??'')),no('p',s.motivo),no('p',Object.entries(s.evidencia).map(([k,x])=>(labels[k]??k)+': '+fmt(k,x)).join(' · ')),no('p','Próximo passo: '+s.alternativa),no('small',s.bloqueios.join(' ')));box.append(article);
      }
    }
    if(c.adsConta){
      const a=c.adsConta;box.append(no('h4','ADS Shopee — somente conta'));
      if(a.situacao==='bloqueado')box.append(no('p',a.motivo));
      else box.append(no('strong',a.titulo),no('p','Gasto '+moeda(a.anterior.gasto)+' → '+moeda(a.atual.gasto)+' · ACOS '+pct(a.anterior.acos)+' → '+pct(a.atual.acos)+' · ROAS '+fmt('roas',a.atual.roas)),no('p',a.motivo));
    }
    if(c.semSinal)box.append(no('p',c.semSinal+' anúncios sem sinal pelos limites atuais (não significa desempenho ótimo).'));
    destino.append(box);
  }
}
