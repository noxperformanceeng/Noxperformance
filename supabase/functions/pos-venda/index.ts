// ERP NOX · pos-venda — reclamações e devoluções do Mercado Livre e da Shopee (telas Reclamações e Devoluções)
// Só chamada interna (banco/agendamento, chave x-nox-chave). Ações:
//  · sync: reclamações abertas nas duas contas do ML (+ as que fecharam e as avisadas pelo ML nos últimos minutos)
//          e devoluções da Shopee alteradas nos últimos 3 dias → grava o que mudou (com a conversa e a devolução);
//  · historico {dias}: traz as reclamações encerradas dos últimos dias (só consulta; sem conversa nem devolução);
//  · uma {id}: atualiza uma reclamação já gravada, com a conversa e a devolução (botão "Atualizar" da tela);
//  · enviar {id}: envia a mensagem escrita na tela (reclamacao_responder) para o comprador ou o mediador do ML;
//  · executar {id}: faz no marketplace a ação autorizada (pos_venda_autorizacoes: reembolso, devolução, mediação…).
// Valores de reembolso não vão para as tabelas das telas (só para pos_venda_brutos, que só o servidor lê).
import { adminDb, mlGet, ML_API, tokenValido, Conta } from '../_shared/ml.ts';
import { shopeeGet, shopeePost, ContaShopee } from '../_shared/shopee.ts';

const resp = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } });
type Db = ReturnType<typeof adminDb>;
type J = Record<string, any>;
const agoraIso = () => new Date().toISOString();
const iso = (v: unknown) => { if (!v) return null; const n = Number(v); const d = Number.isFinite(n) && n > 1e9 ? new Date(n < 1e11 ? n * 1000 : n) : new Date(String(v)); return isNaN(+d) ? null : d.toISOString(); };
const erroTxt = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 300);

async function contasML(db: Db) { const { data } = await db.from('ml_contas').select('*').eq('situacao', 'ativo'); return (data ?? []) as Conta[]; }
async function contasShopee(db: Db) { const { data } = await db.from('shopee_contas').select('*').eq('situacao', 'ativo'); return (data ?? []) as ContaShopee[]; }

// Venda do sistema ligada à reclamação (pedido, comprador e o primeiro produto)
// variação vendida (ex.: "MOTOR: 200CV", "COR: PRATA"), lida do pedido bruto do marketplace
async function variacaoDe(db: Db, numero: string | null) {
  if (!numero) return null;
  const { data: ml } = await db.from('ml_pedidos_brutos').select('ordem').eq('ml_order_id', numero).maybeSingle().then(r => r, () => ({ data: null }));
  const at = ((ml?.ordem?.order_items ?? []) as J[]).flatMap(i => (i.item?.variation_attributes ?? []) as J[]);
  if (at.length) return at.map(a => `${a.name}: ${a.value_name}`).join(' · ');
  const { data: sh } = await db.from('shopee_pedidos_brutos').select('detalhe').eq('order_sn', numero).maybeSingle().then(r => r, () => ({ data: null }));
  const mod = ((sh?.detalhe?.item_list ?? []) as J[]).map(i => i.model_name).filter(Boolean);
  return mod.length ? mod.join(' · ') : null;
}

async function venda(db: Db, canal: number, campo: 'numero_externo' | 'envio_id', valor: string | null) {
  if (!valor) return null;
  const { data: pv } = await db.from('pedidos_venda').select('id, numero_externo, cliente_nome').eq('canal_id', canal).eq(campo, valor).order('id').limit(1).maybeSingle();
  if (!pv) return null;
  const { data: it } = await db.from('pedidos_venda_itens').select('descricao, sku, quantidade, produto_id').eq('pedido_id', pv.id).order('id').limit(1).maybeSingle();
  return { id: pv.id as number, numero: pv.numero_externo as string, cliente: pv.cliente_nome as string | null,
    produto: it?.descricao ?? null, sku: it?.sku ?? null, qtd: it?.quantidade ?? null, produto_id: it?.produto_id ?? null,
    variacao: await variacaoDe(db, pv.numero_externo) };
}

/* =============================== Mercado Livre =============================== */
const MOTIVOS = new Map<string, string>();
async function motivoML(db: Db, token: string, cod: string | null) {
  if (!cod) return null;
  if (MOTIVOS.has(cod)) return MOTIVOS.get(cod)!;
  const { data } = await db.from('reclamacoes').select('motivo').eq('motivo_codigo', cod).not('motivo', 'is', null).limit(1).maybeSingle();
  let m = data?.motivo as string | undefined;
  if (!m) { const r = await mlGet(token, `/post-purchase/v1/claims/reasons/${cod}`).catch(() => null); m = r?.detail ?? r?.name ?? cod; }
  MOTIVOS.set(cod, m!); return m!;
}

