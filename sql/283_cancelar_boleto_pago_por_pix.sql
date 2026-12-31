-- =====================================================================
-- 283 · Boleto pago por Pix: o sistema pede o cancelamento e lê a resposta do fornecedor
--  · Quando o Pix ou a transferência aparece no extrato e a conta tinha boleto, ela entra na lista "boleto a cancelar".
--    Fornecedor que nunca cobrou por boleto sai da lista sozinho (e volta se um dia aparecer boleto dele).
--  · O sistema pede o cancelamento por e-mail (conta do financeiro, fila do SQL 276). Um e-mail por fornecedor, com todos
--    os boletos dele, e cobra de novo a cada 2 dias úteis, até 5 vezes.
--  · A resposta é lida de hora em hora pela IA (função boletos-email): cancelou → sai da lista; vai cancelar → espera 3 dias
--    úteis; pediu comprovante → responde sozinho com os dados do Pix e o comprovante
--    do banco em anexo, quando ele estiver na conta e o sistema já tiver conferido o valor; contestou → recado com o resumo, só nesse caso.
--  · Só fecha com resposta de e-mail confirmado como do fornecedor e com o trecho que prova guardado.
--  · Se o boleto for pago mesmo assim, inclusive depois de cancelado, avisa: possível pagamento em dobro.
--  · Pix pelo QR Code do próprio boleto fica de fora: esse já quita o boleto.
--  · Entra DESLIGADO: a lista aparece, mas nenhum e-mail ou recado sai até o master ligar na tela.
--  Para desligar: na lista (Contas a pagar), ou  update public.integracao_config set valor = 'nao' where chave = 'boletos_cancelar';
-- =====================================================================

insert into public.integracao_config (chave, valor) values ('boletos_cancelar', 'nao'), ('boletos_cancelar_desde', '2026-10-01') on conflict do nothing;

create table if not exists public.boletos_cancelar (
  id            bigint generated always as identity primary key,
  pagamento_id  bigint not null unique references public.pagamentos(id) on delete cascade,
  titulo_id     bigint not null references public.titulos_pagar(id) on delete cascade,
  fornecedor_id bigint not null references public.fornecedores(id),
  empresa_id    int not null references public.empresas(id),
  referencia    text not null,                -- como o fornecedor reconhece a conta: NF, pedido
  valor         numeric(14,2) not null,
  vencimento    date not null,
  pago_em       date not null,
  situacao      text not null default 'aberto' check (situacao in ('aberto', 'cancelado', 'dispensado', 'pago_dobro')),
  para          text,                         -- e-mail que vai receber o pedido; vazio = falta e-mail
  cobrancas     int not null default 0,
  ultima_cobranca timestamptz,
  proxima       date,
  pedido_id     bigint references public.boletos_pedidos(id) on delete set null,
  linha_dobro_id bigint references public.extrato_lancamentos(id) on delete set null,
  motivo        text,
  atencao       text,                         -- o que a IA não resolve sozinha; vazio = sem ninguém
  comprovantes  int not null default 0,       -- vezes que já mandamos os dados do pagamento
  resolvido_em  timestamptz,
  resolvido_por uuid,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create index if not exists boletos_cancelar_abertos on public.boletos_cancelar (fornecedor_id) where situacao in ('aberto', 'pago_dobro');
create index if not exists boletos_cancelar_titulo on public.boletos_cancelar (titulo_id);
alter table public.boletos_cancelar enable row level security;
revoke all on public.boletos_cancelar from anon;
revoke insert, update, delete, truncate on public.boletos_cancelar from authenticated;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'boletos_cancelar' and policyname = 'boletos_cancelar_ver') then
    create policy boletos_cancelar_ver on public.boletos_cancelar for select to authenticated using ((select public.pode('pagar')));
  end if;
end $$;

-- Respostas lidas: uma linha por e-mail, com a decisão e o trecho que a sustenta. O texto completo fica só no e-mail
create table if not exists public.boletos_respostas (
  id          bigint generated always as identity primary key,
  mensagem_id text not null unique,
  remetente   text not null,
  recebido_em timestamptz not null,
  confirmado  boolean not null,
  decisoes    jsonb not null default '[]',
  resumo      text,
  trecho      text,
  criado_em   timestamptz not null default now()
);
alter table public.boletos_respostas enable row level security;
revoke all on public.boletos_respostas from anon;
revoke insert, update, delete, truncate on public.boletos_respostas from authenticated;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'boletos_respostas' and policyname = 'boletos_respostas_ver') then
    create policy boletos_respostas_ver on public.boletos_respostas for select to authenticated using ((select public.pode('pagar')));
  end if;
