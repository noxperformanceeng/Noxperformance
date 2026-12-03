-- =====================================================================
-- 228 · Recados viram conversa (as duas pessoas respondem até resolver)
--  · Antes: só quem recebia o recado podia responder, uma vez. Agora quem mandou e quem recebeu trocam
--    quantas mensagens precisarem dentro do próprio recado (com anexos), até alguém marcar "Feito".
--  · Resposta nova acende o aviso para o outro lado: quem mandou o recado também passa a ser avisado
--    (faixa azul e número no menu) quando chega resposta.
--  · Quem mandou respondeu num recado já "Feito": o recado volta a ficar aberto para quem recebeu.
--  · Recado para várias pessoas: cada pessoa tem a sua conversa separada com quem mandou.
--  · As respostas antigas (campo "resposta") viram a primeira mensagem da conversa. Nada é apagado.
-- =====================================================================

alter table public.recados add column if not exists nova_msg_para boolean not null default false;  -- quem recebeu tem mensagem não lida
alter table public.recados add column if not exists nova_msg_de   boolean not null default false;  -- quem mandou tem mensagem não lida
alter table public.recados add column if not exists ultima_msg_em timestamptz;
create index if not exists recados_nova_de_idx on public.recados (de_id) where nova_msg_de;
grant update (nova_msg_para, nova_msg_de) on public.recados to authenticated;

create table if not exists public.recados_mensagens (
  id        bigint generated always as identity primary key,
  recado_id bigint not null references public.recados(id),
  autor_id  uuid not null default auth.uid() references auth.users(id),
  texto     text not null check (length(btrim(texto)) between 1 and 2000),
  criado_em timestamptz not null default now()
);
create index if not exists recados_mensagens_rec_idx on public.recados_mensagens (recado_id, criado_em);

alter table public.recados_mensagens enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'recados_mensagens' and policyname = 'ver conversa dos meus recados') then
    create policy "ver conversa dos meus recados" on public.recados_mensagens for select to authenticated
      using ((select public.sessao_liberada()) and exists (select 1 from public.recados r where r.id = recado_id
               and (r.de_id = (select auth.uid()) or r.para_id = (select auth.uid()))));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'recados_mensagens' and policyname = 'responder nos meus recados') then
    create policy "responder nos meus recados" on public.recados_mensagens for insert to authenticated
      with check (autor_id = (select auth.uid()) and (select public.sessao_liberada())
                  and exists (select 1 from public.recados r where r.id = recado_id
                                and (r.de_id = (select auth.uid()) or r.para_id = (select auth.uid()))));
  end if;
end $$;
revoke all on public.recados_mensagens from anon;
revoke update, delete on public.recados_mensagens from authenticated;
grant select, insert on public.recados_mensagens to authenticated;

-- Respostas antigas viram a primeira mensagem da conversa (só uma vez; antes do gatilho, para não acender aviso)
insert into public.recados_mensagens (recado_id, autor_id, texto, criado_em)
select r.id, r.para_id, r.resposta, coalesce(r.feito_em, r.iniciado_em, r.visto_em, r.criado_em)
  from public.recados r
 where r.resposta is not null and btrim(r.resposta) <> ''
   and not exists (select 1 from public.recados_mensagens m where m.recado_id = r.id);

-- Mensagem nova: acende o aviso do outro lado; quem mandou respondendo reabre o recado já feito
create or replace function public.recados_mensagem_nova()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare r public.recados;
begin
  select * into r from public.recados where id = new.recado_id;
  if new.autor_id = r.de_id then
    update public.recados set nova_msg_para = true, nova_msg_de = false, ultima_msg_em = new.criado_em,
           feito_em = null, visto_em = case when feito_em is not null then null else visto_em end
     where id = r.id;
  else
    update public.recados set nova_msg_de = true, nova_msg_para = false, ultima_msg_em = new.criado_em,
           resposta = left(new.texto, 2000)          -- última resposta de quem recebeu (telas antigas e relatórios)
     where id = r.id;
  end if;
  return new;
end $$;
revoke execute on function public.recados_mensagem_nova() from public, anon, authenticated;
create or replace trigger recados_mensagem_nova after insert on public.recados_mensagens
  for each row execute function public.recados_mensagem_nova();

-- Cada um só apaga o próprio aviso de mensagem nova (não o do outro)
create or replace function public.recados_guarda_avisos()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null then
    if new.nova_msg_para is distinct from old.nova_msg_para and auth.uid() <> old.para_id then new.nova_msg_para := old.nova_msg_para; end if;
    if new.nova_msg_de is distinct from old.nova_msg_de and auth.uid() <> old.de_id then new.nova_msg_de := old.nova_msg_de; end if;
  end if;
  return new;
end $$;
revoke execute on function public.recados_guarda_avisos() from public, anon, authenticated;
create or replace trigger recados_guarda_avisos before update of nova_msg_para, nova_msg_de on public.recados
  for each row when (pg_trigger_depth() = 0) execute function public.recados_guarda_avisos();

select public.ligar_auditoria('recados_mensagens');
select public.ligar_tempo_real('recados_mensagens');
