-- =====================================================================
-- 201 · Compra acima de R$ 500 sem cotação: o comprador pede a dispensa e o pedido vai para aprovação
--  · Caso: a diretoria (Paulo ou Leila) já negociou com o fornecedor e só quer que o Elvis lance a OC.
--  · Antes: a OC acima de R$ 500 sem cotação ficava presa em rascunho até a diretoria abrir e clicar em
--    "Dispensar cotação…".
--  · Agora: na OC, o comprador clica em "Pedir dispensa à diretoria…", escreve o motivo (ex.: PREÇO NEGOCIADO PELO
--    PAULO) e envia para aprovação normalmente. O pedido aparece para Paulo/Leila em "aguardando a sua aprovação",
--    marcado SEM COTAÇÃO com o motivo. Aprovar = dispensar: a dispensa fica gravada em nome de quem aprovou.
--    Recusar devolve ao comprador (ele pode fazer a cotação ou pedir de novo).
--  · Continua valendo: a diretoria pode dispensar direto pelo botão "Dispensar cotação…".
--  · Sem drop. Para desfazer: voltar o pc_pendencias da 198 (a coluna nova fica sem uso).
-- =====================================================================

alter table public.pedidos_compra add column if not exists cotacao_dispensa_pedido jsonb;   -- {por, em, motivo}: comprador pediu dispensa

create or replace function public.pedido_compra_pedir_dispensa(p_id bigint, p_motivo text)
returns void language plpgsql security definer set search_path = public as $$
declare p public.pedidos_compra; v_mot text := upper(nullif(trim(coalesce(p_motivo, '')), ''));
begin
  if not public.pode('compras', 'criar') then raise exception 'Sem permissão'; end if;
  if v_mot is null then raise exception 'Informe o motivo (ex.: PREÇO NEGOCIADO PELO PAULO)'; end if;
  select * into p from public.pedidos_compra where id = p_id for update;
  if p.id is null then raise exception 'Pedido não encontrado'; end if;
  if p.situacao not in ('rascunho', 'recusado') then raise exception 'Pedido % já foi enviado', p.numero; end if;
  update public.pedidos_compra set cotacao_dispensa_pedido = jsonb_build_object('por', auth.uid(), 'em', now(), 'motivo', v_mot) where id = p_id;
  perform public.pc_evento(p_id, 'dispensa_pedida', 'Comprador pediu dispensa da cotação: ' || v_mot);
end $$;
revoke execute on function public.pedido_compra_pedir_dispensa(bigint, text) from public, anon;
grant execute on function public.pedido_compra_pedir_dispensa(bigint, text) to authenticated;

-- Aprovou um pedido com dispensa pedida: a dispensa fica gravada em nome de quem aprovou
create or replace function public.pc_dispensa_na_aprovacao() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.situacao = 'aprovado' and old.situacao is distinct from 'aprovado'
     and new.cotacao_dispensa is null and new.cotacao_dispensa_pedido is not null then
    update public.pedidos_compra set cotacao_dispensa = jsonb_build_object('por', auth.uid(), 'em', now(),
           'motivo', 'APROVADO SEM COTAÇÃO · ' || coalesce(new.cotacao_dispensa_pedido->>'motivo', '')) where id = new.id;
    perform public.pc_evento(new.id, 'cotacao_dispensada', 'Cotação dispensada na aprovação: ' || coalesce(new.cotacao_dispensa_pedido->>'motivo', ''));
  end if;
  -- recusado: o pedido de dispensa cai; para mandar de novo sem cotação, o comprador pede outra vez
  if new.situacao = 'recusado' and old.situacao is distinct from 'recusado' and new.cotacao_dispensa_pedido is not null then
    update public.pedidos_compra set cotacao_dispensa_pedido = null where id = new.id;
  end if;
  return null;
end $$;
create or replace trigger pc_dispensa_na_aprovacao after update of situacao on public.pedidos_compra
  for each row execute function public.pc_dispensa_na_aprovacao();

-- Pendências: com a dispensa pedida, a falta de cotação não trava mais o envio; aparece para o aprovador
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
