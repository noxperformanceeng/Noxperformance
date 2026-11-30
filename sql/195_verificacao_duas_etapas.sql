-- =====================================================================
-- 195 · Verificação em duas etapas: código diário por e-mail
--  · Todo dia, no primeiro acesso, o sistema manda um código de 6 dígitos para o e-mail do login
--    (remetente sistema@noxpecas.com.br, pelo Resend). Sem o código do dia, a pessoa não vê nenhum dado.
--  · O código vale 10 minutos e trava depois de 5 tentativas erradas; dá para pedir outro depois de 1 minuto.
--  · A liberação vale até a meia-noite (horário de Brasília), naquele aparelho: ao acertar o código, o navegador
--    guarda uma "marca do aparelho" do dia. Saiu (ou foi desconectado por 1 hora parado) e entrou de novo no mesmo
--    aparelho → só a senha. Outro aparelho → código de novo. Senha descoberta sozinha não abre o sistema.
--  · A trava é no banco: todas as permissões (pode, eh_admin, meu_nivel, pode_acao…) passam a exigir a
--    verificação do dia. Vale também para quem tentar entrar "por fora" da tela.
--  · Chave liga/desliga (tabela dois_fatores_config): nasce DESLIGADA. Liga primeiro só para alguns usuários
--    (teste), depois para todos. Em emergência (ex.: e-mail fora do ar), desligar volta tudo ao normal na hora.
--  · Integrações automáticas (Mercado Livre, Shopee, Tiny, backup) não usam login de pessoa: não são afetadas.
--  · Sem drop. Para desfazer: desligar a chave (update dois_fatores_config set ativo = false).
-- =====================================================================

-- ---------- Configuração (uma linha só) ----------
create table if not exists public.dois_fatores_config (
  id            smallint primary key default 1 check (id = 1),
  ativo         boolean not null default false,       -- false = ninguém precisa de código
  todos         boolean not null default false,       -- true = vale para todos os usuários
  usuarios      uuid[]  not null default '{}',        -- quando todos = false: só estes usuários
  atualizado_em timestamptz not null default now(),
  atualizado_por uuid default auth.uid()
);
insert into public.dois_fatores_config (id) values (1) on conflict do nothing;
alter table public.dois_fatores_config enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'dois_fatores_config' and policyname = 'admin ve dois fatores') then
    create policy "admin ve dois fatores" on public.dois_fatores_config for select to authenticated using ((select public.eh_admin()));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'dois_fatores_config' and policyname = 'admin altera dois fatores') then
    create policy "admin altera dois fatores" on public.dois_fatores_config for update to authenticated
      using ((select public.eh_admin())) with check ((select public.eh_admin()));
  end if;
end $$;
revoke all on table public.dois_fatores_config from anon;

-- ---------- Códigos enviados (só o servidor lê; o código fica guardado embaralhado) ----------
create table if not exists public.dois_fatores_codigos (
  id          bigserial primary key,
  usuario_id  uuid not null references auth.users(id) on delete cascade,
  sessao_id   uuid not null,
  sal         text not null,
  hash        text not null,
  criado_em   timestamptz not null default now(),
  expira_em   timestamptz not null,
  tentativas  int not null default 0,
  usado_em    timestamptz
);
create index if not exists dois_fatores_codigos_usuario on public.dois_fatores_codigos (usuario_id, criado_em desc);
alter table public.dois_fatores_codigos enable row level security;   -- sem política: ninguém lê pela tela
revoke all on table public.dois_fatores_codigos from anon, authenticated;

-- ---------- Logins liberados no dia ----------
create table if not exists public.dois_fatores_sessoes (
  sessao_id     uuid not null,
  usuario_id    uuid not null references auth.users(id) on delete cascade,
  dia           date not null,
  verificado_em timestamptz not null default now(),
  primary key (sessao_id, dia)
);
create index if not exists dois_fatores_sessoes_usuario on public.dois_fatores_sessoes (usuario_id, dia);
alter table public.dois_fatores_sessoes enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'dois_fatores_sessoes' and policyname = 'ver verificacoes') then
    create policy "ver verificacoes" on public.dois_fatores_sessoes for select to authenticated using ((select public.pode('usuarios')));
  end if;
