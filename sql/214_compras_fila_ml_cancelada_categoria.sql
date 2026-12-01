-- =====================================================================
-- 214 · Compras: três correções no fluxo
--
-- 1) OC CANCELADA DEVOLVE O ITEM PARA NOVA COTAÇÃO
--    Hoje, se a cotação é concluída, gera a OC e depois a OC é cancelada
--    (ex.: "feita na filial 37, vai na 30", "achei preço melhor"), o item volta
--    a aparecer na fila, mas o sistema NÃO deixa cotar de novo. Passa a deixar:
--    item sem OC ativa e fora de cotação aberta pode ser cotado (mesma regra
--    que a tela já usa para mostrar a fila).
--
-- 2) COMPRA CANCELADA NO MERCADO LIVRE CANCELA A OC E AVISA
--    Quando o ML cancela a compra (ex.: vendedor sem estoque), o sistema cancela
--    a OC sozinho (se não foi paga nem recebida), a conta a pagar sai junto e os
--    itens voltam para a fila. Vai recado para o comprador e para quem pediu.
--    Se o Pix vencer sem pagamento, vai recado para o comprador conferir (a OC
--    não é cancelada nesse caso, só avisa). O aviso de anúncio sem estoque fica
--    pronto (coluna ml_compras.anuncio), mas o ML não deixa o comprador ler o
--    anúncio de outro vendedor; por isso a rotina não preenche essa coluna.
--
-- 3) NENHUMA OC SEM CATEGORIA FINANCEIRA
--    A OC não vai para aprovação nem é aprovada se algum item estiver sem
--    categoria financeira (com ou sem cadastro de produto). Antes só a tela
--    barrava; agora o banco barra (vale para OC de cotação, do ML, lançada
--    pelo Claude etc.). OCs importadas do Tiny ficam de fora.
--
-- Tudo idempotente (create or replace / if not exists), sem drop.
-- Para desfazer: reaplicar as versões anteriores das funções; as colunas
-- novas (ml_compras.anuncio, ml_compras.aviso_visto) podem ficar.
-- =====================================================================

-- ---------- 1) OC cancelada devolve o item para nova cotação ----------
create or replace function public.cotacao_criar(p_itens bigint[], p_empresa integer)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare v_id bigint; n int;
begin
  if not public.pode('cotacoes_compra', 'criar') then raise exception 'Sem permissão para criar cotação'; end if;
  if coalesce(array_length(p_itens, 1), 0) = 0 then raise exception 'Marque pelo menos um item'; end if;
  perform 1 from public.solicitacoes_compra_itens where id = any(p_itens) for update;
  -- item na fila: solicitação aprovada, sem OC ativa (OC cancelada devolve o item) e fora de cotação aberta
  -- (cotação cancelada ou concluída cuja OC foi cancelada não prendem mais o item)
  select count(*) into n from public.solicitacoes_compra_itens i join public.solicitacoes_compra s on s.id = i.solicitacao_id
    left join public.pedidos_compra p on p.id = i.pedido_id left join public.cotacoes_compra c on c.id = i.cotacao_id
   where i.id = any(p_itens) and s.situacao = 'aprovado'
     and (i.pedido_id is null or p.situacao = 'cancelado')
     and (i.cotacao_id is null or c.situacao is distinct from 'aberta');
  if n <> (select count(distinct x) from unnest(p_itens) x) then
    raise exception 'Algum item não está mais na fila (solicitação não aprovada, já em cotação ou em pedido). Atualize a tela.';
  end if;
  insert into public.cotacoes_compra (empresa_id, comprador_id) values (p_empresa, auth.uid()) returning id into v_id;
  update public.cotacoes_compra set numero = 'CT-' || lpad(v_id::text, 5, '0') where id = v_id;
  insert into public.cotacoes_compra_itens (cotacao_id, solicitacao_item_id, produto_id, servico_id, descricao, unidade, quantidade, peca_id)
  select v_id, i.id, i.produto_id, i.servico_id, i.descricao, i.unidade, i.quantidade, i.peca_id
    from public.solicitacoes_compra_itens i where i.id = any(p_itens) order by i.solicitacao_id, i.id;
  update public.solicitacoes_compra_itens set cotacao_id = v_id where id = any(p_itens);
  -- fornecedores sugeridos: os do cadastro do produto (preferencial primeiro) e o padrão do serviço, com o último preço como ponto de partida
  insert into public.cotacoes_compra_fornecedores (cotacao_id, fornecedor_id)
  select distinct v_id, x.fornecedor_id from (
    select pf.fornecedor_id from public.cotacoes_compra_itens ci join public.produto_fornecedores pf on pf.produto_id = ci.produto_id where ci.cotacao_id = v_id
    union select sv.fornecedor_id from public.cotacoes_compra_itens ci join public.servicos sv on sv.id = ci.servico_id where ci.cotacao_id = v_id and sv.fornecedor_id is not null) x
  join public.fornecedores f on f.id = x.fornecedor_id and coalesce(f.situacao, 'ativo') = 'ativo'
  on conflict do nothing;
  insert into public.cotacoes_compra_precos (cotacao_forn_id, cotacao_item_id, valor_unitario, ipi_pct, sugerido)
  select cf.id, ci.id, pf.preco, pf.ipi_pct, true
    from public.cotacoes_compra_itens ci join public.produto_fornecedores pf on pf.produto_id = ci.produto_id and pf.preco > 0
    join public.cotacoes_compra_fornecedores cf on cf.cotacao_id = v_id and cf.fornecedor_id = pf.fornecedor_id
   where ci.cotacao_id = v_id
  on conflict do nothing;
  return v_id;