// Conversa da reclamação; marca como "pelo sistema" a mensagem que saiu da tela
async function gravarMensagensML(db: Db, token: string, recId: string, numero: string) {
  const r = await mlGet(token, `/post-purchase/v1/claims/${numero}/messages`);
  const lista = (Array.isArray(r) ? r : (r?.messages ?? r?.data ?? [])) as J[];
  const linhas = lista.map((m, i) => ({
    id: String(m.hash ?? m.id ?? `${numero}-${m.date_created ?? i}`), reclamacao_id: recId, de: m.sender_role ?? null, para: m.receiver_role ?? null,
    texto: String(m.message ?? '').slice(0, 6000), anexos: (m.attachments ?? []).length ? m.attachments.map((a: J) => ({ nome: a.original_filename ?? a.filename, tipo: a.type })) : null,
    enviada_em: iso(m.date_created ?? m.message_date) ?? agoraIso(), lida_em: iso(m.date_read)
  }));
  if (linhas.length) {
    const { error } = await db.from('reclamacao_mensagens').upsert(linhas, { onConflict: 'id', ignoreDuplicates: true });
    if (error) throw error;
    for (const m of linhas.filter(x => x.lida_em)) await db.from('reclamacao_mensagens').update({ lida_em: m.lida_em }).eq('id', m.id).is('lida_em', null);
  }
  // mensagem enviada pela tela: a cópia provisória dá lugar à do ML, que fica marcada como "pelo sistema"
  const { data: prov } = await db.from('reclamacao_mensagens').select('*').eq('reclamacao_id', recId).like('id', 'sis-%');
  for (const p of prov ?? []) {
    const igual = linhas.find(m => m.de === 'respondent' && m.texto.trim() === String(p.texto ?? '').trim() && Math.abs(Date.parse(m.enviada_em) - Date.parse(p.enviada_em)) < 30 * 6e4);
    if (!igual) continue;
    await db.from('reclamacao_mensagens').update({ origem: 'sistema', enviada_por: p.enviada_por, enviada_por_nome: p.enviada_por_nome }).eq('id', igual.id);
    await db.from('reclamacao_mensagens').delete().eq('id', p.id);
  }
  const ult = [...linhas].sort((a, b) => Date.parse(a.enviada_em) - Date.parse(b.enviada_em)).pop();
  return { ultima_msg_em: ult?.enviada_em ?? null, ultima_msg_de: ult?.de ?? null, msgs_lidas_em: agoraIso() };
}

// Etapa da devolução a partir do ML (só avança enquanto a NOX ainda não mexeu: chegou/conferida ficam com a equipe)
function etapaDevML(r: J, envio: J | undefined, aberta: boolean) {
  const s = String(r.status ?? ''), e = String(envio?.status ?? '');
  if (['cancelled', 'expired', 'failed'].includes(s)) return 'cancelada';
  if (e === 'delivered' || (s === 'delivered' && !envio)) return 'chegou';
  if (envio && e && e !== 'delivered' && s === 'delivered') return 'a_caminho';   // chegou no depósito do ML; volta para a NOX em trânsito
  if (s === 'shipped' || e === 'shipped') return 'a_caminho';
  if (!aberta || s === 'closed') return 'encerrada';
  return 'aguardando_envio';
}

async function gravarDevolucao(db: Db, chave: string, externo: J, etapaSug: string, novaJaEncerrada: boolean) {
  const { data: ant } = await db.from('devolucoes').select('id, etapa').eq('chave_externa', chave).maybeSingle();
  const linha: J = { ...externo, chave_externa: chave, atualizado_ext_em: externo.atualizado_ext_em ?? agoraIso() };
  if (!ant) {
    // devolução que já veio encerrada (histórico) não entra como "para conferir"
    linha.etapa = novaJaEncerrada ? (etapaSug === 'cancelada' ? 'cancelada' : 'encerrada') : etapaSug;
    if (linha.etapa === 'chegou') linha.chegou_em = agoraIso();
    const { data, error } = await db.from('devolucoes').insert(linha).select('id').single();
    if (error) throw error;
    await db.from('pos_venda_historico').insert({ devolucao_id: data.id, texto: 'Devolução aberta no marketplace', usuario_nome: 'Sistema' });
    return;
  }
  const ordem = ['aguardando_envio', 'a_caminho', 'chegou'];
  if (['aguardando_envio', 'a_caminho'].includes(ant.etapa) && etapaSug !== ant.etapa &&
      (ordem.indexOf(etapaSug) > ordem.indexOf(ant.etapa) || ['cancelada', 'encerrada'].includes(etapaSug))) {
    linha.etapa = etapaSug;
    if (etapaSug === 'chegou') linha.chegou_em = agoraIso();
    const nomes: J = { a_caminho: 'A caminho', chegou: 'Entregue na NOX (pelo rastreio)', cancelada: 'Cancelada no marketplace', encerrada: 'Encerrada no marketplace' };
    await db.from('pos_venda_historico').insert({ devolucao_id: ant.id, texto: 'Marketplace: ' + (nomes[etapaSug] ?? etapaSug), usuario_nome: 'Sistema' });
  }
  const { error } = await db.from('devolucoes').update(linha).eq('id', ant.id);
  if (error) throw error;
}

