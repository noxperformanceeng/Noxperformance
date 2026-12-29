-- =====================================================================
-- 271 · Contas que variam (luz e gás): previsão pela média, sem ninguém digitar
--  · A conta de luz (EDP) e a do gás de solda (Oximar) deixam de ficar com R$ 0,01 ou R$ 0,10 nos meses futuros:
--    o sistema põe a média dos últimos 4 meses e o fluxo de caixa passa a mostrar o valor certo.
--  · A previsão é por mês e desconta as contas de verdade já lançadas no mês, nas duas empresas: nada conta duas vezes.
--  · Quando a conta chega, o valor de verdade substitui a previsão: ao trocar o valor na tela, ao lançar a nota ou o
--    pedido, ou (na luz) pelo débito no banco, que vira conta real e é baixado sozinho.
--  · No gás, se faltam 10 dias para o vencimento e não veio nota, a previsão daquela data sai (o boleto já teria chegado).
--  · Ninguém paga previsão: o sistema pede o valor de verdade antes.
--  · Na luz, se faltam 4 dias e a conta não apareceu, sai um recado só, que se fecha sozinho.
--  · Roda junto com a baixa automática (a cada 2 horas) e mantém 12 meses à frente.
--  Para desligar: update public.contas_variaveis set ativo = false;
-- =====================================================================