end $$;

---------------------------------------------------------------- apoio
-- Prova de que o fornecedor cobra por boleto: já pagamos um, já lemos um no e-mail ou há código de barras em alguma conta
create or replace function public.fornecedor_usa_boleto(p_forn bigint) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.titulos_pagar t where t.fornecedor_id = p_forn and nullif(t.codigo_barras, '') is not null and t.codigo_barras !~ '^8')
      or exists (select 1 from public.boletos_email b where b.fornecedor_id = p_forn)
      or exists (select 1 from public.titulos_pagar t join public.pagamentos p on p.titulo_id = t.id and not p.estornado
                   join public.extrato_lancamentos e on e.pagamento_id = p.id where t.fornecedor_id = p_forn and e.descricao ~* '^\s*(SISPAG )?BOLETO') $$;
revoke execute on function public.fornecedor_usa_boleto(bigint) from public, anon, authenticated;

create or replace function public.dias_uteis_depois(p_data date, p_n int) returns date language plpgsql stable security definer set search_path = public as $$
declare d date := p_data; n int := 0;
begin
  while n < p_n loop d := d + 1; if extract(isodow from d) < 6 and not public.rh_feriado(d, null) then n := n + 1; end if; end loop;
  return d;
end $$;
revoke execute on function public.dias_uteis_depois(date, int) from public, anon, authenticated;

-- Para quem pedir: o financeiro já cadastrado, o e-mail do fornecedor ou, na falta, quem mandou o boleto (se for um só e não for banco, factoring ou robô)
create or replace function public.boleto_cancelar_email(p_forn bigint) returns text language sql stable security definer set search_path = public as $$
  select case when e ~ '^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$' then e end from (select coalesce(
    (select x.para from public.boletos_pedir_fornecedores x where x.fornecedor_id = p_forn),
    (select nullif(btrim((regexp_split_to_array(btrim(f.email), '[;,\s]+'))[1]), '') from public.fornecedores f where f.id = p_forn),
    (select min(lower(b.remetente)) from public.boletos_email b where b.fornecedor_id = p_forn
        and b.remetente !~* '(no-?reply|nao-?responda|naoresponder|mailer|fidc|factor|flipdigital|itau|bradesco|santander|btgpactual|bancointer|sicoob|sicredi|asaas|iugu|omie|contaazul|bling|tiny\.com|olist|edpbr|claro)'
      having count(distinct lower(b.remetente)) = 1)) e) z $$;
revoke execute on function public.boleto_cancelar_email(bigint) from public, anon, authenticated;

create or replace function public.boletos_cancelar_texto(p_ids bigint[], p_vez int) returns text language sql stable security definer set search_path = public as $$
  select E'Prezados,\n\n' || case when p_vez > 1 then 'Ainda não recebemos a confirmação do nosso pedido anterior. ' else '' end
    || case when count(*) = 1 then E'O boleto abaixo já foi pago por Pix ou transferência e não deve mais ser cobrado:\n\n' else E'Os boletos abaixo já foram pagos por Pix ou transferência e não devem mais ser cobrados:\n\n' end
    || string_agg('• ' || b.referencia || ' · ' || public.reais_txt(b.valor) || ' · vencimento ' || to_char(b.vencimento, 'DD/MM/YYYY') || ' · pago em ' || to_char(b.pago_em, 'DD/MM/YYYY')
        || ' · CNPJ ' || regexp_replace(regexp_replace(e.cnpj, '\D', '', 'g'), '^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$', '\1.\2.\3/\4-\5'), E'\n' order by b.pago_em, b.id)
    || case when count(*) = 1 then E'\n\nPor gentileza, cancelem (baixem) esse boleto no banco e respondam a este e-mail confirmando. Se ele já foi cancelado, basta a confirmação.'
            else E'\n\nPor gentileza, cancelem (baixem) esses boletos no banco e respondam a este e-mail confirmando. Se já foram cancelados, basta a confirmação.' end
    || E'\n\nAtenciosamente,\nFinanceiro\nNOX Performance Engineering'
    from public.boletos_cancelar b join public.empresas e on e.id = b.empresa_id where b.id = any (p_ids) $$;
revoke execute on function public.boletos_cancelar_texto(bigint[], int) from public, anon, authenticated;

