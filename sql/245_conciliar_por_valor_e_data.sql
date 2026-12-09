-- =====================================================================
-- 245 · Conciliação automática dos bancos (todo dia às 9h) + botão com período
--  · Todo dia às 9h (depois da busca do extrato do Itaú das 8h25) o sistema concilia sozinho as contas de banco:
--    1) liga cada linha PENDENTE do extrato ao pagamento (saída) ou recebimento (entrada) que JÁ EXISTE no sistema,
--       quando o valor bate (com juros/multa/desconto ou ajuste) e a data tem até 3 dias de diferença. Havendo mais de
--       uma opção de mesmo valor, decide pelo CNPJ/CPF de quem recebeu ou pagou (o Itaú informa); se ainda houver
--       dúvida, a linha fica para a Danielle. Pagamentos vindos do Tiny ("Pagamentos Tiny a conferir") da mesma empresa
--       só entram quando não há candidato na própria conta e, ao conciliar, passam para a conta do banco;
--    2) transferências entre as contas da NOX (saída numa conta e entrada na outra, mesmo valor e dia, com "NOX PEC"
--       ou o CNPJ da outra empresa) viram transferência entre contas, como já acontece com os saques do Mercado Pago;
--    3) classifica sozinho rendimento da aplicação automática, IOF, juros do limite e tarifas do banco.
--  · A data do pagamento/recebimento passa a ser a do banco (regra do financeiro: seguir o extrato).
--  · Não inventa lançamento: o que não tem título no sistema fica pendente. Depois da rodada, a Danielle recebe UM
--    recado (atualizado a cada dia) só com o que sobrou nos últimos 45 dias, por conta.
--  · Botão "Conciliar automático" (tela Conciliação): faz o mesmo com o login de quem clica, e permite escolher
--    "desde quando" (para pôr em dia períodos antigos, ex.: desde 05/01/2026).
--  · Na rotina automática quem concilia é o "sistema" (fica sem usuário na auditoria, com a observação
--    "Conciliado automaticamente"), no mesmo modelo da rotina do Mercado Pago (SQL 175).
--  · Simulação em 08/12/2026 (Itaú 30 e 37, desde 01/11, só o passo 1): 367 de 498 linhas pendentes ligadas.
--  · Desfazer: "Desfazer conciliação" nas linhas; desligar a rotina: cron.unschedule('nox-conciliar-bancos').
-- =====================================================================

