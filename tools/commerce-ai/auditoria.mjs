// Auditoria determinística. Evidência e responsável funcional, nunca usuário real.
// Não cria recados nem escreve ERP. Valores de SLA e limites são propostas de homologação.
export const REGRAS_AUDITORIA=Object.freeze({
 identidade:{area:'cadastro',p:1,titulo:'Confirmar empresa e identidade do anúncio',horas:24},
 vinculo:{area:'cadastro',p:1,titulo:'Corrigir vínculo anúncio × produto/SKU',horas:24},
 revisao:{area:'marketplace',p:3,titulo:'Revisar anúncio cadastrado',horas:168},
 sincronizacao:{area:'integracoes',p:1,titulo:'Verificar situação sincronizada',horas:24},
 metricas:{area:'integracoes',p:2,titulo:'Verificar qualidade das métricas',horas:72},
 preco:{area:'marketplace',p:2,titulo:'Confirmar preço por anúncio/variação',horas:72},
 duplicidade:{area:'cadastro',p:1,titulo:'Investigar anúncio/variação duplicado',horas:24},
 custo:{area:'custos',p:2,titulo:'Completar referência de custo',horas:72},
 custo_vencido:{area:'custos',p:2,titulo:'Revisar referência de custo antiga',horas:72},
 custo_cnpj:{area:'custos',p:1,titulo:'Confirmar custo por CNPJ antes de precificar',horas:24},
 industria:{area:'compras',p:2,titulo:'Conferir evidências de origem industrial',horas:72},
 encargos:{area:'financeiro',p:2,titulo:'Revisar classificação de encargo',horas:72},
 fiscal:{area:'financeiro',p:2,titulo:'Conferir pendências fiscais declaradas',horas:72},
 eventos:{area:'integracoes',p:1,titulo:'Investigar eventos ML antigos aguardando processamento',horas:24},
 fonte:{area:'integracoes',p:2,titulo:'Verificar disponibilidade/escopo da coleta',horas:72}
});
export const AREAS=Object.freeze({cadastro:'Cadastro / Engenharia',marketplace:'Marketplace',integracoes:'TI / Integrações',custos:'Custos / Engenharia + Financeiro',compras:'Compras / Almoxarifado',financeiro:'Financeiro / Contabilidade'});
const id=x=>String(x??'');
const chave=(regra,escopo)=>JSON.stringify([regra,escopo.empresaId??null,escopo.canal??null,escopo.tipo,escopo.id]);
const lida=x=>x?.situacao==='lida';
const legivel=x=>['lida','vazia'].includes(x?.situacao);
const dias=(a,b)=>(a-b)/86400000;
const esc=(tipo,id,empresaId=null,canal=null)=>({tipo,id:String(id),empresaId:empresaId===null?null:String(empresaId),canal:canal===null?null:String(canal)});
const limpa=s=>typeof s==='string'&&s.length>0;
const dataValida=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T12:00:00Z'))&&new Date(s+'T12:00:00Z').toISOString().slice(0,10)===s;
export function auditarERP({leitura,dados={},custos=null,industrial=null,extra=null,agora=Date.now()}={}){
  const testes=new Map(),fontes=leitura?.fontes??{};
  function teste(regra,escopo,status,evidencia){
    const k=chave(regra,escopo),anterior=testes.get(k),r=REGRAS_AUDITORIA[regra],t={chave:k,regra,escopo,status,evidencia,area:r.area,prioridade:r.p,titulo:r.titulo,slaHoras:r.horas};
    // Se múltiplas observações existem, falha prevalece; desconhecido nunca vira OK.
    const pesos={ok:0,desconhecido:1,falha:2};if(!anterior||pesos[status]>pesos[anterior.status])testes.set(k,t);
  }
  if(!Number.isFinite(agora))throw Error('Data de auditoria inválida');
  for(const [nome,f] of Object.entries(fontes)){
    teste('fonte',esc('fonte',nome),lida(f)?'ok':legivel(f)?'desconhecido':'falha',lida(f)?'Leitura retornou linhas; escopo RLS não comprovado.':legivel(f)?'Fonte vazia: não comprova ausência de dados.':'Fonte indisponível ou truncada.');
  }
  const canais=new Map((dados.canais??[]).map(c=>[id(c.id),c])),raw=new Map();
  for(const a of dados.anuncios??[]){if(!canais.has(id(a.canal_id)))continue;const k=JSON.stringify([id(a.canal_id),id(a.anuncio_id),id(a.variacao_id)]);raw.set(k,(raw.get(k)??0)+1);}
  const grupos=[
    ['vinculo',['sem cadastro de anúncio','sem produto vinculado','produto não disponível à consulta','produto inativo','SKU ausente ou divergente'],['anuncios','produtos']],
    ['revisao',['não revisado'],['anuncios']],
    ['sincronizacao',['situação remota sem leitura recente','ausente da foto mais recente ou foto antiga'],[]],
    ['metricas',['métricas semanais ausentes ou desatualizadas','contador de visitas diminuiu; período não confiável'],[]],
    ['preco',['preço sem leitura específica','preço sem leitura recente'],[]]
  ];
  for(const x of leitura?.linhas??[]){
    const k=JSON.stringify([id(x.canal),id(x.anuncio),id(x.variacao)]),e=esc('anuncio',JSON.stringify([id(x.anuncio),id(x.variacao)]),x.empresaId??null,x.canal??null),p=x.pendencias??[];
    const status=!x.empresaId||!limpa(x.anuncio)||!limpa(x.canal)?'falha':lida(fontes.canais)?'ok':'desconhecido';
    teste('identidade',e,status,status==='falha'?'Empresa/conta/anúncio não identificado.':'Identidade observada; não constitui autorização de acesso.');
    for(const [regra,frases,fs] of grupos){
      const encontrados=p.filter(v=>frases.includes(v));
      const fontesNec=fs.length?fs:x.plataforma==='shopee'?['shopee']:regra==='metricas'?['mlSemana']:regra==='preco'&&x.variacao?['full']:['ml'];
      const suficiente=fontesNec.every(f=>lida(fontes[f]));
      const desconhecido=encontrados.some(y=>y==='produto não disponível à consulta'||y.includes('sem leitura')||y.includes('ausentes')||y.includes('foto antiga'));
      const s=encontrados.length?(desconhecido&&!suficiente?'desconhecido':'falha'):suficiente&&Array.isArray(x.pendencias)?'ok':'desconhecido';
      teste(regra,e,s,encontrados.join('; ')||(s==='ok'?'Sem inconsistência correspondente nesta leitura.':'Evidência insuficiente.'));
    }
    if((raw.get(k)??0)>1)teste('duplicidade',e,'falha','Múltiplas linhas cadastrais com a mesma conta, anúncio e variação.');
    else teste('duplicidade',e,lida(fontes.anuncios)&&raw.get(k)===1?'ok':'desconhecido','Verificação de unicidade na leitura, não no banco inteiro.');
  }
  if(custos){
    const refs=new Map(custos.referencias.map(x=>[id(x.id),x]));
    for(const x of leitura?.linhas??[]){
      if(!x.empresaId||!x.produtoId)continue;
      const e=esc('produto',x.produtoId,x.empresaId),r=refs.get(id(x.produtoId)),v=r?.custo_referencia,tem=(typeof v==='number'||typeof v==='string'&&v.trim()!=='')&&Number.isFinite(Number(v))&&Number(v)>0&&dataValida(r?.custo_referencia_em)&&Date.parse(r.custo_referencia_em)<=agora;
      teste('custo',e,lida(custos.fontes?.referencias)&&r?(tem?'ok':'falha'):'desconhecido',tem?'Referência global positiva e datada, não validada por empresa.':'Referência ausente, inválida ou não acessível.');
      teste('custo_vencido',e,tem?(dias(agora,Date.parse(r.custo_referencia_em))>90?'falha':'ok'):'desconhecido',tem?'Data de referência comparada ao limite ilustrativo de 90 dias.':'Sem data válida para verificar antiguidade.');
      teste('custo_cnpj',e,x.custosValidados===true?'ok':'falha','Não há perfil de custo por empresa validado na leitura; nenhuma precificação liberada.');
    }
  }
  if(industrial)for(const x of industrial.empresas??[]){
    const e=esc('produto',industrial.raiz,x.empresaId);
    teste('industria',e,!industrial.completo?'desconhecido':x.folhasSemCandidato?.length?'falha':'ok',!industrial.completo?'Coleta parcial/indisponível.':(x.folhasSemCandidato?.length??0)+' componentes-folha sem candidato de origem nesta leitura; dupla evidência não comprova custo líquido.');
  }
  if(extra){
    for(const [nome,f] of Object.entries(extra.fontes??{})){
      teste('fonte',esc('fonte',nome),lida(f)?'ok':legivel(f)?'desconhecido':'falha',lida(f)?'Fonte retornou dados.':legivel(f)?'Fonte vazia; escopo não comprovado.':'Coleta adicional indisponível ou truncada.');
    }
    for(const c of extra.encargos??[]){
      if(!limpa(id(c.id)))continue;
      const e=esc('encargo',id(c.id));teste('encargos',e,!c.revisado_em||!c.categoria_financeira_id?'falha':'ok','Tipo de encargo '+id(c.codigo)+' · '+id(c.plataforma)+'; classificação e revisão cadastral.');
    }
    for(const x of extra.fiscal??[]){
      const e=esc('competencia',id(x.competencia),id(x.empresa_id));
      teste('fiscal',e,Array.isArray(x.faltando)?x.faltando.length?'falha':'ok':'desconhecido',Array.isArray(x.faltando)?x.faltando.length+' campos/documentos sinalizados na competência; não comprova débito fiscal.':'Lista de pendências não confirmada.');
    }
    for(const x of extra.eventos??[]){
      const e=esc('fila_eventos','ml',x.empresaId,x.canal);
      teste('eventos',e,x.situacao==='lida'&&Number.isInteger(x.antigos)&&x.antigos>0?'falha':x.verificacaoCompleta===true&&x.antigos===0?'ok':'desconhecido',x.situacao==='lida'?x.antigos+' eventos não processados há mais de duas horas na leitura; causa desconhecida.':'Coleta parcial, vazia ou identidade não confirmada.');
    }
  }
  const verificacoes=[...testes.values()],pendencias=verificacoes.filter(x=>x.status==='falha').sort((a,b)=>a.prioridade-b.prioridade||a.chave.localeCompare(b.chave)),incertas=verificacoes.filter(x=>x.status==='desconhecido');
  return {modo:'observador',executavel:false,em:new Date(agora).toISOString(),verificacoes,pendencias,incertas,grupos:Object.entries(AREAS).map(([area,nome])=>({area,nome,total:pendencias.filter(x=>x.area===area).length,criticas:pendencias.filter(x=>x.area===area&&x.prioridade===1).length}))};
}