---------------------------------------------------------------- acha os casos, acerta o e-mail e vê se o boleto foi pago mesmo assim
create or replace function public.boletos_cancelar_atualizar() returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into public.boletos_cancelar (pagamento_id, titulo_id, fornecedor_id, empresa_id, referencia, valor, vencimento, pago_em, proxima)
  select distinct on (p.id) p.id, t.id, t.fornecedor_id, t.empresa_id,
         coalesce('NF ' || coalesce(substring(t.origem_ref->>'nf' from '^\s*(\d{2,})\s*$'), substring(t.descricao from '(?i)\mNF\s*(?:n[ºo°.]*)?\s*(\d{2,})')),
                  case when t.documento ~ '\d' and t.documento !~* '^\s*parc' then btrim(t.documento) end,
                  initcap(substring(t.descricao from '(?i)\m(pedido|ordem)')) || ' ' || substring(t.descricao from '(?i)(?:pedido|ordem de compra)\s*(?:n[ºo°.]*)?\s*(\d+)'), 'Conta #' || t.id)
           || coalesce(' (seu nº ' || case when t.pedido_compra_id is not null then substring(t.observacoes from '(?i)\mpedido\s+(?:[a-z]+\s+)?(\d{3,})') end || ')', '')
           || case when coalesce(t.parcelas, 0) > 1 and t.parcela > 0 then ', parcela ' || t.parcela || '/' || t.parcelas else '' end,
         t.valor, t.data_vencimento, e.data, (now() at time zone 'America/Sao_Paulo')::date
    from public.extrato_lancamentos e
    join public.pagamentos p on p.id = e.pagamento_id and not p.estornado and p.conciliado
    join public.titulos_pagar t on t.id = p.titulo_id and t.situacao = 'pago' and t.fornecedor_id is not null
   where e.valor < 0 and e.data >= (select valor::date from public.integracao_config where chave = 'boletos_cancelar_desde')
     and e.descricao ~* '\m(PIX|TED|TRANSF)' and e.descricao !~* '\mQR|BOLETO' and coalesce(t.codigo_barras, '') !~ '^8'
     and (t.forma_pagamento_id = (select id from public.formas_pagamento where nome = 'Boleto' order by id limit 1) or nullif(t.codigo_barras, '') is not null
          or exists (select 1 from public.titulos_anexos a where a.tipo = 'pagar' and a.titulo_id = t.id and a.categoria = 'boleto'))
     and not exists (select 1 from public.boletos_cancelar b where b.pagamento_id = p.id)
   order by p.id, e.id
  on conflict (pagamento_id) do nothing;
  get diagnostics n = row_count;
  -- fornecedor que nunca cobrou por boleto: não há o que cancelar
  update public.boletos_cancelar b set situacao = 'dispensado', motivo = 'Fornecedor sem boleto conhecido', resolvido_em = now(), atualizado_em = now()
   where b.situacao = 'aberto' and b.cobrancas = 0 and not public.fornecedor_usa_boleto(b.fornecedor_id);
  update public.boletos_cancelar b set situacao = 'aberto', motivo = null, resolvido_em = null, atualizado_em = now()
   where b.situacao = 'dispensado' and b.motivo = 'Fornecedor sem boleto conhecido' and public.fornecedor_usa_boleto(b.fornecedor_id);
  -- pagamento estornado: a conta voltou para em aberto e o boleto pode ser usado
  update public.boletos_cancelar b set situacao = 'dispensado', motivo = 'Pagamento estornado', resolvido_em = now(), atualizado_em = now()
    from public.pagamentos p where p.id = b.pagamento_id and p.estornado and b.situacao = 'aberto';
  update public.boletos_cancelar b set para = x.e, atualizado_em = now()
    from (select f.fornecedor_id, public.boleto_cancelar_email(f.fornecedor_id) e from (select distinct fornecedor_id from public.boletos_cancelar where situacao = 'aberto') f) x
   where x.fornecedor_id = b.fornecedor_id and b.situacao = 'aberto' and b.para is distinct from x.e;
  -- boleto pago depois do Pix: saída de boleto para o mesmo fornecedor, mesmo valor (ou até 15% a mais, de juros), sem nenhuma outra conta que a explique
  update public.boletos_cancelar b set situacao = 'pago_dobro', linha_dobro_id = x.linha, atualizado_em = now()
    from (select distinct on (l.id) l.id linha, b2.id bid
            from public.boletos_cancelar b2 join public.contas_bancarias c on c.empresa_id = b2.empresa_id and c.tipo = 'corrente'
            join public.extrato_lancamentos l on l.conta_bancaria_id = c.id and l.conciliacao = 'pendente' and l.pagamento_id is null and l.descricao ~* 'BOLETO'
             and l.data >= b2.pago_em and -l.valor between b2.valor - 0.005 and b2.valor * 1.15
             and public.fornecedor_eh_recebedor(b2.fornecedor_id, public.extrato_recebedor_doc(l.descricao, l.linha_original), public.extrato_recebedor_nome(l.descricao, l.linha_original))
           where (b2.situacao = 'aberto' or (b2.situacao = 'cancelado' and b2.pago_em > current_date - 120)) and not exists (select 1 from public.boletos_cancelar z where z.linha_dobro_id = l.id)
             and not exists (select 1 from public.titulos_pagar o where o.fornecedor_id = b2.fornecedor_id and o.empresa_id = b2.empresa_id and o.situacao in ('aberto', 'programado', 'parcial')
                              and -l.valor between o.saldo - 0.005 and o.saldo * 1.15 and o.data_vencimento between l.data - 30 and l.data + 10)
             and not exists (select 1 from public.pagamentos p join public.titulos_pagar o on o.id = p.titulo_id where o.fornecedor_id = b2.fornecedor_id and o.empresa_id = b2.empresa_id
                              and not p.estornado and not p.conciliado and abs(p.valor + coalesce(p.juros, 0) + coalesce(p.multa, 0) - coalesce(p.desconto, 0) + l.valor) < 0.005 and abs(p.data_pagamento - l.data) <= 5)
           order by l.id, abs(b2.valor + l.valor), b2.id) x
   where b.id = x.bid;
  return n;
