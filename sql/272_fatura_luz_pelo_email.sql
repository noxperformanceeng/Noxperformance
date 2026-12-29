-- =====================================================================
-- 272 · Conta de luz lançada sozinha pelo e-mail da EDP
--  · Quando a fatura chega no e-mail da NOX, a previsão daquele mês vira conta de verdade: valor, vencimento, Pix,
--    código de barras e o PDF anexado. Se a conta já foi lançada à mão com o mesmo valor, só completa o que falta.
--  · Só entra se o Pix for da própria EDP (mesma chave de sempre), com o mesmo valor da fatura e a instalação do galpão.
--    Fora disso nada é lançado e sai um recado.
--  · Quem abre a conta vê um aviso em vermelho: lançada pelo sistema (fatura do e-mail) ou lançada por quem (nome e data).
--  · O QUE O SISTEMA LANÇA, NINGUÉM ALTERA pela tela, nem administrador (decisão do Paulo, 28/12/2026): evita erro de
--    digitação. Vale para fatura do e-mail, guia da contabilidade, contas do RH e contas criadas pelo extrato do banco.
--    Pagar, programar e escrever observação continuam livres.
--  · No lugar de alterar, há o botão "Conferir": o sistema compara de novo com o documento (código de barras com dígito
--    verificador, PDF), com o RH ou com a linha do banco. Se a conta estiver errada, ele mesmo corrige e registra.
--  · O mesmo vale para as guias da contabilidade (portal Onvio e e-mail): ao anexar a guia, a conta ganha a origem
--    (documento, data, valor e vencimento) e fica travada. As guias já lançadas desde 16/12 recebem o carimbo aqui.
--  · Correção: ao editar uma conta já lançada, a tela não gravava Pix, link de pagamento, urgente e data estimada.
--  · Não paga nada: só lança.
--  · A chave do leitor fica no cofre (só a impressão digital). Instalação e chave Pix da EDP ficam só no banco.
--  Para desligar: update public.leitor_faturas set situacao = 'desligado';
-- =====================================================================

-- Um leitor por conta que varia (só o servidor grava)
create table if not exists public.leitor_faturas (
  conta_variavel_id bigint primary key references public.contas_variaveis(id),
  remetente         text not null,
  instalacao        text,                       -- só números
  pix_chave         text,                       -- chave Pix fixa do recebedor
  situacao          text not null default 'desligado' check (situacao in ('desligado', 'aguardando', 'ativo')),
  chave_gerada_em   timestamptz,
  chave_gerada_por  uuid,
  ultima_conexao    timestamptz,
  ultimo_status     text,
  atualizado_em     timestamptz not null default now()
);
alter table public.leitor_faturas enable row level security;
revoke all on public.leitor_faturas from anon;
revoke insert, update, delete on public.leitor_faturas from authenticated;

