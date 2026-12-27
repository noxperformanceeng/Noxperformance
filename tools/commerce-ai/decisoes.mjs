// NOX Commerce AI — núcleo de decisão determinístico, sem I/O.
import { guardaOperacional, contextoOperacional, avaliarJanela } from './operacao.mjs';
export const MODOS = Object.freeze(['observador', 'simulador', 'supervisionado']);
export const TIPOS = Object.freeze({
  pausar: { rotulo: 'Pausar anúncio', campo: 'situacao', valor: 'pausado' },
  reativar: { rotulo: 'Reativar anúncio', campo: 'situacao', valor: 'ativo' },
  prazo: { rotulo: 'Alterar prazo (dias)', campo: 'prazo' },
  estoque: { rotulo: 'Alterar estoque', campo: 'estoque' },
  preco: { rotulo: 'Alterar preço (R$)', campo: 'preco' },
  ads: { rotulo: 'Alterar verba ADS (R$/dia)', campo: 'ads' },
  promocao: { rotulo: 'Participar de promoção', campo: 'promocao' }
});
export const POLITICA_DEMO = Object.freeze({ idadeMaximaHoras: 24, intervaloPrecoHoras: 168, variacaoPrecoMaxima: 0.05, margemMinima: 0.15, adsMaximo: 50 });
const abertos = new Set(['aguardando_aprovacao', 'aprovada_simulacao']);
const numerico = v => typeof v === 'number' && Number.isFinite(v);
export const chaveAnuncio = a => JSON.stringify([a.canal, a.anuncio, a.variacao ?? '']);
export function validar({ anuncio: a, tipo, valor, motivo, modo, fila = [], eventos = [], janelaAnalise = null, agora = Date.now(), politica = POLITICA_DEMO }) {
  const erros = [];
  if (!a || !Object.hasOwn(TIPOS, tipo) || !MODOS.includes(modo)) return ['Dados ou modo de operação inválidos.'];
  if (modo === 'observador') erros.push('Observador não cria propostas.');
  erros.push(...guardaOperacional({anuncio:a,tipo,valor,modo,eventos,agora}).erros);
  if(janelaAnalise!==null&&['preco','ads','promocao'].includes(tipo)){
    const janela=avaliarJanela(a,eventos,janelaAnalise.de,janelaAnalise.ate,agora);
    if(!janela.comparavel)erros.push(janela.motivo);
  }
  if (typeof a.canal !== 'string' || !a.canal.trim() || typeof a.anuncio !== 'string' || !a.anuncio.trim()) erros.push('Conta ou anúncio inválido.');
  if (!a.vinculoValidado || !a.produtoAtivo) erros.push('Vínculo SKU/produto não validado ou produto inativo.');
  const idade = agora - Date.parse(a.atualizadoEm);
  if (!numerico(idade) || idade < 0 || idade > politica.idadeMaximaHoras * 3600000) erros.push('Dados desatualizados ou data inválida.');
  if (typeof motivo !== 'string' || motivo.trim().length < 10 || motivo.length > 1000) erros.push('Registre uma justificativa entre 10 e 1.000 caracteres.');
  if (fila.some(d => d.chave === chaveAnuncio(a) && abertos.has(d.situacao))) erros.push('Já existe uma decisão pendente para este anúncio/variação.');
  const campo = TIPOS[tipo].campo;
  const alvo = TIPOS[tipo].valor ?? valor;
  if (a[campo] === alvo) erros.push('A decisão não altera o valor atual.');
  if (tipo === 'pausar' && a.situacao !== 'ativo' || tipo === 'reativar' && a.situacao !== 'pausado') erros.push('Situação atual incompatível.');
  if (tipo === 'reativar' && (!numerico(a.estoque) || a.estoque <= 0)) erros.push('Não reativar sem estoque confirmado.');
  if (tipo === 'prazo' && (!Number.isInteger(alvo) || alvo < 0 || alvo > 90)) erros.push('Prazo inválido no simulador.');
  if (tipo === 'estoque' && (!Number.isInteger(alvo) || alvo < 0 || !numerico(a.estoqueFisico) || alvo > a.estoqueFisico)) erros.push('Estoque inválido ou acima do saldo confirmado.');
  if (tipo === 'ads' && (!numerico(alvo) || alvo < 0 || alvo > politica.adsMaximo)) erros.push('Verba fora do limite ilustrativo.');
  if (tipo === 'preco') {
    if (!numerico(alvo) || alvo <= 0 || !numerico(a.preco) || a.preco <= 0) erros.push('Preço inválido.');
    else if (Math.abs(alvo / a.preco - 1) > politica.variacaoPrecoMaxima + 1e-9) erros.push('Reajuste supera o limite ilustrativo.');
    const tempo = agora - Date.parse(a.ultimoReajusteEm);
    if (!numerico(tempo) || tempo < politica.intervaloPrecoHoras * 3600000) erros.push('Intervalo entre reajustes não cumprido ou desconhecido.');
  }
  if (['preco', 'promocao', 'ads'].includes(tipo)) {
    if (!a.custosValidados || !numerico(a.custo) || a.custo < 0 || !numerico(a.taxasPct) || a.taxasPct < 0 || a.taxasPct >= 1) erros.push('Custos e despesas variáveis não validados.');
    else {
      // Margem pré-ADS ilustrativa; não substitui rentabilidade por pedido.
      const p = tipo === 'preco' || tipo === 'promocao' ? alvo : a.preco;
      if (!numerico(p) || p <= 0 || (p * (1 - a.taxasPct) - a.custo) / p < politica.margemMinima) erros.push('Margem ilustrativa abaixo do mínimo.');
    }
  }
  if (tipo === 'promocao' && (!numerico(alvo) || alvo <= 0 || !numerico(a.preco) || alvo >= a.preco)) erros.push('Preço promocional inválido.');
  return [...new Set(erros)];
}
export function propor(entrada) {
  const erros = validar(entrada);
  if (erros.length) return { ok: false, erros };
  const { anuncio: a, tipo, valor, motivo, modo, eventos = [], janelaAnalise = null, agora = Date.now() } = entrada;
  const operacao=guardaOperacional({anuncio:a,tipo,valor,modo,eventos,agora});
  const campo = TIPOS[tipo].campo;
  return { ok: true, decisao: {
    id: globalThis.crypto.randomUUID(), chave: chaveAnuncio(a), canal: a.canal, anuncio: a.anuncio, variacao: a.variacao ?? '',
    tipo, antes: a[campo] ?? null, depois: TIPOS[tipo].valor ?? valor, motivo: motivo.trim(), modo, origem: 'simulador',
    criadoEm: new Date(agora).toISOString(), situacao: 'aguardando_aprovacao', exige: operacao.exigeDiretor || ['promocao', 'preco', 'ads'].includes(tipo) ? 'diretor' : 'operador',
    evidencia: { sku:a.sku??null, contextoOperacional:operacao.contexto, janelaAnalise, atualizadoEm: a.atualizadoEm, vinculoValidado: a.vinculoValidado, produtoAtivo: a.produtoAtivo, custosValidados: a.custosValidados },
    historico: [{ evento: 'proposta', em: new Date(agora).toISOString(), ator: 'simulador' }]
  } };
}
// A função NÃO executa ações; a identidade do ator é apenas um papel fictício.
export function decidir(d, { acao, papel, justificativa, eventos, agora = Date.now() }) {
  if (!d || d.situacao !== 'aguardando_aprovacao') return { ok: false, erros: ['Decisão já encerrada ou inválida.'] };
  if (!['aprovar','rejeitar'].includes(acao) || !['operador','diretor'].includes(papel)) return { ok: false, erros: ['Ação ou papel inválido.'] };
  if(acao==='aprovar'){
    const atual=contextoOperacional({canal:d.canal,sku:d.evidencia?.sku},eventos,agora);
    if(atual.indeterminado||atual.assinatura!==d.evidencia?.contextoOperacional?.assinatura)return {ok:false,erros:['Contexto operacional mudou ou não foi informado. Rejeite a proposta antiga e reavalie antes de aprovar.']};
  }
  if (d.exige === 'diretor' && papel !== 'diretor') return { ok: false, erros: ['Esta decisão exige aprovação do diretor.'] };
  if (acao === 'rejeitar' && (typeof justificativa !== 'string' || justificativa.trim().length < 5 || justificativa.length > 1000)) return { ok: false, erros: ['Informe a razão da rejeição (5 a 1.000 caracteres).'] };
  const situacao = acao === 'aprovar' ? 'aprovada_simulacao' : 'rejeitada';
  return { ok: true, decisao: { ...d, situacao, historico: [...d.historico, { evento: situacao, em: new Date(agora).toISOString(), ator: papel, justificativa: String(justificativa ?? '').trim() }] } };
}
export function arquivar(d, agora = Date.now()) {
  if (!d || d.situacao !== 'aprovada_simulacao') return { ok: false, erros: ['Somente uma simulação aprovada pode ser arquivada.'] };
  return { ok: true, decisao: { ...d, situacao: 'arquivada_sem_execucao', historico: [...d.historico, { evento: 'arquivada_sem_execucao', em: new Date(agora).toISOString(), ator: 'simulador' }] } };
}
