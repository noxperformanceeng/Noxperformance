-- ==========================================================================
-- 260 · Vencimento do boleto conferido pelo sistema + notas de serviço (NFS-e) do portal nacional
-- Caso real (21/12): PC-00123 e PC-00143 com boleto vencendo no dia e o sistema mostrando janeiro. Sem a nota
-- eletrônica, o vencimento era calculado a partir do dia do lançamento, sem nenhum aviso de que era estimativa.
--
-- O que muda:
--   1. Código de barras manda: ao gravar o código do boleto num título, o vencimento passa a ser o do código
--      (só quando o código é válido e o valor é o mesmo do título).
--   2. "Vencimento estimado": boleto sem nota eletrônica e sem código de barras fica marcado, até alguém informar
--      o código ou acertar a data.
--   3. Trava do "sem NF": não fecha se o pedido cita um número de NF ou se há NF de serviço do fornecedor com o
--      mesmo valor (Paulo e Leila podem fechar mesmo assim).
--   4. Notas de serviço emitidas contra os dois CNPJs chegam sozinhas do portal nacional (função nfse-dfe, só consulta).
--   5. Prazo combinado × boleto: quando o vencimento real (nota eletrônica, código de barras ou data confirmada) vem 4 dias
--      ou mais antes do prazo da ordem de compra, ou com menos parcelas, abre um aviso para o financeiro e o comprador
--      pedirem a correção ao fornecedor. O vencimento continua sendo o do boleto. Não trava pagamento.
-- ==========================================================================

/* ---------- 1. Leitura do código do boleto (linha digitável de 47 dígitos ou código de barras de 44) ---------- */
create or replace function public.boleto_mod10(p text) returns int
language sql immutable set search_path = public as $$
  select ((10 - sum(case when d > 9 then d - 9 else d end) % 10) % 10)::int
    from (select substr(p, i, 1)::int * case when (length(p) - i) % 2 = 0 then 2 else 1 end d from generate_series(1, length(p)) i) x;
$$;

create or replace function public.boleto_ler(p_codigo text, out vencimento date, out valor numeric)
language plpgsql stable set search_path = public as $$
declare c text := regexp_replace(coalesce(p_codigo, ''), '\D', '', 'g'); b text; v_soma int; v_dv int; v_fator int;
begin
  if length(c) = 47 then
    if public.boleto_mod10(substr(c, 1, 9)) <> substr(c, 10, 1)::int or public.boleto_mod10(substr(c, 11, 10)) <> substr(c, 21, 1)::int
       or public.boleto_mod10(substr(c, 22, 10)) <> substr(c, 32, 1)::int then return; end if;
    b := substr(c, 1, 4) || substr(c, 33, 1) || substr(c, 34, 14) || substr(c, 5, 5) || substr(c, 11, 10) || substr(c, 22, 10);
  elsif length(c) = 44 and left(c, 1) <> '8' then b := c;
  else return; end if;                                   -- conta de consumo/tributo (começa com 8) não traz vencimento padrão
  select sum(substr(k, i, 1)::int * (2 + (43 - i) % 8)) into v_soma from (select substr(b, 1, 4) || substr(b, 6) k) x, generate_series(1, 43) i;
  v_dv := 11 - v_soma % 11; if v_dv in (0, 10, 11) then v_dv := 1; end if;
  if v_dv <> substr(b, 5, 1)::int then return; end if;
  valor := substr(b, 10, 10)::numeric / 100;
  v_fator := substr(b, 6, 4)::int;
  if v_fator >= 1000 then                                -- a Febraban reiniciou a contagem em 22/02/2025: vale a data mais perto de hoje
    vencimento := date '2025-02-22' + (v_fator - 1000);
    if abs(date '1997-10-07' + v_fator - current_date) < abs(vencimento - current_date) then vencimento := date '1997-10-07' + v_fator; end if;
  end if;
end $$;

revoke execute on function public.boleto_mod10(text), public.boleto_ler(text) from public, anon;
grant execute on function public.boleto_mod10(text), public.boleto_ler(text) to authenticated;   -- só cálculo, não lê tabela

alter table public.titulos_pagar add column if not exists vencimento_estimado boolean not null default false;
comment on column public.titulos_pagar.vencimento_estimado is 'Boleto com vencimento calculado pelo prazo, ainda não confirmado pelo código de barras, pela nota eletrônica ou por alguém (SQL 260)';

create or replace function public.titulos_vencimento_boleto() returns trigger
language plpgsql security definer set search_path = public as $$
declare b record; v_velho date;
begin
  new.vencimento_estimado := coalesce(new.vencimento_estimado, false);   -- telas que gravam o registro inteiro mandam vazio
  if tg_op = 'UPDATE' and new.data_vencimento is distinct from old.data_vencimento and auth.uid() is not null then
    new.vencimento_estimado := false;                    -- alguém acertou a data na tela
  end if;
  if nullif(new.codigo_barras, '') is not null and (tg_op = 'INSERT' or new.codigo_barras is distinct from old.codigo_barras or new.valor is distinct from old.valor)
     and new.situacao in ('aberto', 'programado') then
    select * into b from public.boleto_ler(new.codigo_barras);
    if b.vencimento is not null and abs(b.valor - new.valor) <= 0.02 then
      v_velho := new.data_vencimento;
      if v_velho is distinct from b.vencimento then
        if new.data_programada is not distinct from v_velho then new.data_programada := b.vencimento; end if;
        new.data_vencimento := b.vencimento;
        new.observacoes := concat_ws(' · ', nullif(new.observacoes, ''), 'VENCIMENTO DO BOLETO: ' || to_char(b.vencimento, 'DD/MM/YYYY') || ' (ESTAVA ' || to_char(v_velho, 'DD/MM/YYYY') || ')');
      end if;
      new.vencimento_estimado := false;
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.titulos_vencimento_boleto() from public, anon, authenticated;
create or replace trigger a_vencimento_boleto before insert or update of codigo_barras, data_vencimento, valor on public.titulos_pagar
  for each row execute function public.titulos_vencimento_boleto();

