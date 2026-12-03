-- =====================================================================
-- 234 · Aprovações: avisos de preço e divergência direto na lista (pedido do Paulo, 03/12/2026)
--  O que muda, em linguagem de negócio:
--  · Na tela "Aprovações", cada pedido de compra passa a mostrar, embaixo da descrição, etiquetas
--    coloridas — sem precisar abrir o pedido:
--      vermelho  · item mais caro que a última compra (+10% ou mais), preço acima do cotado,
--                  pendência que trava o pedido;
--      laranja   · item mais caro (menos de 10%), outro fornecedor cotou mais barato, preço bem
--                  abaixo da última compra (conferir se é o mesmo item), quantidade maior que a
--                  solicitada, preço diferente do orçamento anexado, e as demais pendências do pedido;
--      verde     · preços iguais ou menores que a última compra;
--      cinza     · itens que nunca foram comprados (sem base para comparar).
--  · A "última compra" agora olha também o HISTÓRICO DO TINY (ordens antigas importadas no SQL 186),
--    pela descrição do item — antes só olhava os pedidos feitos no sistema, e quase nada tinha base.
--    Vale a compra mais recente entre o sistema e o Tiny.
--  · Só leitura: não muda pedido, aprovação, cotação nem estoque. A etiqueta é aviso; quem decide é
--    quem aprova.
--  · O texto "⚠ AUMENTO DE PREÇO em N item(ns)" no fim da descrição sai (virou etiqueta).
--  Para desfazer: voltar o trecho de minhas_aprovacoes (marcado "SQL 234"); as funções novas e a
--  coluna chave_item do histórico do Tiny não afetam mais nada.
-- =====================================================================

-- ---------- 1. Chave de comparação da descrição (só letras e números, maiúsculas) ----------
create or replace function public.pc_chave_item(t text)
returns text language sql immutable set search_path = public as $$
  select regexp_replace(upper(coalesce(t, '')), '[^A-Z0-9]', '', 'g')
$$;

alter table public.historico_compras_tiny
  add column if not exists chave_item text generated always as (public.pc_chave_item(item)) stored;
create index if not exists historico_compras_tiny_chave on public.historico_compras_tiny (chave_item, data_pedido desc);

-- ---------- 2. Comparação de preço item a item (sistema + histórico do Tiny) ----------
create or replace function public.pc_comparar_precos(p_id bigint)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'item_id', i.id, 'descricao', coalesce(pr.codigo || ' · ', '') || coalesce(pr.descricao, sv.nome, i.descricao),
           'atual', i.valor_unitario, 'ref', u.v, 'ref_data', u.d, 'ref_origem', u.origem, 'ref_fornecedor', u.forn,
           'pct', case when u.v > 0 then round((i.valor_unitario / u.v - 1) * 100, 1) end) order by i.id), '[]')
    from public.pedidos_compra_itens i
    left join public.produtos pr on pr.id = i.produto_id
    left join public.servicos sv on sv.id = i.servico_id
    left join lateral (
      select * from (
        (select i2.valor_unitario v, p2.data_pedido d, p2.numero origem, coalesce(nullif(f.nome_fantasia, ''), f.nome) forn
           from public.pedidos_compra_itens i2
           join public.pedidos_compra p2 on p2.id = i2.pedido_id
           left join public.fornecedores f on f.id = p2.fornecedor_id
          where i2.pedido_id <> p_id and p2.situacao in ('aprovado','enviado','recebido_parcial','recebido') and i2.valor_unitario > 0
            and ((i.produto_id is not null or i.servico_id is not null)
                   and i2.produto_id is not distinct from i.produto_id and i2.servico_id is not distinct from i.servico_id
                 or i.produto_id is null and i.servico_id is null and i2.produto_id is null and i2.servico_id is null
                   and public.pc_chave_item(i2.descricao) = public.pc_chave_item(i.descricao))
            and (i2.unidade is null or i.unidade is null or upper(trim(i2.unidade)) = upper(trim(i.unidade)))
          order by p2.data_pedido desc, p2.id desc limit 1)
        union all
        (select h.valor_unitario, h.data_pedido, 'Tiny OC ' || h.oc_numero, h.fornecedor_nome
           from public.historico_compras_tiny h
          where h.chave_item = public.pc_chave_item(coalesce(pr.descricao, i.descricao)) and length(h.chave_item) >= 6
            and h.valor_unitario > 0 and h.data_pedido is not null
          order by h.data_pedido desc, h.oc_numero desc limit 1)
      ) z order by d desc nulls last limit 1) u on true
   where i.pedido_id = p_id and i.valor_unitario > 0 and (select public.pode('compras'))
$$;
revoke execute on function public.pc_comparar_precos(bigint) from public, anon;

