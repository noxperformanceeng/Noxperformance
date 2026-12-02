-- =====================================================================
-- 224 · Cofre de senhas (RH)
--  · Tela nova "Cofre de senhas" (RH): logins e senhas de notebooks, e-mails, sistemas e plataformas
--    num lugar só. Vê só quem tem a tela liberada: administradores (Paulo e Leila) e o perfil RH (Kawane).
--  · As senhas são embaralhadas no navegador com uma SENHA MESTRA antes de ir para o banco
--    (AES-256 com chave derivada da senha mestra). O banco, o backup, o histórico de alterações e
--    quem mexe no banco só veem texto ilegível. A senha mestra não fica guardada em lugar nenhum.
--  · Fica legível no banco só o que aparece na lista: categoria, título, de quem é e o endereço do site.
--  · A parte embaralhada só sai do banco pela função cofre_abrir, que registra quem abriu, copiou ou editou
--    e quando (os administradores veem). Não dá para ler a senha sem deixar rastro.
--  · Trocar a senha mestra re-embaralha tudo de uma vez (cofre_trocar_senha_mestra). Cópias antigas
--    (backup, histórico) continuam abrindo com a senha mestra antiga: quando alguém sair da empresa,
--    troque também as senhas reais dos acessos que a pessoa usava.
--  · Excluir é só do administrador; o RH inativa. O módulo fica no grupo "config" (não dá acesso à folha).
-- =====================================================================

insert into public.modulos (id, grupo, nome, ordem) values ('cofre_senhas', 'config', 'Cofre de senhas', 95)
on conflict (id) do nothing;
insert into public.permissoes (perfil_id, modulo_id, nivel) values ('rh', 'cofre_senhas', 'editar')
on conflict do nothing;

-- ---------- Senha mestra (uma só, para a empresa) ----------
-- Guarda só o "sal" e um texto de conferência embaralhado: com ele a tela sabe se a senha digitada está certa.
create table if not exists public.cofre_config (
  id           int primary key default 1 check (id = 1),
  sal          text not null,
  iteracoes    int not null check (iteracoes >= 100000),
  verificador  text not null,
  iv           text not null,
  criado_em timestamptz not null default now(), criado_por uuid references public.usuarios(id),
  atualizado_em timestamptz not null default now(), atualizado_por uuid references public.usuarios(id)
);

-- ---------- Senhas ----------
create table if not exists public.cofre_senhas (
  id         bigserial primary key,
  categoria  text not null default 'sistema' check (categoria in ('notebook','email','sistema','marketplace','banco','outro')),
  titulo     text not null check (length(btrim(titulo)) between 2 and 200),   -- ex.: "Notebook da expedição"
  pessoa     text,                                                           -- de quem é o acesso
  endereco   text,                                                           -- site / onde entra
  cifra      text not null,                                                  -- login, senha e observações embaralhados
  iv         text not null,
  situacao   text not null default 'ativo' check (situacao in ('ativo','inativo')),
  criado_em timestamptz not null default now(), criado_por uuid references public.usuarios(id),
  atualizado_em timestamptz not null default now(), atualizado_por uuid references public.usuarios(id)
);
create index if not exists cofre_senhas_titulo_idx on public.cofre_senhas (categoria, titulo);

-- ---------- Quem abriu / copiou ----------
create table if not exists public.cofre_acessos (
  id         bigserial primary key,
  senha_id   bigint references public.cofre_senhas(id) on delete set null,   -- excluída: o histórico fica
  titulo     text,                                                          -- título na hora do acesso
  usuario_id uuid not null default auth.uid() references public.usuarios(id),
  acao       text not null check (acao in ('ver','copiar_login','copiar_senha','editar','trocar_mestra')),
  em         timestamptz not null default now()
);
create index if not exists cofre_acessos_em_idx on public.cofre_acessos (em desc);

create or replace trigger carimbo before insert or update on public.cofre_config for each row execute function public.carimbo_cadastro();
create or replace trigger carimbo before insert or update on public.cofre_senhas for each row execute function public.carimbo_cadastro();
-- incluir exige "criar", alterar exige "alterar", inativar/excluir exige tudo (como os cadastros, 047)
create or replace trigger nivel_acesso before insert or update or delete on public.cofre_senhas for each row execute function public.nivel_cadastro('cofre_senhas');

