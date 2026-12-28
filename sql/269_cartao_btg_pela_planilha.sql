-- =====================================================================
-- 269 · Cartão de crédito BTG: compras chegando sozinhas pela planilha do Google e baixa da fatura
--  · O BTG escreve cada compra do cartão na planilha "Cartão BTG 30 para ERP" (tarefa automatizada grátis). Um script
--    colado nela manda as linhas para o sistema a cada 15 minutos, igual ao extrato do BTG (SQL 262), com chave própria.
--  · Cada compra é ligada à conta a pagar já lançada naquele cartão: mesmo valor em reais, data até 7 dias de diferença e
--    um par só. A soma das parcelas é que tem que bater com o valor da compra. Nada é lançado sozinho.
--  · Linha de valor zero (a loja só validando o cartão) é ignorada.
--  · Fica para conferir, com o motivo: compra sem conta lançada (depois de 12 horas), valor diferente, duas contas iguais,
--    compra parcelada e estorno (até conhecermos como o BTG escreve esses casos na planilha).
--  · Fatura: quando o débito "FATURA DO CARTÃO" cai na conta corrente do BTG e o valor é igual à soma das contas do cartão
--    com aquele vencimento, o sistema baixa todas e concilia a linha. Se não fechar, avisa a diferença e não baixa nada.
--    Obedece ao mesmo liga/desliga da baixa automática (Conciliação › Baixas sugeridas).
--  · Um recado só (Paulo e Danielle), que se atualiza e se fecha sozinho. O alarme das 9h15 avisa se a planilha parar.
--  · Desfazer: na planilha, Extensões › Apps Script › Acionadores › apagar o acionador. Baixa errada: estornar o pagamento.
-- =====================================================================

---------------------------------------------------------------- situação da ligação por empresa (sem segredos)
create table if not exists public.btg_cartao_planilha (
  empresa_id        bigint primary key references public.empresas(id),
  conta_bancaria_id bigint references public.contas_bancarias(id),   -- a "conta" do tipo cartão
  situacao          text not null default 'desligado',   -- desligado | aguardando | ativo
  chave_gerada_em   timestamptz,
  chave_gerada_por  uuid,
  ultima_conexao    timestamptz,
  ultima_data       date,
  linhas_recebidas  int not null default 0,
  ultimo_status     text,
  atualizado_em     timestamptz default now()
);
comment on table public.btg_cartao_planilha is 'BTG · compras do cartão pela planilha do Google. Chave no Vault (btg_cartao_chave_<empresa>, só o hash).';
alter table public.btg_cartao_planilha enable row level security;
revoke all on public.btg_cartao_planilha from anon;
revoke insert, update, delete on public.btg_cartao_planilha from authenticated;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'btg_cartao_planilha' and policyname = 'btg_cartao_planilha_ver') then
    create policy btg_cartao_planilha_ver on public.btg_cartao_planilha for select to authenticated using ((select public.pode('integracoes', 'ver')));
  end if;
end $$;

---------------------------------------------------------------- compras do cartão
create table if not exists public.cartao_lancamentos (
  id                bigint generated always as identity primary key,
  conta_bancaria_id bigint not null references public.contas_bancarias(id),
  hash              text not null,                 -- identificador do banco
  data              date not null,
  estabelecimento   text,
  descricao         text,
  modalidade        text,
  final_cartao      text,
  moeda             text,
  valor_moeda       numeric(14,2),                 -- valor total na moeda da compra
  valor_parcela     numeric(14,2),
  valor             numeric(14,2),                 -- valor total em reais (vazio: o banco não informou)
  linha_original    jsonb,
  situacao          text not null default 'pendente' check (situacao in ('pendente', 'ligada', 'ignorada', 'resolvida')),
  motivo            text,                          -- por que está pendente: sem_conta | valor | duas | parcelada | estorno | sem_valor
  explicacao        text,
  titulo_ids        bigint[],                      -- contas a pagar (parcelas) desta compra
  resolvido_por     uuid,
  resolvido_em      timestamptz,
  observacoes       text,
  criado_em         timestamptz not null default now(),
  atualizado_em     timestamptz not null default now(),
  unique (conta_bancaria_id, hash)
);
comment on table public.cartao_lancamentos is 'Compras do cartão de crédito como o banco informa, ligadas às contas a pagar do cartão (SQL 269)';
alter table public.cartao_lancamentos enable row level security;
revoke all on public.cartao_lancamentos from anon;
revoke insert, update, delete on public.cartao_lancamentos from authenticated;   -- só pelas funções
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'cartao_lancamentos' and policyname = 'cartao_lancamentos_ver') then
    create policy cartao_lancamentos_ver on public.cartao_lancamentos for select to authenticated
      using ((select public.pode('conciliacao')) and (select public.pode('pagar')));
  end if;