-- ---------- 3. Avisos do pedido para a tela de aprovação ----------
-- Cada aviso: {nivel: erro | alerta | ok | info, texto, detalhes: [linhas]}
create or replace function public.pc_alertas_aprovacao(p_id bigint)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  c jsonb; r jsonb := '[]'; n int; m numeric; det jsonb; v_comp int; v_sem int; v_subiu boolean := false;
begin
  if not (select public.pode('compras')) then return '[]'; end if;
  c := public.pc_comparar_precos(p_id);

  -- 3.1 mais caro que a última compra
  select count(*), max((x->>'pct')::numeric),
         jsonb_agg((x->>'descricao') || ': ' || public.fmt_brl((x->>'ref')::numeric) || ' → ' || public.fmt_brl((x->>'atual')::numeric)
                   || ' (+' || replace((x->>'pct'), '.', ',') || '%) · última: ' || coalesce(x->>'ref_fornecedor', '') || ', '
                   || to_char((x->>'ref_data')::date, 'DD/MM/YYYY') || ' (' || (x->>'ref_origem') || ')' order by (x->>'pct')::numeric desc)
    into n, m, det
    from jsonb_array_elements(c) x where x->>'ref' is not null and (x->>'atual')::numeric > (x->>'ref')::numeric + 0.005;
  if n > 0 then
    v_subiu := true;
    r := r || jsonb_build_object('nivel', case when m >= 10 then 'erro' else 'alerta' end,
      'texto', n || case when n = 1 then ' item mais caro' else ' itens mais caros' end || ' que a última compra (até +' || replace(m::text, '.', ',') || '%)',
      'detalhes', det);
  end if;

  -- 3.2 bem mais barato (30% ou mais) — pode ser item diferente com o mesmo nome
  select count(*), min((x->>'pct')::numeric),
         jsonb_agg((x->>'descricao') || ': ' || public.fmt_brl((x->>'ref')::numeric) || ' → ' || public.fmt_brl((x->>'atual')::numeric)
                   || ' (' || replace((x->>'pct'), '.', ',') || '%) · última: ' || coalesce(x->>'ref_fornecedor', '') || ', '
                   || to_char((x->>'ref_data')::date, 'DD/MM/YYYY') || ' (' || (x->>'ref_origem') || ')')
    into n, m, det
    from jsonb_array_elements(c) x where x->>'ref' is not null and (x->>'atual')::numeric <= (x->>'ref')::numeric * 0.7;
  if n > 0 then
    r := r || jsonb_build_object('nivel', 'alerta',
      'texto', n || ' item(ns) bem abaixo da última compra (até ' || replace(m::text, '.', ',') || '%) — conferir se é o mesmo item', 'detalhes', det);
  end if;

  -- 3.3 tudo comparado sem aumento / itens sem base
  select count(*) filter (where x->>'ref' is not null), count(*) filter (where x->>'ref' is null),
         jsonb_agg(x->>'descricao') filter (where x->>'ref' is null)
    into v_comp, v_sem, det from jsonb_array_elements(c) x;
  if v_comp > 0 and not v_subiu then
    r := r || jsonb_build_object('nivel', 'ok', 'texto', 'Preço igual ou menor que a última compra'
      || case when v_comp > 1 then ' (' || v_comp || ' itens)' else '' end);
  end if;
  if v_sem > 0 then
    r := r || jsonb_build_object('nivel', 'info', 'texto', v_sem || ' item(ns) sem compra anterior para comparar', 'detalhes', det);
  end if;

  -- 3.4 cotação: preço acima do cotado por este fornecedor / outro cotou mais barato
  select count(*), jsonb_agg(coalesce(pr.codigo || ' · ', '') || i.descricao || ': cotado ' || public.fmt_brl(cp.valor_unitario) || ', na OC ' || public.fmt_brl(i.valor_unitario))
    into n, det
    from public.cotacoes_compra_fornecedores cf
    join public.cotacoes_compra_itens ci on ci.cotacao_id = cf.cotacao_id
    join public.cotacoes_compra_precos cp on cp.cotacao_forn_id = cf.id and cp.cotacao_item_id = ci.id and cp.valor_unitario > 0
    join public.pedidos_compra_itens i on i.pedido_id = p_id and i.produto_id is not distinct from ci.produto_id and i.servico_id is not distinct from ci.servico_id
     and (ci.produto_id is not null or ci.servico_id is not null or public.pc_chave_item(ci.descricao) = public.pc_chave_item(i.descricao))
    left join public.produtos pr on pr.id = i.produto_id
   where cf.pedido_id = p_id and i.valor_unitario > cp.valor_unitario + 0.005;
  if n > 0 then
    r := r || jsonb_build_object('nivel', 'erro', 'texto', n || ' item(ns) com preço acima do que o fornecedor cotou', 'detalhes', det);
  end if;

  select count(*), jsonb_agg(coalesce(pr.codigo || ' · ', '') || i.descricao || ': na OC ' || public.fmt_brl(i.valor_unitario) || ' · '
                   || coalesce(nullif(fo.nome_fantasia, ''), fo.nome) || ' cotou ' || public.fmt_brl(o.valor_unitario)
                   || coalesce(' · motivo da escolha: ' || nullif(ci.motivo_escolha, ''), ''))
    into n, det
    from public.cotacoes_compra_fornecedores cf
    join public.cotacoes_compra_itens ci on ci.cotacao_id = cf.cotacao_id
    join public.pedidos_compra_itens i on i.pedido_id = p_id and i.produto_id is not distinct from ci.produto_id and i.servico_id is not distinct from ci.servico_id
     and (ci.produto_id is not null or ci.servico_id is not null or public.pc_chave_item(ci.descricao) = public.pc_chave_item(i.descricao))
    left join public.produtos pr on pr.id = i.produto_id
    cross join lateral (select cp2.valor_unitario, cf2.fornecedor_id from public.cotacoes_compra_precos cp2
                          join public.cotacoes_compra_fornecedores cf2 on cf2.id = cp2.cotacao_forn_id
                         where cp2.cotacao_item_id = ci.id and cf2.id <> cf.id and cp2.valor_unitario > 0
                         order by cp2.valor_unitario limit 1) o
    join public.fornecedores fo on fo.id = o.fornecedor_id
   where cf.pedido_id = p_id and o.valor_unitario < i.valor_unitario - 0.005;
  if n > 0 then
    r := r || jsonb_build_object('nivel', 'alerta', 'texto', 'Outro fornecedor cotou mais barato em ' || n || ' item(ns)', 'detalhes', det);
  end if;

  -- 3.5 quantidade maior que a solicitada (itens de solicitação ligados a este pedido, mesma unidade)
  select count(*), jsonb_agg(z.nome || ': solicitado ' || trim(to_char(z.sol, 'FM999999990.###'), '.') || ', na OC ' || trim(to_char(z.oc, 'FM999999990.###'), '.'))
    into n, det
    from (select coalesce(pr.codigo || ' · ', '') || min(i.descricao) nome, sum(i.quantidade) oc,
                 (select sum(s.quantidade) from public.solicitacoes_compra_itens s
                   where s.pedido_id = p_id and s.produto_id is not distinct from i.produto_id and s.servico_id is not distinct from i.servico_id
                     and (s.unidade is null or min(i.unidade) is null or upper(trim(s.unidade)) = upper(trim(min(i.unidade))))) sol
            from public.pedidos_compra_itens i left join public.produtos pr on pr.id = i.produto_id
           where i.pedido_id = p_id and (i.produto_id is not null or i.servico_id is not null)
           group by i.produto_id, i.servico_id, pr.codigo) z
   where z.sol > 0 and z.oc > z.sol + 0.0001;
  if n > 0 then
    r := r || jsonb_build_object('nivel', 'alerta', 'texto', 'Quantidade maior que a solicitada em ' || n || ' item(ns)', 'detalhes', det);
  end if;

  -- 3.6 demais pendências do pedido (sem data de entrega, orçamento divergente, sem cotação…)
  r := r || coalesce((select jsonb_agg(jsonb_build_object('nivel', case when (y->>'bloqueia')::boolean then 'erro' else 'alerta' end, 'texto', y->>'texto'))
                        from jsonb_array_elements(public.pc_pendencias(p_id)) y where y->>'id' <> 'aumento_preco'), '[]');
  return r;
end $$;
revoke execute on function public.pc_alertas_aprovacao(bigint) from public, anon;

-- ---------- 4. Central de aprovações devolve os avisos de cada pedido (SQL 234) ----------
do $$
declare d text; n text;
begin
  d := replace(pg_get_functiondef('public.minhas_aprovacoes()'::regprocedure), E'\r\n', E'\n');
  if position('pc_alertas_aprovacao' in d) = 0 then
    n := replace(d, '|| coalesce('' · ⚠ AUMENTO DE PREÇO em '' || nullif(jsonb_array_length(public.pc_aumentos(p.id)), 0) || '' item(ns)'', ''''), ''valor'', p.valor_total,',
                    ', ''alertas'', public.pc_alertas_aprovacao(p.id) /* SQL 234 */, ''valor'', p.valor_total,');
    if n = d then raise exception 'minhas_aprovacoes: trecho do aumento de preço não encontrado'; end if;
    execute n;
  end if;
end $$;