/* ---------- 4. Notas de serviço (NFS-e) do portal nacional ---------- */
create table if not exists public.nfse_entrada (
  id bigint generated by default as identity primary key,
  empresa_id int not null references public.empresas(id),
  chave text not null unique,
  nsu bigint not null,
  numero text not null,
  data_emissao date not null,
  prestador_doc text,
  prestador_nome text,
  fornecedor_id bigint references public.fornecedores(id),
  valor_servico numeric(14,2) not null,
  valor_liquido numeric(14,2),
  descricao text,
  situacao text not null default 'autorizada' check (situacao in ('autorizada', 'cancelada')),
  pedido_compra_id bigint references public.pedidos_compra(id),
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create index if not exists nfse_entrada_prestador on public.nfse_entrada (empresa_id, prestador_doc);
create index if not exists nfse_entrada_fornecedor on public.nfse_entrada (fornecedor_id);
create index if not exists nfse_entrada_pedido on public.nfse_entrada (pedido_compra_id);
alter table public.nfse_entrada enable row level security;

create table if not exists public.nfse_controle (
  empresa_id int primary key references public.empresas(id),
  ultimo_nsu bigint not null default 0,
  consultado_em timestamptz,
  ultimo_ok_em timestamptz,
  ultimo_status text
);
alter table public.nfse_controle enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'nfse_entrada' and policyname = 'ler') then
    create policy ler on public.nfse_entrada for select to authenticated using ((select public.pode('notas')) or (select public.pode('pagar')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'nfse_controle' and policyname = 'ler') then
    create policy ler on public.nfse_controle for select to authenticated using ((select public.pode('notas')) or (select public.pode('pagar')));
  end if;
end $$;
revoke insert, update, delete, truncate on public.nfse_entrada, public.nfse_controle from anon, authenticated;
revoke select on public.nfse_entrada, public.nfse_controle from anon;

comment on table public.nfse_controle is 'Controle técnico da busca de NFS-e (última posição lida). Sem auditoria nem tempo real de propósito.';

-- Consulta ao portal (GET, endereço fixo) com o certificado A1 que já está no cofre
create or replace function public.nfse_get(p_empresa int, p_nsu bigint) returns table(status int, conteudo text)
language plpgsql security definer set search_path to 'public', 'extensions', 'vault' as $$
declare v_cert text; v_key text; v_cnpj text; r extensions.http_response;
begin
  select regexp_replace(cnpj, '\D', '', 'g') into v_cnpj from public.sefaz_certificados where empresa_id = p_empresa;
  select decrypted_secret into v_cert from vault.decrypted_secrets where name = 'sefaz_cert_pem_' || p_empresa;
  select decrypted_secret into v_key  from vault.decrypted_secrets where name = 'sefaz_key_pem_' || p_empresa;
  if v_cnpj is null or v_cert is null or v_key is null then raise exception 'Certificado (PEM) não encontrado para a empresa %', p_empresa; end if;
  perform extensions.http_reset_curlopt();
  begin
    perform extensions.http_set_curlopt('CURLOPT_SSLCERT_BLOB', v_cert);
    perform extensions.http_set_curlopt('CURLOPT_SSLKEY_BLOB', v_key);
    perform extensions.http_set_curlopt('CURLOPT_TIMEOUT', '20');
    r := extensions.http_get('https://adn.nfse.gov.br/contribuintes/DFe/' || greatest(p_nsu, 0) || '?cnpjConsulta=' || v_cnpj || '&lote=true');
  exception when others then
    perform extensions.http_reset_curlopt();
    raise;
  end;
  perform extensions.http_reset_curlopt();
  return query select r.status::int, r.content::text;
end $$;
revoke execute on function public.nfse_get(int, bigint) from public, anon, authenticated;
grant execute on function public.nfse_get(int, bigint) to service_role;

create or replace function public.nfse_registrar(p_empresa int, p_nsu bigint, p_nota jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare v_doc text := regexp_replace(coalesce(p_nota->>'prestador_doc', ''), '\D', '', 'g'); v_cnpj text; v_ped bigint; v_num text; v_nome text;
begin
  if p_nota->>'tipo' = 'cancelamento' then
    update public.nfse_entrada set situacao = 'cancelada', atualizado_em = now() where chave = p_nota->>'chave' and situacao <> 'cancelada'
      returning pedido_compra_id, numero, prestador_nome into v_ped, v_num, v_nome;
    if v_ped is not null then
      perform public.pc_evento(v_ped, 'nfse_cancelada', 'O fornecedor CANCELOU a NF de serviço ' || v_num || ' ligada a este pedido');
      insert into public.recados (de_id, para_id, texto, link, prazo)
      select a.id, c.nf_pendente_resp, 'NF DE SERVIÇO CANCELADA · nº ' || v_num || ' · ' || coalesce(v_nome, '') || ' · ela está ligada ao pedido ' || p.numero || '. Confira com o fornecedor antes de pagar.',
             'pages/compras/pedidos.html?abrir=' || p.id, (now() at time zone 'America/Sao_Paulo')::date
        from public.pedidos_compra p, public.compras_config c, (select id from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1) a
       where p.id = v_ped and c.id = 1 and c.nf_pendente_resp is not null;
    end if;
    return;
  end if;
  -- só nota em que a NOX é quem contratou o serviço (o portal também devolve as que a empresa emitir)
  select regexp_replace(cnpj, '\D', '', 'g') into v_cnpj from public.sefaz_certificados where empresa_id = p_empresa;
  if regexp_replace(coalesce(p_nota->>'tomador_doc', ''), '\D', '', 'g') is distinct from v_cnpj then return; end if;
  insert into public.nfse_entrada (empresa_id, chave, nsu, numero, data_emissao, prestador_doc, prestador_nome, fornecedor_id, valor_servico, valor_liquido, descricao)
  values (p_empresa, p_nota->>'chave', p_nsu, p_nota->>'numero', (p_nota->>'data_emissao')::date, v_doc, upper(p_nota->>'prestador_nome'),
    (select f.id from public.fornecedores f where v_doc <> '' and regexp_replace(coalesce(f.cnpj, ''), '\D', '', 'g') = v_doc order by (f.situacao = 'ativo') desc, f.id limit 1),
    (p_nota->>'valor_servico')::numeric, (p_nota->>'valor_liquido')::numeric, left(p_nota->>'descricao', 2000))
  on conflict (chave) do nothing;
end $$;
revoke execute on function public.nfse_registrar(int, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.nfse_registrar(int, bigint, jsonb) to service_role;

-- NF de serviço livre, do mesmo fornecedor e CNPJ da NOX, com o valor do material conferido (interna)
create or replace function public.nfse_do_pedido(p_pedido bigint, p_itens jsonb) returns setof public.nfse_entrada
language sql stable security definer set search_path = public as $$
  select n.* from public.pedidos_compra p join public.fornecedores f on f.id = p.fornecedor_id
    join public.nfse_entrada n on n.empresa_id = p.empresa_id and n.situacao = 'autorizada' and n.pedido_compra_id is null
         and n.prestador_doc <> '' and n.prestador_doc = regexp_replace(coalesce(f.cnpj, ''), '\D', '', 'g')
   where p.id = p_pedido and n.data_emissao >= p.data_pedido - 60
     and abs(n.valor_servico - public.pc_valor_itens(p.id, p_itens)) <= 0.05
   order by abs(n.data_emissao - p.data_pedido), n.id;
$$;
revoke execute on function public.nfse_do_pedido(bigint, jsonb) from public, anon, authenticated;

create or replace function public.pc_nf_citada(p_pedido bigint) returns text
language sql stable security definer set search_path = public as $$
  select nullif(replace((regexp_match(regexp_replace(upper(concat_ws(' | ', cotacao_dispensa_pedido->>'motivo', observacoes, observacoes_internas)), 'SEM\s+NF', '', 'g'),
    -- "NF 33", "NF-E Nº 55", "NFS 12", "NF DE SERVIÇO 88", "NOTA FISCAL 1.234"; não confunde com prazo ("NF 30 DIAS", "NF 30/60")
    '\m(?:NOTA\s+FISCAL|NF)(?:[- ]?S?[- ]?E|S)?(?:\s+DE\s+SERVI[CÇ]O)?\s*(?:N[º°O.]*\s*)?[:#]?\s*(?![\d.]*\s*(?:/|DIAS?\M|DDL|DD\M))(\d[\d.]*)\M'))[1], '.', ''), '')
    from public.pedidos_compra where id = p_pedido;
$$;
revoke execute on function public.pc_nf_citada(bigint) from public, anon, authenticated;

-- Tela Contas a pagar › NF pendentes: qual NF de serviço serve para cada material conferido
create or replace function public.nfse_sugestoes() returns table(chegada_id bigint, nfse_id bigint, numero text, data_emissao date, valor numeric)
language sql stable security definer set search_path = public as $$
  select distinct on (c.id) c.id, n.id, n.numero, n.data_emissao, n.valor_servico
    from public.almox_chegadas c cross join lateral public.nfse_do_pedido(c.pedido_id, c.itens) n
   where (select public.pode('pagar', 'criar')) and c.conferencia_em is not null and c.conferido_em is null
   order by c.id, abs(n.data_emissao - (c.conferencia_em at time zone 'America/Sao_Paulo')::date), n.id;
$$;
revoke execute on function public.nfse_sugestoes() from public, anon;
grant execute on function public.nfse_sugestoes() to authenticated;

create or replace function public.nfse_vincular(p_chegada bigint, p_nfse bigint) returns void
language plpgsql security definer set search_path = public as $$
declare c public.almox_chegadas; n public.nfse_entrada; v_rec bigint;
begin
  if not (select public.pode('pagar', 'criar')) then raise exception 'Só o financeiro vincula a NF de serviço'; end if;
  select * into c from public.almox_chegadas where id = p_chegada for update;
  if c.id is null then raise exception 'Recebimento não encontrado'; end if;
  perform 1 from public.nfse_entrada where id = p_nfse for update;
  select * into n from public.nfse_do_pedido(c.pedido_id, c.itens) x where x.id = p_nfse;
  if n.id is null then raise exception 'Esta NF de serviço não serve para o pedido (outro fornecedor ou CNPJ, valor diferente, cancelada ou já usada)'; end if;
  v_rec := public.almox_postar(c.id, null, null, jsonb_build_object('numero', n.numero, 'data_emissao', n.data_emissao));
  update public.pedidos_compra_recebimentos set observacao = 'NF DE SERVIÇO DO PORTAL NACIONAL · CHAVE ' || n.chave where id = v_rec;
  update public.nfse_entrada set pedido_compra_id = c.pedido_id, atualizado_em = now() where id = n.id;
  perform public.pc_evento(c.pedido_id, 'nfse_vinculada', 'NF de serviço ' || n.numero || ' de ' || to_char(n.data_emissao, 'DD/MM/YYYY') || ' vinculada (portal nacional)', jsonb_build_object('nfse_id', n.id));
end $$;
revoke execute on function public.nfse_vincular(bigint, bigint) from public, anon;
grant execute on function public.nfse_vincular(bigint, bigint) to authenticated;

/* ---------- 3. Trava do "fechar sem NF" (função do SQL 252 + os dois sinais) ---------- */
CREATE OR REPLACE FUNCTION public.almox_nf_cobranca(p_chegada bigint, p_acao text, p_data date DEFAULT NULL::date, p_texto text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare c public.almox_chegadas; p public.pedidos_compra; v_txt text := upper(trim(coalesce(p_texto, ''))); v_quem text; v_para uuid; v_forn text;
        v_hoje date := (now() at time zone 'America/Sao_Paulo')::date; v_dias int; v_libera timestamptz; v_ok timestamptz; v_cit text; v_nfse text;
begin
  if not (select public.pode('pagar', 'criar')) then raise exception 'Só o financeiro registra a cobrança da NF'; end if;
  select * into c from public.almox_chegadas where id = p_chegada for update;
  if c.id is null then raise exception 'Recebimento não encontrado'; end if;
  if c.conferido_em is not null then raise exception 'Esta entrada já foi resolvida'; end if;
  if c.conferencia_em is null then raise exception 'O material ainda não foi conferido'; end if;
  select * into p from public.pedidos_compra where id = c.pedido_id;
  select coalesce(nullif(nome_fantasia, ''), nome) into v_forn from public.fornecedores where id = p.fornecedor_id;
  select nome into v_quem from public.usuarios where id = auth.uid();
  if p_acao = 'cobrado' then
    if v_txt = '' then raise exception 'Escreva com quem falou e o que o fornecedor disse'; end if;
    if p_data is null or p_data < v_hoje then raise exception 'Informe até quando o fornecedor prometeu mandar a NF (hoje ou depois)'; end if;
    update public.almox_chegadas set nf_cobrado_em = now(), nf_cobrado_por = auth.uid(), nf_prometida_ate = p_data,
        nf_obs = concat_ws(E'\n', nf_obs, to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI') || ' · ' || coalesce(v_quem, '') || ': COBRADO · PROMETEU ATÉ ' || to_char(p_data, 'DD/MM') || ' · ' || v_txt)
     where id = c.id;
    update public.recados set feito_em = now() where feito_em is null and link = 'pages/financeiro/contas-pagar.html?nfpend=' || c.id;
    perform public.pc_evento(p.id, 'nf_cobrada', 'NF cobrada do fornecedor por ' || coalesce(v_quem, '') || ' · prometida até ' || to_char(p_data, 'DD/MM/YYYY') || ' · ' || v_txt);
  elsif p_acao = 'pedir_comprador' then
    if v_txt = '' then raise exception 'Escreva o que o comprador deve fazer'; end if;
    v_para := coalesce(p.comprador_id, p.criado_por);
    if v_para is null or v_para = auth.uid() then raise exception 'Este pedido não tem comprador para avisar'; end if;
    insert into public.recados (de_id, para_id, texto, link, prazo)
    values (auth.uid(), v_para, 'COBRAR NF · ' || p.numero || ' · ' || coalesce(v_forn, '') || ' · o material já foi conferido e a NF não veio. ' || v_txt,
            'pages/compras/pedidos.html?abrir=' || p.id, v_hoje + 1);
    update public.almox_chegadas set nf_obs = concat_ws(E'\n', nf_obs, to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI') || ' · ' || coalesce(v_quem, '') || ': PEDIU AO COMPRADOR · ' || v_txt)
     where id = c.id;
    perform public.pc_evento(p.id, 'nf_cobrada', coalesce(v_quem, '') || ' pediu ao comprador para cobrar a NF · ' || v_txt);
  elsif p_acao = 'sem_nf' then
    if length(v_txt) < 10 then raise exception 'Explique por que fica sem NF (ex.: fornecedor confirmou que não emite, compra de pessoa física)'; end if;
    if not public.eh_admin() and not coalesce(p.sem_nf_declarado, false) then
      select coalesce(nf_pendente_dias, 1) into v_dias from public.compras_config where id = 1;
      v_libera := c.conferencia_em + make_interval(days => coalesce(v_dias, 1));
      if now() < v_libera then
        raise exception 'Ainda não dá para fechar sem NF: a regra é esperar % dia(s) depois da conferência (libera em %). Até lá, cobre o fornecedor.',
          coalesce(v_dias, 1), to_char(v_libera at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI');
      end if;
      select ultimo_ok_em into v_ok from public.sefaz_dfe_controle where empresa_id = p.empresa_id;
      if v_ok is null or v_ok < c.conferencia_em then
        raise exception 'Ainda não dá para fechar sem NF: a busca de notas na SEFAZ desta empresa não rodou com sucesso depois da conferência (última busca boa: %). A nota pode estar lá. Tente mais tarde ou peça ao Paulo ou à Leila.',
          coalesce(to_char(v_ok at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI'), 'nunca');
      end if;
    end if;
    -- SQL 260: não fecha "sem NF" quando há sinal de que a nota existe (Paulo e Leila podem fechar mesmo assim)
    if not public.eh_admin() then
      select ultimo_ok_em into v_ok from public.nfse_controle where empresa_id = p.empresa_id;
      if not coalesce(p.sem_nf_declarado, false) and (v_ok is null or v_ok < c.conferencia_em) then
        raise exception 'Ainda não dá para fechar sem NF: a busca de notas de serviço desta empresa não rodou com sucesso depois da conferência (última busca boa: %). Tente mais tarde ou peça ao Paulo ou à Leila.',
          coalesce(to_char(v_ok at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI'), 'nunca');
      end if;
      select 'nº ' || n.numero || ' de ' || to_char(n.data_emissao, 'DD/MM/YYYY') into v_nfse from public.nfse_do_pedido(p.id, c.itens) n limit 1;
      if v_nfse is not null then
        raise exception 'Este fornecedor emitiu a NF de serviço % com o valor deste pedido. Use o botão "Usar NF de serviço" em vez de fechar sem NF.', v_nfse;
      end if;
      v_cit := public.pc_nf_citada(p.id);
      if v_cit is not null then
        raise exception 'O pedido % cita a NF %: então a nota existe. Vincule a NF (XML ou PDF) em vez de fechar sem NF. Se a citação estiver errada, peça ao Paulo ou à Leila.', p.numero, v_cit;
      end if;
    end if;
    perform public.almox_postar(c.id, null, v_txt || ' (DECIDIDO POR ' || coalesce(v_quem, '') || ')');
    perform public.pc_evento(p.id, 'sem_nf', 'Fechado SEM NF por ' || coalesce(v_quem, '') || ': ' || v_txt || ' · estoque atualizado');
  else raise exception 'Ação desconhecida'; end if;
end $function$;

CREATE OR REPLACE FUNCTION public.almox_conferir(p_chegada bigint, p_itens jsonb, p_destinos jsonb, p_nfe bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare c public.almox_chegadas; p public.pedidos_compra; v_itens jsonb; v_rec bigint;
begin
  if not public.almox_pode_receber() then raise exception 'Sem permissão para conferir'; end if;
  select * into c from public.almox_chegadas where id = p_chegada for update;
  if c.id is null then raise exception 'Chegada não encontrada'; end if;
  if c.conferido_em is not null or c.conferencia_em is not null then raise exception 'Este material já foi conferido'; end if;
  select * into p from public.pedidos_compra where id = c.pedido_id;
  if p.situacao not in ('aprovado', 'enviado', 'recebido_parcial') then raise exception 'O pedido % não está aguardando entrega', p.numero; end if;
  select coalesce(jsonb_agg(jsonb_build_object('item_id', r.item_id, 'quantidade', r.quantidade)), '[]') into v_itens
    from jsonb_to_recordset(coalesce(p_itens, '[]')) r(item_id bigint, quantidade numeric)
    join public.pedidos_compra_itens i on i.id = r.item_id and i.pedido_id = p.id
   where r.quantidade > 0;
  if jsonb_array_length(v_itens) = 0 then raise exception 'Informe a quantidade recebida de pelo menos um item'; end if;
  update public.almox_chegadas set conferencia_em = now(), conferencia_por = auth.uid(), itens = v_itens, destinos = coalesce(p_destinos, '[]')
   where id = c.id;
  if p_nfe is not null then
    v_rec := public.almox_postar(c.id, p_nfe, null);
    perform public.pc_evento(p.id, 'conferido', 'Material conferido e NF vinculada pelo almoxarifado · estoque atualizado', jsonb_build_object('chegada_id', c.id, 'nfe_id', p_nfe));
    return jsonb_build_object('situacao', 'entrada', 'recebimento_id', v_rec);
  -- SQL 260: "fornecedor não emite NF" na OC não vale se o pedido cita uma NF ou se há NF de serviço com este valor (vai para NF pendentes)
  elsif p.sem_nf_declarado and public.pc_nf_citada(p.id) is null and not exists (select 1 from public.nfse_do_pedido(p.id, v_itens)) then
    v_rec := public.almox_postar(c.id, null, 'FORNECEDOR NÃO EMITE NF (DECLARADO NA OC)' || coalesce(': ' || p.sem_nf_motivo, ''));
    perform public.pc_evento(p.id, 'conferido', 'Material conferido · OC sem NF (fornecedor não emite) · estoque atualizado', jsonb_build_object('chegada_id', c.id));
    return jsonb_build_object('situacao', 'entrada_sem_nf', 'recebimento_id', v_rec);
  end if;
  perform public.pc_evento(p.id, 'conferido', 'Material conferido no almoxarifado · aguardando a NF para dar entrada no estoque', jsonb_build_object('chegada_id', c.id));
  return jsonb_build_object('situacao', 'aguardando_nf');
end $function$;

/* ---------- 2. Lançamento no contas a pagar marca o vencimento estimado ---------- */
CREATE OR REPLACE FUNCTION public.pc_recebimento_lancar(p_rec bigint, p_parcelas jsonb DEFAULT NULL::jsonb, p_categoria bigint DEFAULT NULL::bigint)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r public.pedidos_compra_recebimentos; p public.pedidos_compra; v_parc jsonb; v_soma numeric; v_n int; v_i int := 0; x jsonb; v_tid bigint;
        v_cats jsonb; v_ncat int; v_item_tot numeric; v_c record; v_acum numeric; v_parte numeric; v_k int; v_sem_nf boolean; v_doc text; v_boleto boolean;
begin
  if not (select public.pode('pagar', 'criar')) then raise exception 'Sem permissão no contas a pagar'; end if;
  select * into r from public.pedidos_compra_recebimentos where id = p_rec for update;
  if r.id is null then raise exception 'Entrada não encontrada'; end if;
  if r.situacao_financeiro = 'lancado' then raise exception 'Esta NF já foi lançada no contas a pagar'; end if;
  if r.situacao_financeiro = 'devolvido' then raise exception 'Esta NF foi devolvida: espere compras/almoxarifado reenviar'; end if;
  if exists (select 1 from public.pc_recebimento_duplicados(p_rec) d where d.motivo = 'mesma_nf') then
    raise exception 'A NF % deste fornecedor já está no contas a pagar (títulos nº %). Lançar de novo duplica a cobrança. Se for regularização de NF já lançada, use "Já lançada no financeiro".',
      r.nf_numero, (select string_agg(d.titulo_id::text, ', ') from public.pc_recebimento_duplicados(p_rec) d where d.motivo = 'mesma_nf');
  end if;
  select * into p from public.pedidos_compra where id = r.pedido_id;
  v_sem_nf := r.nf_numero = 'SEM NF';
  select coalesce(bool_or(f.exige_codigo), false) into v_boleto from public.formas_pagamento f where f.id = p.forma_pagamento_id;
  v_doc := case when v_sem_nf then 'Pedido ' || p.numero else 'NF ' || r.nf_numero end;
  v_parc := case when jsonb_array_length(coalesce(p_parcelas, '[]')) > 0 then p_parcelas else r.parcelas end;
  select coalesce(sum(round((y->>'valor')::numeric, 2)), 0), count(*) into v_soma, v_n from jsonb_array_elements(coalesce(v_parc, '[]')) y;
  if v_n = 0 then raise exception 'Informe as parcelas'; end if;
  if exists (select 1 from jsonb_array_elements(v_parc) y where nullif(y->>'vencimento', '') is null) then raise exception 'Parcela sem vencimento'; end if;
  if abs(v_soma - r.valor_nf) > 0.01 then raise exception 'Soma das parcelas (%) diferente do valor da NF (%)', v_soma, r.valor_nf; end if;
  -- tira a previsão desta entrada
  delete from public.titulos_pagar where origem = 'pedido_compra' and projecao and coalesce(valor_pago, 0) = 0
     and origem_ref->>'recebimento_id' = p_rec::text;
  -- categorias dos itens recebidos (rateio quando houver mais de uma)
  select coalesce(jsonb_agg(jsonb_build_object('c', c, 'v', v)), '[]'), count(*) into v_cats, v_ncat from (
    select coalesce(i.categoria_financeira_id, pr.categoria_financeira_id) c, sum(round((i.valor_total + i.valor_ipi) * (q.quantidade / i.quantidade), 2)) v
    from jsonb_to_recordset(coalesce(r.itens, '[]')) q(item_id bigint, quantidade numeric)
    join public.pedidos_compra_itens i on i.id = q.item_id and i.pedido_id = r.pedido_id
    left join public.produtos pr on pr.id = i.produto_id
    where q.quantidade > 0 group by 1) s;
  select coalesce(sum((e->>'v')::numeric), 0) into v_item_tot from jsonb_array_elements(v_cats) e;
  for x in select * from jsonb_array_elements(v_parc) loop
    v_i := v_i + 1;
    insert into public.titulos_pagar (empresa_id, fornecedor_id, documento, descricao, categoria_financeira_id, valor, data_emissao, data_vencimento,
      data_programada, conta_bancaria_id, forma_pagamento_id, codigo_barras, parcela, parcelas, origem, origem_ref, projecao, pedido_compra_id, situacao, valor_pago, saldo, vencimento_estimado)
    values (p.empresa_id, p.fornecedor_id, v_doc, case when v_sem_nf then v_doc || ' · sem NF' else v_doc || ' · ' || p.numero end,
      coalesce(p_categoria, case when v_ncat = 1 then ((v_cats->0)->>'c')::bigint end), round((x->>'valor')::numeric, 2),
      r.nf_data_emissao, (x->>'vencimento')::date, (x->>'vencimento')::date, p.conta_bancaria_id, p.forma_pagamento_id, nullif(x->>'codigo_barras', ''),
      v_i, v_n, 'pedido_compra', jsonb_build_object('pedido_compra', p.numero, 'recebimento_id', r.id, 'nf', r.nf_numero), false, p.id, 'aberto', 0, round((x->>'valor')::numeric, 2),
      -- SQL 260: boleto sem nota eletrônica (XML) e com a data calculada pelo prazo = vencimento ainda não confirmado
      v_boleto and r.nf_chave is null and nullif(x->>'codigo_barras', '') is null and (x->>'vencimento') is not distinct from (r.parcelas->(v_i - 1)->>'vencimento'))
    returning id into v_tid;
    if p_categoria is null and v_ncat > 1 and v_item_tot > 0 and not exists (select 1 from jsonb_array_elements(v_cats) e where e->>'c' is null) then
      v_acum := 0; v_k := 0;
      for v_c in select (e->>'c')::bigint c, (e->>'v')::numeric v from jsonb_array_elements(v_cats) e order by (e->>'v')::numeric loop
        v_k := v_k + 1;
        v_parte := case when v_k = v_ncat then round((x->>'valor')::numeric, 2) - v_acum else round((x->>'valor')::numeric * v_c.v / v_item_tot, 2) end;
        v_acum := v_acum + v_parte;
        insert into public.titulos_pagar_rateio (titulo_id, categoria_financeira_id, valor, observacao) values (v_tid, v_c.c, v_parte, p.numero);
      end loop;
    end if;
  end loop;
  update public.pedidos_compra_recebimentos set situacao_financeiro = 'lancado', parcelas = v_parc, lancado_por = auth.uid(), lancado_em = now() where id = p_rec;
  perform public.pc_evento(r.pedido_id, 'lancado_cp', v_doc || ' lançada no contas a pagar pelo financeiro · ' || v_n || ' parcela(s)', jsonb_build_object('recebimento_id', p_rec));
  return v_n;
end $function$;

-- Títulos em aberto que já estão com a data calculada pelo prazo: marca como estimados (não muda nenhuma data)
update public.titulos_pagar t set vencimento_estimado = true
  from public.pedidos_compra_recebimentos r, public.formas_pagamento f
 where t.origem = 'pedido_compra' and t.origem_ref->>'recebimento_id' = r.id::text and f.id = t.forma_pagamento_id and f.exige_codigo
   and not coalesce(t.projecao, false) and t.situacao in ('aberto', 'programado') and not t.vencimento_estimado
   and r.situacao_financeiro = 'lancado' and r.nf_chave is null and nullif(t.codigo_barras, '') is null
   and t.data_vencimento >= (now() at time zone 'America/Sao_Paulo')::date
   and t.data_vencimento::text = r.parcelas->(t.parcela - 1)->>'vencimento';

/* ---------- 5. Prazo combinado na ordem de compra × vencimento que o fornecedor emitiu ---------- */
create table if not exists public.pc_prazo_divergencias (
  id bigint generated by default as identity primary key,
  recebimento_id bigint not null unique references public.pedidos_compra_recebimentos(id) on delete cascade,
  pedido_id bigint not null references public.pedidos_compra(id),
  combinado int[] not null,
  base date not null,
  base_nf boolean not null,
  parcelas jsonb not null,
  dias_antes int not null,
  menos_parcelas boolean not null default false,
  situacao text not null default 'aberta' check (situacao in ('aberta', 'corrigida', 'aceita')),
  decisao text,
  decidido_por uuid references public.usuarios(id),
  decidido_em timestamptz,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
comment on column public.pc_prazo_divergencias.base is 'De onde o prazo é contado: emissão da nota; sem nota, a data do pedido (o fornecedor não fatura antes dela)';
create index if not exists pc_prazo_divergencias_pedido on public.pc_prazo_divergencias (pedido_id);
create index if not exists pc_prazo_divergencias_decidido on public.pc_prazo_divergencias (decidido_por);
alter table public.pc_prazo_divergencias enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'pc_prazo_divergencias' and policyname = 'ler') then
    create policy ler on public.pc_prazo_divergencias for select to authenticated using ((select public.pode('pagar')) or (select public.pode('compras')));
  end if;
end $$;
revoke insert, update, delete, truncate on public.pc_prazo_divergencias from anon, authenticated;
revoke select on public.pc_prazo_divergencias from anon;

create or replace function public.pc_prazo_conferir(p_rec bigint) returns void
language plpgsql security definer set search_path = public as $$
declare r public.pedidos_compra_recebimentos; p public.pedidos_compra; v_dias int[]; v_base date; v_nf boolean; v_parc jsonb; v_antes int; v_menos boolean;
        v_id bigint; v_sit text; v_txt text; v_forn text; v_de uuid; v_fin uuid; v_comp uuid; d record;
begin
  select * into r from public.pedidos_compra_recebimentos where id = p_rec;
  if r.id is null then return; end if;
  select * into p from public.pedidos_compra where id = r.pedido_id;
  if coalesce(p.pagamento_antecipado, false) or p.origem = 'tiny'
     or not exists (select 1 from public.formas_pagamento f where f.id = p.forma_pagamento_id and f.exige_codigo) then return; end if;
  select dias into v_dias from public.condicoes_pagamento where id = p.condicao_pagamento_id;
  if v_dias is null or cardinality(v_dias) = 0 then v_dias := p.prazo_livre_dias; end if;
  if v_dias is null or cardinality(v_dias) = 0 or (select max(x) from unnest(v_dias) x) = 0 then return; end if;   -- à vista ou sem prazo combinado
  v_nf := r.nf_numero <> 'SEM NF' and r.nf_data_emissao is not null;
  v_base := case when v_nf then r.nf_data_emissao else p.data_pedido end;
  -- vencimento confirmado de cada parcela: o do título; antes de lançar, o da nota eletrônica
  select jsonb_agg(jsonb_build_object('parcela', x.n, 'combinado', v_base + v_dias[x.n::int], 'emitido', x.venc, 'dias', x.venc - v_base) order by x.n),
         max(v_base + v_dias[x.n::int] - x.venc)
    into v_parc, v_antes
    from (select q.n, coalesce((select t.data_vencimento from public.titulos_pagar t
                                 where t.origem = 'pedido_compra' and t.origem_ref->>'recebimento_id' = r.id::text and t.parcela = q.n
                                   and not coalesce(t.projecao, false) and t.situacao <> 'cancelado' and not t.vencimento_estimado limit 1),
                               case when r.nf_chave is not null and r.situacao_financeiro <> 'lancado' then (q.v->>'vencimento')::date end) venc
            from jsonb_array_elements(coalesce(r.parcelas, '[]')) with ordinality q(v, n)) x
   where x.venc is not null and x.n <= cardinality(v_dias);
  if v_parc is null then return; end if;
  v_menos := r.nf_chave is not null and jsonb_array_length(r.parcelas) < cardinality(v_dias);
  select id, situacao into v_id, v_sit from public.pc_prazo_divergencias where recebimento_id = r.id;

  if coalesce(v_antes, 0) < 4 and not v_menos then       -- até 3 dias: fim de semana e arredondamento do banco
    if v_sit = 'aberta' then
      update public.pc_prazo_divergencias set situacao = 'corrigida', parcelas = v_parc, dias_antes = greatest(coalesce(v_antes, 0), 0), atualizado_em = now() where id = v_id;
      update public.recados set feito_em = now() where feito_em is null and link in ('pages/financeiro/contas-pagar.html?prazo=' || v_id, 'pages/compras/pedidos.html?abrir=' || p.id || '&prazo=' || v_id);
      perform public.pc_evento(p.id, 'prazo_corrigido', 'Vencimentos agora batem com o prazo combinado (' || array_to_string(v_dias, '/') || ' dias)');
    end if;
    return;
  end if;
  if v_sit = 'aceita' then return; end if;                -- alguém já decidiu aceitar

  insert into public.pc_prazo_divergencias (recebimento_id, pedido_id, combinado, base, base_nf, parcelas, dias_antes, menos_parcelas)
  values (r.id, p.id, v_dias, v_base, v_nf, v_parc, greatest(coalesce(v_antes, 0), 0), v_menos)
  on conflict (recebimento_id) do update set combinado = excluded.combinado, base = excluded.base, base_nf = excluded.base_nf, parcelas = excluded.parcelas,
    dias_antes = excluded.dias_antes, menos_parcelas = excluded.menos_parcelas, situacao = 'aberta', atualizado_em = now()
  returning id into v_id;
  select coalesce(nullif(nome_fantasia, ''), nome) into v_forn from public.fornecedores where id = p.fornecedor_id;
  select string_agg((e->>'parcela') || 'ª: combinado ' || to_char((e->>'combinado')::date, 'DD/MM/YYYY') || ', boleto ' || to_char((e->>'emitido')::date, 'DD/MM/YYYY'), ' · ' order by (e->>'parcela')::int)
    into v_txt from jsonb_array_elements(v_parc) e;
  v_txt := 'PRAZO DIFERENTE DO COMBINADO · ' || p.numero || ' · ' || coalesce(v_forn, '') || ' · combinado ' || array_to_string(v_dias, '/') || ' dias'
    || case when v_nf then ' da emissão da nota (' else ' do pedido (' end || to_char(v_base, 'DD/MM/YYYY') || '). ' || v_txt
    || case when v_menos then ' · veio com ' || jsonb_array_length(r.parcelas) || ' parcela(s) em vez de ' || cardinality(v_dias) else '' end
    || '. Peça a correção ao fornecedor. Enquanto não corrigir, vale a data do boleto.';
  if v_sit is distinct from 'aberta' then perform public.pc_evento(p.id, 'prazo_divergente', v_txt); end if;
  select nf_pendente_resp into v_fin from public.compras_config where id = 1;
  select id into v_comp from public.usuarios where id = p.comprador_id and ativo and id is distinct from v_fin;
  select id into v_de from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1;
  for d in select * from (values (v_fin, 'pages/financeiro/contas-pagar.html?prazo=' || v_id), (v_comp, 'pages/compras/pedidos.html?abrir=' || p.id || '&prazo=' || v_id)) x(para, link) where x.para is not null loop
    update public.recados set texto = v_txt where para_id = d.para and feito_em is null and link = d.link;
    if not found and (v_sit is distinct from 'aberta') then
      insert into public.recados (de_id, para_id, texto, link, prazo) values (coalesce(v_de, d.para), d.para, v_txt, d.link, (now() at time zone 'America/Sao_Paulo')::date);
    end if;
  end loop;
end $$;
revoke execute on function public.pc_prazo_conferir(bigint) from public, anon, authenticated;

create or replace function public.titulos_prazo_conferir() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    perform public.pc_prazo_conferir((new.origem_ref->>'recebimento_id')::bigint);
  exception when others then raise warning 'Conferência do prazo não rodou (título %): %', new.id, sqlerrm;   -- nunca impede lançar ou corrigir a conta
  end;
  return null;
end $$;
revoke execute on function public.titulos_prazo_conferir() from public, anon, authenticated;
create or replace trigger prazo_combinado_ins after insert on public.titulos_pagar for each row
  when (new.origem = 'pedido_compra' and new.origem_ref ? 'recebimento_id') execute function public.titulos_prazo_conferir();
create or replace trigger prazo_combinado_upd after update on public.titulos_pagar for each row
  when (new.origem = 'pedido_compra' and new.origem_ref ? 'recebimento_id'
        and (new.data_vencimento is distinct from old.data_vencimento or new.vencimento_estimado is distinct from old.vencimento_estimado))
  execute function public.titulos_prazo_conferir();

create or replace function public.pc_prazo_aceitar(p_id bigint, p_motivo text) returns void
language plpgsql security definer set search_path = public as $$
declare v public.pc_prazo_divergencias; v_txt text := upper(trim(coalesce(p_motivo, '')));
begin
  if not (select public.pode('pagar', 'criar')) then raise exception 'Só o financeiro encerra o aviso de prazo'; end if;
  if length(v_txt) < 5 then raise exception 'Escreva o que ficou combinado com o fornecedor'; end if;
  update public.pc_prazo_divergencias set situacao = 'aceita', decisao = v_txt, decidido_por = auth.uid(), decidido_em = now(), atualizado_em = now()
   where id = p_id and situacao = 'aberta' returning * into v;
  if v.id is null then raise exception 'Este aviso já foi encerrado'; end if;
  update public.recados set feito_em = now() where feito_em is null and link in ('pages/financeiro/contas-pagar.html?prazo=' || v.id, 'pages/compras/pedidos.html?abrir=' || v.pedido_id || '&prazo=' || v.id);
  perform public.pc_evento(v.pedido_id, 'prazo_aceito', 'Prazo diferente do combinado foi aceito: ' || v_txt);
end $$;
revoke execute on function public.pc_prazo_aceitar(bigint, text) from public, anon;
grant execute on function public.pc_prazo_aceitar(bigint, text) to authenticated;

do $$ begin
  if not exists (select 1 from cron.job where jobname = 'nox-nfse-dfe') then
    perform cron.schedule('nox-nfse-dfe', '50 10,16,20 * * *', $c$select public.integracao_disparar('nfse-dfe', '{}'::jsonb)$c$);   -- 7h50, 13h50 e 17h50
  end if;
end $$;

select public.ligar_auditoria('nfse_entrada');
select public.ligar_tempo_real('nfse_entrada');
select public.ligar_auditoria('pc_prazo_divergencias');
select public.ligar_tempo_real('pc_prazo_divergencias');
