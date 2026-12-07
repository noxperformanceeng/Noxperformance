-- =====================================================================
-- 243 · Tarefa diária: Danielle completa os dados dos fornecedores
--  · Fornecedor ganha o campo "WhatsApp" (separado do telefone), usado no envio de cotação e OC.
--  · Todo dia útil às 7h35 a Danielle recebe 10 recados, um por fornecedor com cadastro incompleto
--    (falta contato, e-mail, WhatsApp ou endereço). Primeiro os que têm pedido de compra no sistema,
--    depois os que mais tiveram contas no último ano. Ficam de fora lojas/marketplaces e órgãos de imposto.
--  · O recado traz o que falta e, quando existir, o contato/e-mail/WhatsApp usado na última OC.
--  · Fecha sozinho quando o cadastro fica completo e é salvo, ou se o fornecedor for inativado.
--    Não fecha pelo "✓ Feito" com dado faltando. Se o fornecedor não tem algum dado (ex.: não usa
--    WhatsApp), ela responde SEM DADO: o recado fecha e o fornecedor sai da fila.
--  · Se acumular 30 recados destes em aberto, a tarefa para e o Paulo recebe um aviso.
--  · Desfazer: desligar o agendamento "nox-fornecedores-dados" (cron.unschedule).
-- =====================================================================

alter table public.fornecedores add column if not exists whatsapp text;
alter table public.fornecedores add column if not exists dados_conferidos_em timestamptz;   -- respondeu SEM DADO
comment on column public.fornecedores.whatsapp is 'WhatsApp do contato (envio de cotação e OC)';
comment on column public.fornecedores.dados_conferidos_em is 'Financeiro conferiu os dados de contato (SEM DADO): sai da tarefa diária';

-- Cadastro de contato completo?
create or replace function public.fornecedor_dados_completos(f public.fornecedores)
returns boolean language sql immutable set search_path = public
as $$
  select coalesce(trim(f.contato), '') <> '' and coalesce(trim(f.email), '') <> '' and coalesce(trim(f.whatsapp), '') <> ''
     and coalesce(trim(f.endereco), '') <> '' and coalesce(trim(f.cidade), '') <> '' and coalesce(trim(f.uf), '') <> '';
$$;

create or replace function public.fornecedor_dados_faltando(f public.fornecedores)
returns text language sql immutable set search_path = public
as $$
  select concat_ws(', ',
    case when coalesce(trim(f.contato), '') = '' then 'nome do contato' end,
    case when coalesce(trim(f.email), '') = '' then 'e-mail' end,
    case when coalesce(trim(f.whatsapp), '') = '' then 'WhatsApp' end,
    case when coalesce(trim(f.endereco), '') = '' or coalesce(trim(f.cidade), '') = '' or coalesce(trim(f.uf), '') = '' then 'endereço (rua, cidade e UF)' end);
$$;

-- Entra na fila: ativo, incompleto, não conferido, não é loja/marketplace nem órgão de imposto
create or replace function public.fornecedor_na_fila_dados(f public.fornecedores)
returns boolean language sql stable set search_path = public
as $$
  select f.situacao = 'ativo' and f.dados_conferidos_em is null and not public.fornecedor_dados_completos(f)
     and not coalesce(f.compra_sem_cotacao, false) and coalesce(array_length(f.impostos, 1), 0) = 0
     and coalesce(f.categoria, '') !~* 'imposto';
$$;

-- Texto do recado
create or replace function public.fornecedor_texto_dados(p_n integer, p_qtd integer, p_id bigint, p_faltam integer)
returns text language plpgsql stable set search_path = public
as $$
declare f public.fornecedores; oc record; v text;
begin
  select * into f from public.fornecedores where id = p_id;
  select p.numero, p.contato_fornecedor, p.email_fornecedor, p.whatsapp_fornecedor into oc
    from public.pedidos_compra p
   where p.fornecedor_id = p_id and (coalesce(p.contato_fornecedor, '') <> '' or coalesce(p.email_fornecedor, '') <> '' or coalesce(p.whatsapp_fornecedor, '') <> '')
   order by p.criado_em desc limit 1;
  v := 'DADOS DO FORNECEDOR (' || p_n || '/' || p_qtd || ' de hoje): ' || coalesce(nullif(f.nome_fantasia, ''), f.nome)
    || coalesce(' · CNPJ ' || nullif(f.cnpj, ''), '') || E'\n\n'
    || 'Falta: ' || public.fornecedor_dados_faltando(f) || '.' || E'\n';
  if oc.numero is not null then
    v := v || 'Na última OC (' || oc.numero || ') o comprador usou: '
      || concat_ws(' · ', nullif(oc.contato_fornecedor, ''), nullif(oc.email_fornecedor, ''), nullif(oc.whatsapp_fornecedor, '')) || '. Confirme com o fornecedor antes de usar.' || E'\n';
  end if;
  v := v || E'\nO que fazer:\n'
    || E'1. Clique em "Abrir tela" neste recado: abre o cadastro do fornecedor.\n'
    || E'2. Ligue ou mande mensagem para o fornecedor e confirme: nome de quem atende a NOX, e-mail para cotação e pedido, WhatsApp e endereço completo.\n'
    || E'3. Preencha "Contato (pessoa)", "E-mail", "WhatsApp" e o endereço (CEP, rua, número, bairro, cidade e UF). Com o CEP o endereço se completa sozinho.\n'
    || E'4. Clique em "Salvar".\n\n'
    || E'O fornecedor não tem algum desses dados (ex.: não usa WhatsApp)? Clique em "Responder / anexar" e escreva SEM DADO e o que não tem. O recado fecha e ele sai da lista.\n'
    || E'Não compramos mais dele? Mude a situação para Inativo e salve.\n\n'
    || 'Pronto: este recado se fecha sozinho quando o cadastro estiver completo. Faltam ' || p_faltam || ' fornecedores no total.';
  return v;