end $$;
revoke execute on function public.boletos_cancelar_atualizar() from public, anon, authenticated;

---------------------------------------------------------------- pede o cancelamento (só com a chave ligada, em dia útil)
create or replace function public.boletos_cancelar_cobrar() returns int language plpgsql security definer set search_path = public as $$
declare g record; v_ped bigint; n int := 0; v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  if coalesce((select valor from public.integracao_config where chave = 'boletos_cancelar'), 'nao') <> 'sim' then return 0; end if;
  if extract(isodow from v_hoje) > 5 or public.rh_feriado(v_hoje, null) then return 0; end if;
  -- com um boleto na hora de cobrar, vão junto todos os abertos do fornecedor que ainda não passaram de 5 pedidos
  for g in select b.fornecedor_id, b.para, array_agg(b.id order by b.id) ids, min(b.cobrancas) + 1 vez from public.boletos_cancelar b
            where b.situacao = 'aberto' and b.para is not null and b.cobrancas < 5 and b.atencao is null
            group by 1, 2 having bool_or(b.proxima <= v_hoje) and coalesce(max(b.ultima_cobranca), '-infinity') < now() - interval '20 hours' loop
    insert into public.boletos_pedidos (fornecedor_id, chave, para, assunto, texto)
    values (g.fornecedor_id, 'cancelar ' || to_char(now(), 'YYYY-MM-DD HH24:MI'), g.para,
            case when g.vez > 1 then 'Novo pedido: cancelamento' else 'Cancelamento' end || case when cardinality(g.ids) > 1 then ' de boletos já pagos' else ' de boleto já pago' end || ' · NOX PEÇAS',
            public.boletos_cancelar_texto(g.ids, g.vez))
    on conflict (fornecedor_id, chave) do nothing returning id into v_ped;
    continue when v_ped is null;
    update public.boletos_cancelar set cobrancas = cobrancas + 1, ultima_cobranca = now(), proxima = public.dias_uteis_depois(v_hoje, 2), pedido_id = v_ped, atualizado_em = now() where id = any (g.ids);
    n := n + 1; v_ped := null;
  end loop;
  return n;
end $$;
revoke execute on function public.boletos_cancelar_cobrar() from public, anon, authenticated;