async function gravarDevolucaoML(db: Db, token: string, conta: Conta, recId: string, numero: string, base: J, aberta: boolean, nova: boolean, revisar = false) {
  const r = await mlGet(token, `/post-purchase/v2/claims/${numero}/returns`).catch(() => null);
  if (!r?.id) return false;
  await db.from('pos_venda_brutos').upsert({ id: `MLDEV-${numero}`, dados: r, buscado_em: agoraIso() });
  // o envio que interessa é o que chega na NOX: devolução direta ou a "volta da triagem" do depósito do ML
  const envios = (r.shipments ?? []) as J[];
  const envio = envios.find(s => s.destination?.name === 'seller_address') ?? envios.find(s => s.type === 'return') ?? envios[0];
  const destino = envio?.destination?.name;
  const qtd = ((r.orders ?? []) as J[]).reduce((t, o) => t + Number(o.return_quantity ?? 0), 0) || base.quantidade || 1;
  await gravarDevolucao(db, `ML-${r.id}`, {
    origem: 'ml', reclamacao_id: recId, canal_id: conta.canal_id, pedido_numero: base.pedido_numero, pedido_venda_id: base.pedido_venda_id,
    cliente_nome: base.cliente_nome, produto: base.produto, variacao: base.variacao ?? null, sku: base.sku, produto_id: base.produto_id ?? null, quantidade: qtd, motivo: base.motivo,
    parcial: String(r.subtype ?? '').includes('partial'), volta_para_nox: destino !== 'warehouse',
    situacao_externa: r.status ?? null, envio_situacao: envio?.status ?? null, rastreio: envio?.tracking_number ?? null,
    dinheiro: r.status_money ?? null, atualizado_ext_em: iso(r.last_updated)
  }, etapaDevML(r, envio, aberta || revisar), !aberta && nova && !revisar);   // encerrada no ML mas ainda dá para revisar: segue para conferir
  return true;
}

// Grava uma reclamação do ML. comConversa: lê as mensagens; comDevolucao: lê a devolução ligada
async function gravarClaimML(db: Db, conta: Conta, token: string, c: J, comConversa: boolean, comDevolucao: boolean) {
  // a busca nem sempre traz as partes e a devolução ligada: aí lê o detalhe
  if (!c.players || c.related_entities === undefined) c = await mlGet(token, `/post-purchase/v1/claims/${c.id}`) ?? c;
  const numero = String(c.id), id = `ML-${numero}`;
  const loja = ((c.players ?? []) as J[]).find(p => p.role === 'respondent' || p.type === 'seller');
  const acoes = (loja?.available_actions ?? []) as J[];
  const obrig = acoes.filter(a => a.mandatory);
  const revisar = acoes.some(a => String(a.action).startsWith('return_review'));   // produto devolvido: a NOX precisa dizer se chegou bem
  const datas = (obrig.length ? obrig : acoes).map(a => iso(a.due_date)).filter(Boolean) as string[];
  const aberta = c.status !== 'closed';
  const pv = c.resource === 'shipment' ? await venda(db, conta.canal_id, 'envio_id', String(c.resource_id)) : await venda(db, conta.canal_id, 'numero_externo', String(c.resource_id ?? ''));
  const { data: ant } = await db.from('reclamacoes').select('id, aberta').eq('id', id).maybeSingle();
  const base: J = {
    id, plataforma: 'ml', canal_id: conta.canal_id, numero, tipo: c.type ?? null, etapa: c.stage ?? null, situacao_externa: c.status ?? null, aberta,
    motivo_codigo: c.reason_id ?? null, motivo: await motivoML(db, token, c.reason_id ?? null),
    pedido_numero: pv?.numero ?? (c.resource === 'order' ? String(c.resource_id) : null), pedido_venda_id: pv?.id ?? null,
    cliente_nome: pv?.cliente ?? null, produto: pv?.produto ?? null, variacao: pv?.variacao ?? null, sku: pv?.sku ?? null, quantidade: c.claimed_quantity ?? pv?.qtd ?? null,
    // encerrada no ML ainda pode ter ação da NOX (revisar a devolução que voltou, pedir mediação): as ações ficam
    prazo: datas.length ? datas.sort()[0] : null, acoes: acoes.map(a => String(a.action)), precisa_acao: (aberta && obrig.length > 0) || revisar,
    destinatarios: aberta ? [...(acoes.some(a => a.action === 'send_message_to_complainant') ? ['complainant'] : []), ...(acoes.some(a => a.action === 'send_message_to_mediator') ? ['mediator'] : [])] : [],
    tem_devolucao: c.type === 'returns' || (c.related_entities ?? []).includes('return'),
    resolucao: c.resolution?.reason ?? null, beneficiado: [].concat(c.resolution?.benefited ?? []).join(', ') || null,
    aberta_em: iso(c.date_created), encerrada_em: aberta ? null : (iso(c.resolution?.date_created) ?? iso(c.last_updated)), atualizado_ext_em: iso(c.last_updated),
    atualizado_em: agoraIso()
  };
  if (!aberta) base.andamento = 'resolvida';
  const { error } = await db.from('reclamacoes').upsert(base);
  if (error) throw error;
  await db.from('pos_venda_brutos').upsert({ id, dados: c, buscado_em: agoraIso() });
  if (!ant) await db.from('pos_venda_historico').insert({ reclamacao_id: id, texto: aberta ? 'Reclamação aberta no Mercado Livre' : 'Reclamação trazida do histórico (já encerrada)', usuario_nome: 'Sistema' });
  else if (ant.aberta && !aberta) await db.from('pos_venda_historico').insert({ reclamacao_id: id, texto: 'Encerrada no Mercado Livre' + (base.resolucao ? ` (${base.resolucao})` : ''), usuario_nome: 'Sistema' });
  if (comConversa && c.type !== 'returns') {
    const m = await gravarMensagensML(db, token, id, numero).catch(e => { console.error('mensagens', numero, e); return null; });
    if (m) await db.from('reclamacoes').update(m).eq('id', id);
  }
  if (comDevolucao && base.tem_devolucao) await gravarDevolucaoML(db, token, conta, id, numero, { ...base, produto_id: pv?.produto_id }, aberta, !ant, revisar).catch(e => console.error('devolução', numero, e));
  return id;
}