end $$;

revoke execute on function public.cotacao_criar(bigint[], integer) from public, anon;

-- ---------- 2) Compra cancelada no Mercado Livre ----------
alter table public.ml_compras add column if not exists anuncio jsonb;          -- situação do anúncio nas compras ainda não pagas (status, estoque)
alter table public.ml_compras add column if not exists aviso_visto text;       -- último aviso mandado ao comprador (não repetir)

-- Recado do sistema sobre uma OC: para o comprador e, se pedido, para quem fez as solicitações ligadas a ela
create or replace function public.pc_avisar_compra(p_pedido bigint, p_texto text, p_solicitantes boolean default true)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare p public.pedidos_compra; v_de uuid; n int := 0;
begin
  select * into p from public.pedidos_compra where id = p_pedido;
  if p.id is null then return 0; end if;
  v_de := nullif((select valor from public.integracao_config where chave = 'recados_sistema_de'), '')::uuid;
  insert into public.recados (de_id, para_id, texto, link, prazo)
  select coalesce(v_de, x.id), x.id, left(p_texto, 2000), 'pages/compras/pedidos.html?abrir=' || p.id, (now() at time zone 'America/Sao_Paulo')::date
    from (select coalesce(p.comprador_id, p.criado_por) id
          union
          select s.solicitante_id from public.solicitacoes_compra_itens i join public.solicitacoes_compra s on s.id = i.solicitacao_id
           where p_solicitantes and i.pedido_id = p.id
          union
          select s.solicitante_id from public.pedidos_compra_solicitacoes ps join public.solicitacoes_compra s on s.id = ps.solicitacao_id
           where p_solicitantes and ps.pedido_id = p.id) x
    join public.usuarios u on u.id = x.id and u.ativo
   where x.id is not null and x.id is distinct from v_de;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.pc_avisar_compra(bigint, text, boolean) from public, anon, authenticated;

