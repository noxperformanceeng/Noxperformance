// Componente reutilizável pelo ERP nativo em instância de homologação.
// Sem links transacionais: abertura desabilitada até que o host forneça adaptador.
import {montarRotinaNativa} from './rotina-nativa.mjs';
export function renderizarRotinaNativa({raiz,ctx,canal=null,contagens={},acaoPosVenda=null,adaptador=null,modo='homologação'}){
 const modelo=montarRotinaNativa(ctx,{canal,contagens,acaoPosVenda});
 const doc=raiz.ownerDocument;const el=(tag,txt)=>{const n=doc.createElement(tag);n.textContent=txt;return n;};
 raiz.replaceChildren();
 const status=el('p',modelo.autenticado?'Contexto '+modo+' · '+modelo.lacunas.length+' tipos de tarefa exigem revisão de acesso.':'Sem contexto autenticado.');status.setAttribute('role','status');raiz.append(status);
 if(!modelo.autenticado)return modelo;
 const texto={acao_cadastrada:'Ação prevista no módulo',consulta:'Somente consulta / ação não homologada',sem_acesso:'Sem acesso'};
 const table=el('table',''),head=el('thead',''),tr=el('tr','');
 for(const t of ['Conta / empresa','Tarefa','Pendências','Acesso','Ação'])tr.append(el('th',t));head.append(tr);table.append(head);
 const body=el('tbody','');
 for(const r of modelo.linhas){
  const row=el('tr','');for(const t of [r.canal+' / '+r.empresa,r.titulo,r.quantidade??'—',texto[r.acesso]])row.append(el('td',t));
  const td=el('td',r.acao);
  if(r.autorizacaoPosVenda)td.append(el('p','Autorização de pós-venda: '+r.autorizacaoPosVenda.replaceAll('_',' ')+'. Não equivale a permissão de responder.'));
  if(r.acesso!=='sem_acesso'){
   const btn=el('button','Abrir módulo');btn.type='button';btn.disabled=!adaptador;btn.onclick=()=>{
    let confirmada=null;
    if(r.escopo!=='filtrado'){
     if(!doc.defaultView?.confirm('Confirme a conta '+r.canal+' / empresa '+r.empresa+'. A tela não aplica o filtro automaticamente.'))return;
     confirmada=r.canal;
    }
    const retorno=adaptador.abrir(r.tarefa,r.canal,confirmada);
    if(!retorno.ok)status.textContent='Abertura bloqueada: '+retorno.motivo;
   };td.append(el('p',r.escopo==='filtrado'?'Filtro de conta confirmado':'Selecionar conta na tela de destino'),btn);
  }
  row.append(td);body.append(row);
 }
 table.append(body);raiz.append(table);
 return modelo;
}