end $$;

---------------------------------------------------------------- chave do script (só o hash, no cofre)
create or replace function public.btg_cartao_chave_guardar(p_empresa bigint, p_hash text)
returns void language plpgsql security definer set search_path = public, vault as $$
declare v_id uuid; v_nome text := 'btg_cartao_chave_' || p_empresa;
begin
  if p_hash !~ '^[0-9a-f]{64}$' then raise exception 'Hash inválido'; end if;
  select id into v_id from vault.secrets where name = v_nome;
  if v_id is null then perform vault.create_secret(p_hash, v_nome, 'BTG · chave do script da planilha do cartão · empresa ' || p_empresa);
  else perform vault.update_secret(v_id, p_hash, v_nome, 'BTG · chave do script da planilha do cartão · empresa ' || p_empresa); end if;
end $$;
create or replace function public.btg_cartao_chave_ler(p_empresa bigint)
returns text language sql stable security definer set search_path = public, vault as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'btg_cartao_chave_' || p_empresa $$;
revoke execute on function public.btg_cartao_chave_guardar(bigint, text) from public, anon, authenticated;
revoke execute on function public.btg_cartao_chave_ler(bigint) from public, anon, authenticated;
grant execute on function public.btg_cartao_chave_guardar(bigint, text) to service_role;
grant execute on function public.btg_cartao_chave_ler(bigint) to service_role;

