-- =====================================================================
-- 200 · Dashboard: vendas por canal (Mercado Livre, Shopee, distribuidores e vendas avulsas)
--  · Ajusta a função do painel financeiro (só leitura) para trazer, por canal de venda:
--    o faturamento do mês comparado com o mesmo período do mês anterior e o faturamento mês a mês
--    dos últimos 12 meses. O Dashboard do administrador passa a mostrar um cartão por canal e o
--    gráfico de faturamento dividido por canal.
--  · Mesma trava de antes (valores da empresa + pedidos, contas a pagar e a receber). Nada mais muda.
-- =====================================================================

create or replace function public.painel_financeiro(p_empresa int default null, p_meses int default 6)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  ini_mes date := date_trunc('month', (now() at time zone 'America/Sao_Paulo')::date)::date;
  ini_dre date; ini_12 date; ini_ant date; fim_ant date;
  r jsonb := jsonb_build_object('hoje', (now() at time zone 'America/Sao_Paulo')::date, 'gerado_em', now());
begin
  if auth.uid() is null then raise exception 'Faça login'; end if;
  -- mostra vendas, contas a pagar, a receber e extrato: exige todas essas telas (como o painel_gestor, bloco a bloco)
  if not (public.pode_acao('empresa.valores') and public.pode('pedidos') and public.pode('pagar') and public.pode('receber')) then
    raise exception 'Sem permissão para ver os valores da empresa';
  end if;
  p_meses := least(greatest(coalesce(p_meses, 6), 1), 12);
  ini_dre := (ini_mes - make_interval(months => p_meses - 1))::date;
  ini_12  := (ini_mes - interval '11 months')::date;
  ini_ant := (ini_mes - interval '1 month')::date;
  fim_ant := least(ini_ant + (hoje - ini_mes), ini_mes - 1);   -- mesmo período do mês anterior (como o painel_gestor)

  -- Faturamento mês a mês (12 meses, inclusive os sem venda)
  r := r || jsonb_build_object('faturamento', (
    select jsonb_agg(jsonb_build_object('m', g.m::date, 'total', coalesce(v.total, 0), 'qtd', coalesce(v.qtd, 0)) order by g.m)
      from generate_series(ini_12, ini_mes, interval '1 month') g(m)
      left join (select date_trunc('month', data_pedido)::date m, sum(valor_total) total, count(*) qtd
                   from public.pedidos_venda
                  where situacao <> 'cancelado' and data_pedido between ini_12 and hoje
                    and (p_empresa is null or empresa_id = p_empresa)
                  group by 1) v on v.m = g.m::date));

  -- Por canal: mês atual x mesmo período do mês anterior, e mês a mês (12 meses)
  r := r || jsonb_build_object('canais', (
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'nome', nome, 'total', total, 'qtd', qtd, 'total_ant', total_ant, 'qtd_ant', qtd_ant)
                              order by total desc, id), '[]')
      from (select coalesce(c.id, 0) id, coalesce(c.nome, 'Sem canal') nome,
                   coalesce(sum(p.valor_total) filter (where p.data_pedido between ini_mes and hoje), 0) total,
                   count(*) filter (where p.data_pedido between ini_mes and hoje) qtd,
                   coalesce(sum(p.valor_total) filter (where p.data_pedido between ini_ant and fim_ant), 0) total_ant,
                   count(*) filter (where p.data_pedido between ini_ant and fim_ant) qtd_ant
              from public.pedidos_venda p left join public.canais_venda c on c.id = p.canal_id
             where p.situacao <> 'cancelado' and p.data_pedido between ini_ant and hoje
               and (p_empresa is null or p.empresa_id = p_empresa)
             group by 1, 2) x),
    'fat_canal', (
    select coalesce(jsonb_agg(jsonb_build_object('m', m, 'id', id, 'total', total, 'qtd', qtd) order by m, id), '[]')
      from (select date_trunc('month', p.data_pedido)::date m, coalesce(p.canal_id, 0) id, sum(p.valor_total) total, count(*) qtd
              from public.pedidos_venda p
             where p.situacao <> 'cancelado' and p.data_pedido between ini_12 and hoje
               and (p_empresa is null or p.empresa_id = p_empresa)
             group by 1, 2) y));

  -- Contas a pagar em aberto (sem projeções; projeções à parte)
  r := r || jsonb_build_object('pagar', (
    select jsonb_build_object(
      'vencido',  coalesce(sum(saldo) filter (where not projecao and data_vencimento < hoje), 0),
      'qtd_vencido', count(*) filter (where not projecao and data_vencimento < hoje),
      'hoje',     coalesce(sum(saldo) filter (where not projecao and data_vencimento = hoje), 0),
      'd7',       coalesce(sum(saldo) filter (where not projecao and data_vencimento between hoje and hoje + 7), 0),
      'qtd_d7',   count(*) filter (where not projecao and data_vencimento between hoje and hoje + 7),
      'd30',      coalesce(sum(saldo) filter (where not projecao and data_vencimento between hoje and hoje + 30), 0),
      'qtd_d30',  count(*) filter (where not projecao and data_vencimento between hoje and hoje + 30),
      'projecao_d30', coalesce(sum(saldo) filter (where projecao and data_vencimento between hoje and hoje + 30), 0),
      'semanas', (select jsonb_agg(jsonb_build_object('de', hoje + s * 7, 'ate', hoje + s * 7 + 6,
                      'valor', coalesce((select sum(t2.saldo) from public.titulos_pagar t2
                                          where t2.situacao in ('aberto','programado','parcial') and t2.saldo > 0 and not t2.projecao
                                            and t2.data_vencimento between hoje + s * 7 and hoje + s * 7 + 6
                                            and (p_empresa is null or t2.empresa_id = p_empresa)), 0)) order by s)
                    from generate_series(0, 7) s))
      from public.titulos_pagar
     where situacao in ('aberto','programado','parcial') and saldo > 0 and data_vencimento <= hoje + 30
       and (p_empresa is null or empresa_id = p_empresa)));

  -- Contas a receber em aberto
  r := r || jsonb_build_object('receber', (
    select jsonb_build_object(
      'vencido', coalesce(sum(saldo) filter (where data_vencimento < hoje), 0),
      'd7',      coalesce(sum(saldo) filter (where data_vencimento between hoje and hoje + 7), 0),
      'd30',     coalesce(sum(saldo) filter (where data_vencimento between hoje and hoje + 30), 0))
      from public.titulos_receber
     where situacao in ('aberto','parcial') and saldo > 0 and not coalesce(projecao, false) and data_vencimento <= hoje + 30
       and (p_empresa is null or empresa_id = p_empresa)));

  -- DRE por competência: valor com sinal (positivo = entra no resultado, negativo = sai)
  r := r || jsonb_build_object('dre_de', ini_dre, 'dre', (
    with cat as (
      select c.id, coalesce(c.grupo_dre, p.grupo_dre) g, coalesce(c.tipo, p.tipo) tipo
        from public.categorias_financeiras c left join public.categorias_financeiras p on p.id = c.pai_id),
    l as (
      select date_trunc('month', pv.data_pedido)::date m, 'Receita bruta' g, 'receita' tipo, pv.valor_total v
        from public.pedidos_venda pv
       where pv.situacao <> 'cancelado' and pv.data_pedido between ini_dre and hoje
         and (p_empresa is null or pv.empresa_id = p_empresa)
      union all
      select date_trunc('month', pv.data_pedido)::date, coalesce(c.g, 'Sem categoria'), c.tipo, -e.valor
        from public.pedidos_venda_encargos e join public.pedidos_venda pv on pv.id = e.pedido_id
        left join cat c on c.id = e.categoria_financeira_id
       where pv.situacao <> 'cancelado' and pv.data_pedido between ini_dre and hoje
         and (p_empresa is null or pv.empresa_id = p_empresa)
      union all
      select date_trunc('month', coalesce(t.data_competencia, t.data_emissao, t.data_vencimento))::date,
             coalesce(c.g, 'Sem categoria'), c.tipo, t.valor
        from public.titulos_receber t left join cat c on c.id = t.categoria_financeira_id
       where t.pedido_venda_id is null and t.situacao <> 'cancelado' and not coalesce(t.projecao, false)
         and coalesce(t.data_competencia, t.data_emissao, t.data_vencimento) between ini_dre and hoje
         and (p_empresa is null or t.empresa_id = p_empresa)
      union all
      select date_trunc('month', coalesce(t.data_competencia, t.data_emissao, t.data_vencimento))::date,
             coalesce(c.g, 'Sem categoria'), c.tipo, -coalesce(ra.valor, t.valor)
        from public.titulos_pagar t
        left join public.titulos_pagar_rateio ra on ra.titulo_id = t.id
        left join cat c on c.id = coalesce(ra.categoria_financeira_id, t.categoria_financeira_id)
       where t.situacao <> 'cancelado' and not coalesce(t.projecao, false)
         and coalesce(t.data_competencia, t.data_emissao, t.data_vencimento) between ini_dre and hoje
         and (p_empresa is null or t.empresa_id = p_empresa)
      union all
      select date_trunc('month', x.data)::date, c.g, c.tipo, x.valor
        from public.extrato_lancamentos x join cat c on c.id = x.categoria_financeira_id
        join public.contas_bancarias cb on cb.id = x.conta_bancaria_id
       where x.conciliacao = 'classificado' and x.pagamento_id is null and x.recebimento_id is null
         and x.pedido_venda_id is null and x.titulo_receber_id is null and x.data between ini_dre and hoje
         and (p_empresa is null or cb.empresa_id = p_empresa))
    select coalesce(jsonb_agg(jsonb_build_object('m', m, 'g', g, 'v', round(v, 2)) order by m, g), '[]')
      from (select m, coalesce(g, 'Sem categoria') g, sum(v) v from l
             where coalesce(tipo, '') not in ('transferencia', 'investimento')
               and coalesce(g, '') not in ('Não entra no resultado', 'Investimentos')
             group by 1, 2) z));
  return r;
end $$;
revoke execute on function public.painel_financeiro(int, int) from public, anon;
grant execute on function public.painel_financeiro(int, int) to authenticated;
