-- =====================================================================
-- 276 · O sistema pede o boleto em PDF ao fornecedor
--  · Quando um fornecedor da lista manda a nota mas não manda o boleto em PDF (só o link), o sistema prepara um e-mail curto
--    pedindo o PDF. Um pedido por compra, sem repetir.
--  · O e-mail sai da conta do financeiro no Gmail, por um script instalado lá que só sabe enviar (não lê a caixa).
--    Sem esse script instalado, nada sai: os pedidos ficam na fila.
--  · Só vale para os fornecedores desta lista. Quem não está nela nunca recebe pedido.
--  · Guarda no cofre (nunca na tela nem no repositório) o CPF usado para abrir faturas em PDF com senha.
--  Para desligar: update public.leitor_boletos set envio_situacao = 'desligado';
-- =====================================================================

alter table public.leitor_boletos add column if not exists envio_situacao text not null default 'desligado' check (envio_situacao in ('desligado', 'aguardando', 'ativo'));
alter table public.leitor_boletos add column if not exists envio_ultima_conexao timestamptz;
alter table public.leitor_boletos add column if not exists envio_status text;
alter table public.leitor_boletos add column if not exists cpf_guardado_em timestamptz;

-- Fornecedores que mandam o boleto por link e devem receber o pedido
create table if not exists public.boletos_pedir_fornecedores (
  fornecedor_id bigint primary key references public.fornecedores(id),
  dominio       text not null check (dominio ~ '^[a-z0-9.-]+\.[a-z]{2,}$'),   -- de onde vêm os e-mails dele
  para          text not null check (para ~ '^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$'),
  ativo         boolean not null default true,
  desde         timestamptz not null default now()                            -- e-mail mais antigo que isto não gera pedido
);

create table if not exists public.boletos_pedidos (
  id            bigint generated always as identity primary key,
  fornecedor_id bigint not null references public.fornecedores(id),
  chave         text not null,                 -- número da compra: não pede duas vezes
  para          text not null,
  assunto       text not null,
  texto         text not null,
  situacao      text not null default 'pendente' check (situacao in ('pendente', 'enviando', 'enviado', 'erro', 'cancelado')),
  erro          text,
  mensagem_id   text,
  criado_em     timestamptz not null default now(),
  tentado_em    timestamptz,
  enviado_em    timestamptz,
  unique (fornecedor_id, chave)
);