const pular = (c: J) => String(c.type ?? '').startsWith('cancel_');   // cancelamentos não são reclamação

async function buscarML(token: string, filtro: string, max = 500) {
  const todos: J[] = [];
  for (let off = 0; off < max; off += 50) {
    const r = await mlGet(token, `/post-purchase/v1/claims/search?${filtro}&limit=50&offset=${off}`);
    const l = (r?.data ?? []) as J[]; todos.push(...l);
    if (l.length < 50 || todos.length >= Number(r?.paging?.total ?? 0)) break;
  }
  return todos;
}

async function syncML(db: Db) {
  const log: J[] = [];
  for (const conta of await contasML(db)) {
    const token = await tokenValido(db, conta), erros: string[] = [];
    const abertas = (await buscarML(token, 'status=opened&sort=last_updated:desc')).filter(c => !pular(c));
    const ids = new Set(abertas.map(c => String(c.id)));
    const { data: nossas } = await db.from('reclamacoes').select('numero, aberta, atualizado_ext_em, msgs_lidas_em').eq('canal_id', conta.canal_id).eq('plataforma', 'ml');
    const mapa = new Map((nossas ?? []).map(x => [x.numero as string, x]));
    // abertas no sistema que sumiram da lista do ML (encerraram) + avisos do ML dos últimos 20 minutos
    const conferir = new Set<string>((nossas ?? []).filter(x => x.aberta && !ids.has(x.numero)).map(x => x.numero as string));
    const { data: ev } = await db.from('ml_eventos').select('resource').eq('topic', 'post_purchase').eq('ml_user_id', conta.ml_user_id)
      .gte('recebido_em', new Date(Date.now() - 20 * 6e4).toISOString());
    (ev ?? []).forEach(e => { const n = String(e.resource ?? '').match(/claims\/(\d+)/)?.[1]; if (n && !ids.has(n) && !mapa.has(n)) conferir.add(n); });
    // encerradas nos últimos 20 dias com devolução ainda em aberto na NOX (o ML ainda deixa revisar): relê a cada 30 min
    const { data: enc } = await db.from('reclamacoes').select('numero').eq('canal_id', conta.canal_id).eq('plataforma', 'ml').eq('aberta', false)
      .eq('tem_devolucao', true).gte('encerrada_em', new Date(Date.now() - 20 * 864e5).toISOString()).lte('atualizado_em', new Date(Date.now() - 30 * 6e4).toISOString())
      .order('atualizado_em').limit(15);
    (enc ?? []).forEach(x => conferir.add(x.numero as string));
    let feitas = 0;
    for (const c of abertas) {
      const ja = mapa.get(String(c.id));
      if (ja && ja.msgs_lidas_em && ja.atualizado_ext_em && iso(c.last_updated) === iso(ja.atualizado_ext_em)) continue;   // nada mudou
      // o detalhe traz a devolução ligada (a lista da busca nem sempre traz)
      try { const det = await mlGet(token, `/post-purchase/v1/claims/${c.id}`) ?? c; await gravarClaimML(db, conta, token, det, true, true); feitas++; }
      catch (e) { erros.push(`${c.id}: ${erroTxt(e)}`); }
    }
    for (const n of [...conferir].slice(0, 30)) {
      try { const c = await mlGet(token, `/post-purchase/v1/claims/${n}`); if (c && !pular(c)) { await gravarClaimML(db, conta, token, c, true, true); feitas++; } }
      catch (e) { erros.push(`${n}: ${erroTxt(e)}`); }
    }
    log.push({ conta: conta.canal_id, abertas: abertas.length, gravadas: feitas, erros });
  }
  return log;
}

async function historicoML(db: Db, dias: number) {
  const depois = new Date(Date.now() - dias * 864e5).toISOString().replace('Z', '-00:00');
  const log: J[] = [];
  for (const conta of await contasML(db)) {
    const token = await tokenValido(db, conta);
    const lista = (await buscarML(token, `status=closed&range=date_created:after:${encodeURIComponent(depois)}&sort=date_created:desc`, 1500)).filter(c => !pular(c));
    const { data: ja } = await db.from('reclamacoes').select('numero').eq('canal_id', conta.canal_id).eq('plataforma', 'ml');
    const tem = new Set((ja ?? []).map(x => x.numero));
    let n = 0; const erros: string[] = [];
    for (const c of lista) { if (tem.has(String(c.id))) continue; try { await gravarClaimML(db, conta, token, c, false, false); n++; } catch (e) { erros.push(`${c.id}: ${erroTxt(e)}`); } }
    log.push({ conta: conta.canal_id, encerradas: lista.length, gravadas: n, erros: erros.slice(0, 5) });
  }
  return log;
}