---------------------------------------------------------------- compra do cartão × conta a pagar (não mexe em título nenhum)
create or replace function public.cartao_conferir() returns integer language plpgsql security definer set search_path = public as $$
declare r record; v_n int; v_ids bigint[]; v_tot numeric; v_nome text; v_mot text; v_exp text; n int := 0;
begin
  -- conta cancelada ou tirada do cartão depois de ligada: a compra volta para conferir
  update public.cartao_lancamentos l set situacao = 'pendente', titulo_ids = null, motivo = null, explicacao = null, atualizado_em = now()
   where l.situacao = 'ligada' and (select count(*) from public.titulos_pagar t where t.id = any(l.titulo_ids) and t.situacao <> 'cancelado' and (t.conta_bancaria_id = l.conta_bancaria_id or t.situacao = 'pago')) < cardinality(l.titulo_ids);
  update public.cartao_lancamentos set situacao = 'ignorada', motivo = null, explicacao = 'Valor zero: a loja só validou o cartão', atualizado_em = now()
   where situacao = 'pendente' and coalesce(valor_moeda, 0) = 0 and coalesce(valor, 0) = 0;

  for r in select * from public.cartao_lancamentos where situacao = 'pendente' order by data, id loop
    v_ids := null; v_mot := null; v_exp := null;
    if r.valor is null then
      v_mot := 'sem_valor'; v_exp := 'O BTG não informou o valor em reais desta compra.';
    elsif r.valor < 0 or r.valor_moeda < 0 or r.descricao ~* 'estorno|cancel|devolu|reembolso' then
      v_mot := 'estorno'; v_exp := 'Parece estorno ou cancelamento: confira à mão.';
    elsif r.valor_parcela is not null and abs(r.valor_parcela) < abs(r.valor_moeda) - 0.01 then
      v_mot := 'parcelada'; v_exp := 'Compra parcelada: confira as parcelas à mão.';
    else
      -- cada compra do contas a pagar = todas as parcelas do mesmo pedido (ou do mesmo lançamento)
      with g as (
        select array_agg(t.id order by t.id) ids, sum(t.valor) total, min(coalesce(p.data_pedido, t.data_emissao)) dia, min(f.nome) nome
          from public.titulos_pagar t left join public.pedidos_compra p on p.id = t.pedido_compra_id left join public.fornecedores f on f.id = t.fornecedor_id
         where t.conta_bancaria_id = r.conta_bancaria_id and t.situacao in ('aberto', 'programado')
         group by coalesce('p' || t.pedido_compra_id, 'g' || t.grupo_parcelas, 't' || t.id)),
      c as (select g.*, abs(g.total - r.valor) < 0.005 exato from g
             where g.dia between r.data - 7 and r.data + 7 and abs(g.total - r.valor) <= r.valor * 0.03
               and not exists (select 1 from public.cartao_lancamentos o where o.situacao = 'ligada' and o.titulo_ids && g.ids))
      select (select count(*) from c where c.exato), b.ids, b.total, b.nome into v_n, v_ids, v_tot, v_nome
        from (select 1) z left join lateral (select * from c order by abs(c.total - r.valor) limit 1) b on true;
      -- outra compra igual no cartão também sem par: não dá para saber qual é qual
      if v_n = 1 and not exists (select 1 from public.cartao_lancamentos o where o.id <> r.id and o.conta_bancaria_id = r.conta_bancaria_id and o.situacao = 'pendente' and o.valor = r.valor and abs(o.data - r.data) <= 14) then
        update public.cartao_lancamentos set situacao = 'ligada', titulo_ids = v_ids, motivo = null, explicacao = null, atualizado_em = now() where id = r.id;
        n := n + 1; continue;
      elsif v_n >= 1 then v_mot := 'duas'; v_exp := 'Há mais de uma compra ou conta com este valor: confira qual é qual.';
      elsif v_ids is not null then
        v_mot := 'valor'; v_exp := 'Valor diferente: a conta de ' || coalesce(v_nome, 'fornecedor sem nome') || ' está com ' || public.reais_txt(v_tot) || '.';
      else v_mot := 'sem_conta'; v_exp := 'Não achei conta a pagar lançada neste cartão com este valor.'; end if;
    end if;
    if r.motivo is distinct from v_mot or r.explicacao is distinct from v_exp then
      update public.cartao_lancamentos set motivo = v_mot, explicacao = v_exp, atualizado_em = now() where id = r.id;
    end if;
  end loop;
  return n;
end $$;
revoke execute on function public.cartao_conferir() from public, anon, authenticated;