-- Núcleo: roda com as permissões de quem chama (no botão, o usuário; na rotina, o sistema com as marcas de automação)
create or replace function public.conciliar_banco_nucleo(p_conta bigint, p_desde date, p_pag boolean, p_rec boolean, p_auto boolean)
returns jsonb language plpgsql set search_path = public
as $$
declare v_emp int; v_tipo text; n_pag int := 0; n_rec int := 0; n_tr int := 0; n_cl int := 0; l record; v_dest bigint;
begin
  select empresa_id, tipo into v_emp, v_tipo from public.contas_bancarias where id = p_conta;
  if v_tipo is distinct from 'corrente' then
    return jsonb_build_object('pagamentos_ligados', 0, 'recebimentos_ligados', 0, 'transferencias', 0, 'classificadas', 0);
  end if;

  -- 1) linha do banco × pagamento/recebimento já lançado
  with ext as (
    select e.id, e.data, e.valor,
           nullif(regexp_replace(coalesce(e.linha_original->'counterpart'->>'document',
                  substring(e.descricao from '\d{2}\.\d{3}\.\d{3}/\d{4}-\d{2}'), ''), '\D', '', 'g'), '') doc
      from public.extrato_lancamentos e
     where e.conta_bancaria_id = p_conta and e.conciliacao = 'pendente' and e.data >= p_desde),
  mov as (
    select 'pag' tipo, p.id, p.conta_bancaria_id conta, p.data_pagamento data,
           -(p.valor) v1, -(p.valor + coalesce(p.juros, 0) + coalesce(p.multa, 0) - coalesce(p.desconto, 0)) v2,
           nullif(regexp_replace(coalesce(f.cnpj, ''), '\D', '', 'g'), '') doc
      from public.pagamentos p join public.contas_bancarias cb on cb.id = p.conta_bancaria_id
      join public.titulos_pagar t on t.id = p.titulo_id left join public.fornecedores f on f.id = t.fornecedor_id
     where p_pag and not p.conciliado and not coalesce(p.estornado, false) and cb.empresa_id = v_emp
       and (p.conta_bancaria_id = p_conta or (cb.tipo = 'historico' and cb.descricao ilike 'Pagamentos Tiny%'))
       and p.data_pagamento between p_desde - 7 and current_date + 7
    union all
    select 'rec', r.id, r.conta_bancaria_id, r.data_recebimento, r.valor, r.valor + coalesce(r.ajuste, 0),
           nullif(regexp_replace(coalesce(c.cpf_cnpj, ''), '\D', '', 'g'), '')
      from public.recebimentos r join public.titulos_receber t on t.id = r.titulo_id left join public.clientes c on c.id = t.cliente_id
     where p_rec and not r.conciliado and not coalesce(r.estornado, false) and r.conta_bancaria_id = p_conta
       and r.data_recebimento between p_desde - 7 and current_date + 7),
  cand as (
    select x.id eid, x.data, m.tipo, m.id mid, (m.conta = p_conta) mesma, (x.doc is not null and x.doc = m.doc) mesmo_doc
      from ext x join mov m on (abs(m.v1 - x.valor) < 0.005 or abs(m.v2 - x.valor) < 0.005) and abs(m.data - x.data) <= 3
     where (m.tipo = 'pag') = (x.valor < 0)),
  c1 as (select c.* from cand c where c.mesmo_doc or not exists (select 1 from cand c2 where c2.eid = c.eid and c2.mesmo_doc)),
  c2 as (select c.* from c1 c where c.mesma or not exists (select 1 from c1 x where x.eid = c.eid and x.mesma)),
  pares as (
    select m.eid, m.data, m.tipo, m.mid from c2 m
     where (select count(*) from c2 a where a.eid = m.eid) = 1 and (select count(*) from c2 b where b.tipo = m.tipo and b.mid = m.mid) = 1),
  up_pag as (
    update public.pagamentos p set conciliado = true, conta_bancaria_id = p_conta, data_pagamento = x.data,
           observacoes = concat_ws(' · ', p.observacoes, 'Conciliado com a linha #' || x.eid || ' do extrato')
      from pares x where x.tipo = 'pag' and p.id = x.mid returning p.id),
  up_rec as (
    update public.recebimentos r set conciliado = true, data_recebimento = x.data,
           observacoes = concat_ws(' · ', r.observacoes, 'Conciliado com a linha #' || x.eid || ' do extrato')
      from pares x where x.tipo = 'rec' and r.id = x.mid returning r.id),
  up_ext as (
    update public.extrato_lancamentos e set conciliacao = 'conciliado', conciliado_em = now(), conciliado_por = auth.uid(),
           pagamento_id = case when x.tipo = 'pag' then x.mid end,
           recebimento_id = case when x.tipo = 'rec' then x.mid end,
           titulo_receber_id = case when x.tipo = 'rec' then (select r.titulo_id from public.recebimentos r where r.id = x.mid) end,
           categoria_financeira_id = coalesce(e.categoria_financeira_id, case when x.tipo = 'pag'
             then (select t.categoria_financeira_id from public.pagamentos p join public.titulos_pagar t on t.id = p.titulo_id where p.id = x.mid)
             else (select t.categoria_financeira_id from public.recebimentos r join public.titulos_receber t on t.id = r.titulo_id where r.id = x.mid) end),
           observacoes = concat_ws(' · ', e.observacoes, 'Conciliado automaticamente: mesmo valor e data do '
             || case when x.tipo = 'pag' then 'pagamento #' else 'recebimento #' end || x.mid)
      from pares x where e.id = x.eid and e.conciliacao = 'pendente' returning e.id)
  select (select count(*) from up_pag), (select count(*) from up_rec) into n_pag, n_rec;

  -- 2) transferência entre contas da NOX: saída aqui + entrada noutra conta corrente, mesmo valor e dia, par único
  if p_pag and p_rec then
    for l in
      with s as (
        select e.id, e.data, e.valor, e.descricao,
               regexp_replace(coalesce(e.linha_original->'counterpart'->>'document', ''), '\D', '', 'g') doc
          from public.extrato_lancamentos e
         where e.conta_bancaria_id = p_conta and e.conciliacao = 'pendente' and e.valor < 0 and e.data >= p_desde),
      en as (
        select e.id, e.conta_bancaria_id conta, e.data, e.valor, e.descricao, regexp_replace(emp.cnpj, '\D', '', 'g') cnpj_dest
          from public.extrato_lancamentos e join public.contas_bancarias cb on cb.id = e.conta_bancaria_id join public.empresas emp on emp.id = cb.empresa_id
         where e.conta_bancaria_id <> p_conta and cb.tipo = 'corrente' and e.conciliacao = 'pendente' and e.valor > 0 and e.data >= p_desde),
      pa as (
        select s.id sid, en.id eid, en.conta from s join en on en.data = s.data and abs(en.valor + s.valor) < 0.005
         where (s.doc = en.cnpj_dest or s.descricao ilike '%NOX PEC%') and en.descricao ilike '%NOX PEC%')
      select pa.sid, pa.conta from pa
       where (select count(*) from pa a where a.sid = pa.sid) = 1 and (select count(*) from pa b where b.eid = pa.eid) = 1
    loop
      begin
        n_tr := n_tr + public.extrato_transferencia(array[l.sid], l.conta, false, p_auto);
      exception when others then null;   -- sem permissão para criar transferência (botão): a linha fica pendente
      end;
    end loop;
  end if;

  -- 3) tarifas, IOF, juros do limite e rendimento da aplicação automática
  if p_pag or p_rec then
    with r as (
      select e.id, case
        when e.valor > 0 and upper(e.descricao) ~ 'REND PAGO APLIC' then '1.02.002'
        when e.valor < 0 and upper(e.descricao) ~ '^IOF' then '7.02.001'
        when e.valor < 0 and upper(e.descricao) ~ '^JUROS (LIMITE|EXCESSO LIM)' then '7.02.005'
        when e.valor < 0 and upper(e.descricao) ~ '^TAR (PLANO|CESTA|PACOTE)' then '7.01.001'
        when e.valor < 0 and upper(e.descricao) ~ '^TAR(IFA)? PIX' then '7.01.002'
        when e.valor < 0 and upper(e.descricao) ~ '^TAR[ /]' then '7.01'
      end codigo
      from public.extrato_lancamentos e
     where e.conta_bancaria_id = p_conta and e.conciliacao = 'pendente' and e.data >= p_desde),
    up as (
      update public.extrato_lancamentos e set conciliacao = 'classificado', categoria_financeira_id = c.id,
             conciliado_em = now(), conciliado_por = auth.uid(),
             observacoes = concat_ws(' · ', e.observacoes, 'Classificado automaticamente: ' || c.nome)
        from r join public.categorias_financeiras c on c.codigo = r.codigo
       where e.id = r.id and r.codigo is not null and e.conciliacao = 'pendente' returning e.id)
    select count(*) into n_cl from up;
  end if;

  return jsonb_build_object('pagamentos_ligados', n_pag, 'recebimentos_ligados', n_rec, 'transferencias', n_tr, 'classificadas', n_cl);