---------------------------------------------------------------- recado só do que precisa de gente; se atualiza e fecha sozinho
create or replace function public.boletos_cancelar_avisar() returns int language plpgsql security definer set search_path = public as $$
declare u record; v_txt text; v_n int; v_novo timestamptz; v_ult timestamptz; v_de uuid; v_fin uuid; v_tot int := 0; v_link text := 'pages/financeiro/contas-pagar.html?cancelar=1';
begin
  if coalesce((select valor from public.integracao_config where chave = 'boletos_cancelar'), 'nao') <> 'sim' then return 0; end if;
  select id into v_de from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1;
  -- exceções vão para o responsável do financeiro (compras_config); sem ele, para os administradores
  select us.id into v_fin from public.compras_config c join public.usuarios us on us.id = c.nf_pendente_resp and us.ativo where c.id = 1;
  for u in select us.id, us.perfil_id = 'admin' and v_fin is not null master from public.usuarios us where us.ativo and (us.perfil_id = 'admin' or us.id = v_fin) loop
    select count(*), max(x.desde), string_agg(x.txt, E'\n' order by x.ord) filter (where x.ord <= 12) into v_n, v_novo, v_txt from (
      select row_number() over (order by b.situacao = 'pago_dobro' desc, b.pago_em, b.id) ord,
             case when b.situacao = 'pago_dobro' then b.atualizado_em when b.cobrancas > 0 then b.ultima_cobranca else b.criado_em end desde,
             coalesce(f.nome_fantasia, f.nome) || ' · ' || b.referencia || ' · ' || public.reais_txt(b.valor) || E'\n   ' ||
             case when b.situacao = 'pago_dobro' then 'POSSÍVEL PAGAMENTO EM DOBRO: pago por Pix em ' || to_char(b.pago_em, 'DD/MM') || ' e saiu também um boleto. Confira e peça a devolução.'
                  when b.atencao is not null then b.atencao
                  when b.para is null then 'Fornecedor sem e-mail: complete o cadastro ou mande a mensagem pronta por WhatsApp.'
                  when p.situacao = 'erro' then 'O e-mail não saiu: confira o endereço no cadastro.'
                  else 'Já pedimos ' || b.cobrancas || ' vezes e ninguém confirmou: ligue para o fornecedor.' end txt
        from public.boletos_cancelar b join public.fornecedores f on f.id = b.fornecedor_id left join public.boletos_pedidos p on p.id = b.pedido_id
       where b.situacao = 'pago_dobro' or (not u.master and b.situacao = 'aberto' and (b.atencao is not null or b.para is null or p.situacao = 'erro' or (b.cobrancas >= 5 and b.proxima <= current_date)))) x;
    if v_n = 0 then
      update public.recados set feito_em = now(), texto = texto || E'\n\nTudo resolvido em ' || to_char(current_date, 'DD/MM') || '.' where para_id = u.id and link = v_link and feito_em is null;
      continue;
    end if;
    v_txt := 'BOLETOS PAGOS POR PIX, FALTA CANCELAR: ' || v_n || E'\n\n' || left(v_txt, 1600) || E'\n\nAbra Contas a pagar › Boletos a cancelar. Este recado se atualiza sozinho.';
    update public.recados set texto = v_txt where para_id = u.id and link = v_link and feito_em is null;
    if not found then
      select max(feito_em) into v_ult from public.recados where para_id = u.id and link = v_link;
      if v_ult is null or v_novo > v_ult then
        insert into public.recados (de_id, para_id, texto, link, prazo) values (coalesce(v_de, u.id), u.id, v_txt, v_link, current_date);
      end if;
    end if;
    v_tot := v_tot + v_n;
  end loop;
  return v_tot;
end $$;
revoke execute on function public.boletos_cancelar_avisar() from public, anon, authenticated;

create or replace function public.boletos_cancelar_rotina() returns jsonb language plpgsql security definer set search_path = public as $$
declare v_novos int; v_emails int;
begin
  v_novos := public.boletos_cancelar_atualizar(); v_emails := public.boletos_cancelar_cobrar();
  return jsonb_build_object('novos', v_novos, 'emails', v_emails, 'avisos', public.boletos_cancelar_avisar());
end $$;
revoke execute on function public.boletos_cancelar_rotina() from public, anon, authenticated;

---------------------------------------------------------------- tela
create or replace function public.boleto_cancelar_decidir(p_ids bigint[], p_acao text, p_motivo text default null) returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if auth.uid() is null or not (select public.pode('pagar', 'alterar')) then raise exception 'Sem permissão no contas a pagar'; end if;
  if p_acao not in ('cancelado', 'dispensado') then raise exception 'Ação desconhecida'; end if;
  if p_acao = 'dispensado' and coalesce(btrim(p_motivo), '') = '' then raise exception 'Informe o motivo'; end if;
  update public.boletos_cancelar set situacao = p_acao, atencao = null, motivo = nullif(btrim(p_motivo), ''), resolvido_em = now(), resolvido_por = auth.uid(), atualizado_em = now()
   where id = any (p_ids) and situacao in ('aberto', 'pago_dobro');
  get diagnostics n = row_count;
  if n = 0 then raise exception 'Este boleto já foi resolvido'; end if;
  -- e-mail que ainda não saiu e não tem mais nada a pedir
  update public.boletos_pedidos p set situacao = 'cancelado' where p.situacao = 'pendente' and p.id in (select b.pedido_id from public.boletos_cancelar b where b.id = any (p_ids))
     and not exists (select 1 from public.boletos_cancelar b where b.pedido_id = p.id and b.situacao = 'aberto');
  perform public.boletos_cancelar_avisar();
  return n;
