-- =====================================================================
-- 247 · Mercado Pago volta a conciliar sozinho (estava parado desde 25/11) + entra na rotina das 9h
--  · O que estava errado: a baixa automática das vendas do Mercado Pago (cr_baixar_extrato_mp) usa a "marca de
--    sistema" para poder conciliar sem usuário. As rotinas novas de 25/11 (SQL 175: saques → transferência e regras por
--    tipo de movimento) APAGAVAM essa marca ao terminar. A etapa seguinte (baixa das vendas) era recusada com
--    "Sem permissão para conciliar", tudo era desfeito e nada avisava. Resultado: desde 25/11 nenhuma linha nova do
--    Mercado Pago foi compensada nem conciliada (~1.300 linhas na NOX 30 e ~400 na NOX 37).
--  · Correção: essas rotinas passam a DEVOLVER a marca como estava (em vez de apagar).
--  · E a rotina diária das 9h (SQL 245) passa a rodar também a etapa do Mercado Pago, todo dia, antes dos bancos —
--    assim o atraso de 25/11 para cá é posto em dia amanhã às 9h, e se travar de novo não fica dias parado.
--  · Não muda tela nem tabela. Desfazer: reaplicar as funções do SQL 175 e do 245.
-- =====================================================================

create or replace function public.transferencias_automaticas()
returns integer language plpgsql security definer set search_path = public as $$
declare l record; n int := 0;
        v_ta text := current_setting('nox.transf_auto', true); v_be text := current_setting('nox.baixa_extrato', true);
begin
  perform set_config('nox.transf_auto', '1', true);
  perform set_config('nox.baixa_extrato', 'sim', true);
  for l in select x.id, c.conta_transferencia_padrao destino from public.extrato_lancamentos x join public.contas_bancarias c on c.id = x.conta_bancaria_id
            where x.conciliacao = 'pendente' and x.tipo = 'payout' and x.valor < 0 and c.conta_transferencia_padrao is not null loop
    n := n + public.extrato_transferencia(array[l.id], l.destino, false, true);
  end loop;
  perform set_config('nox.transf_auto', coalesce(v_ta, ''), true);       -- devolve como estava (antes: apagava)
  perform set_config('nox.baixa_extrato', coalesce(v_be, ''), true);
  return n + public.transferencias_confrontar(null);
end $$;

-- regras por tipo de movimento do MP: mesma correção (a função é longa; troca só o trecho da marca)
do $$
declare d text;
begin
  d := pg_get_functiondef('public.extrato_lancar_regras_mp'::regproc);
  if position('v_be_antes' in d) = 0 then
    d := regexp_replace(d, E'\ndeclare\n', E'\ndeclare\n  v_be_antes text := current_setting(''nox.baixa_extrato'', true);\n');
    d := replace(d, $q$perform set_config('nox.baixa_extrato', '', true);$q$, $q$perform set_config('nox.baixa_extrato', coalesce(v_be_antes, ''), true);$q$);
    execute d;
  end if;
end $$;

-- rotina diária das 9h: Mercado Pago primeiro, depois os bancos (resto igual ao SQL 245)
create or replace function public.conciliar_bancos_diario(p_desde date default null)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare c record; r jsonb; v_tot jsonb := '{}'::jsonb; v_feitas int := 0; v_desde date := coalesce(p_desde, current_date - 45);
        v_de uuid; v_para uuid; v_texto text; v_sobra int; v_link text := 'pages/financeiro/conciliacao.html?pendentes_banco=1';
begin
  -- 1º o Mercado Pago (vendas liberadas, regras por tipo de movimento, saques → transferência), todo dia,
  --    mesmo sem relatório novo: se algo travar, não fica parado esperando o próximo arquivo
  for c in select cb.id from public.contas_bancarias cb where cb.tipo = 'pagamentos' and cb.situacao = 'ativo' loop
    begin
      v_tot := v_tot || jsonb_build_object('mp_' || c.id, public.cr_baixar_extrato_mp(c.id));
    exception when others then
      v_tot := v_tot || jsonb_build_object('mp_' || c.id, 'ERRO: ' || sqlerrm);
    end;
  end loop;
  -- 2º os bancos
  perform set_config('nox.transf_auto', '1', true);
  perform set_config('nox.baixa_extrato', 'sim', true);
  for c in select cb.id from public.contas_bancarias cb where cb.tipo = 'corrente' and cb.situacao = 'ativo'
              and exists (select 1 from public.extrato_lancamentos e where e.conta_bancaria_id = cb.id and e.conciliacao = 'pendente' and e.data >= v_desde) loop
    r := public.conciliar_banco_nucleo(c.id, v_desde, true, true, true);
    v_tot := v_tot || jsonb_build_object(c.id::text, r);
    v_feitas := v_feitas + (r->>'pagamentos_ligados')::int + (r->>'recebimentos_ligados')::int + (r->>'transferencias')::int + (r->>'classificadas')::int;
  end loop;
  perform public.transferencias_confrontar(null);
  perform set_config('nox.transf_auto', '', true);
  perform set_config('nox.baixa_extrato', '', true);

  -- recado único para a Danielle (atualizado todo dia) com o que sobrou nos últimos 45 dias, por conta
  select string_agg(cb.descricao || ': ' || x.n || ' linha(s)', E'\n' order by cb.id), sum(x.n)
    into v_texto, v_sobra
    from (select conta_bancaria_id, count(*) n from public.extrato_lancamentos
           where conciliacao = 'pendente' and data between v_desde and current_date - 1 group by 1) x
    join public.contas_bancarias cb on cb.id = x.conta_bancaria_id and cb.tipo = 'corrente';
  select id into v_de from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1;
  select id into v_para from public.usuarios where ativo and perfil_id = 'financeiro' order by (nome ilike 'daniel%') desc, criado_em limit 1;
  if v_para is not null and coalesce(v_sobra, 0) > 0 then
    v_texto := 'Conciliação dos bancos de ' || to_char(current_date, 'DD/MM') || ': o sistema conciliou sozinho ' || v_feitas
      || ' linha(s) hoje. Ficaram ' || v_sobra || ' linha(s) do banco SEM lançamento no sistema (desde ' || to_char(v_desde, 'DD/MM') || E'):\n'
      || v_texto || E'\n\nPara cada uma, na tela de Conciliação: lance o título pela própria linha (fornecedor/cliente e categoria), '
      || 'marque como transferência ou classifique. Este recado se atualiza sozinho todo dia às 9h.';
    update public.recados set texto = v_texto, prazo = current_date where para_id = v_para and feito_em is null and link = v_link;
    if not found then
      insert into public.recados (de_id, para_id, texto, link, prazo) values (coalesce(v_de, v_para), v_para, v_texto, v_link, current_date);
    end if;
  elsif v_para is not null then
    update public.recados set feito_em = now(), texto = texto || E'\n\nTudo conciliado em ' || to_char(current_date, 'DD/MM') || '.'
     where para_id = v_para and feito_em is null and link = v_link;
  end if;
  return jsonb_build_object('conciliadas', v_feitas, 'sobraram', coalesce(v_sobra, 0), 'contas', v_tot);
end $$;
revoke execute on function public.conciliar_bancos_diario(date) from public, anon, authenticated;
