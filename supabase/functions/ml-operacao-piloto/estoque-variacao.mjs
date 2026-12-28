// Estoque por variação: decisões puras; nenhum acesso externo ou agendamento.
export function modeloConta(u, seller) {
  if(String(u?.id)!==String(seller)||!Array.isArray(u?.tags)) return null;
  return u.tags.some(t=>['warehouse_management','multiwarehouse'].includes(t))?'armazem':'direto';
}
const valido=n=>Number.isSafeInteger(n)&&n>=0;
const upValido=id=>typeof id==='string'&&/^MLBU\d+$/.test(id);
const vinculado=v=>!!(v.user_product_id||v.inventory_id||v.stock_locations&&Object.keys(v.stock_locations).length);
const chave=(v,plano)=>JSON.stringify([String(v.id),v.user_product_id??null,v.inventory_id??null,v.available_quantity,plano.modo,plano.quantidade,plano.local??null,plano.versao??null,plano.locais??null]);
export async function planoVariacao(i,v,modelo,consultar) {
  const bloquear=motivo=>({id:String(v.id),pode:false,motivo});
  if(!modelo)return bloquear('Modelo de estoque da conta não confirmado.');
  const up=v.user_product_id;
  if(v.inventory_id||v.item_relations?.length)return bloquear('Estoque Full/inventário ou relação explícita: edição indisponível.');
  if(up && (!upValido(up)||i.variations.some(x=>x.id!==v.id&&x.user_product_id===up)))return bloquear('Produto vinculado não identificado de forma única nesta publicação.');
  if(!up && vinculado(v))return bloquear('Estoque vinculado sem identificador de produto válido.');
  let p;
  if(modelo==='direto'){
    if(v.stock_locations&&Object.keys(v.stock_locations).length)return bloquear('Estoque por local sem modelo de depósito confirmado.');
    if(up){
      const s=await consultar(up);
      if(!s||s.erro)return bloquear('Não foi possível confirmar o estoque do produto vinculado.');
      // Sem multiorigem, o endpoint oficial é /items. O recurso de locais pode não existir nesse modelo.
      if(!s.ausente){
        if(!Array.isArray(s.locais)||s.locais.length!==1||s.locais[0].type!=='selling_address'||!valido(s.locais[0].quantity)||s.locais[0].quantity!==v.available_quantity)return bloquear('Estoque distribuído ou divergente: alteração direta bloqueada.');
      }
    }
    p={modo:'direto',quantidade:v.available_quantity,vinculado:!!up};
  }else{
    if(!up)return bloquear('Variação sem User Product para localizar o depósito.');
    const s=await consultar(up);
    if(!s||s.erro||s.ausente||!Array.isArray(s.locais)||!/^\d+$/.test(s.versao??''))return bloquear('Depósito ou versão do estoque não confirmados.');
    const locais=s.locais.filter(x=>x.type==='seller_warehouse');
    if(locais.length!==1||s.locais.length!==1)return bloquear('Estoque em múltiplos locais ou Full: exige seleção específica de depósito.');
    const l=locais[0];
    if(typeof l.store_id!=='string'||!l.store_id||typeof l.network_node_id!=='string'||!l.network_node_id||!valido(l.quantity)||l.quantity!==v.available_quantity)return bloquear('Depósito inválido ou estoque divergente da variação.');
    p={modo:'armazem',quantidade:l.quantity,vinculado:true,local:{store_id:l.store_id,network_node_id:l.network_node_id},versao:s.versao,locais:s.locais};
  }
  return {...p,id:String(v.id),pode:true,chave:chave(v,p)};
}
export function pedidoVariacao(i,v,p,n) {
  if(!p?.pode||!valido(n)||n>9999||n===p.quantidade)return null;
  const esperado=i.variations.map(x=>({id:String(x.id),quantidade:x.id===v.id?n:x.available_quantity}));
  if(!esperado.some(x=>x.quantidade>0))return null;
  return {esperado,body:p.modo==='armazem'?{locations:[{...p.local,quantity:n}]}:{variations:i.variations.map(x=>x.id===v.id?{id:x.id,available_quantity:n}:{id:x.id})}};
}

// Só campos que influenciam a segurança da alteração de estoque.
// Não cancela por atualização de descrição, preço, relógio ou metadados voláteis.
export function assinaturaEstoqueVariacoes(i) {
  return JSON.stringify([i.id,String(i.seller_id),i.status,
    [...(i.sub_status??[])].sort(),i.shipping?.logistic_type,i.inventory_id??null,
    i.catalog_listing,i.user_product_id??null,i.stock_locations??null,
    [...(i.variations??[])].map(v=>[String(v.id),v.available_quantity,v.user_product_id??null,v.inventory_id??null]).sort((a,b)=>a[0].localeCompare(b[0]))]);
}
export async function conferirVariacao({ler,consultarSaldo,plano,quantidade,verificar,aceito,esperar}) {
  let item=null,localOk=false,confirmado=false;
  for(const atraso of (aceito?[0,750,1500,3000,5000]:[0])){
    if(atraso)await esperar(atraso);
    const [r,s]=await Promise.allSettled([ler(),consultarSaldo?consultarSaldo():Promise.resolve(null)]);
    item=r.status==='fulfilled'?r.value:null;
    const saldo=s.status==='fulfilled'?s.value:null;
    const l=saldo?.locais?.[0];
    localOk=!consultarSaldo||(!saldo?.erro&&!saldo?.ausente&&saldo?.locais?.length===1&&l.type==='seller_warehouse'&&l.store_id===plano.local.store_id&&l.network_node_id===plano.local.network_node_id&&l.quantity===quantidade);
    confirmado=!!item&&verificar(item)&&localOk;
    if(confirmado)break;
  }
  return {item,localOk,confirmado};
}

