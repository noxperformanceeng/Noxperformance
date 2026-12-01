-- =====================================================================
-- 214 · Melhorias do sistema (pedidos da equipe em um lugar só)
--  · Tela nova "Melhorias do sistema", aberta a todos que têm login: cada pessoa escreve o que falta,
--    o que pode melhorar ou o que está dando erro no sistema (fim dos pedidos soltos no WhatsApp).
--  · Todo mundo vê os pedidos da equipe (para não repetir) e pode marcar "Eu também preciso".
--  · Quem pediu pode corrigir o texto enquanto o pedido ainda não foi analisado.
--  · Só o administrador (Paulo e Leila) muda a situação (nova → em análise → fazendo → feita / não vai
--    ser feita), define a prioridade, responde e apaga.
--  · Itens "internos" (pendências do Paulo com o Claude, que podem citar valores) só o administrador vê.
--  · Nada existente muda. Para desfazer: tirar o item do menu (as tabelas ficam sem uso).
-- =====================================================================

create table if not exists public.melhorias (
  id            bigint generated always as identity primary key,
  autor_id      uuid not null default auth.uid() references auth.users(id),
  tipo          text not null default 'melhoria' check (tipo in ('falta', 'melhoria', 'erro', 'decisao')),
  area          text,                                  -- área do menu (slug) ou 'geral'
  tela          text,                                  -- nome da tela, quando a pessoa sabe qual é
  texto         text not null check (length(btrim(texto)) between 3 and 3000),
  interna       boolean not null default false,        -- só o administrador vê
  origem        text not null default 'equipe' check (origem in ('equipe', 'pendencias')),
  prioridade    smallint check (prioridade between 1 and 3),   -- 1 alta · 2 média · 3 baixa
  situacao      text not null default 'nova' check (situacao in ('nova', 'analise', 'fazendo', 'feita', 'descartada')),
  resposta      text check (resposta is null or length(resposta) <= 3000),
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  concluida_em  timestamptz,
  concluida_por uuid references auth.users(id)
);
create index if not exists melhorias_situacao_idx on public.melhorias (situacao, criado_em desc);
create index if not exists melhorias_autor_idx on public.melhorias (autor_id);

create table if not exists public.melhorias_apoios (
  melhoria_id bigint not null references public.melhorias(id) on delete cascade,
  usuario_id  uuid not null default auth.uid() references auth.users(id),
  criado_em   timestamptz not null default now(),
  primary key (melhoria_id, usuario_id)
);
create index if not exists melhorias_apoios_usuario_idx on public.melhorias_apoios (usuario_id);

-- Guarda: quem não é administrador só mexe no próprio pedido ainda "nova" e só no texto/tipo/área/tela.
-- Também carimba a data de alteração e quem concluiu.
create or replace function public.melhorias_guarda()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if auth.uid() is not null and not public.eh_admin() then   -- sem login = rotina do sistema
      new.situacao := 'nova'; new.resposta := null; new.prioridade := null; new.interna := false; new.origem := 'equipe';
      new.concluida_em := null; new.concluida_por := null;
      if new.tipo = 'decisao' then new.tipo := 'melhoria'; end if;
    end if;
    if new.situacao = 'feita' and new.concluida_em is null then new.concluida_em := now(); new.concluida_por := auth.uid(); end if;
    return new;
  end if;
  if auth.uid() is not null and not public.eh_admin() then
    if new.autor_id is distinct from old.autor_id or new.situacao is distinct from old.situacao
       or new.resposta is distinct from old.resposta or new.prioridade is distinct from old.prioridade
       or new.interna is distinct from old.interna or new.origem is distinct from old.origem
       or new.concluida_em is distinct from old.concluida_em or new.concluida_por is distinct from old.concluida_por
       or new.criado_em is distinct from old.criado_em or new.tipo = 'decisao' then
      raise exception 'Só o administrador muda a situação, a prioridade ou a resposta do pedido';
    end if;
  end if;
  new.atualizado_em := now();
  if new.situacao = 'feita' and old.situacao is distinct from 'feita' then
    new.concluida_em := now(); new.concluida_por := auth.uid();
  elsif new.situacao <> 'feita' and old.situacao = 'feita' then
    new.concluida_em := null; new.concluida_por := null;
  end if;
  return new;
end $$;
revoke execute on function public.melhorias_guarda() from public, anon, authenticated;

create or replace trigger melhorias_guarda before insert or update on public.melhorias
  for each row execute function public.melhorias_guarda();

alter table public.melhorias enable row level security;
alter table public.melhorias_apoios enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'melhorias' and policyname = 'ver melhorias') then
    create policy "ver melhorias" on public.melhorias for select to authenticated
      using ((select public.sou_usuario_ativo()) and (not interna or (select public.eh_admin())));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'melhorias' and policyname = 'pedir melhoria') then
    create policy "pedir melhoria" on public.melhorias for insert to authenticated
      with check ((select public.sou_usuario_ativo()) and autor_id = (select auth.uid()));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'melhorias' and policyname = 'alterar melhoria') then
    create policy "alterar melhoria" on public.melhorias for update to authenticated
      using ((select public.eh_admin()) or (autor_id = (select auth.uid()) and situacao = 'nova' and (select public.sou_usuario_ativo())))
      with check ((select public.eh_admin()) or (autor_id = (select auth.uid()) and situacao = 'nova'));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'melhorias' and policyname = 'apagar melhoria') then
    create policy "apagar melhoria" on public.melhorias for delete to authenticated
      using ((select public.eh_admin()));
  end if;

  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'melhorias_apoios' and policyname = 'ver apoios') then
    create policy "ver apoios" on public.melhorias_apoios for select to authenticated
      using ((select public.sou_usuario_ativo()));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'melhorias_apoios' and policyname = 'apoiar melhoria') then
    create policy "apoiar melhoria" on public.melhorias_apoios for insert to authenticated
      with check ((select public.sou_usuario_ativo()) and usuario_id = (select auth.uid())
        and exists (select 1 from public.melhorias m where m.id = melhoria_id));   -- só o que a pessoa enxerga
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'melhorias_apoios' and policyname = 'tirar apoio') then
    create policy "tirar apoio" on public.melhorias_apoios for delete to authenticated
      using (usuario_id = (select auth.uid()));
  end if;
end $$;

revoke all on public.melhorias, public.melhorias_apoios from anon;
grant select, insert, update, delete on public.melhorias to authenticated;
grant select, insert, delete on public.melhorias_apoios to authenticated;

select public.ligar_auditoria('melhorias');
select public.ligar_auditoria('melhorias_apoios');
select public.ligar_tempo_real('melhorias');
select public.ligar_tempo_real('melhorias_apoios');
