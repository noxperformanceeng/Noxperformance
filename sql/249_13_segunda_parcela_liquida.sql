-- =====================================================================
-- 249 · 13º salário: 2ª parcela sai líquida (desconta a 1ª, o INSS e o IRRF)
--  · A 2ª parcela passa a ter INSS e IRRF calculados sobre o 13º integral, do jeito da lei:
--      - INSS: tabela progressiva do ano (a mesma rh_inss_faixas da folha), sobre o 13º integral.
--      - IRRF: tributação exclusiva do 13º, tabela mensal de 2026, base = 13º − INSS
--        (ou − desconto simplificado de R$ 607,20, o que for melhor para o funcionário),
--        com a redução da Lei 15.270/2025 (13º até R$ 5.000 não paga IR; de R$ 5.000 a
--        R$ 7.350 paga menos).
--  · A pagar (líquido) = 13º integral − já adiantado (1ª parcela) − INSS − IRRF.
--    É esse valor que vai para o título no Contas a pagar (antes ia integral − adiantado).
--  · Se a contabilidade mandar outro INSS/IRRF, marcar "INSS/IRRF da contabilidade" na
--    parcela e digitar: o valor digitado vale e o cálculo automático para.
--  · O "já adiantado" passa a ser refeito sozinho quando uma 1ª parcela do mesmo funcionário/ano
--    é lançada, alterada ou cancelada depois da 2ª (antes ficava o valor do dia em que a 2ª foi gravada).
--  · Parcela marcada "Entra na folha do mês": INSS e IRRF do 13º entram nos Lançamentos com
--    os eventos novos 9133 (INSS 13º) e 9134 (IRRF 13º), separados do INSS do salário (998).
--  · As 2ªs parcelas de 2026 que ainda não foram pagas são recalculadas na hora.
--    As já pagas no financeiro não mudam.
--  · Não apaga tabela nem coluna. Desfazer: voltar rh_13_calcular (032) e rh_13_lancar (240);
--    as colunas novas ficam sem uso.
-- =====================================================================

-- ---------- 1. Colunas novas ----------
alter table public.rh_decimo_terceiro add column if not exists inss numeric(12,2);
alter table public.rh_decimo_terceiro add column if not exists irrf numeric(12,2);
alter table public.rh_decimo_terceiro add column if not exists impostos_manual boolean not null default false;
alter table public.rh_decimo_terceiro add column if not exists liquido numeric(12,2)
  generated always as (round(coalesce(valor, 0) - coalesce(desconto_adiantado, 0) - coalesce(inss, 0) - coalesce(irrf, 0), 2)) stored;
comment on column public.rh_decimo_terceiro.inss is '2ª parcela: INSS sobre o 13º integral (calculado, ou da contabilidade se impostos_manual)';
comment on column public.rh_decimo_terceiro.irrf is '2ª parcela: IRRF exclusivo do 13º (calculado, ou da contabilidade se impostos_manual)';
comment on column public.rh_decimo_terceiro.impostos_manual is 'true = INSS/IRRF digitados (contabilidade); false = calculados pelo sistema';
comment on column public.rh_decimo_terceiro.liquido is 'Valor a pagar: valor − desconto_adiantado − inss − irrf';

-- ---------- 2. Eventos da folha para o INSS e o IRRF do 13º ----------
insert into public.rh_eventos (codigo, descricao, tipo, natureza, referencia_tipo, incide_inss, incide_fgts, incide_irrf, tela_exclusiva, valor_cadastro, fixo, ordem) values
  ('9133', 'INSS 13º SALÁRIO', 'desconto', 'contabil', 'valor', false, false, false, 'decimo_terceiro', null, false, 112),
  ('9134', 'IRRF 13º SALÁRIO', 'desconto', 'contabil', 'valor', false, false, false, 'decimo_terceiro', null, false, 113)
on conflict do nothing;

-- ---------- 3. IRRF do 13º (tributação exclusiva na fonte) ----------
-- Tabela mensal vigente em 2026 + redução da Lei 15.270/2025 (a Receita confirma que vale para o 13º).
-- p_dependentes fica pronto para quando o cadastro tiver o nº de dependentes (hoje 0).
create or replace function public.rh_irrf_13(p_bruto numeric, p_inss numeric, p_dependentes int default 0)
returns numeric language plpgsql immutable set search_path = public as $$
declare v_bruto numeric := greatest(coalesce(p_bruto, 0), 0); v_base numeric; v_imp numeric; v_red numeric := 0;
begin
  -- base: o menor entre (bruto − INSS − dependentes) e (bruto − desconto simplificado)
  v_base := least(v_bruto - coalesce(p_inss, 0) - 189.59 * coalesce(p_dependentes, 0), v_bruto - 607.20);
  v_imp := case when v_base <= 2428.80 then 0
                when v_base <= 2826.65 then v_base * 0.075 - 182.16
                when v_base <= 3751.05 then v_base * 0.15  - 394.16
                when v_base <= 4664.68 then v_base * 0.225 - 675.49
                else v_base * 0.275 - 908.73 end;
  v_imp := greatest(round(v_imp, 2), 0);
  -- redução (sobre o rendimento bruto): até 5.000 zera; de 5.000,01 a 7.350 diminui aos poucos
  if v_bruto <= 5000 then v_red := v_imp;
  elsif v_bruto <= 7350 then v_red := least(greatest(978.62 - 0.133145 * v_bruto, 0), v_imp);
  end if;
  return greatest(round(v_imp - v_red, 2), 0);