// A declaração comercial não é uma contagem física. A verificação é feita pelo ERP;
// saldo positivo ou falta de histórico exigem apuração. Vínculo pendente é cadastral.
export function diagnosticarComponente(saldo,vinculado){
 const campos=['fisico','reservado','fora_local','disponivel','almoxarifado','movimentos'];
 const valido=!!saldo&&campos.every(k=>saldo[k]!==null&&saldo[k]!==undefined&&saldo[k]!==''&&Number.isFinite(Number(saldo[k])));
 const positivo=valido&&(Number(saldo.almoxarifado)>0||Number(saldo.disponivel)>0);
 const historico=valido&&Number(saldo.movimentos)>0;
 const negativo=valido&&(Number(saldo.almoxarifado)<0||Number(saldo.fisico)<0);
 return {positivo,pendencia_cadastro:!vinculado,divergencia:!historico||positivo||negativo,
 motivo:!valido?'Não foi possível confirmar o saldo do componente; solicite conferência ao almoxarifado.':positivo?'O componente '+(saldo.codigo||'selecionado')+' consta com estoque no ERP (almoxarifado: '+saldo.almoxarifado+' un.; disponível: '+saldo.disponivel+' un.). Verifique com o responsável pelo almoxarifado.':!historico?'Não há histórico de estoque suficiente. Solicite conferência ao almoxarifado.':negativo?'O ERP registra saldo negativo. Solicite conferência ao almoxarifado.':'O componente '+(saldo.codigo||'selecionado')+' está sem saldo positivo registrado no almoxarifado.'};
}
// Uma ocorrência encerrada só libera o pedido original se vínculo e saldo auditado
// permanecem válidos. A contagem pertence exclusivamente à apuração.
export function apuracaoAindaValida(o,saldo,vinculado){
 const campos=['fisico','reservado','fora_local','disponivel','almoxarifado','movimentos'];
 return vinculado&&o?.estado==='encerrada'&&!!o.apuracao&&!!o.conclusao?.saldo&&
 Number.isFinite(o.apuracao.contagem)&&Number(saldo.almoxarifado)===o.apuracao.contagem&&
 campos.every(k=>saldo[k]!=null&&o.conclusao.saldo[k]!=null&&Number(saldo[k])===Number(o.conclusao.saldo[k]));
}

// Termos independentes: todos devem ocorrer no código ou descrição, em qualquer ordem.
// A lista permitida evita que caracteres da pesquisa sejam interpretados como operadores PostgREST.
export function filtroBuscaComponente(busca){
 if(typeof busca!=='string'||busca.trim().length<2||busca.trim().length>80)return null;
 const termos=[...new Set((busca.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}.-]*/gu)||[]).map(t=>t.replace(/[.-]+$/g,'')))];
 if(!termos.length||termos.length>12||termos.join('').length<2)return null;
 const exato=/^[\p{L}\p{N}][\p{L}\p{N}.-]*$/u.test(busca.trim())?busca.trim():null;
 const clausulas=termos.map(t=>'or(codigo.ilike.%'+t+'%,descricao.ilike.%'+t+'%)');
 return {termos,exato,filtro:'and('+clausulas.join(',')+')'};
}
export function priorizarCodigoComponente(exatos,resultados){
 return [...new Map([...(exatos||[]),...(resultados||[])].map(p=>[String(p.id),p])).values()].slice(0,30);
}

// Auditoria de tentativas bloqueadas: nunca registra saldo inventado nem declara envio.
export async function registrarBloqueioOperacao(db,ctx,codigo,mensagem){
 const {usuario_id,usuario_nome,item_id,canal_id,antes,campo,pedido,justificativa,ocorrencia}=ctx;
 const dados={canal_id,campo,pedido,justificativa,ocorrencia,resultado:'bloqueado',codigo,motivo:mensagem,enviado:false};
 let registro=null;
 try{
  const {data,error}=await db.from('auditoria').insert({usuario_id,usuario_nome,tela:'marketplaces',tabela:'ml_itens',acao:'alterou',registro:item_id,antes:{...antes,canal_id},depois:dados,campos:[campo]}).select('id').single();
  if(!error&&data?.id)registro=data.id;
 }catch{/* Falha de auditoria também impede qualquer envio. */}
 if(!registro)console.error('ml_operacao_bloqueada_sem_auditoria',{canal_id,item_id,campo,codigo});
 return {erro:mensagem+(registro?'':' Não foi possível gravar a auditoria; comunique o responsável.'),resultado:'bloqueado',codigo,enviado:false,registro,ocorrencia};
}
