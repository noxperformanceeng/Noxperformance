-- =====================================================================
-- 268 · Baixa automática: recado cabe no limite e nunca impede as baixas
--  · O recado mostra no máximo 12 saídas, as mais sérias e recentes primeiro, e diz quantas faltam (a lista completa
--    está na tela). Antes, com muitas saídas, o texto passava do limite e a rodada inteira era desfeita.
--  · Se o aviso falhar por qualquer motivo, as baixas já feitas continuam valendo e o erro aparece no resultado.
-- =====================================================================
do $$
declare v text := pg_get_functiondef('public.baixa_extrato_avisar()'::regprocedure); a text; b text;
begin
  if position('row_number()' in v) = 0 then
    a := 'x.explicacao, E''\n'' order by x.data desc)' || E'\n' || '      into v_n, v_txt from public.extrato_estranhos() x';
    b := 'x.explicacao, E''\n'' order by x.ord) filter (where x.ord <= 12)' || E'\n' || '      into v_n, v_txt from (select y.*, row_number() over (order by case y.motivo when ''dobro'' then 1 when ''novo'' then 2 when ''sem_conta'' then 3 else 4 end, y.data desc, y.linha_id) ord' || E'\n'
      || '        from public.extrato_estranhos() y where not u.master or y.motivo in (''novo'', ''dobro'') or (y.motivo = ''sem_conta'' and y.data < current_date)) x';
    if position(a in v) = 0 or position('|| v_txt || E''\n\nAbra' in v) = 0 then raise exception 'baixa_extrato_avisar mudou: nada foi aplicado'; end if;
    v := replace(v, a, b);
    v := replace(v, '|| v_txt || E''\n\nAbra', '|| left(v_txt, 1600) || case when v_n > 12 then E''\n… e mais '' || (v_n - 12) || ''.'' else '''' end || E''\n\nAbra');
    execute v;
  end if;
  v := pg_get_functiondef('public.baixa_extrato_automatica()'::regprocedure);
  if position('v_avisos' in v) = 0 then
    a := 'return jsonb_build_object(''baixas'', n, ''total'', v_total, ''erros'', v_erros, ''avisos'', public.baixa_extrato_avisar());';
    if position(a in v) = 0 then raise exception 'baixa_extrato_automatica mudou: nada foi aplicado'; end if;
    v := replace(v, 'v_erros text[] := ''{}'';', 'v_erros text[] := ''{}''; v_avisos int;');
    v := replace(v, a, 'begin v_avisos := public.baixa_extrato_avisar(); exception when others then v_erros := v_erros || (''Aviso: '' || sqlerrm); end;
  return jsonb_build_object(''baixas'', n, ''total'', v_total, ''erros'', v_erros, ''avisos'', v_avisos);');
    execute v;
  end if;
end $$;
revoke execute on function public.baixa_extrato_avisar() from public, anon, authenticated;
revoke execute on function public.baixa_extrato_automatica() from public, anon, authenticated;