create table if not exists public.contas_variaveis (
  id bigint generated always as identity primary key,
  nome text not null unique,
  empresa_id integer not null references public.empresas(id),
  fornecedor_id bigint not null references public.fornecedores(id),
  categoria_financeira_id bigint not null references public.categorias_financeiras(id),
  dias int[] not null check (cardinality(dias) between 1 and 4),   -- dias de vencimento no mês
  meses int not null default 4 check (meses between 1 and 12),      -- meses usados na média
  antecedencia_dias int,                                            -- sem conta real a tantos dias do vencimento, a previsão sai; vazio = a conta sempre vem
  pelo_extrato boolean not null default false,                      -- o débito no banco vira a conta de verdade
  media numeric(14,2),
  ativo boolean not null default true,
  criado_em timestamptz not null default now(), criado_por uuid default auth.uid(),
  atualizado_em timestamptz not null default now(), atualizado_por uuid
);
alter table public.contas_variaveis enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'contas_variaveis' and policyname = 'contas_variaveis_ler') then
    create policy contas_variaveis_ler on public.contas_variaveis for select to authenticated using ((select public.pode('pagar')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'contas_variaveis' and policyname = 'contas_variaveis_gravar') then
    create policy contas_variaveis_gravar on public.contas_variaveis for all to authenticated
      using ((select public.pode('pagar', 'editar'))) with check ((select public.pode('pagar', 'editar')));
  end if;
end $$;
revoke all on public.contas_variaveis from anon;
create or replace trigger carimbo before insert or update on public.contas_variaveis for each row execute function public.carimbo_cadastro();

insert into public.contas_variaveis (nome, empresa_id, fornecedor_id, categoria_financeira_id, dias, antecedencia_dias, pelo_extrato)
select v.nome, v.emp, f.id, c.id, v.dias, v.ant, v.ext
  from (values ('LUZ DO GALPÃO 1562 (EDP)', 1, '02302100000106', '6.02.003', array[25], null::int, true),
               ('GÁS DE SOLDA (OXIMAR)', 2, '14185456000188', '3.04.011', array[15, 30], 10, false)) v(nome, emp, doc, cat, dias, ant, ext)
  cross join lateral (select id from public.fornecedores where regexp_replace(coalesce(cnpj, ''), '\D', '', 'g') = v.doc order by id limit 1) f
  join public.categorias_financeiras c on c.codigo = v.cat
on conflict (nome) do nothing;

-- Trocou o valor da previsão na tela: é a conta que chegou, vira conta de verdade na hora
create or replace function public.titulo_previsao_vira_real() returns trigger language plpgsql set search_path = public as $$
begin
  if old.projecao and new.projecao and new.origem_ref ? 'conta_variavel' and new.valor is distinct from old.valor and new.valor > 0
     and coalesce(current_setting('nox.contas_variaveis', true), '') <> 'sim' then
    new.projecao := false;
    new.observacoes := concat_ws(' · ', nullif(new.observacoes, ''), 'Valor da conta informado no lugar da previsão');
  end if;
  return new;
end $$;
create or replace trigger a_previsao_vira_real before update on public.titulos_pagar for each row
  when (old.projecao and new.valor is distinct from old.valor) execute function public.titulo_previsao_vira_real();

-- Previsão não se paga
create or replace function public.pagamento_projecao_pc() returns trigger language plpgsql set search_path = public as $$
begin
  if exists (select 1 from public.titulos_pagar t where t.id = new.titulo_id and t.origem = 'pedido_compra' and t.projecao) then
    raise exception 'Este título é a previsão de um pedido de compra: o almoxarifado dá entrada da NF e o financeiro lança pela fila "NF recebidas para lançar"; pague o título real';
  end if;
  if not new.estornado and exists (select 1 from public.titulos_pagar t where t.id = new.titulo_id and t.projecao and t.origem_ref ? 'conta_variavel') then
    raise exception 'Este valor é só a previsão pela média. Troque pelo valor da conta que chegou e salve; depois registre o pagamento';
  end if;
  return new;
end $$;

create or replace function public.contas_variaveis_atualizar() returns jsonb language plpgsql security definer set search_path = public as $$
declare g record; t record; l record; m date; v_hoje date := (now() at time zone 'America/Sao_Paulo')::date; v_ult date; v_media numeric; v_real numeric; v_resto numeric;
        v_n int; v_i int; v_v numeric; v_dia int; v_venc date; v_doc text; v_nome_mes text; v_de uuid; u uuid; v_link text;
        n_mudou int := 0; n_criou int := 0; n_saiu int := 0; n_real int := 0; n_aviso int := 0;
begin
  perform set_config('nox.contas_variaveis', 'sim', true);
  for g in select * from public.contas_variaveis where ativo order by id loop
    select regexp_replace(coalesce(cnpj, ''), '\D', '', 'g') into v_doc from public.fornecedores where id = g.fornecedor_id;
    -- 1. o débito no banco vira a conta de verdade (a baixa automática faz o resto)
    if g.pelo_extrato and v_doc <> '' then
      for l in select e.id, e.data, -e.valor valor from public.extrato_lancamentos e join public.contas_bancarias c on c.id = e.conta_bancaria_id and c.tipo = 'corrente' and c.empresa_id = g.empresa_id
                where e.conciliacao = 'pendente' and e.pagamento_id is null and e.valor < 0 and e.data >= v_hoje - 45 and not e.sem_baixa_auto
                  and public.extrato_recebedor_doc(e.descricao, e.linha_original) = v_doc order by e.data, e.id loop
        -- já existe conta de verdade em aberto perto dessa data, ou baixa feita à mão: não é a previsão que resolve
        continue when exists (select 1 from public.titulos_pagar x where x.fornecedor_id = g.fornecedor_id and x.empresa_id = g.empresa_id and not x.projecao
                               and x.situacao in ('aberto', 'programado', 'parcial') and x.data_vencimento between l.data - 20 and l.data + 10)
                   or exists (select 1 from public.pagamentos p join public.titulos_pagar x on x.id = p.titulo_id where x.fornecedor_id = g.fornecedor_id and not p.estornado and not p.conciliado
                               and abs(p.data_pagamento - l.data) <= 10);
        update public.titulos_pagar set valor = l.valor, projecao = false, data_vencimento = case when data_vencimento between l.data - 10 and l.data + 5 then data_vencimento else l.data end,
               data_programada = null, observacoes = 'Valor da conta trazido do débito no banco de ' || to_char(l.data, 'DD/MM/YYYY') || ' (linha #' || l.id || ')'
         where id = (select x.id from public.titulos_pagar x where x.origem_ref->>'conta_variavel' = g.id::text and x.projecao and x.situacao in ('aberto', 'programado')
                        and x.valor_pago = 0 and x.data_vencimento between l.data - 20 and l.data + 15 order by abs(x.data_vencimento - l.data), x.id limit 1);
        if found then n_real := n_real + 1; end if;
      end loop;
    end if;
    -- 2. média por mês das contas de verdade (o mês atual entra a partir do dia 25)
    v_ult := date_trunc('month', v_hoje)::date; if extract(day from v_hoje) < 25 then v_ult := (v_ult - interval '1 month')::date; end if;
    select round(avg(x.tot), 2) into v_media from (
      select sum(tp.valor) tot from public.titulos_pagar tp
       where tp.fornecedor_id = g.fornecedor_id and tp.categoria_financeira_id = g.categoria_financeira_id and not tp.projecao and tp.situacao <> 'cancelado' and tp.valor > 1.05
         and tp.data_vencimento >= (v_ult - make_interval(months => g.meses - 1))::date and tp.data_vencimento < (v_ult + interval '1 month')::date
       group by date_trunc('month', tp.data_vencimento)) x;
    v_media := coalesce(v_media, g.media);
    continue when v_media is null;
    if g.media is distinct from v_media then update public.contas_variaveis set media = v_media where id = g.id; end if;
    -- 3. sem conta de verdade perto do vencimento: a previsão daquela data sai
    if g.antecedencia_dias is not null then
      perform set_config('nox.carga_tiny', 'sim', true);
      update public.titulos_pagar set situacao = 'cancelado', motivo_cancelamento = 'Previsão encerrada: não veio nota nem boleto para esta data'
       where origem_ref->>'conta_variavel' = g.id::text and projecao and situacao in ('aberto', 'programado') and valor_pago = 0 and data_vencimento <= v_hoje + g.antecedencia_dias;
      get diagnostics v_n = row_count; n_saiu := n_saiu + v_n;
      perform set_config('nox.carga_tiny', '', true);
    end if;
    for v_i in 0..12 loop
      m := (date_trunc('month', v_hoje) + make_interval(months => v_i))::date;
      -- 4. mantém 12 meses à frente
      if v_i > 0 then
        select count(*) into v_n from public.titulos_pagar where origem_ref->>'conta_variavel' = g.id::text and origem_ref->>'mes' = to_char(m, 'YYYY-MM');
        while v_n < cardinality(g.dias) loop
          v_n := v_n + 1; v_dia := g.dias[v_n]; v_venc := least(m + (v_dia - 1), (m + interval '1 month' - interval '1 day')::date);
          insert into public.titulos_pagar (empresa_id, fornecedor_id, documento, descricao, categoria_financeira_id, valor, saldo, data_emissao, data_vencimento, origem, origem_ref, projecao, observacoes)
          values (g.empresa_id, g.fornecedor_id, 'Previsão ' || to_char(m, 'MM/YYYY'), 'PREVISÃO · ' || g.nome || ' · ' || to_char(m, 'MM/YYYY'), g.categoria_financeira_id, 0, 0, v_venc, v_venc,
                  'recorrente', jsonb_build_object('conta_variavel', g.id, 'mes', to_char(m, 'YYYY-MM')), true, '');
          n_criou := n_criou + 1;
        end loop;
      end if;
      -- 5. previsão do mês = média menos o que já é conta de verdade, dividida pelas datas que restam
      select coalesce(sum(tp.valor), 0) into v_real from public.titulos_pagar tp
       where tp.fornecedor_id = g.fornecedor_id and tp.categoria_financeira_id = g.categoria_financeira_id and not tp.projecao and tp.situacao <> 'cancelado' and tp.valor > 1.05
         and tp.data_vencimento >= m and tp.data_vencimento < (m + interval '1 month')::date;
      v_resto := greatest(v_media - v_real, 0);
      select count(*) into v_n from public.titulos_pagar where origem_ref->>'conta_variavel' = g.id::text and projecao and situacao in ('aberto', 'programado') and valor_pago = 0
         and data_vencimento >= m and data_vencimento < (m + interval '1 month')::date;
      for t in select id, valor, observacoes from public.titulos_pagar where origem_ref->>'conta_variavel' = g.id::text and projecao and situacao in ('aberto', 'programado') and valor_pago = 0
                  and data_vencimento >= m and data_vencimento < (m + interval '1 month')::date order by data_vencimento, id loop
        v_v := case when v_n = 1 then v_resto else round(v_resto / v_n, 2) end; v_resto := v_resto - v_v; v_n := v_n - 1;
        v_nome_mes := 'Previsão pela média dos últimos ' || g.meses || ' meses (' || public.reais_txt(v_media) || ' por mês)'
          || case when v_real > 0 then ', já descontadas as contas de verdade do mês (' || public.reais_txt(v_real) || ')' else '' end || '. Quando a conta chegar, troque o valor: ela vira conta de verdade sozinha.';
        if t.valor is distinct from v_v or t.observacoes is distinct from v_nome_mes then
          update public.titulos_pagar set valor = v_v, observacoes = v_nome_mes where id = t.id;
          n_mudou := n_mudou + 1;
        end if;
      end loop;
    end loop;
  end loop;
  -- 6. conta que sempre vem (luz) e não apareceu a 4 dias do vencimento: um recado só, que se fecha sozinho
  select id into v_de from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1;
  update public.recados r set feito_em = now() where r.feito_em is null and r.link like 'pages/financeiro/contas-pagar.html?abrir=%&variavel=1'
     and not exists (select 1 from public.titulos_pagar x where r.link = 'pages/financeiro/contas-pagar.html?abrir=' || x.id || '&variavel=1' and x.projecao and x.situacao in ('aberto', 'programado'));
  for t in select x.id, x.data_vencimento, c.nome, x.valor from public.titulos_pagar x join public.contas_variaveis c on c.id::text = x.origem_ref->>'conta_variavel' and c.ativo and c.antecedencia_dias is null
            where x.projecao and x.situacao in ('aberto', 'programado') and x.data_vencimento between v_hoje - 30 and v_hoje + 4 loop
    v_link := 'pages/financeiro/contas-pagar.html?abrir=' || t.id || '&variavel=1';
    for u in select x.id from ((select id from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1)
               union (select id from public.usuarios where ativo and perfil_id = 'financeiro' order by (nome ilike 'daniel%') desc, criado_em limit 1)) x loop
      if not exists (select 1 from public.recados where para_id = u and link = v_link) then
        insert into public.recados (de_id, para_id, texto, link, prazo) values (coalesce(v_de, u), u,
          t.nome || ': vence perto de ' || to_char(t.data_vencimento, 'DD/MM') || ' e a conta de verdade ainda não apareceu (previsão de ' || public.reais_txt(t.valor)
          || '). Abra a conta e troque pelo valor que chegou. Este recado se fecha sozinho.', v_link, t.data_vencimento);
        n_aviso := n_aviso + 1;
      end if;
    end loop;
  end loop;
  perform set_config('nox.contas_variaveis', '', true);
  return jsonb_build_object('atualizadas', n_mudou, 'criadas', n_criou, 'encerradas', n_saiu, 'viraram_reais', n_real, 'avisos', n_aviso);
end $$;
revoke execute on function public.contas_variaveis_atualizar() from public, anon, authenticated;
revoke execute on function public.titulo_previsao_vira_real() from public, anon, authenticated;

-- Aproveita os títulos que já existem: os de centavos e as cópias do ano passado (de abril/2027 em diante) viram previsão
do $$ begin
  perform set_config('nox.contas_variaveis', 'sim', true);
  update public.titulos_pagar t set projecao = true, categoria_financeira_id = g.categoria_financeira_id, data_programada = null,
         descricao = 'PREVISÃO · ' || g.nome || ' · ' || to_char(t.data_vencimento, 'MM/YYYY'),
         origem_ref = coalesce(t.origem_ref, '{}') || jsonb_build_object('conta_variavel', g.id, 'mes', to_char(t.data_vencimento, 'YYYY-MM'),
           'antes', jsonb_build_object('valor', t.valor, 'descricao', t.descricao, 'observacoes', t.observacoes))
    from public.contas_variaveis g
   where t.fornecedor_id = g.fornecedor_id and t.empresa_id = g.empresa_id and t.origem = 'importacao' and t.situacao in ('aberto', 'programado') and t.valor_pago = 0
     and t.pedido_compra_id is null and t.nf_entrada_id is null and not (coalesce(t.origem_ref, '{}') ? 'conta_variavel')
     and (t.valor <= 1.05 or t.data_vencimento >= date '2027-04-01');
  perform set_config('nox.contas_variaveis', '', true);
end $$;

-- Entra na rotina que já roda a cada 2 horas, antes da baixa automática
create or replace function public.baixa_extrato_automatica() returns jsonb language plpgsql security definer set search_path = public as $$
declare s record; n int := 0; v_total numeric := 0; v_erros text[] := '{}'; v_avisos int; v_var jsonb;
begin
  begin v_var := public.contas_variaveis_atualizar(); exception when others then v_erros := v_erros || ('Contas que variam: ' || sqlerrm); end;
  begin perform public.cartao_conferir(); perform public.cartao_faturas_baixar(); perform public.cartao_avisar();
  exception when others then v_erros := v_erros || ('Cartão: ' || sqlerrm); end;
  if coalesce((select valor from public.integracao_config where chave = 'baixa_extrato_auto'), 'nao') = 'sim' then
    for s in select b.* from public.baixas_sugeridas() b join public.extrato_lancamentos e on e.id = b.linha_id where not b.recebedor_novo and not e.sem_baixa_auto loop
      begin
        perform public.baixa_sugerida_confirmar(s.linha_id, s.titulos);
        update public.pagamentos set observacoes = 'Baixa automática' || substr(observacoes, 6) where titulo_id = any (s.titulos) and observacoes like 'Baixa pelo extrato, linha #' || s.linha_id || ' %';
        n := n + 1; v_total := v_total + s.valor;
      exception when others then v_erros := v_erros || (s.recebedor || ': ' || sqlerrm);
      end;
    end loop;
  end if;
  begin v_avisos := public.baixa_extrato_avisar(); exception when others then v_erros := v_erros || ('Aviso: ' || sqlerrm); end;
  return jsonb_build_object('baixas', n, 'total', v_total, 'erros', v_erros, 'avisos', v_avisos, 'contas_variaveis', v_var);
end $$;
revoke execute on function public.baixa_extrato_automatica() from public, anon, authenticated;

select public.ligar_auditoria('contas_variaveis');
select public.ligar_tempo_real('contas_variaveis');
select public.contas_variaveis_atualizar();
