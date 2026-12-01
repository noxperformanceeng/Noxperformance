-- =====================================================================
-- 214 · Compras: item volta a poder ser cotado quando a OC é cancelada
--
-- O que muda (linguagem de negócio):
--   Hoje, se uma cotação é concluída, gera a ordem de compra e depois essa
--   OC é cancelada (ex.: "pedido feito na filial 37, será emitido na 30",
--   "achei preço melhor"), o item volta a aparecer na fila do comprador,
--   mas o sistema NÃO deixa fazer uma cotação nova com ele ("Algum item não
--   está mais na fila"). O item fica preso: nem cotação nova, nem some.
--
--   Com esta mudança, o item fica livre para nova cotação sempre que não
--   tiver OC ativa e não estiver numa cotação aberta — exatamente a mesma
--   regra que a tela já usa para mostrar a fila.
--
-- Cancelar uma COTAÇÃO aberta já devolvia os itens à fila; isso não muda.
-- Só a função cotacao_criar é alterada (create or replace). Para desfazer,
-- basta reaplicar a versão anterior da função.
-- =====================================================================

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