/* =============================== Shopee =============================== */
const MOTIVO_SHOPEE: J = { NONE: 'Sem motivo', NOT_RECEIPT: 'Não recebeu o produto', WRONG_ITEM: 'Produto diferente do anunciado', ITEM_DAMAGED: 'Produto chegou danificado',
  DIFFERENT_DESCRIPTION: 'Diferente da descrição', MUTUAL_AGREE: 'Acordo com a loja', OTHER: 'Outro motivo', CHANGE_MIND: 'Desistiu da compra',
  ITEM_MISSING: 'Faltando peça ou item', EXPECTATION_FAILED: 'Não atendeu à expectativa', ITEM_FAKE: 'Produto falsificado', PHYSICAL_DMG: 'Dano físico',
  FUNCTIONAL_DMG: 'Não funciona', ITEM_WRONGDAMAGED: 'Produto errado ou danificado', LACK_OF_ACCESSORIES: 'Faltando acessórios', DAMAGED_PACKAGE: 'Embalagem danificada',
  PARCEL_NOT_DELIVERED: 'Pacote não entregue', EMPTY_PARCEL: 'Pacote vazio', USED_PRODUCT: 'Produto usado', WRONG_QUANTITY: 'Quantidade errada',
  ITEM_NOT_FIT: 'Não serviu', NOT_FIT: 'Não serviu' };

async function gravarShopee(db: Db, conta: ContaShopee, r: J) {
  const sn = String(r.return_sn), id = `SHP-${sn}`, st = String(r.status ?? '');
  const aberta = !['CANCELLED', 'CLOSED'].includes(st);
  const itens = (r.item ?? []) as J[];
  const pv = await venda(db, conta.canal_id, 'numero_externo', r.order_sn ?? null);
  const provas = String(r.seller_proof_status ?? '');
  const precisaProva = aberta && !!provas && !['NOT_NEEDED', 'UPLOADED', 'SUBMITTED', ''].includes(provas);
  const prazo = st === 'REQUESTED' ? iso(r.due_date) : precisaProva ? iso(r.seller_evidence_deadline) : ['ACCEPTED', 'PROCESSING'].includes(st) ? iso(r.return_seller_due_date) : null;
  const acoes = [...(st === 'REQUESTED' ? ['responder_pedido_shopee'] : []), ...(precisaProva ? ['enviar_provas_shopee'] : [])];
  const { data: ant } = await db.from('reclamacoes').select('id, aberta').eq('id', id).maybeSingle();
  const base: J = {
    id, plataforma: 'shopee', canal_id: conta.canal_id, numero: sn, tipo: r.needs_logistics ? 'devolucao' : 'reembolso', etapa: r.negotiation_status || null,
    situacao_externa: st, aberta, motivo_codigo: r.reason ?? null, motivo: MOTIVO_SHOPEE[r.reason] ?? r.reason ?? null, detalhe_comprador: r.text_reason || null,
    pedido_numero: r.order_sn ?? null, pedido_venda_id: pv?.id ?? null, cliente_nome: pv?.cliente ?? r.user?.username ?? null,
    variacao: itens.map(i => i.model_name || i.variation_sku).filter(Boolean).join(' · ') || pv?.variacao || null,
    produto: itens.map(i => i.name).filter(Boolean).join(' + ') || pv?.produto || null, sku: itens[0]?.item_sku || itens[0]?.variation_sku || pv?.sku || null,
    quantidade: itens.reduce((t, i) => t + Number(i.amount ?? 0), 0) || null,
    prazo: aberta ? prazo : null, acoes: aberta ? acoes : [], precisa_acao: aberta && acoes.length > 0, destinatarios: [], tem_devolucao: !!r.needs_logistics,
    resolucao: aberta ? null : st, aberta_em: iso(r.create_time), encerrada_em: aberta ? null : iso(r.update_time), atualizado_ext_em: iso(r.update_time), atualizado_em: agoraIso()
  };
  if (!aberta) base.andamento = 'resolvida';
  const { error } = await db.from('reclamacoes').upsert(base);
  if (error) throw error;
  await db.from('pos_venda_brutos').upsert({ id, dados: r, buscado_em: agoraIso() });
  if (!ant) await db.from('pos_venda_historico').insert({ reclamacao_id: id, texto: 'Pedido de ' + (r.needs_logistics ? 'devolução' : 'reembolso') + ' aberto na Shopee', usuario_nome: 'Sistema' });
  else if (ant.aberta && !aberta) await db.from('pos_venda_historico').insert({ reclamacao_id: id, texto: `Encerrado na Shopee (${st})`, usuario_nome: 'Sistema' });
  if (r.needs_logistics) {
    const sug = st === 'CANCELLED' ? 'cancelada' : r.tracking_number ? 'a_caminho' : st === 'CLOSED' ? 'encerrada' : 'aguardando_envio';
    await gravarDevolucao(db, id, {
      origem: 'shopee', reclamacao_id: id, canal_id: conta.canal_id, pedido_numero: base.pedido_numero, pedido_venda_id: base.pedido_venda_id, cliente_nome: base.cliente_nome,
      produto: base.produto, variacao: base.variacao, sku: base.sku, produto_id: pv?.produto_id ?? null, quantidade: base.quantidade ?? 1, motivo: base.motivo,
      parcial: !!r.is_partial_quantity_return, volta_para_nox: true, situacao_externa: st, envio_situacao: r.logistics_status ?? null,
      rastreio: r.tracking_number || null, prazo_envio: iso(r.return_ship_due_date), atualizado_ext_em: iso(r.update_time)
    }, sug, !aberta && !ant);
  }
}

