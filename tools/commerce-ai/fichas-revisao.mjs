// Revisão local, não autenticada e não executável. Nenhum envio ou escrita ERP.
const str=(x,n=1000)=>typeof x==='string'&&x.trim().length>0&&x.length<=n;
const sha=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const id=x=>typeof x==='string'&&/^[0-9a-f-]{36}$/i.test(x);
export function validarLote(lote){
 if(lote?.schema!=='nox-fichas-homologacao-v1'||lote.executavel!==false||!Array.isArray(lote.fichas)||lote.fichas.length>3000||!Array.isArray(lote.fontes))throw Error('Lote não é uma proposta de homologação.');
 const seen=new Set();
 for(const f of lote.fichas){if(!str(f.sku,100)||!sha(f.versao)||seen.has(f.sku)||f.executavel!==false||f.estado!=='proposta_revisao'||!Array.isArray(f.linhas)||f.linhas.length>1000)throw Error('Ficha inválida ou duplicada.');seen.add(f.sku);}
 return lote;
}
export const novoLog=()=>({schema:'nox-revisoes-fichas-v1',executavel:false,eventos:[]});
export function registrarRevisao(lote,log,c){
 validarLote(lote);
 if(log?.schema!=='nox-revisoes-fichas-v1'||log.executavel!==false||!Array.isArray(log.eventos)||log.eventos.length>10000)throw Error('Histórico inválido.');
 const f=lote.fichas.find(x=>x.sku===c.sku);
 if(!f||f.versao!==c.versao||!id(c.id)||!str(c.responsavel,100)||!str(c.motivo)||!['confirmar_evidencia','solicitar_correcao','excluir_candidato','encaminhar_validacao'].includes(c.acao))throw Error('Identificação, revisão ou decisão inválida.');
 if(log.eventos.some(e=>e.id===c.id))throw Error('Identificador já utilizado.');
 if(c.linha!==null&&(!Number.isInteger(c.linha)||c.linha<0||c.linha>=f.linhas.length))throw Error('Linha fora da ficha.');
 if(c.acao==='encaminhar_validacao'){
  if(c.linha!==null||!f.linhas.length||f.erp?.estado!=='ativo_unico'||!f.erp?.produto?.unidade||f.pendencias?.some(x=>['sku_repetido_na_fonte_principal','sem_linhas_proprias_nao_herdar','ean_divergente'].includes(x)))throw Error('Raiz ou estrutura ainda não está apta a encaminhamento.');
  let confirmadas=0;for(let i=0;i<f.linhas.length;i++){
   const e=log.eventos.filter(x=>x.sku===f.sku&&x.versao===f.versao&&x.linha===i).at(-1);
   if(!e||!['confirmar_evidencia','excluir_candidato'].includes(e.acao))throw Error('Revisar todas as linhas, inclusive opcionais e serviços.');
   if(e.acao==='confirmar_evidencia')confirmadas++;
  }
  if(!confirmadas)throw Error('Não encaminhar uma ficha sem material confirmado.');
 }
 // Confirmar evidência não cria/edita produto e nunca significa aprovação de BOM.
 if(c.acao==='confirmar_evidencia'){
  if(c.linha===null)throw Error('Selecione uma linha.');
  const x=f.linhas[c.linha];
  if(x.categoria==='servico'||x.escopo==='excluido_pelo_rotulo'||x.erp?.estado!=='ativo_unico'||!x.erp?.produto?.unidade||!x.quantidade_candidata?.valor)throw Error('Evidência sem código, unidade ou quantidade; solicitar correção/exclusão.');
 }
 if(c.acao==='excluir_candidato'&&c.linha===null)throw Error('Selecione uma linha.');
 // Correção é pedido de revisão, não dado operacional.
 const e={id:c.id,sku:f.sku,versao:f.versao,linha:c.linha,acao:c.acao,responsavel:c.responsavel.trim(),motivo:c.motivo.trim(),em:new Date().toISOString(),executavel:false};
 return {...log,eventos:[...log.eventos,e]};
}
export function statusRevisao(f,log){
 const ev=log.eventos.filter(e=>e.sku===f.sku&&e.versao===f.versao);
 const ultimo=ev.at(-1);
 return ultimo?.acao==='encaminhar_validacao'?'encaminhada_sem_aprovacao':ev.length?'em_revisao':'pendente';
}
export function importarLog(lote,h){
 if(h?.schema!=='nox-revisoes-fichas-v1'||h.executavel!==false||!Array.isArray(h.eventos)||h.eventos.length>10000)throw Error('Log inválido.');
 let r=novoLog();for(const e of h.eventos){r=registrarRevisao(lote,r,e);if(typeof e.em!=='string'||!Number.isFinite(Date.parse(e.em)))throw Error('Data inválida.');r.eventos.at(-1).em=e.em;}
 return r;
}
