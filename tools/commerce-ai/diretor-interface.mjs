// DOM seguro: nenhuma entrada vira HTML, nenhuma tarefa é enviada.
const no=(tag,t,cls)=>{const e=document.createElement(tag);e.textContent=t??'';if(cls)e.className=cls;return e;};
export function renderDiretor(destino,r,{responder=null}={}){
  const topo=no('div','');topo.className='card';
  topo.append(no('strong',r.totalDecisoes+' decisões de diretoria agora'),no('p',r.totalDecisoes?'Até 3 exibidas por vez.':'Nenhuma decisão elegível nesta leitura; não significa operação saudável.'),no('p',r.respondidas+' orientações recentes registradas · '+r.outrasDecisoes+' decisões adicionais na fila.'));
  const partes=[topo];
  for(const d of r.decisoes){
    const c=no('article','','card');c.append(no('small','P'+d.prioridade+' · '+d.tipo),no('h3',d.titulo),no('p',d.contexto),no('strong',d.pergunta),no('p','Recomendação: '+d.recomendacao),no('p','Alternativa: '+d.alternativa));
    if(responder){const motivo=no('textarea','');motivo.placeholder='Justificativa (obrigatória ao devolver)';motivo.maxLength=1000;motivo.setAttribute('aria-label','Justificativa');c.append(motivo);
      const linha=no('div','','row');
      for(const [escolha,rotulo] of [['priorizar','Priorizar investigação'],['devolver','Devolver à área']]){const b=no('button',rotulo);b.onclick=()=>responder(d,escolha,motivo.value);linha.append(b);}c.append(linha);}
    partes.push(c);
  }
  const detalhes=no('details','');detalhes.append(no('summary','Áreas responsáveis · '+r.delegadas.length+' grupos de tratamento'));
  const lista=no('ul','');for(const g of r.delegadas)lista.append(no('li',g.area+' · '+(g.empresaId??'empresa não especificada')+' · '+(g.canal??'sem conta específica')+' · '+g.total+' sinal(is) — '+g.motivo));detalhes.append(lista);partes.push(detalhes);
  const cobertura=no('details','');cobertura.append(no('summary','Cobertura e bloqueios'));
  const fontes=no('ul','');for(const [k,v] of Object.entries(r.cobertura))fontes.append(no('li',k+': '+v));for(const b of r.bloqueios)fontes.append(no('li',b));cobertura.append(fontes,no('p',r.nota));partes.push(cobertura);
  destino.replaceChildren(...partes);
}
