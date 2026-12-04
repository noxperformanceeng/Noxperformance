-- =====================================================================
-- 240 · 13º salário: só entra na folha do mês quando o RH marcar
--  · Nova opção em cada parcela do 13º: "Entra na folha do mês" (sim/não).
--  · Parcela nova vem com "não": é paga à parte (título próprio no Contas a pagar,
--    na data de pagamento) e não aparece nos Lançamentos / folha da competência.
--  · Marcando "sim" (ex.: funcionário pediu o adiantamento do 13º junto com o salário),
--    continua como era: entra nos Lançamentos (8833 / 9131 / 9132) da competência.
--  · Parcelas já existentes ficam como estavam ("sim"), menos as 5 da 1ª parcela de
--    11/2026, pagas à parte em 13/11, que passam para "não".
--  · Desfazer: marcar "sim" de novo na parcela.
-- =====================================================================

alter table public.rh_decimo_terceiro add column if not exists na_folha boolean not null default true;
alter table public.rh_decimo_terceiro alter column na_folha set default false;
comment on column public.rh_decimo_terceiro.na_folha is
  'true = entra nos Lançamentos da competência (paga junto com o salário); false = paga à parte, fora da folha do mês';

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
    and (new.valor, new.desconto_adiantado, new.avos, new.parcela, new.competencia, new.funcionario_id, new.na_folha)
        is not distinct from (old.valor, old.desconto_adiantado, old.avos, old.parcela, old.competencia, old.funcionario_id, old.na_folha);
  -- Lançamentos na competência só quando confirmado E marcado para entrar na folha do mês
  if not v_mesmo then perform public.rh_gerar_lancamentos('decimo_terceiro', new.id, new.funcionario_id,
    case when v_ok and new.na_folha then new.competencia end,
    case when new.parcela = '1' then jsonb_build_array(jsonb_build_object('codigo', '8833', 'referencia', new.avos, 'valor', new.valor))
    else jsonb_build_array(jsonb_build_object('codigo', '9131', 'referencia', new.avos, 'valor', new.valor),
                           jsonb_build_object('codigo', '9132', 'valor', new.desconto_adiantado)) end); end if;
  -- O título no Contas a pagar continua existindo nos dois casos (o 13º não entra no líquido da folha)
  perform public.rh_titulo_sincronizar('decimo_terceiro', new.id, v_ok, new.funcionario_id,
    coalesce(new.valor, 0) - coalesce(new.desconto_adiantado, 0),
    coalesce(new.data_pagamento, case when new.parcela = '1' then public.rh_quinto_dia_util(new.competencia) else make_date(new.ano, 12, 20) end),
    new.competencia, '5.01.001', '13º salário ' || new.parcela || 'ª parcela ' || new.ano);
  return new;
end $function$;

-- 1ª parcela de 11/2026 paga à parte em 13/11: fora da folha de novembro
update public.rh_decimo_terceiro set na_folha = false
 where ano = 2026 and parcela = '1' and competencia = '2026-11-01' and situacao = 'previsto' and na_folha;

-- Resultado esperado: as parcelas antigas com na_folha = true; as 5 de 11/2026 com false
-- select parcela, competencia, situacao, na_folha, count(*) from public.rh_decimo_terceiro group by 1,2,3,4 order by 2;