end $$;
revoke all on table public.dois_fatores_sessoes from anon;
revoke insert, update, delete on table public.dois_fatores_sessoes from authenticated;

-- ---------- Aparelhos liberados no dia (marca guardada no navegador; aqui só a versão embaralhada) ----------
create table if not exists public.dois_fatores_aparelhos (
  id          bigserial primary key,
  usuario_id  uuid not null references auth.users(id) on delete cascade,
  token_hash  text not null unique,
  dia         date not null,
  criado_em   timestamptz not null default now(),
  usado_em    timestamptz
);
create index if not exists dois_fatores_aparelhos_usuario on public.dois_fatores_aparelhos (usuario_id, dia);
alter table public.dois_fatores_aparelhos enable row level security;   -- sem política: ninguém lê pela tela
revoke all on table public.dois_fatores_aparelhos from anon, authenticated;

-- ---------- Regras ----------
create or replace function public.dois_fatores_hoje() returns date
language sql stable set search_path = public as $$ select (now() at time zone 'America/Sao_Paulo')::date $$;

create or replace function public.dois_fatores_exigido(p_usuario uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select c.ativo and (c.todos or p_usuario = any(c.usuarios)) from public.dois_fatores_config c where c.id = 1), false)
$$;
revoke execute on function public.dois_fatores_exigido(uuid) from public, anon, authenticated;

-- Este login (sessão) já passou pela verificação de hoje? (sem pessoa logada = integração do servidor → não se aplica)
create or replace function public.sessao_liberada() returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is null
      or not public.dois_fatores_exigido(auth.uid())
      or exists (select 1 from public.dois_fatores_sessoes s
                  where s.sessao_id = nullif(auth.jwt() ->> 'session_id', '')::uuid
                    and s.usuario_id = auth.uid()
                    and s.dia = public.dois_fatores_hoje())
$$;
revoke execute on function public.sessao_liberada() from public;
grant execute on function public.sessao_liberada() to authenticated, anon;   -- usada dentro das regras (RLS); sem login devolve true e as outras regras barram

-- Para a tela: precisa de código? já está liberado? para qual e-mail vai?
create or replace function public.dois_fatores_status() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'exigido',  public.dois_fatores_exigido(auth.uid()),
    'liberado', public.sessao_liberada(),
    'email',    (select regexp_replace(email, '^(.{2})[^@]*(@.*)$', '\1•••\2') from auth.users where id = auth.uid()))
  where auth.uid() is not null
$$;
revoke execute on function public.dois_fatores_status() from public, anon;
grant execute on function public.dois_fatores_status() to authenticated;

-- Gera o código (chamada só pelo servidor, na função dois-fatores, que manda o e-mail)
create or replace function public.dois_fatores_novo_codigo(p_usuario uuid, p_sessao uuid) returns text
language plpgsql volatile security definer set search_path = public as $$
declare v_cod text; v_sal text; v_ult timestamptz; v_qtd int;
begin
  if p_usuario is null or p_sessao is null then raise exception 'Login inválido. Entre de novo.'; end if;
  if not exists (select 1 from public.usuarios where id = p_usuario and ativo) then raise exception 'Seu acesso está desativado. Fale com o administrador.'; end if;
  select max(criado_em), count(*) into v_ult, v_qtd from public.dois_fatores_codigos
   where usuario_id = p_usuario and criado_em > now() - interval '1 hour';
  if v_ult > now() - interval '60 seconds' then raise exception 'Aguarde 1 minuto para pedir outro código.'; end if;
  if v_qtd >= 6 then raise exception 'Muitos códigos pedidos. Tente de novo daqui a 1 hora.'; end if;
  update public.dois_fatores_codigos set usado_em = now() where usuario_id = p_usuario and usado_em is null;   -- só vale o último
  v_cod := lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint % 1000000))::text, 6, '0');
  v_sal := encode(extensions.gen_random_bytes(16), 'hex');
  insert into public.dois_fatores_codigos (usuario_id, sessao_id, sal, hash, expira_em)
  values (p_usuario, p_sessao, v_sal, encode(extensions.digest(v_sal || v_cod, 'sha256'), 'hex'), now() + interval '10 minutes');
  return v_cod;