end $$;

-- Gera os recados do dia
create or replace function public.fornecedores_tarefa_dados(p_qtd integer default 10, p_limite_aberto integer default 30)
returns integer
language plpgsql security definer set search_path = public
as $$
declare v_de uuid; v_para uuid; v_abertos int; v_total int; v_n int := 0; r record;
begin
  select id into v_de from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1;
  select id into v_para from public.usuarios where ativo and perfil_id = 'financeiro' order by (nome ilike 'daniel%') desc, criado_em limit 1;
  if v_de is null or v_para is null then return 0; end if;
  select count(*) into v_abertos from public.recados
   where para_id = v_para and feito_em is null and link like 'pages/cadastros/fornecedores.html?abrir=%&dados=1';
  if v_abertos >= p_limite_aberto then
    if not exists (select 1 from public.recados where para_id = v_de and feito_em is null and link = 'pages/cadastros/fornecedores.html?dados_atrasado=1') then
      insert into public.recados (de_id, para_id, texto, link, prazo)
      values (v_de, v_de, 'Fornecedores atrasados: ' || v_abertos || ' cadastros ainda sem completar nos recados da Danielle. '
        || 'A tarefa diária ficou parada até ela baixar a fila.', 'pages/cadastros/fornecedores.html?dados_atrasado=1', current_date);
    end if;
    return 0;
  end if;
  select count(*) into v_total from public.fornecedores f where public.fornecedor_na_fila_dados(f);
  for r in
    select f.id from public.fornecedores f
     where public.fornecedor_na_fila_dados(f)
       and not exists (select 1 from public.recados x where x.feito_em is null and x.link = 'pages/cadastros/fornecedores.html?abrir=' || f.id || '&dados=1')
     order by
       (select count(*) from public.pedidos_compra p where p.fornecedor_id = f.id and p.situacao not in ('rascunho', 'cancelado')) > 0 desc,
       (select max(p.criado_em) from public.pedidos_compra p where p.fornecedor_id = f.id) desc nulls last,
       (select count(*) from public.titulos_pagar t where t.fornecedor_id = f.id and t.data_emissao > current_date - 365) desc,
       f.nome
     limit p_qtd
  loop
    v_n := v_n + 1;
    insert into public.recados (de_id, para_id, texto, link, prazo)
    values (v_de, v_para, public.fornecedor_texto_dados(v_n, p_qtd, r.id, v_total - v_n),
            'pages/cadastros/fornecedores.html?abrir=' || r.id || '&dados=1', current_date);
  end loop;
  return v_n;
end $$;
revoke execute on function public.fornecedores_tarefa_dados(integer, integer) from public, anon, authenticated;

-- Fecha o recado quando o cadastro fica completo ou o fornecedor é inativado
create or replace function public.fornecedor_fecha_recado_dados()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if (public.fornecedor_dados_completos(new) and not public.fornecedor_dados_completos(old))
     or (new.situacao <> 'ativo' and old.situacao = 'ativo') then
    update public.recados
       set feito_em = now(),
           resposta = coalesce(resposta, case when new.situacao <> 'ativo' then 'Fornecedor inativado.' else 'Cadastro do fornecedor completo.' end)
     where feito_em is null and link = 'pages/cadastros/fornecedores.html?abrir=' || new.id || '&dados=1';
  end if;
  return new;
end $$;
revoke execute on function public.fornecedor_fecha_recado_dados() from public, anon, authenticated;
create or replace trigger fornecedor_fecha_recado_dados after update on public.fornecedores
  for each row execute function public.fornecedor_fecha_recado_dados();

-- Protege o recado: não fecha pelo ✓ com dado faltando; SEM DADO fecha e tira o fornecedor da fila
create or replace function public.fornecedor_recado_dados_protege()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare v_id bigint; f public.fornecedores;
begin
  if new.link is null or new.link not like 'pages/cadastros/fornecedores.html?abrir=%&dados=1' or old.feito_em is not null then return new; end if;
  v_id := nullif(substring(new.link from 'abrir=(\d+)'), '')::bigint;
  if upper(coalesce(new.resposta, '')) ~ 'SEM\s*DADO' and new.resposta is distinct from old.resposta then
    new.feito_em := coalesce(new.feito_em, now());
    update public.fornecedores set dados_conferidos_em = now() where id = v_id;
    return new;
  end if;
  if auth.uid() is null or (select public.eh_admin()) then return new; end if;
  select * into f from public.fornecedores where id = v_id;
  if new.feito_em is not null and f.id is not null and f.situacao = 'ativo' and not public.fornecedor_dados_completos(f) then
    raise exception 'Este recado se fecha sozinho: abra o fornecedor, preencha contato, e-mail, WhatsApp e endereço e salve. Se o fornecedor não tem algum dado, responda SEM DADO.';
  end if;
  return new;
end $$;
revoke execute on function public.fornecedor_recado_dados_protege() from public, anon, authenticated;
create or replace trigger fornecedor_recado_dados_protege before update of feito_em, resposta on public.recados
  for each row execute function public.fornecedor_recado_dados_protege();

-- Agendamento: dias úteis às 7h35 (10h35 UTC)
select cron.schedule('nox-fornecedores-dados', '35 10 * * 1-5', 'select public.fornecedores_tarefa_dados(10, 30)');

-- Resultado esperado:
--  select count(*) from public.fornecedores f where public.fornecedor_na_fila_dados(f);  -- ~340 na fila
--  a partir do próximo dia útil, 10 recados por dia para a Danielle
