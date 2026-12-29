-- =====================================================================
-- 275 · Boletos que chegam por e-mail, anexados sozinhos
--  · Uma vez por dia o sistema lê os boletos em PDF do e-mail da NOX (o do financeiro chega lá encaminhado) e acha a
--    conta certa: mesmo fornecedor, mesma empresa, mesmo valor (diferença de até 2 centavos) e mesmo vencimento.
--  · Achou: anexa o PDF e grava o código de barras na conta. Um boleto que paga duas contas da mesma nota entra nas duas.
--  · Só anexa se quem recebe for o fornecedor ou um recebedor já conhecido dele. Fora disso, valor diferente, banco fora do
--    costume, duas contas iguais ou conta que já tem outro boleto: nada muda e o boleto vai para a lista "conferir".
--  · Boleto sem conta no sistema NÃO vira conta a pagar: só avisa (regra do Paulo).
--  · Conta já paga não é alterada. O mesmo boleto repetido é reconhecido pelo código de barras.
--  · Não paga nada, não muda valor de conta e não cria conta.
--  · Nasce DESLIGADO: só começa quando o administrador gerar o script (Integrações) e instalar no Google.
--  Para desligar depois: update public.leitor_boletos set situacao = 'desligado';
-- =====================================================================

create table if not exists public.leitor_boletos (
  id               smallint primary key default 1 check (id = 1),
  situacao         text not null default 'desligado' check (situacao in ('desligado', 'aguardando', 'ativo')),
  chave_gerada_em  timestamptz,
  chave_gerada_por uuid,
  ultima_conexao   timestamptz,
  ultimo_status    text,
  atualizado_em    timestamptz not null default now()
);
insert into public.leitor_boletos (id) values (1) on conflict (id) do nothing;

-- E-mails já lidos (não lê duas vezes)
create table if not exists public.boletos_email_mensagens (
  id           bigint generated always as identity primary key,
  mensagem_id  text not null unique,
  recebido_em  timestamptz not null,
  remetente    text,
  assunto      text,
  pdfs         int not null default 0,
  boletos      int not null default 0,
  com_senha    int not null default 0,
  criado_em    timestamptz not null default now()
);