-- O ML cancelou a compra: cancela a OC (se não paga nem recebida), a conta a pagar sai junto, itens voltam para a fila, avisa
create or replace function public.ml_compra_cancelada(p_ml bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare c record; p public.pedidos_compra; v_itens text;
begin
  select * into c from public.ml_compras where ml_order_id = p_ml;
  if c.pedido_compra_id is null then return; end if;
  select * into p from public.pedidos_compra where id = c.pedido_compra_id for update;
  if p.id is null or p.situacao in ('cancelado', 'recebido') then return; end if;
  v_itens := left((select string_agg(coalesce((i->>'quantidade') || '× ', '') || (i->>'titulo'), '; ') from jsonb_array_elements(coalesce(c.itens, '[]')) i), 200);
  if p.situacao = 'recebido_parcial' or p.valor_recebido > 0
     or exists (select 1 from public.titulos_pagar where pedido_compra_id = p.id and coalesce(valor_pago, 0) > 0) then
    perform public.pc_evento(p.id, 'alerta_ml', '⚠ O Mercado Livre cancelou a compra ' || p_ml || ', mas a OC já tem pagamento ou recebimento · confira o reembolso no ML');
    perform public.pc_avisar_compra(p.id, '⚠ O Mercado Livre cancelou a compra da OC ' || p.numero || ' (' || coalesce(v_itens, '') || '), mas ela já foi paga ou recebida. Confira o reembolso no ML e me avise.', false);
    return;
  end if;
  update public.pedidos_compra set situacao = 'cancelado', motivo_cancelamento = 'COMPRA CANCELADA PELO MERCADO LIVRE (PEDIDO ML ' || p_ml || ')'
   where id = p.id;
  perform public.pc_projetar(p.id);   -- a conta a pagar antecipada ainda não paga sai do contas a pagar
  update public.titulos_pagar set situacao = 'cancelado', motivo_cancelamento = 'OC ' || p.numero || ' CANCELADA: COMPRA CANCELADA PELO MERCADO LIVRE'
   where pedido_compra_id = p.id and coalesce(valor_pago, 0) = 0 and situacao not in ('cancelado', 'pago');
  perform public.pc_evento(p.id, 'cancelado', 'Cancelado automaticamente: o Mercado Livre cancelou a compra ' || p_ml || ' · itens de solicitação voltaram para a fila do comprador');
  perform public.pc_avisar_compra(p.id, 'O Mercado Livre cancelou a compra da OC ' || p.numero || ' (' || coalesce(v_itens, '') || '). '
    || 'A OC foi cancelada, a conta a pagar saiu e o item voltou para a fila do comprador para comprar de novo.');
end $$;
revoke execute on function public.ml_compra_cancelada(bigint) from public, anon, authenticated;

-- Avisos antes do cancelamento oficial: anúncio sem estoque/pausado/encerrado, ou Pix vencido sem pagamento (só avisa o comprador)
create or replace function public.ml_compra_alertas(p_ml bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare c record; p public.pedidos_compra; v_chave text; v_txt text; v_itens text;
begin
  select * into c from public.ml_compras where ml_order_id = p_ml;
  if c.pedido_compra_id is null or c.status = 'cancelled' or c.pag_situacao = 'pago' then return; end if;
  select * into p from public.pedidos_compra where id = c.pedido_compra_id;
  if p.id is null or p.situacao in ('cancelado', 'recebido') then return; end if;
  v_itens := left((select string_agg(i->>'titulo', '; ') from jsonb_array_elements(coalesce(c.itens, '[]')) i), 150);
  if c.anuncio is not null and (coalesce((c.anuncio->>'disponivel')::numeric, 1) <= 0 or c.anuncio->>'status' in ('paused', 'closed', 'inactive', 'under_review')) then
    v_chave := 'anuncio_' || coalesce(c.anuncio->>'status', '') || '_' || coalesce(c.anuncio->>'disponivel', '');
    v_txt := '⚠ O anúncio da compra da OC ' || p.numero || ' (' || coalesce(v_itens, '') || ') está '
      || case when coalesce((c.anuncio->>'disponivel')::numeric, 1) <= 0 then 'SEM ESTOQUE' when c.anuncio->>'status' = 'paused' then 'PAUSADO' else 'ENCERRADO' end
      || ' no Mercado Livre. Confira no ML se a compra foi cancelada; se foi, não pague e compre em outro anúncio.';
  elsif c.pag_situacao = 'vencido' then
    v_chave := 'pix_vencido';
    v_txt := '⚠ O Pix da compra da OC ' || p.numero || ' (' || coalesce(v_itens, '') || ') venceu sem pagamento. Gere um Pix novo no ML ou cancele a OC.';
  end if;
  if v_chave is null or v_chave is not distinct from c.aviso_visto then return; end if;
  perform public.pc_evento(p.id, 'alerta_ml', v_txt, jsonb_build_object('ml_order_id', p_ml));
  perform public.pc_avisar_compra(p.id, v_txt, false);
  update public.ml_compras set aviso_visto = v_chave where ml_order_id = p_ml;
end $$;
revoke execute on function public.ml_compra_alertas(bigint) from public, anon, authenticated;

-- Gatilho da compra no ML: o cancelamento agora cancela a OC e avisa; depois da sincronização, confere os avisos
create or replace function public.ml_compras_ligar_trg()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.situacao_oc = 'pendente' and new.pedido_compra_id is null and coalesce(new.status, '') <> 'cancelled' then
    if ml_compra_vincular(new.ml_order_id) is null and tg_op = 'INSERT' and ml_operador_usuario(new.operador_id) is not null then
      perform ml_perguntar(ml_operador_usuario(new.operador_id), 'Compra no Mercado Livre sem OC aprovada: "'
        || left((select string_agg(coalesce((i->>'quantidade') || '× ', '') || (i->>'titulo'), '; ') from jsonb_array_elements(coalesce(new.itens, '[]')) i), 300)
        || '" · ' || ml_reais(new.valor_total) || ' · ' || coalesce(new.vendedor_nome, '') || '. Qual é a OC dessa compra? Ligue na tela Pedidos de compra'
        || ' (aviso vermelho no topo) ou responda aqui. Lembrete: toda compra no ML precisa de OC aprovada antes.', 'pages/compras/pedidos.html');
      update ml_compras set perguntado_em = now() where ml_order_id = new.ml_order_id;
    end if;
  elsif new.pedido_compra_id is not null and new.status = 'cancelled' and (tg_op = 'INSERT' or old.status is distinct from 'cancelled') then
    update ml_compras set alerta = concat_ws(' · ', nullif(alerta, ''), 'Compra cancelada no ML') where ml_order_id = new.ml_order_id;
    perform ml_compra_cancelada(new.ml_order_id);
  end if;
  if new.pedido_compra_id is not null and (tg_op = 'INSERT' or old.pedido_compra_id is not distinct from new.pedido_compra_id) then
    perform ml_compra_sincronizar(new.ml_order_id);
    perform ml_compra_alertas(new.ml_order_id);
  end if;
  return null;
end $$;

create or replace trigger ml_compras_ligar after insert or update of status, situacao_oc, ordem, pagamentos, envio, anuncio
  on public.ml_compras for each row execute function public.ml_compras_ligar_trg();

-- ---------- 3) Nenhuma OC sem categoria financeira ----------
create or replace function public.pc_exige_categoria()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare v_itens text;
begin
  if new.situacao in ('em_aprovacao', 'aprovado') and old.situacao in ('rascunho', 'recusado', 'em_aprovacao')
     and coalesce(new.origem, '') <> 'tiny' then
    select string_agg(descricao, ', ') into v_itens from public.pedidos_compra_itens where pedido_id = new.id and categoria_financeira_id is null;
    if v_itens is not null then
      raise exception 'Item sem categoria financeira: %. Escolha a categoria antes de mandar para aprovação.', v_itens;
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.pc_exige_categoria() from public, anon, authenticated;

create or replace trigger pc_exige_categoria before update of situacao on public.pedidos_compra
  for each row execute function public.pc_exige_categoria();

revoke execute on function public.ml_compras_ligar_trg() from public, anon, authenticated;
