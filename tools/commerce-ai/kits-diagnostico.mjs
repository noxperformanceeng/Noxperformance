// Diagnóstico somente leitura. SKU é evidência de candidatura, nunca aprovação.
const id=x=>String(x??'');
const sku=x=>String(x??'').trim().toUpperCase();
const inteiro=x=>x!==null&&x!==''&&Number.isSafeInteger(Number(x))&&Number(x)>0;
export function diagnosticarVinculos({anuncios,produtos,estrutura,contas}){
 const mapa=new Map(produtos.map(p=>[id(p.id),p])),arestas=new Map(),porSku=new Map();
 for(const e of estrutura){const k=id(e.produto_id);if(!arestas.has(k))arestas.set(k,[]);arestas.get(k).push(e);}
 for(const p of produtos){const k=sku(p.codigo);if(!k||!arestas.has(id(p.id))||p.situacao!=='ativo')continue;if(!porSku.has(k))porSku.set(k,[]);porSku.get(k).push(p);}
 const conta=new Map(contas.map(c=>[id(c.id),id(c.empresa_id)]));
 function revisar(k,pilha=new Set(),prof=0){
  if(prof>10||pilha.has(k))return 'ciclo ou profundidade excedida';
  const p=mapa.get(k);if(!p||p.situacao!=='ativo'||!p.unidade)return 'produto/componente não ativo ou incompleto';
  const prox=new Set(pilha).add(k),vistos=new Set();
  for(const e of arestas.get(k)??[]){
   const f=id(e.componente_id);
   if(vistos.has(f)||!Number.isFinite(Number(e.quantidade))||Number(e.quantidade)<=0||typeof e.opcional!=='boolean')return 'componente duplicado, quantidade ou opcional inválido';
   vistos.add(f);const erro=revisar(f,prox,prof+1);if(erro)return erro;
  }
  return null;
 }
 const cache=new Map();
 const linhas=anuncios.map(a=>{
  const k=id(a.produto_id),p=mapa.get(k),direta=arestas.has(k),candidatos=(porSku.get(sku(a.sku))??[]).map(p=>({id:id(p.id),codigo:p.codigo,descricao:p.descricao}));
  if(direta&&!cache.has(k))cache.set(k,revisar(k));
  const motivos=[];
  if(!conta.has(id(a.canal_id)))motivos.push('empresa não confirmada');
  if(!k)motivos.push('sem vínculo');else if(!p||p.situacao!=='ativo')motivos.push('produto vinculado não ativo/visível');
  if(k&&!direta)motivos.push('confirmar se produto avulso, revenda ou kit sem ficha');
  if(p&&sku(a.sku)!==sku(p.codigo))motivos.push('SKU divergente ou vazio');
  if(!inteiro(a.quantidade))motivos.push('multiplicador do anúncio não confirmado');
  if(candidatos.length>1)motivos.push('SKU ambíguo');
  if(cache.get(k))motivos.push(cache.get(k));
  if(direta)motivos.push('validar ficha integral e inclusão de opcionais');
  return {empresa:conta.get(id(a.canal_id))??null,canal:id(a.canal_id),anuncio:id(a.anuncio_id),variacao:id(a.variacao_id),titulo:a.titulo??null,sku:a.sku??null,produto:k||null,quantidade:inteiro(a.quantidade)?Number(a.quantidade):null,direta,candidatos,motivos,area:'Cadastro / Engenharia',executavel:false};
 });
 return {executavel:false,catalogo:'somente produtos visíveis vinculados ou presentes nas estruturas ativas; não é busca no catálogo integral',indicadores:{comFicha:linhas.filter(x=>x.direta).length,candidatoUnico:linhas.filter(x=>!x.direta&&x.candidatos.length===1).length,candidatosAmbiguos:linhas.filter(x=>x.candidatos.length>1).length,multiplicadorPendente:linhas.filter(x=>x.quantidade===null).length},linhas};
}
// Prévia somente em memória da sessão real: saldo global não determina CNPJ,
// quantidade faltante ou destinatário. Não envia nem exporta comandos de recados.
export function prepararRecadosObservados(detalhe){
 if(!detalhe?.completo)return [];
 return (detalhe.componentes??[]).filter(x=>x.saldoERP&&x.saldoERP.disponivel<=0).map(x=>({
  produto:x.id,area:'PCP / Compras / Almoxarifado — confirmar responsável',escopo:'saldo global; empresa/pool não confirmado',
  impactos:detalhe.impactos??[],executavel:false,
  previaERP:{texto:'Confirmar saldo físico, reservas, empresa/pool, quantidade e data de reposição do componente '+(x.codigo??x.id)+'. Saldo global observado não positivo; não equivale a falta física confirmada.',automatico:true,prazo:null,link:null,de_id:null,para_id:null,quadro_id:null,lista_id:null}
 }));
}
