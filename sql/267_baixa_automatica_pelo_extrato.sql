-- =====================================================================
-- 267 · Baixa automática do contas a pagar pelo extrato, com aviso do que for estranho
--  · A cada 2 h, depois que o extrato chega, o sistema baixa e concilia sozinho os pagamentos em que há UMA conta em
--    aberto da mesma empresa, com valor exato, vencimento próximo e recebedor já conhecido do fornecedor (regras do 266).
--  · Recebedor novo nunca baixa sozinho: a 1ª vez é do master.
--  · O que não fecha vira aviso com o motivo: valor diferente, duas contas iguais, previsão sem nota, saiu do banco sem
--    conta lançada, possível pagamento em dobro, baixa à mão sem ligação. Um recado só por pessoa, que se atualiza.
--    A Danielle recebe todos; o master recebe só recebedor novo, possível dobro e saída sem conta (depois de 1 dia).
--  · Estornar um pagamento devolve a linha do banco para pendente, e o sistema não baixa aquela linha de novo sozinho.
--  · O master liga e desliga pela tela (Conciliação › Baixas sugeridas).
-- =====================================================================

alter table public.extrato_lancamentos add column if not exists sem_baixa_auto boolean not null default false;
insert into public.integracao_config (chave, valor) values ('baixa_extrato_auto', 'sim'), ('baixa_extrato_avisos_desde', '2026-12-15') on conflict do nothing;

create or replace function public.reais_txt(p numeric) returns text language sql immutable set search_path = public as $$
  select 'R$ ' || translate(to_char(p, 'FM999,999,990.00'), ',.', '.,') $$;

---------------------------------------------------------------- estorno devolve a linha do banco
create or replace function public.pagamento_estornado_solta_extrato() returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.extrato_lancamentos set conciliacao = 'pendente', pagamento_id = null, categoria_financeira_id = null, conciliado_em = null, conciliado_por = null,
         sem_baixa_auto = true, observacoes = concat_ws(' · ', observacoes, 'Voltou para pendente: pagamento #' || new.id || ' estornado')
   where pagamento_id = new.id;
  return null;
end $$;
revoke execute on function public.pagamento_estornado_solta_extrato() from public, anon, authenticated;
create or replace trigger estorno_solta_extrato after update of estornado on public.pagamentos
  for each row when (new.estornado and not old.estornado) execute function public.pagamento_estornado_solta_extrato();