alter table public.boletos_pedir_fornecedores enable row level security;
alter table public.boletos_pedidos enable row level security;
revoke all on public.boletos_pedir_fornecedores, public.boletos_pedidos from anon;
revoke insert, update, delete, truncate on public.boletos_pedir_fornecedores, public.boletos_pedidos from authenticated;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'boletos_pedir_fornecedores' and policyname = 'boletos_pedir_fornecedores_ver') then
    create policy boletos_pedir_fornecedores_ver on public.boletos_pedir_fornecedores for select to authenticated using ((select public.pode('pagar')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'boletos_pedidos' and policyname = 'boletos_pedidos_ver') then
    create policy boletos_pedidos_ver on public.boletos_pedidos for select to authenticated using ((select public.pode('pagar')));
  end if;
end $$;

-- Chegou e-mail sem boleto em PDF: prepara o pedido, se o fornecedor estiver na lista
create or replace function public.boleto_pedido_criar(p_mensagem text, p_recebido timestamptz, p_remetente text, p_assunto text, p_nfs text[]) returns bigint
language plpgsql security definer set search_path = public as $$
declare c public.boletos_pedir_fornecedores; v_ped text; v_ref text; v_id bigint;
begin
  select * into c from public.boletos_pedir_fornecedores x where x.ativo and p_recebido >= x.desde
     and (split_part(lower(p_remetente), '@', 2) = x.dominio or split_part(lower(p_remetente), '@', 2) like '%.' || x.dominio) limit 1;
  if not found then return null; end if;
  v_ped := substring(p_assunto from '(?i)pedido\s*n?[ºo.]?\s*(\d{3,10})');
  if v_ped is null and coalesce(cardinality(p_nfs), 0) = 0 then return null; end if;
  -- todas as parcelas dessas notas já têm boleto: não precisa pedir
  if cardinality(p_nfs) > 0 and exists (select 1 from public.titulos_pagar t where t.fornecedor_id = c.fornecedor_id and t.origem_ref->>'nf' = any (p_nfs) and t.situacao in ('aberto', 'programado'))
     and not exists (select 1 from public.titulos_pagar t where t.fornecedor_id = c.fornecedor_id and t.origem_ref->>'nf' = any (p_nfs) and t.situacao in ('aberto', 'programado')
       and not exists (select 1 from public.titulos_anexos a where a.tipo = 'pagar' and a.titulo_id = t.id and a.categoria = 'boleto')) then return null; end if;
  v_ref := concat_ws(' · ', 'pedido ' || v_ped, 'NF ' || nullif(array_to_string(p_nfs, ', '), ''));
  insert into public.boletos_pedidos (fornecedor_id, chave, para, assunto, texto, mensagem_id)
  values (c.fornecedor_id, coalesce('pedido ' || v_ped, 'nf ' || p_nfs[1]), c.para, 'Boletos em PDF · ' || v_ref,
    E'Prezados,\n\nRecebemos o e-mail referente a: ' || v_ref || E'.\n\nOs boletos vieram apenas por link. Para programar o pagamento, precisamos dos arquivos em PDF anexados ao e-mail.\n\nPor gentileza, respondam a esta mensagem com os boletos de todas as parcelas em anexo, em PDF. Não conseguimos receber boletos por link.\n\nAtenciosamente,\nFinanceiro\nNOX Performance Engineering', p_mensagem)
  on conflict (fornecedor_id, chave) do nothing returning id into v_id;
  return v_id;
end $$;

-- O script do financeiro pega a fila. Cada pedido é entregue uma vez só: se a confirmação falhar, não sai repetido
create or replace function public.boletos_pedidos_pegar() returns jsonb
language sql security definer set search_path = public as $$
  with p as (update public.boletos_pedidos set situacao = 'enviando', tentado_em = now()
     where id in (select id from public.boletos_pedidos where situacao = 'pendente' order by id limit 10 for update skip locked) returning id, para, assunto, texto)
  select coalesce(jsonb_agg(to_jsonb(p) order by id), '[]') from p $$;
create or replace function public.boleto_pedido_confirmar(p_id bigint, p_ok boolean, p_erro text default null) returns void
language sql security definer set search_path = public as $$
  update public.boletos_pedidos set situacao = case when p_ok then 'enviado' else 'erro' end, enviado_em = case when p_ok then now() end, erro = left(p_erro, 300) where id = p_id and situacao = 'enviando' $$;

-- CPF para abrir PDF com senha: fica só no cofre
create or replace function public.leitor_boletos_cpf_guardar(p_cpf text) returns void
language plpgsql security definer set search_path = public, vault as $$
declare v_id uuid;
begin
  if p_cpf !~ '^\d{11}$' then raise exception 'CPF inválido'; end if;
  select id into v_id from vault.secrets where name = 'leitor_boletos_cpf';
  if v_id is null then perform vault.create_secret(p_cpf, 'leitor_boletos_cpf', 'CPF para abrir faturas em PDF com senha');
  else perform vault.update_secret(v_id, p_cpf, 'leitor_boletos_cpf', 'CPF para abrir faturas em PDF com senha'); end if;
  update public.leitor_boletos set cpf_guardado_em = now(), atualizado_em = now() where id = 1;
  -- os e-mails que estavam com senha voltam para a fila de leitura
  update public.boletos_email_mensagens set mensagem_id = mensagem_id || '_relido' || id, com_senha = 0 where com_senha > 0;
end $$;
create or replace function public.leitor_boletos_cpf_ler() returns text
language sql stable security definer set search_path = public, vault as $$ select decrypted_secret from vault.decrypted_secrets where name = 'leitor_boletos_cpf' $$;

revoke execute on function public.boleto_pedido_criar(text, timestamptz, text, text, text[]) from public, anon, authenticated;
revoke execute on function public.boletos_pedidos_pegar() from public, anon, authenticated;
revoke execute on function public.boleto_pedido_confirmar(bigint, boolean, text) from public, anon, authenticated;
revoke execute on function public.leitor_boletos_cpf_guardar(text) from public, anon, authenticated;
revoke execute on function public.leitor_boletos_cpf_ler() from public, anon, authenticated;
grant execute on function public.boleto_pedido_criar(text, timestamptz, text, text, text[]) to service_role;
grant execute on function public.boletos_pedidos_pegar() to service_role;
grant execute on function public.boleto_pedido_confirmar(bigint, boolean, text) to service_role;
grant execute on function public.leitor_boletos_cpf_guardar(text) to service_role;
grant execute on function public.leitor_boletos_cpf_ler() to service_role;

select public.ligar_auditoria('boletos_pedidos');
select public.ligar_tempo_real('boletos_pedidos');
