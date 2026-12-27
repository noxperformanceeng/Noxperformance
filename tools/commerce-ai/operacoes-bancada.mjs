// Bancada isolada: catálogo e estado remoto fictícios separados, sem HTTP/SDK/credenciais.
// Nenhum ID real é aceito e nada desta bancada representa aprovação real.
export const CONTAS_BANCADA=Object.freeze([
 Object.freeze({empresa:'DEMO-E1',canal:'DEMO-ML1',plataforma:'mercado_livre',vendedor:'DEMO-V1'}),
 Object.freeze({empresa:'DEMO-E2',canal:'DEMO-ML2',plataforma:'mercado_livre',vendedor:'DEMO-V2'}),
 Object.freeze({empresa:'DEMO-E2',canal:'DEMO-SH',plataforma:'shopee',vendedor:'DEMO-V3'})
]);
const acoes=['pausar','reativar','estoque','prazo'];
const cenarios=['normal','rejeitado','timeout_antes','timeout_depois','leitura_indisponivel','efeito_colateral','mudanca_concorrente'];
const chave=(a)=>JSON.stringify([a.empresa,a.canal,a.vendedor,a.anuncio,a.variacao]);
const idValido=x=>typeof x==='string'&&/^DEMO-[A-Z0-9-]{1,45}$/.test(x);
const inteiro=(x,max=100000)=>Number.isSafeInteger(x)&&x>=0&&x<=max;
const copia=x=>structuredClone(x);
const erro=motivo=>({ok:false,motivo,executavel:false});
const campos=['situacao','motivoPausa','estoque','prazo'];
const mesmoEstado=(a,b)=>!!a&&!!b&&campos.every(k=>a[k]===b[k]);
const conta=a=>CONTAS_BANCADA.find(c=>c.empresa===a?.empresa&&c.canal===a?.canal&&c.vendedor===a?.vendedor&&c.plataforma===a?.plataforma);
const alvoValido=a=>!!conta(a)&&idValido(a.anuncio)&&(a.variacao===''||idValido(a.variacao));
const agoraValido=n=>Number.isFinite(n)&&n>=0&&n<8.64e15;
const dadosValidos=x=>x&&['ativo','pausado'].includes(x.situacao)&&['manual','sem_estoque','nenhum'].includes(x.motivoPausa)&&inteiro(x.estoque)&&inteiro(x.prazo,90)&&Number.isSafeInteger(x.versao)&&x.versao>0;
export function catalogoBancada(){
 return CONTAS_BANCADA.flatMap(c=>[
  {...c,anuncio:'DEMO-INTAKE',variacao:'',modelo:'item_simples',logistica:'propria',temVariacoes:false,ferias:false,preVenda:c.plataforma==='shopee',categoriaPrazo:true,minPrazo:c.plataforma==='shopee'?2:0,maxPrazo:c.plataforma==='shopee'?15:45,saldoAlocado:12,reservaPromocao:0,prazoSeguro:2,estado:{situacao:'ativo',motivoPausa:'nenhum',estoque:5,prazo:3,versao:1}},
  {...c,anuncio:'DEMO-PAUSADO',variacao:'',modelo:'item_simples',logistica:'propria',temVariacoes:false,ferias:false,preVenda:c.plataforma==='shopee',categoriaPrazo:true,minPrazo:c.plataforma==='shopee'?2:0,maxPrazo:c.plataforma==='shopee'?15:45,saldoAlocado:8,reservaPromocao:0,prazoSeguro:2,estado:{situacao:'pausado',motivoPausa:'manual',estoque:4,prazo:3,versao:1}},
  {...c,anuncio:'DEMO-KIT-VARIADO',variacao:'DEMO-VAR-A',modelo:'variacao',logistica:'propria',temVariacoes:true,ferias:false,preVenda:false,categoriaPrazo:false,minPrazo:0,maxPrazo:0,saldoAlocado:5,reservaPromocao:0,prazoSeguro:2,estado:{situacao:'ativo',motivoPausa:'nenhum',estoque:3,prazo:0,versao:1}},
  ...(c.plataforma==='mercado_livre'?[{...c,anuncio:'DEMO-FULL',variacao:'',modelo:'full',logistica:'full',temVariacoes:false,ferias:false,preVenda:false,categoriaPrazo:false,minPrazo:0,maxPrazo:0,saldoAlocado:0,reservaPromocao:0,prazoSeguro:0,estado:{situacao:'ativo',motivoPausa:'nenhum',estoque:20,prazo:0,versao:1}}]:[])
 ]);
}
export function validarIntencao(row,acao,valor){
 if(!alvoValido(row)||!dadosValidos(row.estado)||!acoes.includes(acao))return erro('Alvo fictício ou ação inválida.');
 if(row.ferias!==false)return erro('Modo férias ou estado da loja desconhecido.');
 if(row.temVariacoes!==false||row.variacao!==''||row.modelo!=='item_simples'||row.logistica!=='propria')return erro('Variações, Full, Flex e multiorigem exigem contrato específico; não alterar o item pai.');
 const e=row.estado, depois=Object.fromEntries(campos.map(k=>[k,e[k]]));
 if(acao==='pausar'||acao==='reativar'){
  if(valor!==null)return erro('Status não recebe quantidade/prazo.');
  if(acao==='pausar'&&e.situacao!=='ativo')return erro('Somente anúncio ativo pode ser pausado.');
  if(acao==='reativar'&&(e.situacao!=='pausado'||e.motivoPausa!=='manual'||!inteiro(row.saldoAlocado)||e.estoque<1||e.estoque>row.saldoAlocado||!inteiro(row.prazoSeguro,90)||e.prazo<row.prazoSeguro))return erro('Pausa não manual, saldo insuficiente ou prazo incompatível com a capacidade.');
  depois.situacao=acao==='pausar'?'pausado':'ativo';depois.motivoPausa=acao==='pausar'?'manual':'nenhum';
 }else if(acao==='estoque'){
  if(!inteiro(valor)||!inteiro(row.saldoAlocado)||!inteiro(row.reservaPromocao)||valor>row.saldoAlocado||valor<row.reservaPromocao||valor===e.estoque)return erro('Quantidade excede a alocação, viola reserva ou não altera o saldo.');
  if(row.plataforma==='mercado_livre'&&(valor===0||e.motivoPausa==='sem_estoque'))return erro('Estoque zero ou retorno de falta pode mudar o status ML; requer fluxo explícito de transição.');
  depois.estoque=valor;
 }else{
  if(!inteiro(valor,90)||!inteiro(row.prazoSeguro,90)||!inteiro(row.minPrazo,90)||!inteiro(row.maxPrazo,90)||row.categoriaPrazo!==true||valor===e.prazo||valor<row.prazoSeguro||valor<row.minPrazo||valor>row.maxPrazo)return erro('Prazo incompatível com a categoria ou capacidade.');
  if(row.plataforma==='mercado_livre'&&valor>45)return erro('Limite documental ML: 45 dias.');
  if(row.plataforma==='shopee'&&row.preVenda!==true)return erro('Não converter anúncio Shopee para pré-venda automaticamente.');
  depois.prazo=valor;
 }
 return {ok:true,antes:copia(e),esperado:depois,executavel:false};
}
// Servidor fictício separado: aplica a ação por regra própria, não recebe estado esperado.
// A releitura consulta o Map, não a intenção; em timeout_depois, o estado mudou.
export function criarBancada({relogio=Date.now}={}){
 const remoto=new Map(catalogoBancada().map(r=>[chave(r),copia(r)]));
 const operacoes=new Map(),historico=[];let parada=false;
 const rel=()=>relogio(), evento=(o,t)=>historico.push({id:o.id,tipo:t,estado:o.estado,em:rel(),executavel:false});
 function observar(alvo){const r=remoto.get(chave(alvo));return r?copia(r):null;}
 function listar(){return [...remoto.values()].map(copia);}
 function registros(){return [...operacoes.values()].map(copia);}
 function pendente(o){return ['rascunho','aprovado','incerto','divergente'].includes(o.estado);}
 function rascunhar({id,alvo,acao,valor,motivo}){
  if(parada||!idValido(id)||operacoes.has(id)||!alvoValido(alvo)||typeof motivo!=='string'||motivo.trim().length<10||motivo.length>300||!agoraValido(rel()))return erro('Identificador, alvo, motivo ou parada inválidos.');
  if([...operacoes.values()].some(o=>chave(o.alvo)===chave(alvo)&&pendente(o)))return erro('Já existe operação pendente neste anúncio/variação.');
  const r=observar(alvo);const p=validarIntencao(r,acao,valor);if(!p.ok)return p;
  const o={id,alvo:Object.fromEntries(['empresa','canal','plataforma','vendedor','anuncio','variacao'].map(k=>[k,r[k]])),acao,valor,motivo:motivo.trim(),antes:p.antes,esperado:p.esperado,estado:'rascunho',criadoEm:rel(),tentativas:0,executavel:false};
  operacoes.set(id,o);evento(o,'rascunho');return {ok:true,operacao:copia(o),executavel:false};
 }
 function aprovar(id){
  const o=operacoes.get(id);if(parada||o?.estado!=='rascunho'||rel()-o.criadoEm>300000||rel()<o.criadoEm)return erro('Rascunho indisponível ou expirado.');
  const atual=observar(o.alvo);if(!atual||atual.estado.versao!==o.antes.versao||!mesmoEstado(atual.estado,o.antes)||!validarIntencao(atual,o.acao,o.valor).ok)return erro('Estado mudou; descarte e prepare novamente.');
  o.estado='aprovado';o.aprovadoEm=rel();evento(o,'aprovacao_ficticia');return {ok:true,operacao:copia(o),executavel:false};
 }
 function verificar(o,indisponivel=false){
  const r=indisponivel?null:observar(o.alvo);o.observado=r?copia(r.estado):null;
  o.estado=!r||r.estado.versao<=o.antes.versao?'incerto':mesmoEstado(r.estado,o.esperado)?'confirmado_ficticio':'divergente';
  evento(o,'releitura');return {ok:true,operacao:copia(o),executavel:false};
 }
 function despachar(id,cenario='normal'){
  const o=operacoes.get(id);
  if(parada||o?.estado!=='aprovado'||o.tentativas!==0||!cenarios.includes(cenario)||rel()-o.aprovadoEm>300000||rel()<o.aprovadoEm)return erro('Operação não aprovada, vencida, repetida ou parada ativa.');
  const r=remoto.get(chave(o.alvo));
  // Simula alteração externa antes da comparação de versão.
  if(cenario==='mudanca_concorrente'){r.estado.estoque=Math.max(0,r.estado.estoque-1);r.estado.versao++;}
  if(r.estado.versao!==o.antes.versao||!mesmoEstado(r.estado,o.antes)||!validarIntencao(r,o.acao,o.valor).ok){o.estado='obsoleto';evento(o,'pre_leitura_bloqueou');return erro('Estado remoto mudou; sem envio, nova intenção necessária.');}
  o.tentativas=1;o.estado='incerto';evento(o,'tentativa_ficticia');
  if(cenario==='rejeitado'){o.estado='rejeitado';evento(o,'rejeicao_ficticia');return {ok:true,operacao:copia(o),executavel:false};}
  if(cenario==='timeout_antes')return {ok:true,operacao:copia(o),executavel:false};
  // Alteração pelo emulador, sem copiar o esperado da intenção.
  if(o.acao==='pausar'){r.estado.situacao='pausado';r.estado.motivoPausa='manual';}
  if(o.acao==='reativar'){r.estado.situacao='ativo';r.estado.motivoPausa='nenhum';}
  if(o.acao==='estoque')r.estado.estoque=o.valor;
  if(o.acao==='prazo')r.estado.prazo=o.valor;
  if(cenario==='efeito_colateral')r.estado[o.acao==='estoque'?'prazo':'estoque']++;
  r.estado.versao++;
  if(cenario==='timeout_depois')return {ok:true,operacao:copia(o),executavel:false};
  return verificar(o,cenario==='leitura_indisponivel');
 }
 function reconciliar(id){const o=operacoes.get(id);return o&&['incerto','divergente'].includes(o.estado)&&o.tentativas===1?verificar(o):erro('Sem resultado duvidoso para releitura.');}
 function descartar(id){const o=operacoes.get(id);if(!o||!['rascunho','aprovado'].includes(o.estado))return erro('Somente intenção sem tentativa pode ser descartada.');o.estado='descartado';evento(o,'descarte');return {ok:true,operacao:copia(o),executavel:false};}
 function parar(){parada=true;for(const o of operacoes.values())if(['rascunho','aprovado'].includes(o.estado)){o.estado='descartado';evento(o,'parada');}return {ok:true,executavel:false};}
 return Object.freeze({listar,registros,historico:()=>copia(historico),rascunhar,aprovar,despachar,reconciliar,descartar,parar});
}
