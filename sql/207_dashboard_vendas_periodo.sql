-- =====================================================================
-- 207 · Dashboard: vendas por período escolhido
--  · O Dashboard ganha um filtro de período (este mês, mês passado, últimos 7/30 dias, este ano ou
--    datas livres). O cartão de vendas e os cartões por canal (Mercado Livre, Shopee, distribuidores,
--    venda direta) passam a mostrar o período escolhido, comparado com o período anterior do mesmo
--    tamanho (mês com mês; começando em janeiro, ano com ano; datas livres com os mesmos dias imediatamente antes).
--  · Só leitura: uma função nova que soma os pedidos de venda. Nada é gravado e nada mais muda.
--  · Quem vê: quem já vê os pedidos de venda (mesma regra do cartão de vendas de hoje).
-- =====================================================================

create or replace function public.painel_vendas_periodo(p_empresa int default null, p_de date default null, p_ate date default null)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  de date; ate date; ant_de date; ant_ate date; meses int;
begin
  if auth.uid() is null then raise exception 'Faça login'; end if;
  if not public.pode('pedidos') then raise exception 'Sem permissão para ver as vendas'; end if;
  de  := coalesce(p_de, date_trunc('month', hoje)::date);
  ate := coalesce(p_ate, hoje);
  if ate < de then raise exception 'A data final é anterior à inicial'; end if;
  if ate - de > 1100 then raise exception 'Escolha um período de até 3 anos'; end if;

  -- período anterior: começando no dia 1 → mesmos meses antes (mês com mês, ano com ano); senão, os mesmos dias imediatamente antes
  if extract(day from de) = 1 then
    meses := (extract(year from ate) * 12 + extract(month from ate)) - (extract(year from de) * 12 + extract(month from de)) + 1;
    if extract(month from de) = 1 and meses > 1 then meses := ceil(meses / 12.0) * 12; end if;   -- começa em janeiro: compara com o(s) ano(s) anterior(es)
    ant_de  := (de - make_interval(months => meses))::date;
    ant_ate := least(ant_de + (ate - de), de - 1);
  else
    ant_ate := de - 1;
    ant_de  := ant_ate - (ate - de);
  end if;

  return (
    with v as (
      select coalesce(p.canal_id, 0) id, coalesce(c.nome, 'Sem canal') nome, p.data_pedido d, p.valor_total
        from public.pedidos_venda p left join public.canais_venda c on c.id = p.canal_id
       where p.situacao <> 'cancelado' and p.data_pedido between ant_de and ate
         and (p_empresa is null or p.empresa_id = p_empresa))
    select jsonb_build_object('de', de, 'ate', ate, 'ant_de', ant_de, 'ant_ate', ant_ate, 'hoje', hoje,
      'total',     coalesce((select sum(valor_total) from v where d between de and ate), 0),
      'qtd',       (select count(*) from v where d between de and ate),
      'total_ant', coalesce((select sum(valor_total) from v where d between ant_de and ant_ate), 0),
      'qtd_ant',   (select count(*) from v where d between ant_de and ant_ate),
      'canais', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'nome', nome, 'total', total, 'qtd', qtd,
                                                              'total_ant', total_ant, 'qtd_ant', qtd_ant) order by total desc, id), '[]')
                   from (select id, nome,
                                coalesce(sum(valor_total) filter (where d between de and ate), 0) total,
                                count(*) filter (where d between de and ate) qtd,
                                coalesce(sum(valor_total) filter (where d between ant_de and ant_ate), 0) total_ant,
                                count(*) filter (where d between ant_de and ant_ate) qtd_ant
                           from v group by id, nome) x)));
end $$;
revoke execute on function public.painel_vendas_periodo(int, date, date) from public, anon;
grant execute on function public.painel_vendas_periodo(int, date, date) to authenticated;