-- Recebe as linhas da planilha (só o servidor). Se o BTG corrigir o valor de uma compra, ela é conferida de novo.
create or replace function public.cartao_receber(p_conta bigint, p_linhas jsonb) returns integer language plpgsql security definer set search_path = public as $$
declare v_novas int;
begin
  if not exists (select 1 from public.contas_bancarias where id = p_conta and tipo = 'cartao') then raise exception 'Conta não é cartão de crédito'; end if;
  with e as (
    select distinct on (x.hash) x.* from jsonb_to_recordset(p_linhas) x(hash text, data date, estabelecimento text, descricao text, modalidade text, final_cartao text, moeda text,
      valor_moeda numeric, valor_parcela numeric, valor numeric, linha_original jsonb) where x.hash is not null and x.data is not null order by x.hash),
  g as (
    insert into public.cartao_lancamentos as l (conta_bancaria_id, hash, data, estabelecimento, descricao, modalidade, final_cartao, moeda, valor_moeda, valor_parcela, valor, linha_original)
    select p_conta, hash, data, estabelecimento, descricao, modalidade, final_cartao, moeda, valor_moeda, valor_parcela, valor, linha_original from e
    on conflict (conta_bancaria_id, hash) do update
      set valor_moeda = excluded.valor_moeda, valor_parcela = excluded.valor_parcela, valor = excluded.valor, linha_original = excluded.linha_original, situacao = 'pendente',
          titulo_ids = null, motivo = null, explicacao = null, atualizado_em = now(),
          observacoes = concat_ws(' · ', l.observacoes, 'O BTG mudou o valor em ' || to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM') || ' (era ' || coalesce(public.reais_txt(l.valor), 'vazio') || ')')
      where (l.valor_moeda, l.valor_parcela, l.valor) is distinct from (round(excluded.valor_moeda, 2), round(excluded.valor_parcela, 2), round(excluded.valor, 2))
    returning (xmax = 0) nova)
  select count(*) filter (where nova) into v_novas from g;
  perform public.cartao_conferir();
  return v_novas;
end $$;
revoke execute on function public.cartao_receber(bigint, jsonb) from public, anon, authenticated;
grant execute on function public.cartao_receber(bigint, jsonb) to service_role;

---------------------------------------------------------------- fatura debitada na conta corrente do BTG × contas do cartão
create or replace function public.cartao_faturas_pendentes()
returns table (linha_id bigint, data date, conta text, empresa_id int, valor numeric, vencimento date, soma numeric, titulos bigint[], sem_auto boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if session_user = 'authenticator' and (auth.uid() is null or not (select public.pode('conciliacao')) or not (select public.pode('pagar'))) then
    raise exception 'Sem permissão para ver as faturas do cartão'; end if;
  return query
  select e.id, e.data, c.descricao, c.empresa_id::int, -e.valor, v.venc, coalesce(s.soma, 0), s.ids, e.sem_baixa_auto
    from public.extrato_lancamentos e join public.contas_bancarias c on c.id = e.conta_bancaria_id and c.tipo = 'corrente' and c.banco ilike '%btg%'
    join public.contas_bancarias k on k.empresa_id = c.empresa_id and k.tipo = 'cartao' and k.banco ilike '%btg%' and k.situacao = 'ativo'
    left join lateral (select max(t.data_vencimento) venc from public.titulos_pagar t where t.conta_bancaria_id = k.id and t.situacao in ('aberto', 'programado') and t.data_vencimento between e.data - 6 and e.data) v on true
    left join lateral (select sum(t.saldo) soma, array_agg(t.id order by t.valor desc, t.id) ids from public.titulos_pagar t
                        where t.conta_bancaria_id = k.id and t.situacao in ('aberto', 'programado') and not coalesce(t.projecao, false) and t.data_vencimento = v.venc) s on true
   where e.conciliacao = 'pendente' and e.pagamento_id is null and e.valor < 0 and e.descricao ~* 'fatura' and e.data >= date '2026-12-15'
   order by e.data;
end $$;
revoke execute on function public.cartao_faturas_pendentes() from public, anon;
grant execute on function public.cartao_faturas_pendentes() to authenticated;

create or replace function public.cartao_faturas_baixar() returns integer language plpgsql security definer set search_path = public as $$
declare s record; l record; t record; v_ids bigint[]; v_pg bigint; v_soma numeric; n int := 0;
begin
  if coalesce((select valor from public.integracao_config where chave = 'baixa_extrato_auto'), 'nao') <> 'sim' then return 0; end if;
  for s in select * from public.cartao_faturas_pendentes() f where not f.sem_auto and f.titulos is not null and abs(f.soma - f.valor) < 0.005 loop
    select * into l from public.extrato_lancamentos where id = s.linha_id for update;
    perform 1 from public.titulos_pagar where id = any(s.titulos) order by id for update;
    select sum(saldo) into v_soma from public.titulos_pagar where id = any(s.titulos) and situacao in ('aberto', 'programado');
    if l.conciliacao <> 'pendente' or v_soma is distinct from s.valor then continue; end if;   -- alguém mexeu no meio do caminho
    v_ids := '{}';
    perform set_config('nox.baixa_extrato', 'sim', true);
    for t in select * from public.titulos_pagar where id = any(s.titulos) order by valor desc, id loop
      insert into public.pagamentos (titulo_id, data_pagamento, valor, conta_bancaria_id, forma_pagamento_id, identificador, conciliado, observacoes)
      values (t.id, l.data, t.saldo, l.conta_bancaria_id, t.forma_pagamento_id, coalesce(l.id_operacao, 'extrato:' || l.id), true,
              'Baixa automática pelo extrato, linha #' || l.id || ' · fatura do cartão com vencimento em ' || to_char(s.vencimento, 'DD/MM/YYYY') || ' (' || public.reais_txt(s.valor) || ')')
      returning id into v_pg;
      v_ids := v_ids || v_pg;
    end loop;
    update public.extrato_lancamentos set conciliacao = 'conciliado', pagamento_id = v_ids[1], conciliado_em = now(),
           categoria_financeira_id = (select categoria_financeira_id from public.titulos_pagar where id = s.titulos[1]),
           observacoes = concat_ws(' · ', observacoes, 'Fatura do cartão: pagamento(s) #' || array_to_string(v_ids, ', #')) where id = l.id;
    perform set_config('nox.baixa_extrato', '', true);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function public.cartao_faturas_baixar() from public, anon, authenticated;

---------------------------------------------------------------- "já conferi" (e desfazer)
create or replace function public.cartao_resolver(p_id bigint, p_obs text default null, p_reabrir boolean default false) returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.pode('conciliacao', 'alterar') or not public.pode('pagar', 'criar') then raise exception 'Sem permissão para conferir as compras do cartão'; end if;
  if p_reabrir then
    update public.cartao_lancamentos set situacao = 'pendente', resolvido_por = null, resolvido_em = null, atualizado_em = now() where id = p_id and situacao = 'resolvida';
  else
    if length(trim(coalesce(p_obs, ''))) < 3 then raise exception 'Escreva o que foi conferido'; end if;
    update public.cartao_lancamentos set situacao = 'resolvida', resolvido_por = auth.uid(), resolvido_em = now(), atualizado_em = now(),
           observacoes = concat_ws(' · ', observacoes, left(trim(p_obs), 300)) where id = p_id and situacao = 'pendente';
  end if;
  if not found then raise exception 'Esta compra mudou: atualize a lista'; end if;
end $$;
revoke execute on function public.cartao_resolver(bigint, text, boolean) from public, anon;
grant execute on function public.cartao_resolver(bigint, text, boolean) to authenticated;

---------------------------------------------------------------- recado que se atualiza sozinho (Paulo e Danielle)
create or replace function public.cartao_avisar() returns integer language plpgsql security definer set search_path = public as $$
declare v_txt text; v_n int; v_novo timestamptz; v_ult timestamptz; v_de uuid; u uuid; v_link text := 'pages/financeiro/conciliacao.html?cartao=1';
begin
  select count(*), string_agg('· ' || x.txt, E'\n' order by x.o, x.quando desc) filter (where x.ordem <= 12), max(x.quando) into v_n, v_txt, v_novo from (
    select y.*, row_number() over (order by y.o, y.quando desc) ordem from (
      select 1 o, e.criado_em quando, 'Fatura debitada em ' || to_char(f.data, 'DD/MM') || ': ' || public.reais_txt(f.valor) || ' no banco e ' || public.reais_txt(f.soma) || ' lançado no cartão (diferença '
             || public.reais_txt(abs(f.valor - f.soma)) || ').' txt
        from public.cartao_faturas_pendentes() f join public.extrato_lancamentos e on e.id = f.linha_id where abs(f.soma - f.valor) >= 0.005 or f.sem_auto
      union all
      select 2, l.criado_em + case when l.motivo = 'sem_conta' then interval '12 hours' else interval '0' end, to_char(l.data, 'DD/MM') || ' ' || left(coalesce(l.estabelecimento, 'compra'), 40) || ' ' || coalesce(public.reais_txt(l.valor), '') || ': ' || l.explicacao
        from public.cartao_lancamentos l where l.situacao = 'pendente' and l.motivo is not null and (l.motivo <> 'sem_conta' or l.criado_em < now() - interval '12 hours')) y) x;
  select id into v_de from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1;
  for u in select x.id from ((select id from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1)
             union (select id from public.usuarios where ativo and perfil_id = 'financeiro' order by (nome ilike 'daniel%') desc, criado_em limit 1)) x loop
    if v_n = 0 then
      update public.recados set feito_em = now() where para_id = u and feito_em is null and link = v_link;
      continue;
    end if;
    update public.recados set texto = 'CARTÃO BTG: ' || v_n || E' item(ns) para conferir\n' || left(v_txt, 1500) || case when v_n > 12 then E'\n… e mais ' || (v_n - 12) || '.' else '' end
           || E'\n\nCompra sem conta: lance no contas a pagar com a conta "Cartão de crédito BTG" e o sistema liga sozinho. Este recado se atualiza e se fecha sozinho.'
     where para_id = u and feito_em is null and link = v_link;
    if not found then
      select max(feito_em) into v_ult from public.recados where para_id = u and link = v_link;   -- marcado como feito: só volta com item novo
      if v_ult is null or v_novo > v_ult then
        insert into public.recados (de_id, para_id, texto, link, prazo) values (coalesce(v_de, u), u,
          'CARTÃO BTG: ' || v_n || E' item(ns) para conferir\n' || left(v_txt, 1500) || case when v_n > 12 then E'\n… e mais ' || (v_n - 12) || '.' else '' end
          || E'\n\nCompra sem conta: lance no contas a pagar com a conta "Cartão de crédito BTG" e o sistema liga sozinho. Este recado se atualiza e se fecha sozinho.', v_link, current_date);
      end if;
    end if;
  end loop;
  return v_n;
end $$;
revoke execute on function public.cartao_avisar() from public, anon, authenticated;

---------------------------------------------------------------- entra na rotina que já roda a cada 2 h, no alarme e nos avisos do extrato
do $$
declare v text; a text;
begin
  v := pg_get_functiondef('public.baixa_extrato_automatica()'::regprocedure);
  if position('cartao_conferir' in v) = 0 then
    a := 'if coalesce((select valor from public.integracao_config where chave = ''baixa_extrato_auto''), ''nao'') = ''sim'' then';
    if position(a in v) = 0 then raise exception 'baixa_extrato_automatica mudou: nada foi aplicado'; end if;
    execute replace(v, a, 'begin perform public.cartao_conferir(); perform public.cartao_faturas_baixar(); perform public.cartao_avisar();
  exception when others then v_erros := v_erros || (''Cartão: '' || sqlerrm); end;
  ' || a);
  end if;
  v := pg_get_functiondef('public.rotinas_alarme()'::regprocedure);
  if position('btg_cartao_planilha' in v) = 0 then
    a := 'null::timestamptz from public.btg_planilha where situacao = ''ativo'') b';
    if position(a in v) = 0 then raise exception 'rotinas_alarme mudou: nada foi aplicado'; end if;
    execute replace(v, a, 'null::timestamptz from public.btg_planilha where situacao = ''ativo''
             union all
             select ''cartão BTG'', empresa_id, ultimo_status, ultima_conexao, null::timestamptz from public.btg_cartao_planilha where situacao = ''ativo'') b');
  end if;
  -- a fatura do cartão BTG tem aviso próprio
  v := pg_get_functiondef('public.extrato_estranhos(date)'::regprocedure);
  if position('fatura' in v) = 0 then
    a := 'and e.descricao not ilike ''%NOX PEC%''';
    if position(a in v) = 0 then raise exception 'extrato_estranhos mudou: nada foi aplicado'; end if;
    execute replace(v, a, a || ' and not (c.banco ilike ''%btg%'' and e.descricao ~* ''fatura'')');
  end if;
end $$;
revoke execute on function public.baixa_extrato_automatica() from public, anon, authenticated;
revoke execute on function public.rotinas_alarme() from public, anon, authenticated;
revoke execute on function public.extrato_estranhos(date) from public, anon;

select public.ligar_auditoria('btg_cartao_planilha');
select public.ligar_tempo_real('btg_cartao_planilha');
select public.ligar_auditoria('cartao_lancamentos');
select public.ligar_tempo_real('cartao_lancamentos');