-- Cada fatura lida (não repete: uma linha por e-mail)
create table if not exists public.faturas_email (
  id                bigint generated always as identity primary key,
  conta_variavel_id bigint not null references public.contas_variaveis(id),
  mensagem_id       text not null unique,
  recebido_em       timestamptz not null,
  mes               text not null,              -- MM/AAAA de referência
  vencimento        date not null,
  valor             numeric(14,2) not null check (valor > 0),
  titulo_id         bigint references public.titulos_pagar(id),
  resultado         text not null check (resultado in ('lancada', 'conferida', 'corrigida', 'paga', 'conferir')),
  detalhe           text,
  criado_em         timestamptz not null default now()
);
create index if not exists faturas_email_titulo_idx on public.faturas_email (titulo_id);
create index if not exists faturas_email_conta_idx on public.faturas_email (conta_variavel_id);
alter table public.faturas_email enable row level security;
revoke all on public.faturas_email from anon;
revoke insert, update, delete on public.faturas_email from authenticated;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'leitor_faturas' and policyname = 'leitor_faturas_ver') then
    create policy leitor_faturas_ver on public.leitor_faturas for select to authenticated using ((select public.pode('integracoes', 'ver')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'faturas_email' and policyname = 'faturas_email_ver') then
    create policy faturas_email_ver on public.faturas_email for select to authenticated using ((select public.pode('pagar')));
  end if;
end $$;

insert into public.leitor_faturas (conta_variavel_id, remetente)
select id, 'edpcontaporemail@edpbr.com.br' from public.contas_variaveis where nome = 'LUZ DO GALPÃO 1562 (EDP)'
on conflict (conta_variavel_id) do nothing;

create or replace function public.leitor_faturas_chave_guardar(p_conta bigint, p_hash text) returns void
language plpgsql security definer set search_path = public, vault as $$
declare v_id uuid; v_nome text := 'leitor_faturas_chave_' || p_conta;
begin
  if p_hash !~ '^[0-9a-f]{64}$' then raise exception 'Hash inválido'; end if;
  select id into v_id from vault.secrets where name = v_nome;
  if v_id is null then perform vault.create_secret(p_hash, v_nome, 'Leitor de faturas por e-mail · conta ' || p_conta);
  else perform vault.update_secret(v_id, p_hash, v_nome, 'Leitor de faturas por e-mail · conta ' || p_conta); end if;
end $$;
create or replace function public.leitor_faturas_chave_ler(p_conta bigint) returns text
language sql stable security definer set search_path = public, vault as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'leitor_faturas_chave_' || p_conta;
$$;

-- Lança a fatura. Só o servidor chama, já com remetente, instalação e Pix conferidos (p_problema vazio).
create or replace function public.fatura_email_receber(p_conta bigint, p_mensagem text, p_recebido timestamptz, p_mes text, p_vencimento date, p_valor numeric,
  p_pix text, p_barras text, p_problema text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare g public.contas_variaveis; f public.faturas_email; t public.titulos_pagar; v_ref jsonb; v_quem jsonb; v_res text; v_det text; v_id bigint; v_link text; v_de uuid; u uuid; v_dia text;
begin
  perform pg_advisory_xact_lock(272, p_conta::int);
  select * into f from public.faturas_email where mensagem_id = p_mensagem;
  if found then return jsonb_build_object('resultado', f.resultado, 'titulo_id', f.titulo_id, 'repetida', true); end if;
  select * into g from public.contas_variaveis where id = p_conta and ativo;
  if not found then raise exception 'Conta não encontrada ou desligada'; end if;
  if p_mes !~ '^(0[1-9]|1[0-2])/20\d\d$' or p_valor is null or p_valor <= 0 or p_vencimento is null then raise exception 'Fatura incompleta'; end if;
  v_dia := to_char(p_recebido at time zone 'America/Sao_Paulo', 'DD/MM/YYYY');
  v_ref := jsonb_build_object('fonte', jsonb_build_object('tipo', 'email_edp', 'mes', p_mes, 'recebido', v_dia, 'valor', p_valor, 'vencimento', p_vencimento, 'pix', p_pix, 'media', g.media));

  -- conta de verdade já lançada para esse vencimento (o mesmo valor vem primeiro)
  select * into t from public.titulos_pagar x where x.fornecedor_id = g.fornecedor_id and x.empresa_id = g.empresa_id and not x.projecao and x.situacao <> 'cancelado' and x.valor > 1.05
     and x.data_vencimento between p_vencimento - 12 and p_vencimento + 12 order by (x.valor = p_valor) desc, abs(x.data_vencimento - p_vencimento), x.id limit 1;
  if p_problema is not null then
    v_res := 'conferir'; v_det := p_problema; v_id := null;
  elsif found and t.valor <> p_valor and (t.situacao not in ('aberto', 'programado') or t.valor_pago > 0) then
    v_res := 'conferir'; v_id := t.id;
    v_det := 'a conta já tem pagamento e está com ' || public.reais_txt(t.valor) || ', mas a fatura do e-mail é de ' || public.reais_txt(p_valor);
  elsif found and t.situacao in ('aberto', 'programado') and t.valor_pago = 0 then
    v_res := case when t.valor = p_valor then 'conferida' else 'corrigida' end; v_id := t.id;
    -- quem pôs o valor que estava na conta (última pessoa que incluiu ou trocou o valor)
    select jsonb_build_object('nome', a.usuario_nome, 'em', to_char(a.em at time zone 'America/Sao_Paulo', 'DD/MM/YYYY')) into v_quem from public.auditoria a
     where a.tabela = 'titulos_pagar' and a.registro = t.id::text and a.usuario_id is not null and (a.acao = 'incluiu' or 'valor' = any (a.campos)) and (a.depois->>'valor')::numeric = t.valor
     order by a.em desc limit 1;
    -- a fatura já foi conferida: valor, vencimento, Pix e código passam a ser os dela
    perform set_config('nox.motivo_alteracao', 'a fatura ' || p_mes || ' do e-mail mostra outro valor', true);
    update public.titulos_pagar set valor = p_valor, data_vencimento = p_vencimento, pix = p_pix, codigo_barras = case when v_res = 'corrigida' then p_barras else coalesce(p_barras, nullif(codigo_barras, '')) end,
           origem_ref = coalesce(origem_ref, '{}') || jsonb_build_object('fonte', (v_ref->'fonte') || jsonb_strip_nulls(jsonb_build_object('conferida', case when v_res = 'conferida' and v_quem is not null then true end,
             'alteracoes', case when v_res = 'corrigida' and not coalesce(t.origem_ref ? 'fonte', false) then jsonb_build_array(jsonb_build_object('nome', 'SISTEMA', 'em', v_dia,
               'mudou', jsonb_build_array(jsonb_build_object('campo', 'valor', 'de', public.reais_txt(t.valor), 'para', public.reais_txt(p_valor))),
               'motivo', 'a fatura do e-mail mostra outro valor' || coalesce('; antes lançado por ' || (v_quem->>'nome'), ''))) else t.origem_ref->'fonte'->'alteracoes' end)))
             || case when v_quem is null then '{}'::jsonb else jsonb_build_object('lancado_por', v_quem) end
     where id = t.id;
    perform set_config('nox.motivo_alteracao', '', true);
  elsif found then
    v_res := 'paga'; v_id := t.id;
  else
    v_res := 'lancada';
    perform set_config('nox.contas_variaveis', 'sim', true);
    select x.id into v_id from public.titulos_pagar x where x.origem_ref->>'conta_variavel' = g.id::text and x.projecao and x.situacao in ('aberto', 'programado') and x.valor_pago = 0
       and x.data_vencimento between p_vencimento - 20 and p_vencimento + 20 order by abs(x.data_vencimento - p_vencimento), x.id limit 1;
    if v_id is not null then
      update public.titulos_pagar set valor = p_valor, projecao = false, data_emissao = (p_recebido at time zone 'America/Sao_Paulo')::date, data_vencimento = p_vencimento, data_programada = null,
             documento = 'EDP ' || p_mes, descricao = g.nome || ' · fatura ' || p_mes, pix = p_pix, codigo_barras = p_barras,
             observacoes = 'Fatura ' || p_mes || ' lançada sozinha pelo e-mail de ' || v_dia, origem_ref = coalesce(origem_ref, '{}') || v_ref where id = v_id;
    else
      insert into public.titulos_pagar (empresa_id, fornecedor_id, documento, descricao, categoria_financeira_id, valor, saldo, data_emissao, data_vencimento, origem, origem_ref, pix, codigo_barras, observacoes)
      values (g.empresa_id, g.fornecedor_id, 'EDP ' || p_mes, g.nome || ' · fatura ' || p_mes, g.categoria_financeira_id, p_valor, p_valor, (p_recebido at time zone 'America/Sao_Paulo')::date, p_vencimento,
              'recorrente', v_ref, p_pix, p_barras, 'Fatura ' || p_mes || ' lançada sozinha pelo e-mail de ' || v_dia) returning id into v_id;
    end if;
    perform set_config('nox.contas_variaveis', '', true);
  end if;

  insert into public.faturas_email (conta_variavel_id, mensagem_id, recebido_em, mes, vencimento, valor, titulo_id, resultado, detalhe)
  values (g.id, p_mensagem, p_recebido, p_mes, p_vencimento, p_valor, v_id, v_res, v_det);

  if v_res = 'conferir' then
    v_link := 'pages/financeiro/contas-pagar.html' || case when v_id is null then '' else '?abrir=' || v_id end;
    select id into v_de from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1;
    for u in select x.id from ((select id from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1)
               union (select id from public.usuarios where ativo and perfil_id = 'financeiro' order by (nome ilike 'daniel%') desc, criado_em limit 1)) x loop
      insert into public.recados (de_id, para_id, texto, link, prazo) values (coalesce(v_de, u), u,
        g.nome || ': a fatura ' || p_mes || ' chegou por e-mail em ' || v_dia || ', mas não foi lançada: ' || v_det || '. Confira antes de pagar.', v_link, p_vencimento);
    end loop;
  else
    perform public.contas_variaveis_atualizar();   -- refaz a média e fecha o recado de "conta não apareceu"
  end if;
  return jsonb_build_object('resultado', v_res, 'titulo_id', v_id, 'empresa_id', g.empresa_id);
end $$;

-- O que o sistema lança, ninguém altera pela tela (nem administrador)
create or replace function public.conta_automatica_trava() returns trigger language plpgsql set search_path = public as $$
declare v_tipo text := case when old.origem_ref ? 'fonte' then 'fonte' when old.origem = 'rh' then 'rh' when old.origem_ref ? 'extrato_id' then 'extrato' end; v_mudou boolean;
begin
  -- só vale para pessoas: as rotinas do sistema e do RH continuam atualizando
  if v_tipo is null or auth.uid() is null or (v_tipo <> 'fonte' and current_user <> 'authenticated') then return coalesce(new, old); end if;
  if tg_op = 'DELETE' then raise exception 'Conta lançada automaticamente pelo sistema: ninguém exclui'; end if;
  v_mudou := (new.valor, new.data_vencimento, new.empresa_id, new.origem, new.origem_ref->'extrato_id') is distinct from (old.valor, old.data_vencimento, old.empresa_id, old.origem, old.origem_ref->'extrato_id')
    or (v_tipo in ('fonte', 'rh') and (new.situacao = 'cancelado') <> (old.situacao = 'cancelado'))
    or (v_tipo = 'fonte' and (coalesce(new.pix, ''), regexp_replace(coalesce(new.codigo_barras, ''), '\D', '', 'g'), coalesce(new.link_pagamento, ''), new.fornecedor_id, new.projecao)
          is distinct from (coalesce(old.pix, ''), regexp_replace(coalesce(old.codigo_barras, ''), '\D', '', 'g'), coalesce(old.link_pagamento, ''), old.fornecedor_id, old.projecao));
  if v_mudou then
    raise exception '%', case v_tipo when 'rh' then 'Conta lançada automaticamente pelo RH: ninguém altera aqui. Se estiver errada, corrija no RH'
      else 'Conta lançada automaticamente pelo sistema: ninguém altera. Abra a conta e use o botão "Conferir"' end;
  end if;
  return new;
end $$;
create or replace trigger b_conta_travada before update or delete on public.titulos_pagar for each row execute function public.conta_automatica_trava();
revoke execute on function public.conta_automatica_trava() from public, anon;

-- Quem lançou e o que o sistema corrigiu ficam na própria conta (ninguém apaga nem forja pela tela)
create or replace function public.titulo_fatura_quem() returns trigger language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_mudou jsonb := '[]'; v_em text := to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI');
begin
  if tg_op = 'INSERT' then   -- conta nova ou copiada pela tela não herda o aviso de outra
    if v_uid is not null then new.origem_ref := new.origem_ref - 'fonte' - 'lancado_por'; end if;
    return new;
  end if;
  if v_uid is not null and (new.origem_ref->'fonte', new.origem_ref->'lancado_por') is distinct from (old.origem_ref->'fonte', old.origem_ref->'lancado_por') then
    new.origem_ref := coalesce(new.origem_ref, '{}') - 'fonte' - 'lancado_por';
  end if;
  if old.origem_ref ? 'fonte' and not coalesce(new.origem_ref ? 'fonte', false) then
    new.origem_ref := coalesce(new.origem_ref, '{}') || jsonb_build_object('fonte', old.origem_ref->'fonte'); end if;
  if v_uid is not null and old.origem_ref ? 'lancado_por' and not coalesce(new.origem_ref ? 'lancado_por', false) then
    new.origem_ref := coalesce(new.origem_ref, '{}') || jsonb_build_object('lancado_por', old.origem_ref->'lancado_por'); end if;
  -- a pessoa pôs a conta de verdade no lugar da previsão
  if v_uid is not null and old.projecao and not new.projecao and new.origem_ref ? 'conta_variavel' then
    new.origem_ref := new.origem_ref || jsonb_build_object('lancado_por', jsonb_build_object('nome', (select nome from public.usuarios where id = v_uid), 'em', left(v_em, 10)));
  end if;
  -- só o sistema chega aqui mudando uma conta com documento: fica registrado o que mudou e por quê
  if old.origem_ref ? 'fonte' then
    if new.valor is distinct from old.valor then v_mudou := v_mudou || jsonb_build_object('campo', 'valor', 'de', public.reais_txt(old.valor), 'para', public.reais_txt(new.valor)); end if;
    if new.data_vencimento is distinct from old.data_vencimento then v_mudou := v_mudou || jsonb_build_object('campo', 'vencimento', 'de', to_char(old.data_vencimento, 'DD/MM/YYYY'), 'para', to_char(new.data_vencimento, 'DD/MM/YYYY')); end if;
    if jsonb_array_length(v_mudou) > 0 then
      new.origem_ref := jsonb_set(new.origem_ref, '{fonte,alteracoes}', coalesce(new.origem_ref->'fonte'->'alteracoes', '[]') || jsonb_build_object('nome', 'SISTEMA', 'em', v_em, 'mudou', v_mudou,
        'motivo', coalesce(nullif(current_setting('nox.motivo_alteracao', true), ''), 'atualização automática')));
    end if;
  end if;
  return new;
end $$;
create or replace trigger b_fatura_quem before insert or update on public.titulos_pagar for each row execute function public.titulo_fatura_quem();
revoke execute on function public.titulo_fatura_quem() from public, anon, authenticated;

-- Botão "Conferir": resultado da comparação com o documento (só o servidor chama; quem lê o PDF é a função faturas-email)
create or replace function public.titulo_conferencia_gravar(p_titulo bigint, p_por uuid, p_ok boolean, p_texto text, p_valor numeric default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t public.titulos_pagar; v_ok boolean := p_ok; v_texto text := p_texto; u uuid; v_link text;
begin
  select * into t from public.titulos_pagar where id = p_titulo for update;
  if not found or not coalesce(t.origem_ref ? 'fonte', false) then raise exception 'Conta sem documento de origem'; end if;
  if not p_ok and p_valor > 0 and p_valor <> t.valor and t.situacao in ('aberto', 'programado') and t.valor_pago = 0 then
    perform set_config('nox.motivo_alteracao', 'conferência com o documento', true);
    update public.titulos_pagar set valor = p_valor, origem_ref = jsonb_set(origem_ref, '{fonte,valor}', to_jsonb(p_valor)) where id = t.id;
    perform set_config('nox.motivo_alteracao', '', true);
    v_ok := true; v_texto := p_texto || ' O sistema já corrigiu a conta para ' || public.reais_txt(p_valor) || '.';
  end if;
  update public.titulos_pagar set origem_ref = jsonb_set(origem_ref, '{fonte,conferencia}', jsonb_build_object('em', to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI'),
    'por', (select nome from public.usuarios where id = p_por), 'ok', v_ok, 'texto', v_texto)) where id = t.id;
  if not v_ok then
    v_link := 'pages/financeiro/contas-pagar.html?abrir=' || t.id || '&conferir=1';
    for u in select id from public.usuarios where ativo and perfil_id = 'admin' and id <> p_por loop
      if not exists (select 1 from public.recados where para_id = u and link = v_link and feito_em is null) then
        insert into public.recados (de_id, para_id, texto, link) values (p_por, u, 'Conferência da conta ' || coalesce(nullif(t.descricao, ''), '#' || t.id) || ': ' || v_texto, v_link); end if;
    end loop;
  end if;
  return jsonb_build_object('ok', v_ok, 'texto', v_texto);
end $$;
revoke execute on function public.titulo_conferencia_gravar(bigint, uuid, boolean, text, numeric) from public, anon, authenticated;
grant execute on function public.titulo_conferencia_gravar(bigint, uuid, boolean, text, numeric) to service_role;

-- Botão "Conferir" das contas do RH e do extrato: compara com os lançamentos do RH ou com a linha do banco
create or replace function public.titulo_conferir_interno(p_titulo bigint) returns jsonb language plpgsql security definer set search_path = public as $$
declare t public.titulos_pagar; v numeric; v_data date;
begin
  if not public.pode('pagar') then raise exception 'Sem permissão no contas a pagar'; end if;
  select * into t from public.titulos_pagar where id = p_titulo;
  if t.origem = 'rh' then
    select sum(valor) into v from public.rh_titulos_itens where titulo_id = t.id;
    if v is null then return jsonb_build_object('ok', false, 'texto', 'Não achei os lançamentos do RH desta conta.'); end if;
    if v = t.valor then return jsonb_build_object('ok', true, 'texto', 'Está certo: a soma dos lançamentos do RH é ' || public.reais_txt(v) || '.'); end if;
    if t.valor_pago > 0 or t.situacao = 'cancelado' then return jsonb_build_object('ok', false, 'texto', 'Hoje o RH soma ' || public.reais_txt(v) || ' e a conta foi fechada com ' || public.reais_txt(t.valor) || '. Confira no RH o que mudou depois.'); end if;
    perform public.rh_titulo_consolidar(t.id);
    return jsonb_build_object('ok', true, 'corrigida', true, 'texto', 'A conta estava com ' || public.reais_txt(t.valor) || ' e o RH soma ' || public.reais_txt(v) || '. O sistema já corrigiu.');
  elsif t.origem_ref ? 'extrato_id' then
    select abs(valor), data into v, v_data from public.extrato_lancamentos where id = (t.origem_ref->>'extrato_id')::bigint;
    if v is null then return jsonb_build_object('ok', false, 'texto', 'Não achei a linha do banco desta conta.'); end if;
    return jsonb_build_object('ok', v = t.valor, 'texto', case when v = t.valor then 'Está certo: ' else 'Não bate: ' end || 'a linha do banco de ' || to_char(v_data, 'DD/MM/YYYY') || ' é de ' || public.reais_txt(v) || case when v = t.valor then '.' else ' e a conta está com ' || public.reais_txt(t.valor) || '.' end);
  end if;
  raise exception 'Esta conta não foi lançada automaticamente';
end $$;
revoke execute on function public.titulo_conferir_interno(bigint) from public, anon;
grant execute on function public.titulo_conferir_interno(bigint) to authenticated;

-- Guia da contabilidade anexada pela rotina do Onvio: a conta ganha a origem (qual documento, de onde e quando veio)
create or replace function public.titulo_guia_origem(p_titulo bigint, p_doc bigint) returns void language plpgsql security definer set search_path = public as $$
declare d public.documentos_contabeis; t public.titulos_pagar; a record; v_fonte jsonb; v_quem jsonb;
begin
  select * into d from public.documentos_contabeis where id = p_doc;
  select * into t from public.titulos_pagar where id = p_titulo;
  if d.id is null or t.id is null or t.origem_ref->'fonte'->>'documento_id' = d.id::text then return; end if;
  -- se o valor de hoje foi posto por uma pessoa, a guia só confirmou
  select x.usuario_id, x.usuario_nome, x.em into a from public.auditoria x where x.tabela = 'titulos_pagar' and x.registro = t.id::text and (x.acao = 'incluiu' or 'valor' = any (x.campos)) order by x.em desc, x.id desc limit 1;
  if a.usuario_id is not null then v_quem := jsonb_build_object('nome', a.usuario_nome, 'em', to_char(a.em at time zone 'America/Sao_Paulo', 'DD/MM/YYYY')); end if;
  v_fonte := jsonb_strip_nulls(jsonb_build_object('tipo', case when d.pasta_origem like 'EMAIL/%' then 'email_contabil' else 'onvio' end, 'documento_id', d.id, 'documento', coalesce(d.nome_padrao, d.nome_original),
    'mes', to_char(d.competencia, 'MM/YYYY'), 'recebido', to_char(d.recebido_em at time zone 'America/Sao_Paulo', 'DD/MM/YYYY'), 'valor', t.valor, 'vencimento', t.data_vencimento,
    'conferida', case when v_quem is not null then true end,
    'alteracoes', t.origem_ref->'fonte'->'alteracoes'));
  update public.titulos_pagar set origem_ref = (coalesce(origem_ref, '{}') - 'lancado_por') || jsonb_build_object('fonte', v_fonte) || case when v_quem is null then '{}'::jsonb else jsonb_build_object('lancado_por', v_quem) end where id = t.id;
end $$;
create or replace function public.anexo_guia_origem() returns trigger language plpgsql security definer set search_path = public as $$
declare v_doc bigint;
begin
  if new.tipo = 'pagar' and new.criado_por is null and auth.uid() is null then
    select id into v_doc from public.documentos_contabeis where coalesce(nome_padrao, nome_original) = new.nome order by id desc limit 1;
    if v_doc is not null then perform public.titulo_guia_origem(new.titulo_id, v_doc); end if;
  end if;
  return new;
end $$;
create or replace trigger guia_origem after insert on public.titulos_anexos for each row execute function public.anexo_guia_origem();
revoke execute on function public.titulo_guia_origem(bigint, bigint) from public, anon, authenticated;
revoke execute on function public.anexo_guia_origem() from public, anon, authenticated;
-- guias já lançadas pela rotina, e o DAS de 11/2026 da NOX 37 (lançado por pessoa e conferido com a guia)
do $$ declare x record; begin
  for x in select a.titulo_id, max(d.id) doc from public.titulos_anexos a join public.documentos_contabeis d on coalesce(d.nome_padrao, d.nome_original) = a.nome where a.tipo = 'pagar' and a.criado_por is null group by 1
           union select t.id, d.id from public.titulos_pagar t join public.documentos_contabeis d on d.nome_padrao = 'NOX37_2026-11_DAS_VENC-21-12.pdf' where t.empresa_id = 2 and t.observacoes ilike '%conferido com a guia da contabilidade em 15/12/2026%' loop
    perform public.titulo_guia_origem(x.titulo_id, x.doc);
  end loop;
end $$;

-- Salvar a conta pela tela: passa a gravar também Pix, link, urgente e data estimada na edição
create or replace function public.salvar_titulo_pagar(p_titulo jsonb, p_rateio jsonb default null) returns bigint language plpgsql set search_path = public as $$
declare v_id bigint := nullif(p_titulo->>'id', '')::bigint; v_dados jsonb := p_titulo - 'id';
begin
  if v_id is null then
    insert into public.titulos_pagar select * from jsonb_populate_record(null::public.titulos_pagar,
      v_dados || jsonb_build_object('id', nextval(pg_get_serial_sequence('public.titulos_pagar', 'id')),
        'criado_em', now(), 'atualizado_em', now(), 'valor_pago', 0, 'saldo', coalesce(v_dados->'valor', '0'::jsonb), 'situacao', coalesce(v_dados->>'situacao', 'aberto')))
    returning id into v_id;
  else
    update public.titulos_pagar t set (empresa_id, fornecedor_id, documento, descricao, categoria_financeira_id, valor, data_emissao,
        data_competencia, data_vencimento, data_programada, conta_bancaria_id, forma_pagamento_id, codigo_barras, parcela, parcelas,
        observacoes, situacao, motivo_cancelamento, projecao, pix, link_pagamento, urgente, vencimento_estimado) =
      (select r.empresa_id, r.fornecedor_id, r.documento, r.descricao, r.categoria_financeira_id, r.valor, r.data_emissao,
        r.data_competencia, r.data_vencimento, r.data_programada, r.conta_bancaria_id, r.forma_pagamento_id, r.codigo_barras, r.parcela, r.parcelas,
        r.observacoes, coalesce(r.situacao, t.situacao), r.motivo_cancelamento, coalesce(r.projecao, t.projecao),
        r.pix, r.link_pagamento, coalesce(r.urgente, t.urgente), coalesce(r.vencimento_estimado, t.vencimento_estimado)
       from jsonb_populate_record(t, v_dados) r)
    where t.id = v_id;
    if not found then raise exception 'Título % não encontrado ou sem permissão', v_id; end if;
  end if;
  if p_rateio is not null then
    delete from public.titulos_pagar_rateio where titulo_id = v_id;
    insert into public.titulos_pagar_rateio (titulo_id, categoria_financeira_id, valor, observacao)
    select v_id, (x->>'categoria_financeira_id')::bigint, (x->>'valor')::numeric, x->>'observacao'
    from jsonb_array_elements(p_rateio) x where coalesce((x->>'valor')::numeric, 0) > 0;
  end if;
  return v_id;
end $$;
revoke execute on function public.salvar_titulo_pagar(jsonb, jsonb) from public, anon;
grant execute on function public.salvar_titulo_pagar(jsonb, jsonb) to authenticated;

revoke execute on function public.leitor_faturas_chave_guardar(bigint, text) from public, anon, authenticated;
revoke execute on function public.leitor_faturas_chave_ler(bigint) from public, anon, authenticated;
revoke execute on function public.fatura_email_receber(bigint, text, timestamptz, text, date, numeric, text, text, text) from public, anon, authenticated;
grant execute on function public.leitor_faturas_chave_guardar(bigint, text) to service_role;
grant execute on function public.leitor_faturas_chave_ler(bigint) to service_role;
grant execute on function public.fatura_email_receber(bigint, text, timestamptz, text, date, numeric, text, text, text) to service_role;

select public.ligar_auditoria('leitor_faturas');
select public.ligar_auditoria('faturas_email');
select public.ligar_tempo_real('leitor_faturas');
select public.ligar_tempo_real('faturas_email');