async function syncShopee(db: Db, de: number, ate: number, campo: 'create' | 'update') {
  const log: J[] = [];
  for (const conta of await contasShopee(db)) {
    let n = 0; const erros: string[] = [];
    const { data: ja } = await db.from('reclamacoes').select('numero, atualizado_ext_em').eq('canal_id', conta.canal_id).eq('plataforma', 'shopee');
    const igual = new Map((ja ?? []).map(x => [x.numero as string, iso(x.atualizado_ext_em)]));
    try {
      for (let a = de; a < ate; a += 15 * 86400) {
        const b = Math.min(a + 15 * 86400 - 1, ate);
        for (let pag = 0; pag < 20; pag++) {
          const r = await shopeeGet(db, conta, '/api/v2/returns/get_return_list', { page_no: pag, page_size: 50, [`${campo}_time_from`]: a, [`${campo}_time_to`]: b });
          for (const x of (r?.return ?? []) as J[]) {
            if (igual.get(String(x.return_sn)) === iso(x.update_time)) continue;   // nada mudou
            try { await gravarShopee(db, conta, x); n++; } catch (e) { erros.push(`${x.return_sn}: ${erroTxt(e)}`); } }
          if (!r?.more) break;
        }
      }
    } catch (e) { erros.push(erroTxt(e)); }
    log.push({ shopee: conta.canal_id, gravadas: n, erros: erros.slice(0, 5) });
  }
  return log;
}

/* =============================== Ações da tela =============================== */
async function uma(db: Db, id: string) {
  const { data: rec } = await db.from('reclamacoes').select('*').eq('id', id).maybeSingle();
  if (!rec) return { erro: 'reclamação não encontrada' };
  if (rec.plataforma === 'ml') {
    const conta = (await contasML(db)).find(c => c.canal_id === rec.canal_id);
    if (!conta) return { erro: 'conta do ML não autorizada' };
    const token = await tokenValido(db, conta);
    const c = await mlGet(token, `/post-purchase/v1/claims/${rec.numero}`);
    if (!c) return { erro: 'reclamação não encontrada no ML' };
    await gravarClaimML(db, conta, token, c, true, true);
  } else {
    const conta = (await contasShopee(db)).find(c => c.canal_id === rec.canal_id);
    if (!conta) return { erro: 'loja Shopee não autorizada' };
    const r = await shopeeGet(db, conta, '/api/v2/returns/get_return_detail', { return_sn: rec.numero });
    if (r?.return_sn) await gravarShopee(db, conta, r);
  }
  return { ok: true };
}

