-- =====================================================================
-- 229 · Melhorias e ajuste ERP: conversa entre quem pediu e o administrador
--  · Quem fez o pedido agora consegue responder as perguntas do Paulo/Leila dentro do próprio pedido,
--    quantas vezes precisar (antes só o administrador escrevia a "Resposta").
--  · Mensagem nova acende o aviso do outro lado: o administrador vê no número do menu quantos pedidos
--    têm resposta nova da equipe; quem pediu vê no menu quantos pedidos dele têm resposta nova.
--  · A conversa segue a mesma regra de quem vê o pedido (restrito e interno continuam fechados).
--  · As respostas que já existem viram a primeira mensagem de cada pedido. Nada é apagado.
-- =====================================================================

alter table public.melhorias add column if not exists nova_msg_autor boolean not null default false;  -- quem pediu tem mensagem não lida
alter table public.melhorias add column if not exists nova_msg_admin boolean not null default false;  -- o administrador tem mensagem não lida
alter table public.melhorias add column if not exists ultima_msg_em timestamptz;

create table if not exists public.melhorias_mensagens (
  id          bigint generated always as identity primary key,
  melhoria_id bigint not null references public.melhorias(id) on delete cascade,
  autor_id    uuid not null default auth.uid() references auth.users(id),
  texto       text not null check (length(btrim(texto)) between 1 and 3000),
  criado_em   timestamptz not null default now()
);
create index if not exists melhorias_mensagens_mel_idx on public.melhorias_mensagens (melhoria_id, criado_em);

alter table public.melhorias_mensagens enable row level security;
do $$ begin
  -- vê a conversa quem vê o pedido (a regra da tabela melhorias esconde os restritos e internos)
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'melhorias_mensagens' and policyname = 'ver conversa da melhoria') then
    create policy "ver conversa da melhoria" on public.melhorias_mensagens for select to authenticated
      using ((select public.sou_usuario_ativo()) and exists (select 1 from public.melhorias m where m.id = melhoria_id));
  end if;
  -- escreve quem pediu ou o administrador
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'melhorias_mensagens' and policyname = 'escrever na conversa da melhoria') then
    create policy "escrever na conversa da melhoria" on public.melhorias_mensagens for insert to authenticated
      with check (autor_id = (select auth.uid()) and (select public.sou_usuario_ativo())
                  and exists (select 1 from public.melhorias m where m.id = melhoria_id
                                and (m.autor_id = (select auth.uid()) or (select public.eh_admin()))));
  end if;
end $$;
revoke all on public.melhorias_mensagens from anon;
revoke update, delete on public.melhorias_mensagens from authenticated;
grant select, insert on public.melhorias_mensagens to authenticated;

-- Respostas que já existem viram a primeira mensagem (antes do gatilho, para não acender aviso)
insert into public.melhorias_mensagens (melhoria_id, autor_id, texto, criado_em)
select m.id, coalesce(m.concluida_por, (select u.id from public.usuarios u where u.perfil_id = 'admin' and u.ativo order by u.nome desc limit 1)),
       m.resposta, m.atualizado_em
  from public.melhorias m
 where m.resposta is not null and btrim(m.resposta) <> ''
   and not exists (select 1 from public.melhorias_mensagens x where x.melhoria_id = m.id);

-- Perguntas do administrador ainda abertas: avisa quem pediu que tem resposta para ler
update public.melhorias m set nova_msg_autor = true
 where m.resposta is not null and m.origem = 'equipe' and m.situacao in ('nova', 'analise', 'fazendo') and not m.nova_msg_autor
   and not exists (select 1 from public.usuarios u where u.id = m.autor_id and u.perfil_id = 'admin');

-- Mensagem nova: acende o aviso do outro lado (a última fala do administrador fica também em "resposta")
create or replace function public.melhorias_mensagem_nova()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare v_autor uuid;
begin
  select autor_id into v_autor from public.melhorias where id = new.melhoria_id;
  if new.autor_id = v_autor and not public.eh_admin() then
    update public.melhorias set nova_msg_admin = true, nova_msg_autor = false, ultima_msg_em = new.criado_em where id = new.melhoria_id;
  else
    update public.melhorias set nova_msg_autor = (new.autor_id <> v_autor), nova_msg_admin = false, ultima_msg_em = new.criado_em,
           resposta = left(new.texto, 3000)
     where id = new.melhoria_id;
  end if;
  return new;
end $$;
revoke execute on function public.melhorias_mensagem_nova() from public, anon, authenticated;
create or replace trigger melhorias_mensagem_nova after insert on public.melhorias_mensagens
  for each row execute function public.melhorias_mensagem_nova();

-- "Li": cada um apaga só o próprio aviso (quem pediu: os seus pedidos; administrador: o aviso da equipe)
create or replace function public.melhorias_marcar_lidas(p_ids bigint[])
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.sou_usuario_ativo() then return; end if;
  update public.melhorias set nova_msg_autor = false where id = any(p_ids) and autor_id = auth.uid() and nova_msg_autor;
  if public.eh_admin() then
    update public.melhorias set nova_msg_admin = false where id = any(p_ids) and nova_msg_admin;
  end if;
end $$;
revoke execute on function public.melhorias_marcar_lidas(bigint[]) from public, anon;
grant execute on function public.melhorias_marcar_lidas(bigint[]) to authenticated;

select public.ligar_auditoria('melhorias_mensagens');
select public.ligar_tempo_real('melhorias_mensagens');
