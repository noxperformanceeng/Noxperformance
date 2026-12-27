// Catálogo real: leitura GET do ERP, nenhuma credencial persistida e nenhuma permissão de escrita.
import {contratoML,candidatoShopee} from './contratos-operacionais.mjs';
import {consultar,consolidar} from './leitura.mjs';
export const ESCOPO_NOX=Object.freeze([
 Object.freeze({canal:'1',empresa:'1',plataforma:'mercado_livre'}),
 Object.freeze({canal:'2',empresa:'2',plataforma:'mercado_livre'}),
 Object.freeze({canal:'3',empresa:'2',plataforma:'shopee'})
]);
const id=x=>String(x??'');
const chave=(...v)=>JSON.stringify(v.map(id));
const certa=f=>['lida','vazia'].includes(f?.situacao);
const fresca=(d,agora,limite)=>Number.isFinite(Date.parse(d))&&Date.parse(d)<=agora&&agora-Date.parse(d)<=limite;
const identificador=(p,i)=>p==='mercado_livre'?/^MLB[0-9]{1,20}$/.test(i):/^[0-9]{1,20}$/.test(i);
export const OPERACOES=Object.freeze({pausar:'Pausar',reativar:'Reativar',estoque:'Estoque',prazo:'Prazo de fabricação',preco:'Preço',ads:'ADS',promocao:'Promoção'});
export function formarCatalogo(coleta,agora=Date.now()){
 const {dados:d={},fontes:f={},consultadoEm}=coleta??{};
 const erro=motivo=>({ok:false,motivo,linhas:[],contas:[],fontes:f,executavel:false});
 if(!fresca(consultadoEm,agora,300000)||!certa(f.canais)||d.canais?.length!==3||new Set(d.canais.map(c=>id(c.id))).size!==3||!ESCOPO_NOX.every(e=>d.canais.some(c=>id(c.id)===e.canal&&id(c.empresa_id)===e.empresa&&c.plataforma===e.plataforma)))return erro('Identidade das três contas não confirmada; catálogo bloqueado.');
 const contas=d.canais.map(c=>({canal:id(c.id),empresa:id(c.empresa_id),plataforma:c.plataforma,nome:String(c.nome??''),situacao:c.situacao??null}));
 if(!certa(f.anuncios))return erro('Cadastro de anúncios indisponível ou incompleto.');
 const contaPorId=new Map(contas.map(c=>[c.canal,c]));
 const fontesCanal={anuncios:null,ml:'mercado_livre',mlSemana:'mercado_livre',full:'mercado_livre',shopee:'shopee'};
 for(const [nome,plataforma] of Object.entries(fontesCanal)){
  const rows=d[nome]??[],seen=new Set();
  if(!Array.isArray(rows))return erro('Formato de fonte inválido: '+nome);
  if(!certa(f[nome])&&rows.length)return erro('Fonte parcial contém dados não confirmados: '+nome);
  for(const row of rows){
   const c=contaPorId.get(id(row.canal_id)),item=id(nome==='anuncios'?row.anuncio_id:row.item_id),variacao=id(row.variacao_id),data=nome==='mlSemana'?row.semana:nome==='shopee'?row.dia:'';
   const k=chave(row.canal_id,item,variacao,data);
   if(!c||plataforma&&c.plataforma!==plataforma||!item||seen.has(k))return erro('Duplicidade ou escopo inválido na fonte '+nome+'.');
   seen.add(k);
  }
 }
 const produtos=new Set((d.anuncios??[]).map(r=>id(r.produto_id)).filter(Boolean));
 if((d.produtos??[]).some(p=>!produtos.has(id(p.id)))||new Set((d.produtos??[]).map(p=>id(p.id))).size!==(d.produtos??[]).length)return erro('Produtos fora do vínculo consultado.');
 const leitura=consolidar(coleta,Date.parse(consultadoEm));
 // Uma linha de variação não herda a permissão do item pai.
 const variados=new Set([...(d.anuncios??[]).filter(x=>id(x.variacao_id)!=='').map(x=>chave(x.canal_id,x.anuncio_id)),...(d.full??[]).filter(x=>id(x.variacao_id)!=='').map(x=>chave(x.canal_id,x.item_id))]);
 const linhas=leitura.linhas.map(a=>{
  const c=contaPorId.get(a.canal);
  const possuiVariacoes=variados.has(chave(a.canal,a.anuncio));
  return {...a,empresaId:id(a.empresaId),contaAtiva:c.situacao==='ativo',possuiVariacoes,identidadeValida:identificador(a.plataforma,a.anuncio),executavel:false};
 });
 return {ok:true,consultadoEm,contas,linhas,fontes:f,executavel:false,parcial:Object.values(f).some(x=>!certa(x))};
}
export async function carregarCatalogoReal({token,chavePublica,sinal,fetchFn=fetch,agora=Date.now()}){
 const coleta=await consultar({token,chavePublica,sinal,fetchFn,agora,contasPermitidas:ESCOPO_NOX.map(x=>x.canal)});
 return formarCatalogo(coleta,agora);
}
export function preverOperacao(catalogo,alvo,acao,valor,agora=Date.now()){
 const bloqueios=['Execução real desativada nesta versão.','Identidade do vendedor/loja e estado remoto precisam de verificação independente pela API.','Aprovação real e política de autonomia por conta ainda não homologadas.'];
 const r=catalogo?.ok&&catalogo.linhas.find(x=>x.chave===alvo);
 if(!r||!Object.hasOwn(OPERACOES,acao))return {ok:false,executavel:false,bloqueios:['Alvo ou operação inválida.']};
 const status=['pausar','reativar'].includes(acao);
 if(status?valor!==null:!Number.isFinite(valor)||valor<0||(['estoque','prazo'].includes(acao)&&(!Number.isSafeInteger(valor)||valor>(acao==='prazo'?90:100000)))||(['preco','promocao','ads'].includes(acao)&&(valor<=0||Math.abs(valor*100-Math.round(valor*100))>1e-7)))return {ok:false,executavel:false,bloqueios:['Valor inválido.']};
 if(!fresca(catalogo.consultadoEm,agora,300000))bloqueios.push('Catálogo expirado; consulte novamente.');
 if(catalogo.parcial)bloqueios.push('Uma ou mais fontes estão incompletas.');
 if(!r.contaAtiva||!r.identidadeValida)bloqueios.push('Conta inativa ou identificador inválido.');
 if(!fresca(r.situacaoEm,agora,86400000)||r.situacao===null)bloqueios.push('Situação sincronizada antiga ou desconhecida.');
 if(r.variacao||r.possuiVariacoes)bloqueios.push('Este item tem variações: não converter ação por variação em alteração do item pai.');
 if(!r.produtoId||r.pendencias.some(p=>/SKU|produto|revisado/.test(p)))bloqueios.push('Vínculo, SKU ou revisão do produto ainda não confirmados.');
 if(acao==='pausar'&&r.situacao!=='ativo'||acao==='reativar'&&!['pausado','não listado'].includes(r.situacao))bloqueios.push('Transição incompatível com a situação observada.');
 if(['estoque','prazo','reativar'].includes(acao))bloqueios.push('Estoque físico, calendário e capacidade não confirmados.');
 if(['preco','promocao','ads'].includes(acao))bloqueios.push('Custos por CNPJ, margem, orçamento e intervalo de alterações não confirmados.');
 if(r.plataforma==='shopee')bloqueios.push('Contrato oficial de escrita, modo férias, assinatura e permissões da loja não homologados.');
 if(acao==='prazo'&&r.plataforma==='mercado_livre')bloqueios.push('Categoria, limite e logística Flex/Full precisam ser verificados; não basta o prazo ERP.');
 if(acao==='estoque'&&r.plataforma==='mercado_livre'){
  bloqueios.push('Modelo de estoque e logística não identificados; estoque Full não é saldo físico.');
  if(valor===0||r.situacao==='pausado'&&valor>0)bloqueios.push('Possível alteração automática de status pelo estoque: confirmar substatus e aprovar explicitamente a transição; não tratar como simples ajuste de quantidade.');
 }
 if(acao==='reativar'&&r.plataforma==='mercado_livre')bloqueios.push('Exigir pausa manual e substatus remoto confirmado; não reativar anúncio bloqueado, encerrado ou sem estoque.');
 if(acao==='prazo'&&valor===0)bloqueios.push('Prazo zero significa remoção/alteração do termo; confirmar capacidade real de expedição antes de reduzir.');
 // Contrato documental condicional, nunca uma autorização ou chamada de escrita.
 if(acao==='prazo'&&r.plataforma==='mercado_livre'&&valor>45)bloqueios.push('Prazo maior que o limite documental de 45 dias.');
 const contrato=r.plataforma==='mercado_livre'&&r.identidadeValida&&!r.variacao&&!r.possuiVariacoes?contratoML({anuncio:r.anuncio,acao,valor}):null;
 const candidato=r.plataforma==='shopee'?candidatoShopee(acao):null;
 return {ok:true,executavel:false,alvo:{empresa:r.empresaId,canal:r.canal,plataforma:r.plataforma,anuncio:r.anuncio,variacao:r.variacao},acao,valor,observado:{situacao:r.situacao,preco:r.preco,estoqueAnuncio:r.estoqueAnuncio,atualizadoEm:r.situacaoEm},contrato,candidato,bloqueios};
}
