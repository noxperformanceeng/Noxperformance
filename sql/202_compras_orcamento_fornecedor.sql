-- =====================================================================
-- 202 · Número do orçamento do fornecedor e conferência de preço pelo orçamento anexado
--  · Campo novo na ordem de compra: "Nº do orçamento do fornecedor" (sai também no PDF da OC).
--  · Ao anexar o orçamento na OC (tipo "Fatura / orçamento"), o sistema lê o arquivo (PDF, planilha ou print)
--    e preenche o número sozinho; também guarda o preço de cada item lido.
--  · Conferência: se o preço de um item da OC for diferente do que está no orçamento anexado, aparece o aviso
--    "Preço diferente do orçamento do fornecedor" (não trava; o aprovador vê antes de aprovar).
--  · Na cotação, a leitura que já existia passa a pegar o número também; quando a OC nasce da cotação,
--    o número vai junto.
--  · Sem drop. Para desfazer: voltar o pc_pendencias da 201 (as colunas novas ficam sem uso).
-- =====================================================================

alter table public.pedidos_compra add column if not exists orcamento_numero text;                 -- nº do orçamento/proposta do fornecedor
alter table public.cotacoes_compra_fornecedores add column if not exists orcamento_numero text;
alter table public.pedidos_compra_anexos add column if not exists leitura jsonb;                   -- o que foi lido do orçamento (nº, preços por item)
alter table public.pedidos_compra_anexos add column if not exists lido_em timestamptz;

-- Grava o número do orçamento digitado ou corrigido na OC (qualquer etapa, menos cancelado)
create or replace function public.pc_orcamento_numero(p_id bigint, p_numero text) returns void
language plpgsql security definer set search_path = public as $$
declare p public.pedidos_compra; v text := nullif(upper(trim(coalesce(p_numero, ''))), '');
begin
  if not public.pode('compras', 'criar') then raise exception 'Sem permissão'; end if;
  select * into p from public.pedidos_compra where id = p_id for update;
  if p.id is null then raise exception 'Pedido não encontrado'; end if;
  if p.situacao = 'cancelado' then raise exception 'Pedido % está cancelado', p.numero; end if;
  if p.orcamento_numero is not distinct from v then return; end if;
  update public.pedidos_compra set orcamento_numero = v where id = p_id;
  perform public.pc_evento(p_id, 'alterado', 'Nº do orçamento do fornecedor: ' || coalesce(v, '(apagado)'));
end $$;
revoke execute on function public.pc_orcamento_numero(bigint, text) from public, anon;
grant execute on function public.pc_orcamento_numero(bigint, text) to authenticated;

-- OC gerada da cotação: leva o número do orçamento do fornecedor vencedor
create or replace function public.cot_orcamento_para_oc() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.pedido_id is not null and nullif(trim(coalesce(new.orcamento_numero, '')), '') is not null then
    update public.pedidos_compra set orcamento_numero = new.orcamento_numero
     where id = new.pedido_id and orcamento_numero is null;
  end if;
  return null;
end $$;
create or replace trigger cot_orcamento_para_oc after insert or update of pedido_id, orcamento_numero on public.cotacoes_compra_fornecedores
  for each row execute function public.cot_orcamento_para_oc();

