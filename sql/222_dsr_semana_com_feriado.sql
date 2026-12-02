-- =====================================================================
-- 222 · Faltas: DSR descontado por semana, e em dobro quando a semana tem feriado
--  · Falta injustificada numa semana comum → desconta 1 DSR (9152). Numa semana com feriado
--    (segunda a sábado) → desconta o DSR mais o feriado: 2 DSR (ou mais, se houver mais feriados).
--  · Várias faltas na mesma semana descontam o DSR uma vez só (antes descontava um DSR por falta).
--    O DSR fica na primeira falta da semana; a observação mostra a semana e o feriado.
--  · O feriado da folha passa a usar o mesmo calendário da tela de Ponto: nacionais, SP (9/7) e
--    Mogi das Cruzes (Corpus Christi, Sant'Ana 26/7, aniversário 1/9), mais o que estiver na Escala.
--    Isso também afeta o DSR sobre horas extras (8125), que agora conta esses feriados.
--  · Refaz os lançamentos das faltas de novembro em diante (competências abertas).
--  · Competência fechada não muda: se a mudança mexer no DSR de uma falta já fechada, o sistema avisa para reabrir.
--  · "Competência fechada?" deixa as rotinas do sistema (sem usuário logado) consultarem, como no 163.
--  · Para desfazer: voltar rh_faltas_lancar() e rh_feriado() à versão de 032/163.
-- =====================================================================

-- ---------- Feriado: mesmo calendário do Ponto (rh.js) ----------
create or replace function public.rh_feriado(p_data date, p_empresa int)
returns boolean language plpgsql stable set search_path = public as $$
declare a int := extract(year from p_data); b int; c int; d int; e int; f int; g int; h int; i int; k int; l int; m int;
        v_pascoa date; v_exc text;
begin
  -- Escala (linha Todos) manda: "feriado" marca, qualquer outro tipo (ex.: dia de trabalho) desmarca
  select x.tipo into v_exc from rh_escala_excecoes x
   where x.data = p_data and x.funcionario_id is null and (x.empresa_id is null or x.empresa_id = p_empresa)
   order by (x.tipo = 'feriado') desc limit 1;
  if v_exc is not null then return v_exc = 'feriado'; end if;
  -- nacionais, SP (Revolução Constitucionalista) e Mogi das Cruzes (Sant'Ana, aniversário da cidade)
  if to_char(p_data, 'MM-DD') in ('01-01','04-21','05-01','07-09','07-26','09-01','09-07','10-12','11-02','11-15','11-20','12-25') then return true; end if;
  -- Páscoa (algoritmo de Meeus) → Sexta-feira Santa = Páscoa − 2 e Corpus Christi = Páscoa + 60
  b := a / 100; c := a % 100; d := b / 4; e := b % 4; f := (b + 8) / 25; g := (b - f + 1) / 3;
  h := (19 * (a % 19) + b - d - g + 15) % 30; i := c / 4; k := c % 4; l := (32 + 2 * e + 2 * i - h - k) % 7;
  m := ((a % 19) + 11 * h + 22 * l) / 451;
  v_pascoa := make_date(a, (h + l - 7 * m + 114) / 31, ((h + l - 7 * m + 114) % 31) + 1);
  return p_data in (v_pascoa - 2, v_pascoa + 60);
end $$;

-- ---------- Competência fechada: rotinas do sistema (sem usuário) podem consultar ----------
create or replace function public.rh_competencia_fechada(p_funcionario bigint, p_competencia date)
returns boolean language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.rh_pode_folha() then raise exception 'Sem acesso à folha'; end if;
  return exists (select 1 from rh_competencias c join funcionarios f on f.empresa_id = c.empresa_id
                  where f.id = p_funcionario and c.competencia = p_competencia and c.situacao = 'fechada');
end $$;
revoke execute on function public.rh_competencia_fechada(bigint, date) from public, anon;
grant execute on function public.rh_competencia_fechada(bigint, date) to authenticated;

-- ---------- Itens da folha de uma falta ----------
create or replace function public.rh_falta_itens(p_id bigint)
returns jsonb language plpgsql stable set search_path = public as $$
declare fa rh_faltas; v_itens jsonb := '[]'; v_dia numeric; v_hora numeric; v_ini date; v_dono bigint; v_emp int; v_fer text; v_n int;
begin
  select * into fa from rh_faltas where id = p_id;
  if not found or fa.situacao = 'cancelado' then return null; end if;
  v_dia := public.rh_valor_dia(fa.funcionario_id); v_hora := public.rh_valor_hora(fa.funcionario_id);
  if fa.desconta then
    if fa.horas is null then
      v_itens := v_itens || jsonb_build_object('codigo', '9151', 'referencia', 1, 'valor', round(v_dia, 2), 'observacao', to_char(fa.data, 'DD/MM'));
    else
      v_itens := v_itens || jsonb_build_object('codigo', '8069', 'referencia', fa.horas, 'valor', round(v_hora * fa.horas, 2), 'observacao', to_char(fa.data, 'DD/MM'));
    end if;
  end if;
  if fa.desconta_dsr then
    -- um DSR por semana (segunda a domingo): fica na primeira falta da semana que perde DSR
    v_ini := date_trunc('week', fa.data)::date;
    select id into v_dono from rh_faltas
     where funcionario_id = fa.funcionario_id and situacao <> 'cancelado' and desconta_dsr and data between v_ini and v_ini + 6
     order by data, id limit 1;
    if v_dono = fa.id then
      v_emp := coalesce(fa.empresa_id, (select empresa_id from funcionarios where id = fa.funcionario_id));
      -- feriado de segunda a sábado na mesma semana também é perdido (no domingo coincide com o próprio DSR)
      select count(*), string_agg(to_char(x, 'DD/MM'), ', ' order by x) into v_n, v_fer
        from generate_series(v_ini, v_ini + 5, interval '1 day') x where public.rh_feriado(x::date, v_emp);
      v_itens := v_itens || jsonb_build_object('codigo', '9152', 'referencia', 1 + v_n, 'valor', round(v_dia * (1 + v_n), 2),
        'observacao', 'DSR semana ' || to_char(v_ini, 'DD/MM') || case when v_n > 0 then ' + feriado ' || v_fer else '' end);
    end if;
  end if;
  return v_itens;
end $$;

-- Refaz os lançamentos de uma falta. Competência fechada não é mexida: se o DSR dela mudaria, avisa para reabrir.
create or replace function public.rh_falta_regerar(p_id bigint)
returns void language plpgsql set search_path = public as $$
declare fa rh_faltas; v_comp date; v_tem numeric; v_novo numeric;
begin
  select * into fa from rh_faltas where id = p_id; if not found then return; end if;
  v_comp := coalesce(fa.competencia, date_trunc('month', fa.data)::date);
  if public.rh_competencia_fechada(fa.funcionario_id, v_comp) then
    select coalesce(sum(l.referencia), 0) into v_tem from rh_lancamentos l join rh_eventos e on e.id = l.evento_id
     where l.origem = 'faltas' and l.origem_id = fa.id and e.codigo = '9152';
    select coalesce(sum((it->>'referencia')::numeric), 0) into v_novo
      from jsonb_array_elements(coalesce(public.rh_falta_itens(fa.id), '[]')) it where it->>'codigo' = '9152';
    if v_tem <> v_novo then
      raise exception 'Isso muda o DSR da falta de % (competência %/% fechada): reabra a competência para alterar',
        to_char(fa.data, 'DD/MM'), to_char(v_comp, 'MM'), to_char(v_comp, 'YYYY');
    end if;
    return;
  end if;
  perform public.rh_gerar_lancamentos('faltas', fa.id, fa.funcionario_id, case when fa.situacao <> 'cancelado' then v_comp end,
                                      public.rh_falta_itens(fa.id));
end $$;

-- ---------- Gatilho: a falta e as outras faltas da mesma semana ----------
create or replace function public.rh_faltas_lancar()
returns trigger language plpgsql set search_path = public as $$
declare r record;
begin
  if tg_op = 'DELETE' then
    perform public.rh_gerar_lancamentos('faltas', old.id, old.funcionario_id, null, null);
  else
    perform public.rh_gerar_lancamentos('faltas', new.id, new.funcionario_id,
      case when new.situacao <> 'cancelado' then coalesce(new.competencia, date_trunc('month', new.data)::date) end,
      public.rh_falta_itens(new.id));
  end if;
  -- o DSR da semana pode ter mudado de falta: refaz as outras faltas com DSR da(s) semana(s) envolvida(s)
  if tg_op = 'UPDATE' and (new.data, new.funcionario_id, new.desconta_dsr, new.situacao)
                          is not distinct from (old.data, old.funcionario_id, old.desconta_dsr, old.situacao) then return new; end if;
  for r in select x.id from rh_faltas x
            where x.desconta_dsr and x.id <> coalesce(new.id, old.id)
              and ((tg_op <> 'DELETE' and x.funcionario_id = new.funcionario_id and date_trunc('week', x.data) = date_trunc('week', new.data))
                or (tg_op <> 'INSERT' and x.funcionario_id = old.funcionario_id and date_trunc('week', x.data) = date_trunc('week', old.data))) loop
    perform public.rh_falta_regerar(r.id);
  end loop;
  return coalesce(new, old);
end $$;

-- rodam com o usuário logado (as regras de acesso valem), como rh_gerar_lancamentos: o gatilho da tela Faltas as chama
revoke execute on function public.rh_faltas_lancar() from public, anon, authenticated;
revoke execute on function public.rh_falta_itens(bigint), public.rh_falta_regerar(bigint) from public, anon;
grant execute on function public.rh_falta_itens(bigint), public.rh_falta_regerar(bigint) to authenticated;

-- ---------- Refaz as faltas das competências abertas (de novembro/2026 em diante) ----------
do $$ declare r record; begin
  for r in select id from public.rh_faltas where data >= date '2026-11-01' order by data, id loop
    perform public.rh_falta_regerar(r.id);
  end loop;
end $$;