end $$;
revoke execute on function public.boleto_cancelar_decidir(bigint[], text, text) from public, anon;
grant execute on function public.boleto_cancelar_decidir(bigint[], text, text) to authenticated;

-- Mensagem pronta, para ver antes ou mandar por WhatsApp
create or replace function public.boletos_cancelar_mensagem(p_ids bigint[]) returns text language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not (select public.pode('pagar')) then raise exception 'Sem permissão no contas a pagar'; end if;
  if (select count(distinct fornecedor_id) from public.boletos_cancelar where id = any (p_ids)) <> 1 then raise exception 'Escolha boletos de um fornecedor só'; end if;
  return public.boletos_cancelar_texto(p_ids, (select min(cobrancas) + 1 from public.boletos_cancelar where id = any (p_ids)));
end $$;
revoke execute on function public.boletos_cancelar_mensagem(bigint[]) from public, anon;
grant execute on function public.boletos_cancelar_mensagem(bigint[]) to authenticated;

create or replace function public.boletos_cancelar_ligar(p_ligar boolean default null) returns boolean language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not (select public.pode('pagar')) then raise exception 'Sem permissão no contas a pagar'; end if;
  if p_ligar is not null then
    if not public.eh_admin() then raise exception 'Só o master liga ou desliga os pedidos de cancelamento'; end if;
    update public.integracao_config set valor = case when p_ligar then 'sim' else 'nao' end where chave = 'boletos_cancelar';
    if not p_ligar then update public.boletos_pedidos set situacao = 'cancelado' where situacao = 'pendente' and chave like 'cancelar %'; end if;
  end if;
  return (select valor = 'sim' from public.integracao_config where chave = 'boletos_cancelar');
end $$;
revoke execute on function public.boletos_cancelar_ligar(boolean) from public, anon;
grant execute on function public.boletos_cancelar_ligar(boolean) to authenticated;

---------------------------------------------------------------- leitura das respostas (chamadas só pela função boletos-email)
-- Quem pode responder por um fornecedor: o próprio endereço ou outro do mesmo domínio; em e-mail gratuito, só o endereço
create or replace function public.email_do_fornecedor(p_remetente text, p_para text) returns boolean language sql immutable set search_path = public as $$
  select lower(p_remetente) = lower(p_para) or (split_part(lower(p_remetente), '@', 2) = split_part(lower(p_para), '@', 2)
     and split_part(lower(p_para), '@', 2) !~ '^(gmail|hotmail|outlook|live|yahoo|icloud|uol|bol|terra|ig|globo|msn)\.' and split_part(lower(p_para), '@', 2) <> '') $$;
revoke execute on function public.email_do_fornecedor(text, text) from public, anon, authenticated;

-- O que o script deve procurar no e-mail: só fornecedor com pedido enviado e ainda em aberto
create or replace function public.boletos_respostas_busca() returns text language sql stable security definer set search_path = public as $$
  select case when coalesce((select valor from public.integracao_config where chave = 'boletos_cancelar'), 'nao') = 'sim' and count(*) > 0 then
    'from:(' || string_agg(distinct case when public.email_do_fornecedor('x@' || split_part(para, '@', 2), para) then split_part(para, '@', 2) else para end, ' OR ')
    || ') -from:(noreply OR no-reply OR naoresponder OR nao-responder) -in:sent -in:drafts after:' || to_char(min(ultima_cobranca) at time zone 'America/Sao_Paulo' - interval '1 day', 'YYYY/MM/DD') end
    from public.boletos_cancelar where situacao = 'aberto' and cobrancas > 0 and para ~ '^[^\s@()]+@[^\s@()]+$' $$;
revoke execute on function public.boletos_respostas_busca() from public, anon, authenticated;

create or replace function public.boleto_resposta_contexto(p_remetente text) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'referencia', b.referencia, 'valor', public.reais_txt(b.valor), 'vencimento', to_char(b.vencimento, 'DD/MM/YYYY'), 'pago_em', to_char(b.pago_em, 'DD/MM/YYYY'),
           'pedido_em', b.ultima_cobranca) order by b.id), '[]')
    from public.boletos_cancelar b where b.situacao = 'aberto' and b.cobrancas > 0 and public.email_do_fornecedor(p_remetente, b.para) $$;
revoke execute on function public.boleto_resposta_contexto(text) from public, anon, authenticated;