end $$;
revoke execute on function public.conciliar_banco_nucleo(bigint, date, boolean, boolean, boolean) from public, anon, authenticated;

-- Botão (tela Conciliação): com o login de quem clica; "desde" padrão = últimos 45 dias
-- (security definer só para alcançar o núcleo; as permissões continuam sendo as do usuário: pode_acao aqui e nas travas
--  dos pagamentos/recebimentos, que olham o login de quem clicou)
create or replace function public.conciliar_extrato_titulos(p_conta bigint, p_desde date default null)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare v_pag boolean := public.pode_acao('pagar.conciliar'); v_rec boolean := public.pode_acao('receber.conciliar');
begin
  if auth.uid() is null or not (v_pag or v_rec) or not (select public.pode('conciliacao', 'alterar')) then raise exception 'Sem permissão para conciliar'; end if;
  return public.conciliar_banco_nucleo(p_conta, coalesce(p_desde, current_date - 45), v_pag, v_rec, false);
end $$;
revoke execute on function public.conciliar_extrato_titulos(bigint, date) from public, anon;
grant execute on function public.conciliar_extrato_titulos(bigint, date) to authenticated;

-- Rotina diária (9h): todas as contas de banco, últimos 45 dias, e recado para a Danielle com o que sobrou
create or replace function public.conciliar_bancos_diario(p_desde date default null)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare c record; r jsonb; v_tot jsonb := '{}'::jsonb; v_feitas int := 0; v_desde date := coalesce(p_desde, current_date - 45);
        v_de uuid; v_para uuid; v_texto text; v_sobra int; v_link text := 'pages/financeiro/conciliacao.html?pendentes_banco=1';
begin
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

do $$ begin
  if not exists (select 1 from cron.job where jobname = 'nox-conciliar-bancos') then
    perform cron.schedule('nox-conciliar-bancos', '0 12 * * *', $c$select public.conciliar_bancos_diario()$c$);   -- 9h de Brasília
  end if;
end $$;