-- Um registro por boleto (código de barras)
create table if not exists public.boletos_email (
  id            bigint generated always as identity primary key,
  linha         text not null unique check (linha ~ '^\d{47}$'),
  valor         numeric(14,2) not null check (valor > 0),
  vencimento    date not null,
  empresa_id    bigint references public.empresas(id),
  cnpjs         text[] not null default '{}',      -- quem aparece no boleto além da NOX
  numeros       text[] not null default '{}',      -- números do texto, para reconhecer a nota
  problema      text,                               -- achado na leitura (remetente reprovado, sem CNPJ)
  mensagem_id   text not null,
  recebido_em   timestamptz not null,
  remetente     text,
  arquivo       text,
  caminho       text not null,
  resultado     text not null default 'conferir' check (resultado in ('anexado', 'ja_tinha', 'paga', 'conferir', 'sem_conta')),
  detalhe       text,
  liberavel     boolean not null default false,    -- basta uma pessoa confirmar quem recebe
  fornecedor_id bigint references public.fornecedores(id),
  titulos       bigint[] not null default '{}',
  liberado_por  uuid references public.usuarios(id),   -- pessoa confirmou que o boleto é daquela conta
  resolvido_em  timestamptz,
  resolvido_por uuid references public.usuarios(id),
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create index if not exists boletos_email_aberto_idx on public.boletos_email (vencimento) where resultado in ('conferir', 'sem_conta') and resolvido_em is null;
create index if not exists boletos_email_fornecedor_idx on public.boletos_email (fornecedor_id);
create index if not exists boletos_email_empresa_idx on public.boletos_email (empresa_id);

alter table public.leitor_boletos enable row level security;
alter table public.boletos_email_mensagens enable row level security;
alter table public.boletos_email enable row level security;
revoke all on public.leitor_boletos, public.boletos_email_mensagens, public.boletos_email from anon;
revoke insert, update, delete, truncate on public.leitor_boletos, public.boletos_email_mensagens, public.boletos_email from authenticated;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'leitor_boletos' and policyname = 'leitor_boletos_ver') then
    create policy leitor_boletos_ver on public.leitor_boletos for select to authenticated using ((select public.pode('integracoes', 'ver')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'boletos_email_mensagens' and policyname = 'boletos_email_mensagens_ver') then
    create policy boletos_email_mensagens_ver on public.boletos_email_mensagens for select to authenticated using ((select public.pode('integracoes', 'ver')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'boletos_email' and policyname = 'boletos_email_ver') then
    create policy boletos_email_ver on public.boletos_email for select to authenticated using ((select public.pode('pagar')));
  end if;
end $$;

-- Acha a conta do boleto. Só grava o código de barras quando tudo confere.
create or replace function public.boleto_email_avaliar(p_id bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.boletos_email; v_forn bigint[]; v_ids bigint[]; v_abertas int; v_pagas int; v_qtd int; v_res text; v_det text; v_estranho text; v_lib boolean := false; t record; v_f bigint;
begin
  perform pg_advisory_xact_lock(275);
  select * into b from public.boletos_email where id = p_id for update;
  if not found then raise exception 'Boleto não encontrado'; end if;
  if b.resolvido_em is not null or b.resultado not in ('conferir', 'sem_conta') then
    return jsonb_build_object('resultado', b.resultado, 'titulos', b.titulos); end if;

  -- fornecedor pelo CNPJ dele no boleto; se só aparecer o fundo de cobrança, pelos recebedores conhecidos
  select array_agg(f.id) into v_forn from public.fornecedores f where length(regexp_replace(coalesce(f.cnpj, ''), '\D', '', 'g')) = 14
     and left(regexp_replace(f.cnpj, '\D', '', 'g'), 8) in (select left(c, 8) from unnest(b.cnpjs) c);
  if v_forn is null then select array_agg(distinct a.fornecedor_id) into v_forn from public.fornecedores_apelidos a where a.documento = any (b.cnpjs) and a.fornecedor_id is not null; end if;
  if v_forn is not null then
    select string_agg(c, ', ') into v_estranho from unnest(b.cnpjs) c where not exists (select 1 from unnest(v_forn) f where public.fornecedor_eh_recebedor(f, c, null)); end if;

  if b.problema is not null and b.liberado_por is null then v_det := b.problema; v_lib := v_forn is not null;
  elsif v_forn is null then v_det := 'quem recebe não está no cadastro de fornecedores' || coalesce(' (CNPJ ' || nullif(array_to_string(b.cnpjs, ', '), '') || ')', '');
  elsif v_estranho is not null and b.liberado_por is null then v_det := 'aparece um CNPJ que não é do fornecedor nem de recebedor conhecido (' || v_estranho || ')'; v_lib := true;
  end if;

  if v_det is null then
    -- a conta já está com este código
    select array_agg(id), count(*) filter (where situacao = 'pago') into v_ids, v_pagas from public.titulos_pagar
     where situacao <> 'cancelado' and fornecedor_id = any (v_forn) and regexp_replace(coalesce(codigo_barras, ''), '\D', '', 'g') = b.linha;
    if v_ids is not null then v_res := case when v_pagas = cardinality(v_ids) then 'paga' else 'ja_tinha' end;
    else
      -- cada conta sozinha, ou contas da mesma nota e vencimento somadas; a data mais perto ganha e a nota escrita no boleto desempata
      with c as (
        select x.id, x.valor, x.situacao, x.valor_pago, x.data_vencimento, abs(x.data_vencimento - b.vencimento) dist, x.fornecedor_id, x.empresa_id,
               ltrim(regexp_replace(coalesce(x.origem_ref->>'nf', substring(x.documento from '\mNF\D{0,6}(\d+)'), substring(x.descricao from '\mNF\D{0,6}(\d+)'), ''), '\D', '', 'g'), '0') nf
          from public.titulos_pagar x
         where x.fornecedor_id = any (v_forn) and x.situacao in ('aberto', 'programado', 'pago') and not x.projecao and x.origem <> 'rh' and not coalesce(x.origem_ref ? 'fonte', false)
           and (b.empresa_id is null or x.empresa_id = b.empresa_id) and x.data_vencimento between b.vencimento - 4 and b.vencimento + 4
           and nullif(regexp_replace(coalesce(x.codigo_barras, ''), '\D', '', 'g'), '') is null
      ), g as (
        select array[id] ids, dist, nf from c where abs(valor - b.valor) <= 0.02
        union all
        select array_agg(id order by id), min(dist), nf from c where nf <> '' group by fornecedor_id, empresa_id, nf, data_vencimento having count(*) between 2 and 4 and abs(sum(valor) - b.valor) <= 0.02
      ), o as (select ids, rank() over (order by dist, (nf <> '' and nf = any (b.numeros)) desc) r from g)
      select count(*), (array_agg(ids[1]))[1:1] into v_qtd, v_ids from o where r = 1;
      if v_qtd = 1 then   -- refaz a escolha para trazer todas as contas do grupo
        with c as (
          select x.id, x.valor, x.data_vencimento, abs(x.data_vencimento - b.vencimento) dist, x.fornecedor_id, x.empresa_id,
                 ltrim(regexp_replace(coalesce(x.origem_ref->>'nf', substring(x.documento from '\mNF\D{0,6}(\d+)'), substring(x.descricao from '\mNF\D{0,6}(\d+)'), ''), '\D', '', 'g'), '0') nf
            from public.titulos_pagar x where x.id = v_ids[1]
        ) select case when abs(c.valor - b.valor) <= 0.02 then array[c.id] else (
            select array_agg(y.id order by y.id) from public.titulos_pagar y where y.fornecedor_id = c.fornecedor_id and y.empresa_id = c.empresa_id and y.data_vencimento = c.data_vencimento
               and y.situacao in ('aberto', 'programado', 'pago') and not y.projecao and y.origem <> 'rh' and not coalesce(y.origem_ref ? 'fonte', false)
               and nullif(regexp_replace(coalesce(y.codigo_barras, ''), '\D', '', 'g'), '') is null
               and ltrim(regexp_replace(coalesce(y.origem_ref->>'nf', substring(y.documento from '\mNF\D{0,6}(\d+)'), substring(y.descricao from '\mNF\D{0,6}(\d+)'), ''), '\D', '', 'g'), '0') = c.nf) end
          into v_ids from c;
        select count(*) filter (where situacao in ('aberto', 'programado') and valor_pago = 0), count(*) filter (where situacao = 'pago') into v_abertas, v_pagas from public.titulos_pagar where id = any (v_ids);
        if v_pagas = cardinality(v_ids) then v_res := 'paga';
        elsif v_abertas < cardinality(v_ids) then v_det := 'a conta já tem uma parte paga';
        elsif b.liberado_por is null and exists (select 1 from public.boletos_email h where h.fornecedor_id = any (v_forn) and h.id <> b.id and h.resultado in ('anexado', 'ja_tinha', 'paga'))
          and not exists (select 1 from public.boletos_email h where h.fornecedor_id = any (v_forn) and h.id <> b.id and h.resultado in ('anexado', 'ja_tinha', 'paga') and left(h.linha, 3) = left(b.linha, 3)) then
          v_det := 'o boleto é do banco ' || left(b.linha, 3) || ', diferente do que este fornecedor costuma usar. Confirme com o fornecedor antes de aceitar'; v_lib := true;
        else v_res := 'anexado'; end if;
      elsif v_qtd > 1 then v_ids := null; v_det := 'há ' || v_qtd || ' contas iguais (mesmo valor e vencimento) e o boleto não diz de qual nota é';
      else
        -- nada igual: há uma conta parecida perto dessa data?
        v_ids := null;
        select x.id, x.valor, x.situacao, x.codigo_barras into t from public.titulos_pagar x where x.fornecedor_id = any (v_forn) and x.situacao in ('aberto', 'programado', 'pago') and not x.projecao
           and (b.empresa_id is null or x.empresa_id = b.empresa_id) and x.data_vencimento between b.vencimento - 4 and b.vencimento + 4 and abs(x.valor - b.valor) <= greatest(x.valor * 0.15, 0.02)
         order by abs(x.valor - b.valor), abs(x.data_vencimento - b.vencimento), x.id limit 1;
        if found then
          v_ids := array[t.id];
          v_det := case when abs(t.valor - b.valor) <= 0.02 then 'a conta #' || t.id || ' já tem outro boleto'
            else 'o valor é diferente do da conta #' || t.id || ', que está com ' || public.reais_txt(t.valor) || case when t.situacao = 'pago' then ' e já foi paga' else '' end end;
        else v_res := 'sem_conta'; v_det := 'não achei conta deste fornecedor com esse valor e vencimento'; end if;
      end if;
    end if;
  end if;
  v_res := coalesce(v_res, 'conferir');
  if v_ids is not null then select fornecedor_id into v_f from public.titulos_pagar where id = v_ids[1]; else v_f := v_forn[1]; end if;

  if v_res = 'anexado' then
    update public.titulos_pagar set codigo_barras = b.linha,
           observacoes = case when cardinality(v_ids) = 1 then observacoes else concat_ws(' · ', nullif(observacoes, ''), 'UM BOLETO SÓ DE ' || public.reais_txt(b.valor) || ' PAGA AS CONTAS ' || (select string_agg('#' || i, ', ') from unnest(v_ids) i)) end
     where id = any (v_ids);
  end if;
  update public.boletos_email set resultado = v_res, detalhe = v_det, liberavel = v_lib, titulos = coalesce(v_ids, '{}'), fornecedor_id = v_f, atualizado_em = now()
   where id = b.id and (resultado, coalesce(detalhe, ''), liberavel, titulos, fornecedor_id) is distinct from (v_res, coalesce(v_det, ''), v_lib, coalesce(v_ids, '{}'), v_f);
  return jsonb_build_object('resultado', v_res, 'titulos', coalesce(v_ids, '{}'));
end $$;

-- Chegada de um boleto lido do e-mail (só o servidor chama)
create or replace function public.boleto_email_receber(p_linha text, p_mensagem text, p_recebido timestamptz, p_remetente text, p_arquivo text, p_caminho text,
  p_empresa bigint, p_cnpjs text[], p_numeros text[], p_problema text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare l record; v_id bigint;
begin
  select * into l from public.boleto_ler(p_linha);
  if l.vencimento is null or coalesce(l.valor, 0) <= 0 then raise exception 'Código de barras inválido'; end if;
  insert into public.boletos_email (linha, valor, vencimento, empresa_id, cnpjs, numeros, problema, mensagem_id, recebido_em, remetente, arquivo, caminho)
  values (p_linha, l.valor, l.vencimento, p_empresa, coalesce(p_cnpjs, '{}'), coalesce(p_numeros, '{}'), p_problema, p_mensagem, p_recebido, p_remetente, p_arquivo, p_caminho)
  on conflict (linha) do nothing returning id into v_id;
  if v_id is null then
    select id into v_id from public.boletos_email where linha = p_linha;
    return public.boleto_email_avaliar(v_id) || jsonb_build_object('id', v_id, 'repetido', true);
  end if;
  return public.boleto_email_avaliar(v_id) || jsonb_build_object('id', v_id);
end $$;

-- Decisão de uma pessoa: "é este mesmo" (tenta anexar de novo) ou "dispensar"
create or replace function public.boleto_email_decidir(p_id bigint, p_acao text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.pode('pagar', 'alterar') then raise exception 'Sem permissão no contas a pagar'; end if;
  if p_acao = 'dispensar' then
    update public.boletos_email set resolvido_em = now(), resolvido_por = auth.uid(), atualizado_em = now() where id = p_id and resultado in ('conferir', 'sem_conta') and resolvido_em is null;
    if not found then raise exception 'Este boleto já foi resolvido'; end if;
    return jsonb_build_object('resultado', 'dispensado');
  elsif p_acao = 'aceitar' then
    update public.boletos_email set liberado_por = auth.uid(), atualizado_em = now() where id = p_id and liberavel and resultado = 'conferir' and resolvido_em is null;
    if not found then raise exception 'Este boleto não pode ser aceito por aqui'; end if;
    return public.boleto_email_avaliar(p_id);
  end if;
  raise exception 'Ação desconhecida';
end $$;

-- Um recado só, que se atualiza e se fecha sozinho
create or replace function public.boletos_email_avisar() returns int
language plpgsql security definer set search_path = public as $$
declare u record; v_txt text; v_n int; v_novo timestamptz; v_de uuid; v_ult timestamptz; v_link text := 'pages/financeiro/contas-pagar.html?boletos=1';
begin
  select count(*), max(x.criado_em), string_agg(x.linha_txt, E'\n' order by x.ord) filter (where x.ord <= 12) into v_n, v_novo, v_txt from (
    select b.criado_em, row_number() over (order by b.vencimento, b.id) ord, to_char(b.vencimento, 'DD/MM') || ' · ' || coalesce(f.nome, b.remetente, 'sem fornecedor') || ' · ' || public.reais_txt(b.valor) || E'\n   ' || coalesce(b.detalhe, '') linha_txt
      from public.boletos_email b left join public.fornecedores f on f.id = b.fornecedor_id
     where b.resultado in ('conferir', 'sem_conta') and b.resolvido_em is null and b.vencimento >= current_date - 5) x;
  select id into v_de from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1;
  for u in select us.id from public.usuarios us where us.ativo and (us.perfil_id = 'admin' or (us.perfil_id = 'financeiro' and us.nome ilike 'daniel%')) loop
    if v_n = 0 then
      update public.recados set feito_em = now(), texto = texto || E'\n\nTudo resolvido em ' || to_char(current_date, 'DD/MM') || '.' where para_id = u.id and link = v_link and feito_em is null;
      continue;
    end if;
    update public.recados set texto = 'BOLETOS DO E-MAIL PARA CONFERIR: ' || v_n || E'\n\n' || left(v_txt, 1600) || E'\n\nNada foi alterado nas contas. Este recado se atualiza sozinho.' where para_id = u.id and link = v_link and feito_em is null;
    if not found then
      select max(feito_em) into v_ult from public.recados where para_id = u.id and link = v_link;
      if v_ult is null or v_novo > v_ult then
        insert into public.recados (de_id, para_id, texto, link, prazo) values (coalesce(v_de, u.id), u.id,
          'BOLETOS DO E-MAIL PARA CONFERIR: ' || v_n || E'\n\n' || left(v_txt, 1600) || E'\n\nNada foi alterado nas contas. Este recado se atualiza sozinho.', v_link, current_date);
      end if;
    end if;
  end loop;
  return v_n;
end $$;

revoke execute on function public.boleto_email_avaliar(bigint) from public, anon, authenticated;
revoke execute on function public.boleto_email_receber(text, text, timestamptz, text, text, text, bigint, text[], text[], text) from public, anon, authenticated;
revoke execute on function public.boletos_email_avisar() from public, anon, authenticated;
revoke execute on function public.boleto_email_decidir(bigint, text) from public, anon;
grant execute on function public.boleto_email_avaliar(bigint) to service_role;
grant execute on function public.boleto_email_receber(text, text, timestamptz, text, text, text, bigint, text[], text[], text) to service_role;
grant execute on function public.boletos_email_avisar() to service_role;
grant execute on function public.boleto_email_decidir(bigint, text) to authenticated;

select public.ligar_auditoria('leitor_boletos');
select public.ligar_auditoria('boletos_email');
select public.ligar_tempo_real('leitor_boletos');
select public.ligar_tempo_real('boletos_email');
