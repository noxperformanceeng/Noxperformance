// Inventário e simulação de lacunas operacionais. Nenhum transporte de rede.
import {ESCOPO_NOX} from './central-real.mjs';
export const POLITICA_COB='nox-cobertura-marketplaces-v1';
const both=['mercado_livre','shopee'],ml=['mercado_livre'],sh=['shopee'];
// Estados são evidência de código no commit observado, não confirmação de deploy.
export const TAREFAS=Object.freeze([
 ['pedidos','Consultar e tratar pedidos',both,true,'codigo_leitura','ml-sync / shopee-sync; validar ciclo'],
 ['expedicao','Expedição e documentos do pedido',both,true,'parcial','pages/expedicao/separacao.html; confirmar etiqueta e status'],
 ['pergunta','Responder pergunta',ml,true,'codigo_acao','ml-perguntas: responder'],
 ['mensagem','Responder mensagem pós-venda',ml,true,'codigo_acao','ml-mensagens: enviar texto'],
 ['chat','Responder chat',sh,true,'codigo_acao','shopee-chat: enviar texto'],
 ['anexo','Enviar anexo ou mídia',both,true,'lacuna','Texto existente; validar mídia por canal/tipo'],
 ['reclamacao','Responder reclamação',both,true,'parcial','pos-venda: enviar; verificar canal/destinatário'],
 ['devolucao','Autorizar ou tratar devolução',both,true,'codigo_acao','pos-venda: ações específicas com autorização'],
 ['decisao_livre','Outra resolução de pós-venda',both,true,'lacuna','decisao_livre registra e exige ação no marketplace'],
 ['pausa','Pausar e reativar anúncio',both,true,'simulacao','Central de Operações: contratos/fixtures'],
 ['estoque','Alterar estoque e variação',both,true,'simulacao','Central: sem escrita; estoque multi-origem não validado'],
 ['prazo','Alterar prazo de fabricação',both,true,'simulacao','Central: sem escrita; Shopee pendente'],
 ['editar_anuncio','Editar anúncio, fotos e variações',both,false,'lacuna','ml-anuncios sincroniza, anuncios.html edita cadastro interno'],
 ['criar_anuncio','Criar e publicar anúncio',both,false,'lacuna','Rascunho local; publicação não validada'],
 ['preco','Alterar preço',both,false,'simulacao','Custo/margem por empresa pendentes'],
 ['ads','Criar ou ajustar campanha ADS',both,false,'parcial','Painéis e diagnóstico; escrita não validada'],
 ['promocao','Tratar promoções',both,false,'parcial','Painel; aprovação/execução não validada'],
 ['full','Planejar e realizar envio Full',ml,true,'lacuna','ml-full leitura; registro local não cria envio remoto'],
 ['reputacao','Acompanhar reputação e alertas',both,true,'codigo_leitura','Painéis e indicadores; validar tratamento'],
 ['ferias','Modo férias e retomada',sh,true,'lacuna','Contexto conhecido; comando oficial não verificado'],
 ['suporte','Suporte e configuração administrativa',both,false,'nao_verificado','Exceções de proprietário e credenciais']
].map(([id,titulo,plataformas,critica,estadoCodigo,evidencia])=>Object.freeze({id,titulo,plataformas,critica,estadoCodigo,evidencia})));
const txt=(x,n=300)=>typeof x==='string'&&x.trim().length>0&&x.length<=n;
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(x);
const k=(...v)=>JSON.stringify(v);
const conta=(c)=>ESCOPO_NOX.find(x=>x.canal===c.canal&&x.empresa===c.empresa);
const tarefa=(c)=>TAREFAS.find(t=>t.id===c.tarefa&&t.plataformas.includes(conta(c)?.plataforma));
const data=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
export const novaCobertura=()=>({schema:POLITICA_COB,executavel:false,eventos:[]});
function estado(s){if(s?.schema!==POLITICA_COB||s.executavel!==false||!Array.isArray(s.eventos)||s.eventos.length>30000)throw Error('Histórico inválido.');return s;}
export function registrarCobertura(s,c,agora=Date.now()){
 estado(s);const t=tarefa(c);if(!t||!uuid(c.id)||s.eventos.some(e=>e.id===c.id)||!Number.isFinite(agora)||!txt(c.responsavel,100)||!txt(c.evidencia,1000)||s.eventos.length>=30000)throw Error('Conta, tarefa, evidência ou ID inválidos.');
 const base={id:c.id,tipo:c.tipo,empresa:c.empresa,canal:c.canal,tarefa:t.id,responsavel:c.responsavel.trim(),evidencia:c.evidencia.trim(),em:new Date(agora).toISOString(),executavel:false};
 if(c.tipo==='teste'){
  if(!['aprovado_local','falhou','nao_testado'].includes(c.resultado)||!['mock','ambiente_teste_declarado'].includes(c.ambiente))throw Error('Teste somente local ou ambiente de teste declarado.');Object.assign(base,{resultado:c.resultado,ambiente:c.ambiente});
 }else if(c.tipo==='ocorrencia'){
  if(!txt(c.ocorrencia,100)||!data(c.dia)||!['erp_reconciliado','plataforma','contingencia','pendente'].includes(c.resultado))throw Error('Ocorrência exige ID estável, dia e resultado.');
  const anteriores=s.eventos.filter(e=>e.tipo==='ocorrencia'&&e.empresa===c.empresa&&e.canal===c.canal&&e.ocorrencia===c.ocorrencia.trim());
  if(anteriores.some(e=>e.tarefa!==c.tarefa||e.dia!==c.dia))throw Error('Não reutilizar ocorrência para outra tarefa ou data.');
  if(c.resultado==='erp_reconciliado'&&c.reconciliado!==true)throw Error('Conclusão exclusivamente no ERP requer confirmação de resultado.');
  // Se houve uso externo direto da plataforma, jamais conta como 100% ERP.
  if(c.resultado==='erp_reconciliado'&&anteriores.some(e=>['plataforma','contingencia'].includes(e.resultado)))throw Error('Ocorrência já utilizou canal externo; não conta como exclusiva do ERP.');
  Object.assign(base,{ocorrencia:c.ocorrencia.trim(),dia:c.dia,resultado:c.resultado,reconciliado:c.reconciliado===true,origem:'declaracao_local'});
 }else throw Error('Tipo de registro inválido.');
 return {...s,eventos:[...s.eventos,base]};
}
export function importarCobertura(s){estado(s);let r=novaCobertura();for(const e of s.eventos){if(e.executavel!==false||!Number.isFinite(Date.parse(e.em)))throw Error('Evento inválido.');r=registrarCobertura(r,e,Date.parse(e.em));}return r;}
export function avaliarCobertura(s,{inicio,fim}={}){
 estado(s);if(!data(inicio)||!data(fim)||inicio>fim)throw Error('Período inválido.');
 const testes=new Map(),obs=new Map();for(const e of s.eventos){if(e.tipo==='teste')testes.set(k(e.empresa,e.canal,e.tarefa),e);else if(e.tipo==='ocorrencia'&&e.dia>=inicio&&e.dia<=fim){const id=k(e.empresa,e.canal,e.ocorrencia),ant=obs.get(id);obs.set(id,{...e,externa:ant?.externa===true||['plataforma','contingencia'].includes(e.resultado)});}}
 const contas=ESCOPO_NOX.map(c=>{const tarefas=TAREFAS.filter(t=>t.plataformas.includes(c.plataforma)).map(t=>({...t,teste:testes.get(k(c.empresa,c.canal,t.id))??null,homologacaoReal:false}));const linhas=[...obs.values()].filter(e=>e.canal===c.canal&&e.empresa===c.empresa);const completas=linhas.filter(e=>!e.externa&&e.resultado==='erp_reconciliado'&&e.reconciliado).length;
 return {...c,tarefas,total:linhas.length,completas,externas:linhas.filter(x=>x.externa).length,pendentes:linhas.filter(x=>!x.externa&&x.resultado!=='erp_reconciliado').length,coberturaDeclarada:linhas.length?100*completas/linhas.length:null,criticasNaoHomologadas:tarefas.filter(x=>x.critica).length,executavel:false};});
 const total=contas.reduce((a,c)=>a+c.total,0),completas=contas.reduce((a,c)=>a+c.completas,0);
 return {schema:'nox-cobertura-relatorio-v1',executavel:false,inicio,fim,contas,total,completas,coberturaDeclarada:total?100*completas/total:null,meta:99.9,metaComprovada:false,nota:'Ocorrências declaradas localmente; não prova completude da captura. Testes e mocks não entram no denominador. Nenhum fluxo crítico homologado de ponta a ponta neste módulo.'};
}
// Laboratório separado para as lacunas de anexos/expedição, decisão livre, anúncios e Full.
// Não aceita conta/identificador real e não representa contrato oficial da API.
const DEMO=Object.freeze([{empresa:'DEMO-1',canal:'ML-DEMO-A',plataforma:'mercado_livre'},{empresa:'DEMO-2',canal:'ML-DEMO-B',plataforma:'mercado_livre'},{empresa:'DEMO-2',canal:'SHOPEE-DEMO',plataforma:'shopee'}]);
export const CONTAS_LAB=DEMO;
export const LACUNAS_LAB=Object.freeze({
 anexo:{titulo:'Enviar anexo',campos:['referenciaArquivo','tipoMidia','tamanhoBytes','mensagem'],plataformas:both},
 expedicao:{titulo:'Solicitar documento/etiqueta',campos:['pedido','documento'],plataformas:both},
 decisao_livre:{titulo:'Propor resolução de pós-venda',campos:['ocorrencia','solucao'],plataformas:both},
 editar_anuncio:{titulo:'Editar conteúdo/variação',campos:['titulo','descricao','sku','variacao','referenciaMidia','compatibilidade'],plataformas:both},
 criar_anuncio:{titulo:'Preparar publicação',campos:['titulo','descricao','sku','categoria','referenciaMidia','compatibilidade','precoCent','estoque','prazoDias'],plataformas:both},
 full:{titulo:'Planejar envio Full',campos:['sku','quantidade','deposito','dataPrevista'],plataformas:ml},
 ferias:{titulo:'Alterar modo férias',campos:['estado','dataRetorno'],plataformas:sh}
});
export const novoLab=()=>({schema:'nox-lacunas-lab-v1',executavel:false,eventos:[],intencoes:[]});
export function evoluirLab(s,c,agora=Date.now()){
 if(s?.schema!=='nox-lacunas-lab-v1'||s.executavel!==false||!Array.isArray(s.eventos)||!Array.isArray(s.intencoes)||!uuid(c.id)||s.eventos.some(e=>e.id===c.id)||!txt(c.motivo,1000)||!Number.isFinite(agora))throw Error('Comando inválido ou repetido.');
 const n=structuredClone(s),a=DEMO.find(x=>x.empresa===c.empresa&&x.canal===c.canal),tipo=LACUNAS_LAB[c.tarefa],em=new Date(agora).toISOString();if(!a||!tipo?.plataformas.includes(a.plataforma)||!/^DEMO-[A-Z0-9-]{1,50}$/.test(c.alvo))throw Error('Somente conta e alvo fictícios aplicáveis.');
 if(c.tipo==='rascunho'){
  if(!c.dados||Object.keys(c.dados).length!==tipo.campos.length||!tipo.campos.every(k=>txt(c.dados[k],1000)))throw Error('Campos da intenção incompletos.');
  if(c.tarefa==='anexo'&&(!['imagem','pdf','outro'].includes(c.dados.tipoMidia)||!/^[1-9][0-9]{0,8}$/.test(c.dados.tamanhoBytes))||c.tarefa==='criar_anuncio'&&(!/^[1-9][0-9]{0,8}$/.test(c.dados.precoCent)||!/^\d{1,6}$/.test(c.dados.estoque)||!/^\d{1,2}$/.test(c.dados.prazoDias))||c.tarefa==='full'&&(!/^[1-9][0-9]{0,5}$/.test(c.dados.quantidade)||!data(c.dados.dataPrevista))||c.tarefa==='ferias'&&(!['ativar','desativar'].includes(c.dados.estado)||!data(c.dados.dataRetorno)))throw Error('Quantidade ou modo férias inválido.');
  if(n.intencoes.some(x=>x.empresa===c.empresa&&x.canal===c.canal&&x.alvo===c.alvo&&['rascunho','revisado','incerto','divergente'].includes(x.estado)))throw Error('Intenção anterior pendente para este alvo.');
  n.intencoes.push({id:c.id,empresa:c.empresa,canal:c.canal,alvo:c.alvo,tarefa:c.tarefa,dados:{...c.dados},estado:'rascunho',executavel:false,tentativas:0});
 }else{
  const x=n.intencoes.find(x=>x.id===c.intencao&&x.empresa===c.empresa&&x.canal===c.canal&&x.alvo===c.alvo&&x.tarefa===c.tarefa);if(!x)throw Error('Intenção não corresponde ao alvo.');
  if(c.tipo==='revisar'&&x.estado==='rascunho')x.estado='revisado';
  else if(c.tipo==='simular'&&x.estado==='revisado'&&['confirmar','rejeitar','timeout','ack_sem_releitura','divergir'].includes(c.resultado)){x.tentativas++;x.estado=({confirmar:'confirmado_ficticio',rejeitar:'rejeitado',timeout:'incerto',ack_sem_releitura:'incerto',divergir:'divergente'})[c.resultado];}
  else if(c.tipo==='reler'&&['incerto','divergente'].includes(x.estado)&&['confirmar','divergir','indisponivel'].includes(c.resultado)){x.estado=c.resultado==='confirmar'?'confirmado_ficticio':c.resultado==='divergir'?'divergente':'incerto';}
  else if(c.tipo==='arquivar'&&['rascunho','revisado','rejeitado','confirmado_ficticio'].includes(x.estado))x.estado='arquivado';
  else throw Error('Transição não permitida; timeout não autoriza reenvio.');
 }
 n.eventos.push({id:c.id,tipo:c.tipo,intencao:c.intencao??c.id,empresa:c.empresa,canal:c.canal,tarefa:c.tarefa,alvo:c.alvo,motivo:c.motivo,resultado:c.resultado??null,em,executavel:false});return n;
}