end $$;

-- ---------- 4. Cálculo da parcela ----------
create or replace function public.rh_13_calcular()
returns trigger language plpgsql set search_path = public as $$
begin
  new.base := coalesce(new.base, (select salario_base from funcionarios where id = new.funcionario_id));
  if new.valor is null then
    new.valor := round(coalesce(new.base, 0) * new.avos / 12 * case when new.parcela = '1' then 0.5 else 1 end, 2);
  end if;
  if new.parcela = '2' then
    new.desconto_adiantado := (select coalesce(sum(valor), 0) from rh_decimo_terceiro
      where funcionario_id = new.funcionario_id and ano = new.ano and parcela = '1' and situacao <> 'cancelado' and id is distinct from new.id);
    if not new.impostos_manual then
      new.inss := public.rh_inss_calcular(new.valor, make_date(new.ano, 12, 1));
      new.irrf := public.rh_irrf_13(new.valor, new.inss, 0);
    end if;
  else
    -- 1ª parcela não tem INSS nem IRRF (tudo é descontado na 2ª)
    new.desconto_adiantado := null; new.inss := null; new.irrf := null; new.impostos_manual := false;
  end if;
  return new;
end $$;

-- ---------- 5. Lançamentos e título no Contas a pagar ----------
create or replace function public.rh_13_lancar()
 returns trigger
 language plpgsql
 set search_path to 'public'
as $function$
declare v_ok boolean; v_mesmo boolean;
begin
  if tg_op = 'DELETE' then
    perform public.rh_titulo_sincronizar('decimo_terceiro', old.id, false, old.funcionario_id, 0, null, old.competencia, '5.01.001', '');
    perform public.rh_gerar_lancamentos('decimo_terceiro', old.id, old.funcionario_id, null, null); return old;
  end if;
  v_ok := new.situacao in ('confirmado', 'pago');
  v_mesmo := tg_op = 'UPDATE' and v_ok and old.situacao in ('confirmado', 'pago')
    and (new.valor, new.desconto_adiantado, new.inss, new.irrf, new.avos, new.parcela, new.competencia, new.funcionario_id, new.na_folha)
        is not distinct from (old.valor, old.desconto_adiantado, old.inss, old.irrf, old.avos, old.parcela, old.competencia, old.funcionario_id, old.na_folha);
  -- Lançamentos na competência só quando confirmado E marcado para entrar na folha do mês
  if not v_mesmo then perform public.rh_gerar_lancamentos('decimo_terceiro', new.id, new.funcionario_id,
    case when v_ok and new.na_folha then new.competencia end,
    case when new.parcela = '1' then jsonb_build_array(jsonb_build_object('codigo', '8833', 'referencia', new.avos, 'valor', new.valor))
    else jsonb_build_array(jsonb_build_object('codigo', '9131', 'referencia', new.avos, 'valor', new.valor),
                           jsonb_build_object('codigo', '9132', 'valor', new.desconto_adiantado),
                           jsonb_build_object('codigo', '9133', 'valor', new.inss),
                           jsonb_build_object('codigo', '9134', 'valor', new.irrf)) end); end if;
  -- Título no Contas a pagar: o líquido (2ª = integral − adiantado − INSS − IRRF)
  perform public.rh_titulo_sincronizar('decimo_terceiro', new.id, v_ok, new.funcionario_id,
    new.liquido,
    coalesce(new.data_pagamento, case when new.parcela = '1' then public.rh_quinto_dia_util(new.competencia) else make_date(new.ano, 12, 20) end),
    new.competencia, '5.01.001', '13º salário ' || new.parcela || 'ª parcela ' || new.ano);
  return new;
end $function$;

-- ---------- 6. 1ª parcela mudou → refaz o "já adiantado" da 2ª do mesmo funcionário/ano ----------
create or replace function public.rh_13_refaz_segunda()
returns trigger language plpgsql set search_path = public as $$
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if tg_op in ('UPDATE', 'DELETE') and old.parcela = '1' then
    update rh_decimo_terceiro set atualizado_em = now()
     where funcionario_id = old.funcionario_id and ano = old.ano and parcela = '2' and situacao in ('previsto', 'confirmado');
  end if;
  if tg_op in ('INSERT', 'UPDATE') and new.parcela = '1'
     and (tg_op = 'INSERT' or (new.funcionario_id, new.ano) is distinct from (old.funcionario_id, old.ano)) then
    update rh_decimo_terceiro set atualizado_em = now()
     where funcionario_id = new.funcionario_id and ano = new.ano and parcela = '2' and situacao in ('previsto', 'confirmado');
  end if;
  return null;
end $$;
create or replace trigger refaz_segunda after insert or update or delete on public.rh_decimo_terceiro
  for each row execute function public.rh_13_refaz_segunda();

-- ---------- 7. Recalcula as 2ªs parcelas de 2026 ainda não pagas ----------
update public.rh_decimo_terceiro set atualizado_em = now()
 where ano = 2026 and parcela = '2' and situacao in ('previsto', 'confirmado');

-- Resultado esperado: cada 2ª parcela de 2026 com adiantado, INSS, IRRF e líquido preenchidos
-- select f.nome, d.valor, d.desconto_adiantado, d.inss, d.irrf, d.liquido, d.situacao
--   from public.rh_decimo_terceiro d join public.funcionarios f on f.id = d.funcionario_id
--  where d.ano = 2026 and d.parcela = '2' order by f.nome;