alter table public.cofre_config enable row level security;
alter table public.cofre_senhas enable row level security;
alter table public.cofre_acessos enable row level security;
do $$ begin
  -- senha mestra: lê quem vê a tela; cria uma vez quem edita; trocar só pela função (re-embaralha tudo junto)
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'cofre_config' and policyname = 'ver cofre_config') then
    create policy "ver cofre_config" on public.cofre_config for select to authenticated using ((select public.pode('cofre_senhas')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'cofre_config' and policyname = 'criar cofre_config') then
    create policy "criar cofre_config" on public.cofre_config for insert to authenticated with check ((select public.pode('cofre_senhas', 'editar')));
  end if;

  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'cofre_senhas' and policyname = 'ver cofre_senhas') then
    create policy "ver cofre_senhas" on public.cofre_senhas for select to authenticated using ((select public.pode('cofre_senhas')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'cofre_senhas' and policyname = 'incluir cofre_senhas') then
    create policy "incluir cofre_senhas" on public.cofre_senhas for insert to authenticated with check ((select public.pode('cofre_senhas', 'editar')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'cofre_senhas' and policyname = 'alterar cofre_senhas') then
    create policy "alterar cofre_senhas" on public.cofre_senhas for update to authenticated
      using ((select public.pode('cofre_senhas', 'editar'))) with check ((select public.pode('cofre_senhas', 'editar')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'cofre_senhas' and policyname = 'excluir cofre_senhas') then
    create policy "excluir cofre_senhas" on public.cofre_senhas for delete to authenticated using ((select public.eh_admin()));
  end if;

  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'cofre_acessos' and policyname = 'ver cofre_acessos') then
    create policy "ver cofre_acessos" on public.cofre_acessos for select to authenticated using ((select public.eh_admin()));
  end if;
end $$;
revoke all on public.cofre_config, public.cofre_senhas, public.cofre_acessos from anon;
revoke update, delete on public.cofre_config from authenticated;
revoke insert, update, delete on public.cofre_acessos from authenticated;   -- só cofre_abrir registra
-- a parte embaralhada (cifra, iv) não sai por consulta direta: só por cofre_abrir (que registra o acesso)
revoke select on public.cofre_senhas from authenticated;
grant select (id, categoria, titulo, pessoa, endereco, situacao, criado_em, criado_por, atualizado_em, atualizado_por)
  on public.cofre_senhas to authenticated;
grant insert, update on public.cofre_senhas to authenticated;

-- ---------- Abrir uma senha: devolve a parte embaralhada e registra quem, o quê e quando ----------
create or replace function public.cofre_abrir(p_id bigint, p_acao text)
returns table (cifra text, iv text) language plpgsql security definer set search_path = public as $$
declare s public.cofre_senhas;
begin
  if not public.pode('cofre_senhas') then raise exception 'Sem acesso ao cofre de senhas'; end if;
  if p_acao not in ('ver', 'copiar_login', 'copiar_senha', 'editar') then raise exception 'Ação inválida'; end if;
  if p_acao = 'editar' and not public.pode('cofre_senhas', 'alterar') then raise exception 'Sem permissão para editar'; end if;
  select * into s from public.cofre_senhas where id = p_id;
  if not found then raise exception 'Senha não encontrada'; end if;
  insert into public.cofre_acessos (senha_id, titulo, usuario_id, acao) values (s.id, s.titulo, auth.uid(), p_acao);
  return query select s.cifra, s.iv;
end $$;
revoke execute on function public.cofre_abrir(bigint, text) from public, anon;
grant execute on function public.cofre_abrir(bigint, text) to authenticated;

-- Todas as partes embaralhadas, só para trocar a senha mestra (registra a troca)
create or replace function public.cofre_cifras_para_troca()
returns table (id bigint, cifra text, iv text) language plpgsql security definer set search_path = public as $$
begin
  if not public.pode('cofre_senhas', 'total') then raise exception 'Sem permissão para trocar a senha mestra'; end if;
  insert into public.cofre_acessos (senha_id, titulo, usuario_id, acao) values (null, 'Todas (troca da senha mestra)', auth.uid(), 'trocar_mestra');
  return query select c.id, c.cifra, c.iv from public.cofre_senhas c order by c.id;
end $$;
revoke execute on function public.cofre_cifras_para_troca() from public, anon;
grant execute on function public.cofre_cifras_para_troca() to authenticated;

-- ---------- Trocar a senha mestra: tudo re-embaralhado de uma vez ----------
-- p_config: {sal, iteracoes, verificador, iv} · p_itens: [{id, cifra, iv}] com TODAS as senhas
create or replace function public.cofre_trocar_senha_mestra(p_config jsonb, p_itens jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare v_n int; it jsonb;
begin
  if not public.pode('cofre_senhas', 'total') then raise exception 'Sem permissão para trocar a senha mestra'; end if;
  lock table public.cofre_senhas in exclusive mode;
  if (select count(*) from public.cofre_senhas) <> jsonb_array_length(p_itens)
     or exists (select 1 from public.cofre_senhas s where not exists (select 1 from jsonb_array_elements(p_itens) x where (x->>'id')::bigint = s.id)) then
    raise exception 'A lista mudou enquanto a senha era trocada: abra o cofre de novo e tente outra vez';
  end if;
  for it in select * from jsonb_array_elements(p_itens) loop
    update public.cofre_senhas set cifra = it->>'cifra', iv = it->>'iv' where id = (it->>'id')::bigint;
  end loop;
  update public.cofre_config set sal = p_config->>'sal', iteracoes = (p_config->>'iteracoes')::int,
         verificador = p_config->>'verificador', iv = p_config->>'iv', atualizado_em = now(), atualizado_por = auth.uid()
   where id = 1;
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'O cofre ainda não tem senha mestra'; end if;
  return jsonb_array_length(p_itens);
end $$;
revoke execute on function public.cofre_trocar_senha_mestra(jsonb, jsonb) from public, anon;
grant execute on function public.cofre_trocar_senha_mestra(jsonb, jsonb) to authenticated;

select public.ligar_auditoria('cofre_config');
select public.ligar_auditoria('cofre_senhas');
select public.ligar_auditoria('cofre_acessos');
select public.ligar_tempo_real('cofre_config');
select public.ligar_tempo_real('cofre_senhas');
select public.ligar_tempo_real('cofre_acessos');