-- Pendências: + preço da OC diferente do orçamento anexado (aviso, não trava)
create or replace function public.pc_pendencias(p_id bigint)
 returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(x), '[]') from (
    select jsonb_build_object('id', 'sem_categoria', 'bloqueia', true, 'texto', count(*) || ' item(ns) sem categoria financeira válida (vazia, de grupo ou inativa): ' || string_agg(i.descricao, ', ')) x
      from public.pedidos_compra_itens i where i.pedido_id = p_id
       and (i.categoria_financeira_id is null or not exists (select 1 from public.categorias_financeiras c
             where c.id = i.categoria_financeira_id and c.aceita_lancamento and c.situacao = 'ativo')) having count(*) > 0
    union all
    select jsonb_build_object('id', 'avulso', 'bloqueia', true, 'texto', 'Item sem cadastro aguardando liberação: ' || array_to_string(public.pc_avulsos_pendentes(p_id), ', '))
     where cardinality(public.pc_avulsos_pendentes(p_id)) > 0
    union all
    select jsonb_build_object('id', 'antecipado_incompleto', 'bloqueia', true, 'texto', 'Pagamento antecipado: informe "Pagar até" (ou a data em que já pagou)')
      from public.pedidos_compra p where p.id = p_id and p.pagamento_antecipado and p.pagamento_data is null and not public.pc_eh_ml(p_id)
    union all
    select jsonb_build_object('id', 'sem_forma', 'bloqueia', true, 'texto', 'Sem forma de pagamento (Pix, boleto, cartão…)')
      from public.pedidos_compra p where p.id = p_id and p.forma_pagamento_id is null
    union all
    select jsonb_build_object('id', 'ml_sem_link', 'bloqueia', true, 'texto', 'Cole o link do anúncio do Mercado Livre')
      from public.pedidos_compra p where p.id = p_id and public.pc_eh_ml(p_id) and coalesce(p.origem, 'sistema') <> 'tiny'
       and coalesce(trim(p.ml_link), '') = '' and p.situacao in ('rascunho', 'recusado')
    union all
    select jsonb_build_object('id', 'orcamento_divergente', 'bloqueia', false, 'texto', 'Preço diferente do orçamento do fornecedor' ||
           coalesce(' nº ' || max(a.leitura->>'numero_orcamento'), '') || ': ' ||
           string_agg(i.descricao || ' R$ ' || replace(to_char(i.valor_unitario, 'FM999999990.00'), '.', ',') || ' na OC × R$ '
                      || replace(to_char((l->>'valor_unitario')::numeric, 'FM999999990.00'), '.', ',') || ' no orçamento', '; '))
      from (select * from public.pedidos_compra_anexos where pedido_id = p_id and leitura is not null order by lido_em desc limit 1) a
      cross join lateral jsonb_array_elements(coalesce(a.leitura->'itens', '[]')) l
      join public.pedidos_compra_itens i on i.pedido_id = p_id and i.id = (l->>'item_id')::bigint
     where abs(i.valor_unitario - (l->>'valor_unitario')::numeric) > greatest(0.01, 0.005 * (l->>'valor_unitario')::numeric)
    having count(*) > 0
    union all
    select jsonb_build_object('id', 'produto_sem_categoria', 'bloqueia', false, 'texto', 'Produto sem categoria no cadastro: ' || string_agg(distinct coalesce(pr.codigo, pr.descricao), ', '))
      from public.pedidos_compra_itens i join public.produtos pr on pr.id = i.produto_id
     where i.pedido_id = p_id and pr.categoria_financeira_id is null and not i.uso_consumo and i.servico_id is null having count(*) > 0
    union all
    select jsonb_build_object('id', 'aumento_preco', 'bloqueia', false, 'texto', 'Preço acima da última compra: ' ||
           string_agg((a->>'descricao') || ' R$ ' || replace(to_char((a->>'ultimo')::numeric, 'FM999999990.00'), '.', ',') || ' → R$ ' || replace(to_char((a->>'atual')::numeric, 'FM999999990.00'), '.', ',')
                      || ' (+' || replace(a->>'pct', '.', ',') || '%)', '; '))
      from jsonb_array_elements(public.pc_aumentos(p_id)) a having count(*) > 0
    union all
    select jsonb_build_object('id', 'sem_condicao', 'bloqueia', false, 'texto', 'Sem condição de pagamento')
      from public.pedidos_compra p where p.id = p_id and p.condicao_pagamento_id is null and coalesce(cardinality(p.prazo_livre_dias), 0) = 0 and not public.pc_eh_ml(p_id)
    union all
    select jsonb_build_object('id', 'sem_entrega', 'bloqueia', false, 'texto', 'Sem previsão de entrega')
      from public.pedidos_compra p where p.id = p_id and p.data_entrega_prevista is null and not public.pc_eh_ml(p_id)
    union all
    select jsonb_build_object('id', 'cotacao_obrigatoria', 'bloqueia', not public.eh_admin() and p.cotacao_dispensa_pedido is null, 'texto',
           case when p.cotacao_dispensa_pedido is not null
                then 'SEM COTAÇÃO · dispensa pedida pelo comprador: ' || coalesce(p.cotacao_dispensa_pedido->>'motivo', '')
                     || ' · aprovar este pedido = dispensar a cotação (fica registrado em nome de quem aprovar)'
                else 'Compra de R$' || replace(replace(replace(to_char(p.valor_total, 'FM999,999,990.00'), ',', '#'), '.', ','), '#', '.')
           || ' (a partir de R$' || replace(replace(replace(to_char(cfg.minimo, 'FM999,999,990.00'), ',', '#'), '.', ','), '#', '.')
           || case when public.pc_eh_ml(p_id) then '): no Mercado Livre, informe ou anexe no pedido os outros orçamentos (outras lojas e preços)'
                   else ') precisa passar pela COTAÇÃO. Dispensa: recompra sem aumento de preço, pagamento antecipado/urgente, liberação da diretoria ou "Pedir dispensa à diretoria"' end end)
      from public.pedidos_compra p
      cross join lateral (select coalesce(max(cotacao_valor_minimo), 500) minimo from public.compras_config) cfg
     where p.id = p_id and public.pc_dispensa_cotacao(p_id) is null
  ) z where (select public.pode('compras'))
$$;