-- Comprovantes que vão em anexo: só os que o sistema leu e conferiu com o pagamento
alter table public.boletos_pedidos add column if not exists anexos jsonb not null default '[]';
create or replace function public.boletos_comprovante_anexos(p_ids bigint[]) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('caminho', x.caminho, 'mime', x.mime,
           'nome', 'Comprovante ' || regexp_replace(public.reais_txt(x.valor), '^R\$\s*', '') || ' ' || to_char(x.pago_em, 'DD-MM-YYYY') || coalesce(substring(lower(x.nome) from '\.[a-z0-9]{2,5}$'), '')) order by x.id), '[]')
    from (select distinct on (b.id) b.id, b.valor, b.pago_em, a.caminho, a.nome, a.mime from public.boletos_cancelar b
            join public.titulos_anexos a on a.tipo = 'pagar' and a.titulo_id = b.titulo_id and a.categoria = 'comprovante' and a.conferencia->>'ok' = 'true'
             and (a.pagamento_id is null or a.pagamento_id = b.pagamento_id) and a.tamanho < 5000000
           where b.id = any (p_ids) order by b.id, a.id desc limit 10) x $$;
revoke execute on function public.boletos_comprovante_anexos(bigint[]) from public, anon, authenticated;

create or replace function public.boletos_pedidos_pegar() returns jsonb language sql security definer set search_path = public as $$
  with p as (update public.boletos_pedidos set situacao = 'enviando', tentado_em = now()
     where id in (select id from public.boletos_pedidos where situacao = 'pendente' order by id limit 10 for update skip locked) returning id, para, assunto, texto, anexos)
  select coalesce(jsonb_agg(to_jsonb(p) order by id), '[]') from p $$;
revoke execute on function public.boletos_pedidos_pegar() from public, anon, authenticated;

-- Dados do pagamento, para o fornecedor que pede o comprovante ou diz que não achou
create or replace function public.boletos_comprovante_texto(p_ids bigint[]) returns text language sql stable security definer set search_path = public as $$
  select E'Prezados,\n\nSeguem os dados do pagamento para localização' || case when public.boletos_comprovante_anexos(p_ids) <> '[]' then ', com o comprovante em anexo' else '' end || E':\n\n'
    || string_agg('• ' || b.referencia || ' · ' || public.reais_txt(-e.valor) || ' · pago em ' || to_char(b.pago_em, 'DD/MM/YYYY')
        || coalesce(' às ' || to_char(e.data_hora at time zone 'America/Sao_Paulo', 'HH24:MI'), '')
        || coalesce(' · recebedor ' || nullif(public.extrato_recebedor_nome(e.descricao, e.linha_original), ''), '')
        || coalesce(' · código da transação Pix ' || substring(e.linha_original->'origin'->>'identifier' from '^E[0-9A-Za-z]{31}$'), ''), E'\n' order by b.pago_em, b.id)
    || E'\n\nDepois de localizar, por gentileza cancelem (baixem) no banco o que ainda estiver em aberto e respondam a este e-mail confirmando.\n\nAtenciosamente,\nFinanceiro\nNOX Performance Engineering'
    from public.boletos_cancelar b join public.extrato_lancamentos e on e.pagamento_id = b.pagamento_id where b.id = any (p_ids) $$;
revoke execute on function public.boletos_comprovante_texto(bigint[]) from public, anon, authenticated;