end $$;
revoke execute on function public.dois_fatores_novo_codigo(uuid, uuid) from public, anon, authenticated;
grant execute on function public.dois_fatores_novo_codigo(uuid, uuid) to service_role;

-- Confere o código digitado (não dá erro: devolve ok/erro, para a tentativa errada ficar contada)
create or replace function public.dois_fatores_verificar(p_codigo text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_sessao uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid; c public.dois_fatores_codigos; v_cod text; v_marca text;
begin
  if v_uid is null or v_sessao is null then return jsonb_build_object('ok', false, 'erro', 'Login vencido. Entre de novo.'); end if;
  select * into c from public.dois_fatores_codigos
   where usuario_id = v_uid and sessao_id = v_sessao and usado_em is null order by id desc limit 1 for update;
  if c.id is null then return jsonb_build_object('ok', false, 'erro', 'Nenhum código válido. Clique em "Enviar outro código".'); end if;
  if c.expira_em < now() then
    update public.dois_fatores_codigos set usado_em = now() where id = c.id;
    return jsonb_build_object('ok', false, 'erro', 'O código venceu (vale 10 minutos). Clique em "Enviar outro código".');
  end if;
  v_cod := regexp_replace(coalesce(p_codigo, ''), '\D', '', 'g');
  if encode(extensions.digest(c.sal || v_cod, 'sha256'), 'hex') <> c.hash then
    update public.dois_fatores_codigos set tentativas = tentativas + 1, usado_em = case when tentativas + 1 >= 5 then now() end where id = c.id;
    return jsonb_build_object('ok', false, 'erro', case when c.tentativas + 1 >= 5
      then 'Código errado 5 vezes: ele foi cancelado. Clique em "Enviar outro código".'
      else 'Código errado. Restam ' || (5 - c.tentativas - 1) || ' tentativa(s).' end);
  end if;
  update public.dois_fatores_codigos set usado_em = now() where id = c.id;
  insert into public.dois_fatores_sessoes (sessao_id, usuario_id, dia) values (v_sessao, v_uid, public.dois_fatores_hoje())
  on conflict (sessao_id, dia) do nothing;
  v_marca := encode(extensions.gen_random_bytes(24), 'hex');   -- marca do aparelho, vale só hoje
  insert into public.dois_fatores_aparelhos (usuario_id, token_hash, dia)
  values (v_uid, encode(extensions.digest(v_marca, 'sha256'), 'hex'), public.dois_fatores_hoje());
  return jsonb_build_object('ok', true, 'aparelho', v_marca);
end $$;
revoke execute on function public.dois_fatores_verificar(text) from public, anon;
grant execute on function public.dois_fatores_verificar(text) to authenticated;

-- Entrou de novo no mesmo aparelho no mesmo dia (ex.: depois de 1 hora parado): a marca do aparelho libera sem código
create or replace function public.dois_fatores_lembrar(p_aparelho text) returns boolean
language plpgsql volatile security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_sessao uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid; v_id bigint;
begin
  if v_uid is null or v_sessao is null or coalesce(length(p_aparelho), 0) < 40 then return false; end if;
  select id into v_id from public.dois_fatores_aparelhos
   where token_hash = encode(extensions.digest(p_aparelho, 'sha256'), 'hex') and usuario_id = v_uid and dia = public.dois_fatores_hoje();
  if v_id is null then return false; end if;
  update public.dois_fatores_aparelhos set usado_em = now() where id = v_id;
  insert into public.dois_fatores_sessoes (sessao_id, usuario_id, dia) values (v_sessao, v_uid, public.dois_fatores_hoje())
  on conflict (sessao_id, dia) do nothing;
  return true;
end $$;
revoke execute on function public.dois_fatores_lembrar(text) from public, anon;
grant execute on function public.dois_fatores_lembrar(text) to authenticated;

-- Limpeza: códigos e marcas com mais de 30 dias saem sozinhos (todo dia às 3h)
create or replace function public.dois_fatores_limpar() returns void
language sql security definer set search_path = public as $$
  delete from public.dois_fatores_codigos where criado_em < now() - interval '30 days';
  delete from public.dois_fatores_aparelhos where criado_em < now() - interval '30 days';
$$;
revoke execute on function public.dois_fatores_limpar() from public, anon, authenticated;
do $$ begin
  if not exists (select 1 from cron.job where jobname = 'dois_fatores_limpar') then
    perform cron.schedule('dois_fatores_limpar', '0 6 * * *', 'select public.dois_fatores_limpar()');
  end if;
end $$;

-- ---------- A trava: todas as permissões passam a exigir a verificação do dia ----------
create or replace function public.eh_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select public.sessao_liberada() and coalesce((select perfil_id = 'admin' from usuarios where id = auth.uid() and ativo), false)
$$;

create or replace function public.meu_perfil() returns text
language sql stable security definer set search_path = public as $$
  select perfil_id from usuarios where id = auth.uid() and ativo and public.sessao_liberada()
$$;

create or replace function public.meu_nivel(p_modulo text) returns text
language sql stable security definer set search_path = public as $$
  select case
    when not public.sessao_liberada() then 'nenhum'
    when public.eh_admin() then 'editar'
    else coalesce(
      (select nivel from permissoes_usuario where usuario_id = auth.uid() and modulo_id = p_modulo),
      (select nivel from permissoes where perfil_id = public.meu_perfil() and modulo_id = p_modulo),
      'nenhum') end
$$;

create or replace function public.pode_acao(p_acao text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.sessao_liberada() and (public.eh_admin() or coalesce(
    (select permitido from public.usuario_acoes where usuario_id = auth.uid() and acao_id = p_acao),
    exists (select 1 from public.perfil_acoes pa join public.usuarios u on u.perfil_id = pa.perfil_id where u.id = auth.uid() and pa.acao_id = p_acao),
    false))
$$;

create or replace function public.sou_usuario_ativo() returns boolean
language sql stable security definer set search_path = public as $$
  select public.sessao_liberada() and coalesce((select ativo from public.usuarios where id = auth.uid()), false)
$$;

create or replace function public.usuarios_nomes() returns table(id uuid, nome text)
language sql stable security definer set search_path = public as $$
  select u.id, u.nome from usuarios u
   where exists (select 1 from usuarios me where me.id = auth.uid() and me.ativo) and public.sessao_liberada()
$$;

create or replace function public.recados_pessoas() returns table(id uuid, nome text)
language sql stable security definer set search_path = public as $$
  select u.id, u.nome from public.usuarios u
   where u.ativo and exists (select 1 from public.usuarios e where e.id = (select auth.uid()) and e.ativo) and public.sessao_liberada()
   order by u.nome;
$$;

-- Recados e favoritos (regras por "é meu", sem pode()): também exigem a verificação do dia
alter policy "ver meus recados" on public.recados
  using (((de_id = (select auth.uid())) or (para_id = (select auth.uid()))) and (select public.sessao_liberada()));
alter policy "marcar recado" on public.recados
  using (((de_id = (select auth.uid())) or (para_id = (select auth.uid()))) and (select public.sessao_liberada()))
  with check (((de_id = (select auth.uid())) or (para_id = (select auth.uid()))) and (select public.sessao_liberada()));
alter policy "mandar recado" on public.recados
  with check ((de_id = (select auth.uid())) and (para_id <> (select auth.uid())) and (select public.sessao_liberada()));
alter policy "meus favoritos" on public.usuarios_favoritos
  using ((usuario_id = (select auth.uid())) and (select public.sessao_liberada()))
  with check ((usuario_id = (select auth.uid())) and (select public.sessao_liberada()));

-- Auditoria: quem ligou/desligou e quem foi verificado quando. Os códigos NÃO vão para a auditoria
-- (com o "sal" guardado, um código de 6 números seria fácil de descobrir). Tempo real não se aplica a estas tabelas.
select public.ligar_auditoria('dois_fatores_config');
select public.ligar_auditoria('dois_fatores_sessoes');