---------------------------------------------------------------- o que não fecha, com o motivo
create or replace function public.extrato_estranhos(p_desde date default null)
returns table (linha_id bigint, data date, conta text, empresa_id int, recebedor text, valor numeric, motivo text, explicacao text, titulo_id bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if session_user = 'authenticator' and (auth.uid() is null or not (select public.pode('conciliacao')) or not (select public.pode('pagar'))) then
    raise exception 'Sem permissão para ver os avisos do extrato'; end if;
  return query
  with sug as materialized (select b.linha_id, b.recebedor_novo, b.titulos, b.detalhe from public.baixas_sugeridas() b),
  l as materialized (
    select e.id, e.data, -e.valor v, e.descricao, c.descricao conta, c.empresa_id::int emp, public.extrato_recebedor_doc(e.descricao, e.linha_original) doc,
           coalesce(public.extrato_recebedor_nome(e.descricao, e.linha_original), e.descricao) nome, e.sem_baixa_auto
      from public.extrato_lancamentos e join public.contas_bancarias c on c.id = e.conta_bancaria_id and c.tipo = 'corrente' and c.situacao = 'ativo'
     where e.conciliacao = 'pendente' and e.valor < 0 and e.descricao !~* '^(IOF|JUROS|TAR|REND|APL)' and e.descricao not ilike '%NOX PEC%'
       and e.data >= coalesce(p_desde, (select g.valor::date from public.integracao_config g where g.chave = 'baixa_extrato_avisos_desde'))),
  t as materialized (
    select l.id, tp.id tid, tp.saldo, tp.data_vencimento venc, coalesce(tp.projecao, false) prev, abs(tp.saldo - l.v) < 0.005 exato
      from l join public.titulos_pagar tp on tp.empresa_id = l.emp and tp.situacao in ('aberto', 'programado', 'parcial') and tp.data_vencimento between l.data - 15 and l.data + 10
       and abs(tp.saldo - l.v) <= l.v * 0.15 and public.fornecedor_eh_recebedor(tp.fornecedor_id, l.doc, l.nome))
  select l.id, l.data, l.conta, l.emp, l.nome, l.v, x.m, x.txt, x.tid
    from l left join sug s on s.linha_id = l.id
    cross join lateral (
      select * from (
        select 1 o, 'novo' m, 'Recebedor novo: parece ser a conta de ' || coalesce(s.detalhe->0->>'fornecedor', 'fornecedor sem nome') || '. Paulo ou Leila confirmam a primeira vez.' txt, s.titulos[1] tid where s.recebedor_novo
        union all select 2, 'estornada', 'O pagamento desta saída foi estornado: ligue à conta certa.', s.titulos[1] where l.sem_baixa_auto
        union all select 3, 'ligar', 'Já existe baixa feita à mão com este valor: falta só ligar ao extrato.', (select min(p.titulo_id) from public.pagamentos p join public.titulos_pagar tp on tp.id = p.titulo_id
            where tp.empresa_id = l.emp and not p.conciliado and not p.estornado and abs(p.valor + coalesce(p.juros, 0) + coalesce(p.multa, 0) - coalesce(p.desconto, 0) - l.v) < 0.005 and abs(p.data_pagamento - l.data) <= 5)
        union all select 4, 'duas', 'Há ' || count(*) || ' contas iguais deste fornecedor: escolha qual foi paga.', min(t.tid) from t where t.id = l.id and t.exato and not t.prev having count(*) > 0
        union all select 5, 'previsao', 'A conta ainda é previsão: falta lançar a nota ou a guia para dar baixa.', min(t.tid) from t where t.id = l.id and t.exato and t.prev having count(*) > 0
        union all select 6, 'dobro', 'Possível pagamento em dobro: já saiu ' || public.reais_txt(l.v) || ' para o mesmo recebedor em ' || to_char(max(e.data), 'DD/MM') || '.', null::bigint
            from public.extrato_lancamentos e join public.contas_bancarias c on c.id = e.conta_bancaria_id and c.tipo = 'corrente'
           where e.id <> l.id and abs(e.valor + l.v) < 0.005 and e.data between l.data - 10 and l.data and (e.data < l.data or e.id < l.id) and l.descricao !~* '^SISPAG SALARIO'
             and public.extrato_recebedor_nome(e.descricao, e.linha_original) = l.nome having count(*) > 0
        union all select 7, 'valor', 'Valor diferente: a conta é de ' || public.reais_txt((array_agg(t.saldo order by abs(t.saldo - l.v)))[1]) || ' (pode ser desconto, juros ou outra conta).',
            (array_agg(t.tid order by abs(t.saldo - l.v)))[1] from t where t.id = l.id and not t.exato having count(*) > 0
        union all select 8, 'sem_conta', case when l.descricao ~* '^SISPAG SALARIO' then 'Folha: não achei lançamento com este valor.' else 'Saiu do banco e não achei conta lançada.' end, null) z
       where z.m <> 'ligar' or z.tid is not null order by z.o limit 1) x
   where s.linha_id is null or s.recebedor_novo or l.sem_baixa_auto
   order by l.data desc, l.id;
end $$;
revoke execute on function public.extrato_estranhos(date) from public, anon;
grant execute on function public.extrato_estranhos(date) to authenticated;

---------------------------------------------------------------- recado que se atualiza sozinho
create or replace function public.baixa_extrato_avisar() returns integer language plpgsql security definer set search_path = public as $$
declare u record; v_txt text; v_n int; v_de uuid; v_tot int := 0; v_link text := 'pages/financeiro/conciliacao.html?avisos_extrato=1'; v_ult timestamptz;
begin
  select id into v_de from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1;
  for u in select us.id, us.perfil_id = 'admin' master from public.usuarios us where us.ativo and (us.perfil_id = 'admin' or (us.perfil_id = 'financeiro' and us.nome ilike 'daniel%')) loop
    select count(*), string_agg(to_char(x.data, 'DD/MM') || ' · ' || x.recebedor || ' · ' || public.reais_txt(x.valor) || ' (' || x.conta || E')\n   ' || x.explicacao, E'\n' order by x.data desc)
      into v_n, v_txt from public.extrato_estranhos() x
     where not u.master or x.motivo in ('novo', 'dobro') or (x.motivo = 'sem_conta' and x.data < current_date);
    if v_n = 0 then
      update public.recados set feito_em = now(), texto = texto || E'\n\nTudo resolvido em ' || to_char(current_date, 'DD/MM') || '.' where para_id = u.id and link = v_link and feito_em is null;
      continue;
    end if;
    v_txt := 'PAGAMENTOS PARA ANALISAR: ' || v_n || E' saída(s) do banco que o sistema não baixou sozinho.\n\n' || v_txt || E'\n\nAbra Conciliação › Baixas sugeridas. Este recado se atualiza sozinho.';
    update public.recados set texto = v_txt where para_id = u.id and link = v_link and feito_em is null;
    if not found then
      select max(feito_em) into v_ult from public.recados where para_id = u.id and link = v_link;   -- marcado como feito: só volta com saída nova
      if v_ult is null or exists (select 1 from public.extrato_estranhos() x join public.extrato_lancamentos e on e.id = x.linha_id
           where e.criado_em > v_ult and (not u.master or x.motivo in ('novo', 'dobro') or (x.motivo = 'sem_conta' and x.data < current_date))) then
        insert into public.recados (de_id, para_id, texto, link, prazo) values (coalesce(v_de, u.id), u.id, v_txt, v_link, current_date);
      end if;
    end if;
    v_tot := v_tot + v_n;
  end loop;
  return v_tot;
end $$;
revoke execute on function public.baixa_extrato_avisar() from public, anon, authenticated;

---------------------------------------------------------------- rotina: baixa o que é certo e avisa o resto
create or replace function public.baixa_extrato_automatica() returns jsonb language plpgsql security definer set search_path = public as $$
declare s record; n int := 0; v_total numeric := 0; v_erros text[] := '{}';
begin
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
  return jsonb_build_object('baixas', n, 'total', v_total, 'erros', v_erros, 'avisos', public.baixa_extrato_avisar());
end $$;
revoke execute on function public.baixa_extrato_automatica() from public, anon, authenticated;

create or replace function public.baixa_extrato_ligar(p_ligar boolean default null) returns boolean language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not (select public.pode('conciliacao')) then raise exception 'Sem permissão'; end if;
  if p_ligar is not null then
    if not public.eh_admin() then raise exception 'Só o master liga ou desliga a baixa automática'; end if;
    update public.integracao_config set valor = case when p_ligar then 'sim' else 'nao' end where chave = 'baixa_extrato_auto';
  end if;
  return (select valor = 'sim' from public.integracao_config where chave = 'baixa_extrato_auto');
end $$;
revoke execute on function public.baixa_extrato_ligar(boolean) from public, anon;
grant execute on function public.baixa_extrato_ligar(boolean) to authenticated;

-- Itaú chega aos 25 e Inter aos 35 minutos, a cada 2 h; BTG a cada 15 min → roda aos 45 (8h45 às 20h45)
select cron.schedule('nox-baixa-extrato', '45 11-23/2 * * *', 'select public.baixa_extrato_automatica()');