-- Aplica o que a IA entendeu. p_decisoes: [{"id": 1, "decisao": "cancelado|vai_cancelar|pede_comprovante|contesta"}]
create or replace function public.boleto_resposta_gravar(p_mensagem text, p_recebido timestamptz, p_remetente text, p_confirmado boolean, p_decisoes jsonb, p_resumo text, p_trecho text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_hoje date := (now() at time zone 'America/Sao_Paulo')::date; v_resp bigint; g record; v_canc int := 0; v_env int := 0; v_gente int := 0; v_dec jsonb;
begin
  -- só vale para boleto em aberto desse mesmo fornecedor, pedido antes da resposta
  select coalesce(jsonb_agg(distinct jsonb_build_object('id', b.id, 'decisao', d.decisao)), '[]') into v_dec
    from jsonb_to_recordset(coalesce(p_decisoes, '[]')) d(id bigint, decisao text) join public.boletos_cancelar b on b.id = d.id
   where b.situacao = 'aberto' and b.cobrancas > 0 and b.ultima_cobranca - interval '15 days' < p_recebido and public.email_do_fornecedor(p_remetente, b.para)
     and d.decisao in ('cancelado', 'vai_cancelar', 'pede_comprovante', 'contesta');
  insert into public.boletos_respostas (mensagem_id, remetente, recebido_em, confirmado, decisoes, resumo, trecho)
  values (p_mensagem, left(p_remetente, 200), p_recebido, p_confirmado, v_dec, left(p_resumo, 400), left(p_trecho, 400)) on conflict (mensagem_id) do nothing returning id into v_resp;
  if v_resp is null then return jsonb_build_object('repetida', true); end if;
  if not p_confirmado then
    update public.boletos_cancelar b set atencao = 'Chegou uma resposta, mas não deu para confirmar que o e-mail é do fornecedor (' || left(p_remetente, 80) || '): ' || left(coalesce(p_resumo, ''), 200), atualizado_em = now()
      from jsonb_to_recordset(v_dec) d(id bigint, decisao text) where b.id = d.id;
    get diagnostics v_gente = row_count;
  else
    update public.boletos_cancelar b set situacao = 'cancelado', atencao = null, resolvido_em = now(), atualizado_em = now(),
           motivo = 'Fornecedor confirmou por e-mail em ' || to_char(p_recebido at time zone 'America/Sao_Paulo', 'DD/MM/YYYY') || ': "' || left(coalesce(p_trecho, ''), 200) || '"'
      from jsonb_to_recordset(v_dec) d(id bigint, decisao text) where b.id = d.id and d.decisao = 'cancelado';
    get diagnostics v_canc = row_count;
    update public.boletos_cancelar b set proxima = public.dias_uteis_depois(v_hoje, 3), atualizado_em = now()
      from jsonb_to_recordset(v_dec) d(id bigint, decisao text) where b.id = d.id and d.decisao = 'vai_cancelar';
    for g in select b.fornecedor_id, array_agg(b.id order by b.id) ids from public.boletos_cancelar b join jsonb_to_recordset(v_dec) d(id bigint, decisao text) on d.id = b.id
              where d.decisao = 'pede_comprovante' and b.comprovantes = 0 group by 1 loop
      insert into public.boletos_pedidos (fornecedor_id, chave, para, assunto, texto, anexos)
      values (g.fornecedor_id, 'cancelar comprovante ' || v_resp, lower(p_remetente), 'Dados do pagamento · NOX PEÇAS', public.boletos_comprovante_texto(g.ids), public.boletos_comprovante_anexos(g.ids)) on conflict (fornecedor_id, chave) do nothing;
      update public.boletos_cancelar set comprovantes = 1, ultima_cobranca = now(), proxima = public.dias_uteis_depois(v_hoje, 2), atualizado_em = now() where id = any (g.ids);
      v_env := v_env + 1; v_dec := (select jsonb_agg(x) from jsonb_array_elements(v_dec) x where (x->>'id')::bigint <> all (g.ids));
    end loop;
    update public.boletos_cancelar b set atencao = 'O fornecedor respondeu e precisa de alguém: ' || left(coalesce(nullif(p_resumo, ''), 'veja o e-mail de ' || p_remetente), 300), atualizado_em = now()
      from jsonb_to_recordset(coalesce(v_dec, '[]')) d(id bigint, decisao text) where b.id = d.id and d.decisao in ('contesta', 'pede_comprovante');
    get diagnostics v_gente = row_count;
  end if;
  -- cobrança que ainda não saiu e não tem mais nada a pedir
  update public.boletos_pedidos p set situacao = 'cancelado' where p.situacao = 'pendente' and p.chave !~ '^cancelar comprovante' and p.id in (select pedido_id from public.boletos_cancelar where situacao = 'cancelado')
     and not exists (select 1 from public.boletos_cancelar b where b.pedido_id = p.id and b.situacao = 'aberto');
  perform public.boletos_cancelar_avisar();
  return jsonb_build_object('cancelados', v_canc, 'comprovantes', v_env, 'para_pessoa', v_gente);
end $$;
revoke execute on function public.boleto_resposta_gravar(text, timestamptz, text, boolean, jsonb, text, text) from public, anon, authenticated;

select public.ligar_auditoria('boletos_respostas');
select public.ligar_tempo_real('boletos_respostas');
select public.ligar_auditoria('boletos_cancelar');
select public.ligar_tempo_real('boletos_cancelar');

-- 10 minutos depois da baixa automática (8h55 às 18h55 de Brasília)
select cron.schedule('nox-boletos-cancelar', '55 11-21/2 * * *', 'select public.boletos_cancelar_rotina()');
select public.boletos_cancelar_atualizar();