async function enviar(db: Db, id: string) {
  const { data: rec } = await db.from('reclamacoes').select('*').eq('id', id).maybeSingle();
  if (!rec?.resposta_pendente) return { erro: 'nada a enviar' };
  try {
    const conta = (await contasML(db)).find(c => c.canal_id === rec.canal_id);
    if (!conta) throw new Error('conta do Mercado Livre não autorizada no sistema');
    const token = await tokenValido(db, conta);
    const corpo = JSON.stringify({ receiver_role: rec.resposta_para, message: rec.resposta_pendente });
    const cab = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' };
    let r = await fetch(`${ML_API}/post-purchase/v1/claims/${rec.numero}/actions/send-message`, { method: 'POST', headers: cab, body: corpo });
    if (r.status === 404 || r.status === 405) r = await fetch(`${ML_API}/post-purchase/v1/claims/${rec.numero}/messages`, { method: 'POST', headers: cab, body: corpo });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Mercado Livre ${r.status}: ${j?.message ?? j?.error ?? ''}`.trim());
    const { data: u } = await db.from('usuarios').select('nome').eq('id', rec.respondida_por).maybeSingle();
    const agora = agoraIso(), para = rec.resposta_para === 'mediator' ? 'o mediador do ML' : 'o comprador';
    await db.from('reclamacao_mensagens').insert({ id: `sis-${Date.now()}`, reclamacao_id: id, de: 'respondent', para: rec.resposta_para, texto: rec.resposta_pendente,
      enviada_em: agora, origem: 'sistema', enviada_por: rec.respondida_por, enviada_por_nome: u?.nome ?? null });
    await db.from('reclamacoes').update({ resposta_pendente: null, resposta_erro: null, ultima_msg_em: agora, ultima_msg_de: 'respondent', atualizado_em: agora }).eq('id', id);
    await db.from('pos_venda_historico').insert({ reclamacao_id: id, texto: `Mensagem enviada para ${para}`, usuario_id: rec.respondida_por, usuario_nome: u?.nome ?? null });
    await uma(db, id).catch(e => console.error('reler', id, e));
    return { ok: true };
  } catch (e) {
    const msg = erroTxt(e);
    await db.from('reclamacoes').update({ resposta_erro: msg, atualizado_em: agoraIso() }).eq('id', id);
    return { erro: msg };
  }
}

/* =============================== Ações autorizadas (pos_venda_autorizacoes) =============================== */
// motivos do ML para "Preciso de ajuda" (revisão com falha da devolução)
async function motivos(db: Db, id: string) {
  const { data: rec } = await db.from('reclamacoes').select('*').eq('id', id).maybeSingle();
  const conta = rec ? (await contasML(db)).find(c => c.canal_id === rec.canal_id) : undefined;
  if (!rec || !conta) return { erro: 'reclamação/conta não encontrada' };
  const token = await tokenValido(db, conta);
  const r = await mlGet(token, `/post-purchase/v1/returns/reasons?flow=seller_return_failed&claim_id=${rec.numero}`);
  const lista = ((Array.isArray(r) ? r : (r?.data ?? r?.reasons ?? [])) as J[]).sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0))
    .map(m => ({ id: String(m.id), nome: m.detail ?? m.name ?? String(m.id), exige_foto: ['SRF2', 'SRF4'].includes(String(m.id)) }));
  await db.from('reclamacoes').update({ motivos_falha: lista, motivos_em: agoraIso() }).eq('id', id);
  return { motivos: lista.length };
}

// relê as reclamações do ML encerradas nos últimos dias que tinham devolução (traz a devolução que faltava)
async function reprocessar(db: Db, dias: number) {
  // todas as do ML no período: as trazidas do histórico podem ter vindo sem a marca de devolução
  const { data } = await db.from('reclamacoes').select('id').eq('plataforma', 'ml')
    .gte('aberta_em', new Date(Date.now() - dias * 864e5).toISOString());
  let n = 0; const erros: string[] = [];
  for (const r of data ?? []) { try { await uma(db, r.id); n++; } catch (e) { erros.push(`${r.id}: ${erroTxt(e)}`); } }
  return { relidas: n, erros: erros.slice(0, 5) };
}

// envia a foto do arquivo pos-venda para o ML (anexo da revisão) e devolve o nome que o ML deu
async function fotoParaML(db: Db, token: string, numero: string, caminho: string) {
  const { data: arq, error } = await db.storage.from('pos-venda').download(caminho);
  if (error || !arq) throw new Error(`foto não encontrada (${caminho})`);
  const form = new FormData();
  form.append('file', arq, caminho.split('/').pop() || 'foto.jpg');
  const r = await fetch(`${ML_API}/post-purchase/v1/claims/${numero}/returns/attachments`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.file_name) throw new Error(`Mercado Livre ${r.status} ao enviar foto: ${j?.message ?? ''}`.trim());
  return String(j.file_name);
}

async function mlPost(token: string, caminho: string, corpo: unknown = {}, metodo = 'POST') {
  const r = await fetch(`${ML_API}${caminho}`, { method: metodo, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(corpo) });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, j };
}
const falhaML = (x: { status: number; j: J }) => `Mercado Livre ${x.status}: ${x.j?.message ?? x.j?.error ?? ''}`.trim();

async function executar(db: Db, id: number) {
  const { data: a } = await db.from('pos_venda_autorizacoes').select('*').eq('id', id).maybeSingle();
  if (!a || a.situacao !== 'aprovado') return { erro: 'nada a executar' };
  // trava: só quem conseguir passar de "aprovado" para "executando" executa (nunca duas vezes no marketplace)
  const { data: trava } = await db.from('pos_venda_autorizacoes').update({ situacao: 'executando', atualizado_em: agoraIso() })
    .eq('id', id).eq('situacao', 'aprovado').select('id');
  if (!trava?.length) return { erro: 'já em execução' };
  const { data: rec } = await db.from('reclamacoes').select('*').eq('id', a.reclamacao_id).maybeSingle();
  const nota = (texto: string) => db.from('pos_venda_historico').insert({ reclamacao_id: a.reclamacao_id, texto, usuario_id: a.decidido_por, usuario_nome: a.decidido_por_nome ?? 'Sistema' });
  try {
    if (!rec) throw new Error('reclamação não encontrada');
    let resultado = 'feito no marketplace';
    if (a.acao === 'decisao_livre') resultado = 'decisão registrada: faça no marketplace';
    else if (rec.plataforma === 'ml') {
      const conta = (await contasML(db)).find(c => c.canal_id === rec.canal_id);
      if (!conta) throw new Error('conta do Mercado Livre não autorizada no sistema');
      const token = await tokenValido(db, conta), n = rec.numero;
      let x;
      if (a.acao === 'ml_reembolso') x = await mlPost(token, `/post-purchase/v1/claims/${n}/expected-resolutions/refund`);
      else if (a.acao === 'ml_autorizar_devolucao') x = await mlPost(token, `/post-purchase/v1/claims/${n}/expected-resolutions/allow-return`);
      else if (a.acao === 'ml_produto_ok') {
        const dev = await mlGet(token, `/post-purchase/v2/claims/${n}/returns`).catch(() => null);
        x = dev?.id ? await mlPost(token, `/post-purchase/v1/returns/${dev.id}/return-review`) : { ok: false, status: 404, j: { message: 'devolução não encontrada' } };
        if (!x.ok && [404, 405].includes(x.status)) x = await mlPost(token, `/post-purchase/v1/claims/${n}/actions/return-review-ok`);
      } else if (a.acao === 'ml_produto_problema') {
        const anexos: string[] = [];
        for (const f of (a.fotos ?? []) as string[]) anexos.push(await fotoParaML(db, token, n, f));
        x = await mlPost(token, `/post-purchase/v1/claims/${n}/actions/return-review-fail`, [{ reason: a.motivo_ml, message: a.mensagem, attachments: anexos }]);
        if (x.ok) resultado = `"Preciso de ajuda" enviado ao Mercado Livre${anexos.length ? ` com ${anexos.length} foto(s)` : ''}`;
      } else if (a.acao === 'ml_mediacao') {
        x = await mlPost(token, `/post-purchase/v1/claims/${n}/actions/open-dispute`);
        if (!x.ok && [404, 405].includes(x.status)) x = await mlPost(token, `/post-purchase/v1/claims/${n}`, { stage: 'dispute' }, 'PUT');
      } else throw new Error('ação desconhecida para o Mercado Livre');
      if (!x.ok) throw new Error(falhaML(x));
    } else {
      const conta = (await contasShopee(db)).find(c => c.canal_id === rec.canal_id);
      if (!conta) throw new Error('loja Shopee não autorizada no sistema');
      const sn = rec.numero;
      if (a.acao === 'shp_aceitar') await shopeePost(db, conta, '/api/v2/returns/confirm', { return_sn: sn });
      else if (a.acao === 'shp_aceitar_oferta') await shopeePost(db, conta, '/api/v2/returns/accept_offer', { return_sn: sn });
      else if (a.acao === 'shp_parcial') {
        const { data: b } = await db.from('pos_venda_brutos').select('dados').eq('id', rec.id).maybeSingle();
        const total = Number(b?.dados?.refund_amount ?? 0);
        if (!total) throw new Error('valor do reembolso não encontrado na Shopee');
        const valor = Math.round(total * Number(a.percentual) / 100 * 100) / 100;
        await shopeePost(db, conta, '/api/v2/returns/offer', { return_sn: sn, proposal_solution: 'REFUND', proposed_solution: 'REFUND', proposed_adjusted_refund_amount: valor });
        resultado = `proposta de reembolso parcial (${a.percentual}%) enviada ao comprador`;
      } else throw new Error('ação desconhecida para a Shopee');
    }
    await db.from('pos_venda_autorizacoes').update({ situacao: 'executado', executado_em: agoraIso(), resultado, atualizado_em: agoraIso() }).eq('id', id);
    await nota(`Executado no marketplace: ${a.acao === 'decisao_livre' ? 'decisão registrada (fazer no marketplace)' : resultado}`);
    if (a.acao !== 'decisao_livre') await uma(db, a.reclamacao_id).catch(e => console.error('reler', a.reclamacao_id, e));
    return { ok: true };
  } catch (e) {
    const msg = erroTxt(e);
    await db.from('pos_venda_autorizacoes').update({ situacao: 'erro', resultado: msg, atualizado_em: agoraIso() }).eq('id', id);
    await nota(`O marketplace recusou a ação: ${msg}`);
    return { erro: msg };
  }
}

Deno.serve(async req => {
  const db = adminDb();
  const { data: cfg } = await db.from('integracao_config').select('valor').eq('chave', 'chave_interna').maybeSingle();
  if (!cfg?.valor || req.headers.get('x-nox-chave') !== cfg.valor) return resp({ erro: 'Sem permissão' }, 403);
  const corpo = await req.json().catch(() => ({}));
  try {
    if (corpo.acao === 'enviar') return resp(await enviar(db, String(corpo.id)));
    if (corpo.acao === 'uma') return resp(await uma(db, String(corpo.id)));
    if (corpo.acao === 'executar') return resp(await executar(db, Number(corpo.id)));
    if (corpo.acao === 'motivos') return resp(await motivos(db, String(corpo.id)));
    if (corpo.acao === 'reprocessar') {   // pode demorar: roda em segundo plano e deixa o resultado no log
      const dias = Math.min(Number(corpo.dias ?? 15), 60);
      // @ts-ignore EdgeRuntime existe no Supabase
      EdgeRuntime.waitUntil(reprocessar(db, dias).then(r => console.log('pos-venda reprocessar', JSON.stringify(r))));
      return resp({ ok: true, dias });
    }
    const fim = Math.floor(Date.now() / 1000);
    if (corpo.acao === 'sync') {
      const [ml, sh] = await Promise.all([syncML(db).catch(e => ({ erro: erroTxt(e) })), syncShopee(db, fim - 3 * 86400, fim, 'update').catch(e => ({ erro: erroTxt(e) }))]);
      console.log('pos-venda sync', JSON.stringify({ ml, sh }));
      return resp({ ml, sh });
    }
    if (corpo.acao === 'historico') {
      const dias = Math.min(Number(corpo.dias ?? 60), 180);
      const tarefa = (async () => {
        const sh = await syncShopee(db, fim - dias * 86400, fim, 'create').catch(e => ({ erro: erroTxt(e) }));
        const ml = await historicoML(db, dias).catch(e => ({ erro: erroTxt(e) }));
        console.log('pos-venda historico', JSON.stringify({ ml, sh }));
      })();
      // @ts-ignore EdgeRuntime existe no Supabase
      EdgeRuntime.waitUntil(tarefa);
      return resp({ ok: true, dias });
    }
    return resp({ erro: 'ação desconhecida' }, 400);
  } catch (e) { console.error('pos-venda', corpo.acao, e); return resp({ erro: erroTxt(e) }, 500); }
});
