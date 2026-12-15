-- =====================================================================
-- 254 · Recados em quadro (cartões que se arrastam, como no Trello)
--  · "Meus recados" continua particular: só quem mandou e quem recebeu veem, como hoje. Nada é apagado.
--  · Quadros por setor (Compras, Estoque, Vendas, Produção e expedição, Financeiro, RH): a equipe do setor vê e
--    move os cartões do quadro. Quem participa vem da permissão que a pessoa JÁ TEM nas telas do setor (Usuários e
--    perfis); mudou a permissão, mudou o quadro. Administrador vê todos.
--  · Colunas fixas: Novo, Em andamento e Feito (as mesmas situações de hoje). Cada pessoa cria listas próprias no
--    quadro dela, e a equipe cria listas no quadro do setor.
--  · Cartão ganha etiquetas e lista de tarefas. Texto e prazo só quem criou altera (no setor, também o
--    administrador). Cartão do setor pode ser passado a outra pessoa do mesmo setor.
--  · Recado criado sozinho pelo sistema (ordem de compra, local de estoque, Full...) fica marcado como automático e
--    vai para uma coluna separada. Os que se fecham sozinhos continuam com a mesma trava.
--  · Segurança: ninguém consegue criar recado já respondido, visto ou feito em nome de outra pessoa.
--  · Desempenho dos colaboradores: cartão de setor que a pessoa cria para ela mesma não conta como recado recebido.
--  · Para desfazer: voltar a tela antiga. Colunas e tabelas novas ficam sem uso, e os recados seguem iguais.
-- =====================================================================

-- ---------- Quadros dos setores ----------
create table if not exists public.recados_quadros (
  id        text primary key,
  nome      text not null,
  ordem     int  not null default 0,
  modulo_id text not null references public.modulos(id),   -- tela que define quem é da equipe
  nivel     text not null check (nivel in ('ver', 'criar', 'alterar', 'editar')),
  ativo     boolean not null default true
);
insert into public.recados_quadros (id, nome, ordem, modulo_id, nivel) values
  ('compras',    'Compras',              10, 'compras',      'criar'),
  ('estoque',    'Estoque',              20, 'almoxarifado', 'criar'),
  ('vendas',     'Vendas',               30, 'perguntas_ml', 'criar'),
  ('producao',   'Produção e expedição', 40, 'separacao',    'criar'),
  ('financeiro', 'Financeiro',           50, 'pagar',        'criar'),
  ('rh',         'RH',                   60, 'lancamentos',  'ver')
on conflict (id) do nothing;
alter table public.recados_quadros enable row level security;
revoke all on public.recados_quadros from anon, authenticated;
grant select on public.recados_quadros to authenticated;

-- Quadros de que a pessoa logada participa (pode() já confere sessão liberada e administrador)
create or replace function public.recados_meus_quadros()
returns setof text
language sql stable security definer
set search_path = public
as $$
  select q.id from public.recados_quadros q 
   where q.ativo and public.pode(q.modulo_id, q.nivel)
     and exists (select 1 from public.usuarios u where u.id = (select auth.uid()) and u.ativo);
$$;
revoke execute on function public.recados_meus_quadros() from public, anon;
grant execute on function public.recados_meus_quadros() to authenticated;

-- Pessoas de cada quadro (só dos quadros de quem pergunta)
create or replace function public.recados_quadro_pessoas()
returns table (quadro_id text, id uuid, nome text)
language sql stable security definer
set search_path = public
as $$
  select q.id, u.id, u.nome
    from public.recados_quadros q
    join public.usuarios u on u.ativo
   where q.id in (select public.recados_meus_quadros())
     and (u.perfil_id = 'admin' or public.nivel_rank(coalesce(
            (select pu.nivel from public.permissoes_usuario pu where pu.usuario_id = u.id and pu.modulo_id = q.modulo_id),
            (select pp.nivel from public.permissoes pp where pp.perfil_id = u.perfil_id and pp.modulo_id = q.modulo_id),
            'nenhum')) >= public.nivel_rank(q.nivel))
   order by q.ordem, u.nome;
$$;
revoke execute on function public.recados_quadro_pessoas() from public, anon;
grant execute on function public.recados_quadro_pessoas() to authenticated;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'recados_quadros' and policyname = 'ver meus quadros') then
    create policy "ver meus quadros" on public.recados_quadros for select to authenticated
      using (id in (select public.recados_meus_quadros()));
  end if;
end $$;

-- ---------- Listas criadas pelas pessoas (particulares ou do setor) ----------
create table if not exists public.recados_listas (
  id           bigint generated always as identity primary key,
  quadro_id    text references public.recados_quadros(id),
  dono_id      uuid references auth.users(id),
  nome         text not null check (length(btrim(nome)) between 1 and 40),
  ordem        double precision not null default 0,
  criado_por   uuid not null default auth.uid() references auth.users(id),
  criado_em    timestamptz not null default now(),
  arquivada_em timestamptz,
  check ((quadro_id is null) <> (dono_id is null))          -- ou é do setor, ou é de uma pessoa
);
create index if not exists recados_listas_quadro_idx on public.recados_listas (quadro_id) where arquivada_em is null;
create index if not exists recados_listas_dono_idx on public.recados_listas (dono_id) where arquivada_em is null;
alter table public.recados_listas enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'recados_listas' and policyname = 'ver listas') then
    create policy "ver listas" on public.recados_listas for select to authenticated
      using ((select public.sessao_liberada()) and (dono_id = (select auth.uid()) or quadro_id in (select public.recados_meus_quadros())));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'recados_listas' and policyname = 'criar listas') then
    create policy "criar listas" on public.recados_listas for insert to authenticated
      with check ((select public.sessao_liberada()) and criado_por = (select auth.uid())
                  and (dono_id = (select auth.uid()) or quadro_id in (select public.recados_meus_quadros())));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'recados_listas' and policyname = 'mudar listas') then
    create policy "mudar listas" on public.recados_listas for update to authenticated
      using ((select public.sessao_liberada()) and (dono_id = (select auth.uid()) or quadro_id in (select public.recados_meus_quadros())))
      with check ((select public.sessao_liberada()) and (dono_id = (select auth.uid()) or quadro_id in (select public.recados_meus_quadros())));
  end if;
end $$;
revoke all on public.recados_listas from anon, authenticated;
grant select, insert (quadro_id, dono_id, nome, ordem) on public.recados_listas to authenticated;
grant update (nome, ordem, arquivada_em) on public.recados_listas to authenticated;

-- ---------- Campos novos do recado ----------
alter table public.recados add column if not exists quadro_id  text references public.recados_quadros(id);   -- vazio = particular
alter table public.recados add column if not exists lista_id   bigint references public.recados_listas(id);  -- vazio = coluna fixa
alter table public.recados add column if not exists posicao    double precision;                             -- ordem na coluna
alter table public.recados add column if not exists etiquetas  text[] not null default '{}';
alter table public.recados add column if not exists editado_em timestamptz;                                  -- texto ou prazo alterado
alter table public.recados add column if not exists automatico boolean not null default false;               -- criado pelo sistema
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'recados_etiquetas_check' and conrelid = 'public.recados'::regclass) then
    alter table public.recados add constraint recados_etiquetas_check
      check (etiquetas <@ array['urgente', 'compras', 'estoque', 'vendas', 'producao', 'financeiro', 'rh', 'sistema']);
  end if;
end $$;
create index if not exists recados_quadro_idx on public.recados (quadro_id) where quadro_id is not null;
create index if not exists recados_lista_idx on public.recados (lista_id) where lista_id is not null;

-- Arquivou a lista: os cartões dela voltam para Em andamento (nenhum some)
create or replace function public.recados_lista_arquivada()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if new.arquivada_em is not null and old.arquivada_em is null then
    update public.recados set lista_id = null where lista_id = new.id;
  end if;
  return new;
end $$;
revoke execute on function public.recados_lista_arquivada() from public, anon, authenticated;
create or replace trigger recados_lista_arquivada after update of arquivada_em on public.recados_listas
  for each row execute function public.recados_lista_arquivada();

-- Marca o recado criado por uma rotina do sistema (o comando veio de dentro de outra função do banco)
create or replace function public.recados_marca_automatico()
returns trigger
language plpgsql
set search_path = public
as $$
declare v_pilha text;
begin
  get diagnostics v_pilha = pg_context;
  new.automatico := regexp_replace(v_pilha, '^[^\n]*\n?', '') ~ 'function (?!inline_code_block)';
  return new;
end $$;
revoke execute on function public.recados_marca_automatico() from public, anon, authenticated;
create or replace trigger recados_marca_automatico before insert on public.recados
  for each row execute function public.recados_marca_automatico();

-- Recados automáticos que já existem (reconhecidos pela tela que abrem)
update public.recados set automatico = true
 where not automatico
   and link ~ '^pages/(compras/pedidos\.html|compras/solicitacoes\.html\?abrir=|comercial/reposicao-full\.html\?item=|cadastros/produtos\.html\?(abrir|novo)=|cadastros/fornecedores\.html\?abrir=|financeiro/contas-pagar\.html\?nfpend=|rh/ponto\.html\?importar=)';

-- ---------- Quem vê e quem cria ----------
-- No quadro do setor só conta a equipe de hoje: quem perdeu a permissão do setor deixa de ver, mesmo tendo criado o cartão
alter policy "ver meus recados" on public.recados
  using (((quadro_id is null and (de_id = (select auth.uid()) or para_id = (select auth.uid()))) or quadro_id in (select public.recados_meus_quadros()))
         and (select public.sessao_liberada()));
alter policy "marcar recado" on public.recados
  using (((quadro_id is null and (de_id = (select auth.uid()) or para_id = (select auth.uid()))) or (quadro_id in (select public.recados_meus_quadros()) and (select auth.uid()) in (de_id, para_id)))
         and (select public.sessao_liberada()))
  with check (((quadro_id is null and (de_id = (select auth.uid()) or para_id = (select auth.uid()))) or (quadro_id in (select public.recados_meus_quadros()) and (select auth.uid()) in (de_id, para_id)))
         and (select public.sessao_liberada()));
-- particular: para outra pessoa, como hoje. Do setor: só em quadro meu e para alguém da equipe (pode ser eu mesmo)
alter policy "mandar recado" on public.recados
  with check (de_id = (select auth.uid()) and (select public.sessao_liberada()) and lista_id is null
              and ((quadro_id is null and para_id <> (select auth.uid()))
                   or (quadro_id, para_id) in (select p.quadro_id, p.id from public.recados_quadro_pessoas() p)));
-- conversa e anexos acompanham quem vê o recado
alter policy "ver conversa dos meus recados" on public.recados_mensagens
  using ((select public.sessao_liberada()) and exists (select 1 from public.recados r where r.id = recado_id
           and ((r.quadro_id is null and (r.de_id = (select auth.uid()) or r.para_id = (select auth.uid()))) or r.quadro_id in (select public.recados_meus_quadros()))));
alter policy "responder nos meus recados" on public.recados_mensagens
  with check (autor_id = (select auth.uid()) and (select public.sessao_liberada())
              and exists (select 1 from public.recados r where r.id = recado_id
                and ((r.quadro_id is null and (r.de_id = (select auth.uid()) or r.para_id = (select auth.uid()))) or r.quadro_id in (select public.recados_meus_quadros()))));
alter policy "ver anexos dos meus recados" on public.recados_anexos
  using ((select public.sessao_liberada()) and exists (select 1 from public.recados r where r.id = recado_id
           and ((r.quadro_id is null and (r.de_id = (select auth.uid()) or r.para_id = (select auth.uid()))) or r.quadro_id in (select public.recados_meus_quadros()))));
alter policy "anexar nos meus recados" on public.recados_anexos
  with check (enviado_por = (select auth.uid()) and (select public.sessao_liberada())
              and split_part(caminho, '/', 1) = (select auth.uid())::text
              and exists (select 1 from public.recados r where r.id = recado_id
                and ((r.quadro_id is null and (r.de_id = (select auth.uid()) or r.para_id = (select auth.uid()))) or r.quadro_id in (select public.recados_meus_quadros()))));
alter policy "recados ler" on storage.objects
  using (bucket_id = 'recados' and (select public.sessao_liberada()) and (
           (storage.foldername(name))[1] = (select auth.uid())::text
           or exists (select 1 from public.recados_anexos a join public.recados r on r.id = a.recado_id
                       where a.caminho = name
                         and ((r.quadro_id is null and (r.de_id = (select auth.uid()) or r.para_id = (select auth.uid()))) or r.quadro_id in (select public.recados_meus_quadros())))));

-- Ninguém cria recado já "visto", "feito" ou com resposta em nome de outro, nem muda a data da mensagem
revoke insert on public.recados from authenticated;
grant insert (para_id, texto, link, prazo, grupo, quadro_id, etiquetas) on public.recados to authenticated;
revoke update (resposta) on public.recados from authenticated;      -- a resposta entra pela conversa
revoke insert on public.recados_mensagens from authenticated;
grant insert (recado_id, texto) on public.recados_mensagens to authenticated;

-- ---------- Lista de tarefas do cartão ----------
create table if not exists public.recados_tarefas (
  id         bigint generated always as identity primary key,
  recado_id  bigint not null references public.recados(id),
  texto      text not null check (length(btrim(texto)) between 1 and 200),
  feita_em   timestamptz,
  feita_por  uuid references auth.users(id),
  criado_por uuid not null default auth.uid() references auth.users(id),
  criado_em  timestamptz not null default now()
);
create index if not exists recados_tarefas_rec_idx on public.recados_tarefas (recado_id, id);
alter table public.recados_tarefas enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'recados_tarefas' and policyname = 'ver tarefas do recado') then
    create policy "ver tarefas do recado" on public.recados_tarefas for select to authenticated
      using ((select public.sessao_liberada()) and exists (select 1 from public.recados r where r.id = recado_id
               and ((r.quadro_id is null and (r.de_id = (select auth.uid()) or r.para_id = (select auth.uid()))) or r.quadro_id in (select public.recados_meus_quadros()))));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'recados_tarefas' and policyname = 'criar tarefa no recado') then
    create policy "criar tarefa no recado" on public.recados_tarefas for insert to authenticated
      with check (criado_por = (select auth.uid()) and feita_em is null and feita_por is null and (select public.sessao_liberada())
                  and exists (select 1 from public.recados r where r.id = recado_id
                    and ((r.quadro_id is null and (r.de_id = (select auth.uid()) or r.para_id = (select auth.uid()))) or r.quadro_id in (select public.recados_meus_quadros()))));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'recados_tarefas' and policyname = 'marcar tarefa do recado') then
    create policy "marcar tarefa do recado" on public.recados_tarefas for update to authenticated
      using ((select public.sessao_liberada()) and exists (select 1 from public.recados r where r.id = recado_id
               and ((r.quadro_id is null and (r.de_id = (select auth.uid()) or r.para_id = (select auth.uid()))) or r.quadro_id in (select public.recados_meus_quadros()))))
      with check ((select public.sessao_liberada()) and exists (select 1 from public.recados r where r.id = recado_id
               and ((r.quadro_id is null and (r.de_id = (select auth.uid()) or r.para_id = (select auth.uid()))) or r.quadro_id in (select public.recados_meus_quadros()))));
  end if;
  -- tirar um item: só quem escreveu (fica registrado na Auditoria)
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'recados_tarefas' and policyname = 'tirar minha tarefa') then
    create policy "tirar minha tarefa" on public.recados_tarefas for delete to authenticated
      using (criado_por = (select auth.uid()) and (select public.sessao_liberada()) and exists (select 1 from public.recados r where r.id = recado_id
               and ((r.quadro_id is null and (r.de_id = (select auth.uid()) or r.para_id = (select auth.uid()))) or r.quadro_id in (select public.recados_meus_quadros()))));
  end if;
end $$;
revoke all on public.recados_tarefas from anon, authenticated;
grant select, insert (recado_id, texto), delete on public.recados_tarefas to authenticated;
grant update (feita_em) on public.recados_tarefas to authenticated;

-- Quem marcou a tarefa é sempre a pessoa logada (a tela não escolhe)
create or replace function public.recados_tarefa_marcada()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.feita_em  := case when new.feita_em is null then null else now() end;
  new.feita_por := case when new.feita_em is null then null else auth.uid() end;
  return new;
end $$;
revoke execute on function public.recados_tarefa_marcada() from public, anon, authenticated;
create or replace trigger recados_tarefa_marcada before update of feita_em on public.recados_tarefas
  for each row execute function public.recados_tarefa_marcada();

-- ---------- Ações do cartão ----------
-- Mover: 'novo', 'andamento', 'feito' ou o número de uma lista. Particular: só quem recebeu. Setor: a equipe.
create or replace function public.recado_mover(p_id bigint, p_destino text, p_posicao double precision default null)
returns void
language plpgsql security definer
set search_path = public
as $$
declare r public.recados; v_lista bigint;
begin
  if auth.uid() is null or not public.sessao_liberada() then raise exception 'Entre no sistema de novo'; end if;
  select * into r from public.recados where id = p_id for update;
  if r.id is null or not (case when r.quadro_id is null then r.para_id = auth.uid() else r.quadro_id in (select public.recados_meus_quadros()) end) then
    raise exception 'Só quem recebeu o recado (ou a equipe do quadro) pode mover este cartão';
  end if;
  if p_destino ~ '^\d{1,18}$' then
    select l.id into v_lista from public.recados_listas l
     where l.id = p_destino::bigint and l.arquivada_em is null
       and case when r.quadro_id is null then l.dono_id = r.para_id else l.quadro_id = r.quadro_id end;
    if v_lista is null then raise exception 'Esta lista não é do quadro deste cartão'; end if;
  elsif p_destino is null or p_destino not in ('novo', 'andamento', 'feito') then
    raise exception 'Destino inválido';
  end if;
  update public.recados set
      lista_id    = v_lista,
      posicao     = coalesce(p_posicao, posicao),
      iniciado_em = case when p_destino = 'novo' then null when p_destino = 'feito' then iniciado_em else coalesce(iniciado_em, now()) end,
      feito_em    = case when p_destino = 'feito' then coalesce(feito_em, now()) end,
      visto_em    = case when para_id = auth.uid() then coalesce(visto_em, now()) else visto_em end
   where id = p_id;
end $$;

-- Alterar texto e prazo: quem criou (no setor, também o administrador). Recado do sistema não se altera.
create or replace function public.recado_editar(p_id bigint, p_texto text, p_prazo date)
returns void
language plpgsql security definer
set search_path = public
as $$
declare r public.recados;
begin
  if auth.uid() is null or not public.sessao_liberada() then raise exception 'Entre no sistema de novo'; end if;
  select * into r from public.recados where id = p_id for update;
  if r.id is null or not (case when r.quadro_id is null then r.de_id = auth.uid()
                               else (r.de_id = auth.uid() or public.eh_admin()) and r.quadro_id in (select public.recados_meus_quadros()) end) then
    raise exception 'Só quem criou o recado pode alterar o texto e o prazo';
  end if;
  if r.automatico then raise exception 'Recado criado pelo sistema não pode ser alterado'; end if;
  if r.feito_em is not null then raise exception 'Este recado já foi feito: o texto não muda mais'; end if;
  if length(btrim(coalesce(p_texto, ''))) not between 1 and 2000 then raise exception 'Escreva o recado (até 2.000 letras)'; end if;
  update public.recados set texto = btrim(p_texto), prazo = p_prazo, editado_em = now()
   where id = p_id and (texto, prazo) is distinct from (btrim(p_texto), p_prazo);
end $$;

-- Passar para outra pessoa: no setor, qualquer um da equipe, para alguém da equipe; no particular, só quem mandou.
create or replace function public.recado_passar(p_id bigint, p_para uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
declare r public.recados;
begin
  if auth.uid() is null or not public.sessao_liberada() then raise exception 'Entre no sistema de novo'; end if;
  select * into r from public.recados where id = p_id for update;
  if r.id is null or not (case when r.quadro_id is null then r.de_id = auth.uid()
                               else r.quadro_id in (select public.recados_meus_quadros()) end) then
    raise exception 'Você não pode passar este recado para outra pessoa';
  end if;
  if r.automatico then raise exception 'Recado criado pelo sistema não pode ser passado para outra pessoa'; end if;
  if r.feito_em is not null then raise exception 'Este recado já foi feito'; end if;
  if p_para is null or p_para = r.para_id then return; end if;
  if r.quadro_id is null then
    if p_para = r.de_id or not exists (select 1 from public.usuarios u where u.id = p_para and u.ativo) then raise exception 'Escolha outra pessoa'; end if;
    -- o que a primeira pessoa escreveu ou anexou não pode ir para outra
    if r.resposta is not null or exists (select 1 from public.recados_mensagens m where m.recado_id = p_id)
       or exists (select 1 from public.recados_anexos a where a.recado_id = p_id and a.enviado_por <> r.de_id)
       or exists (select 1 from public.recados_tarefas k where k.recado_id = p_id and k.criado_por <> r.de_id) then
      raise exception 'Este recado já tem conversa com %. Mande um recado novo para a outra pessoa', coalesce((select u.nome from public.usuarios u where u.id = r.para_id), 'a primeira pessoa');
    end if;
  elsif not exists (select 1 from public.recados_quadro_pessoas() q where q.quadro_id = r.quadro_id and q.id = p_para) then
    raise exception 'Esta pessoa não participa do quadro';
  end if;
  update public.recados set para_id = p_para, resposta = null,      -- a conversa continua guardada nas mensagens
      visto_em    = case when p_para = auth.uid() then now() end,
      iniciado_em = case when r.quadro_id is null then null else iniciado_em end,
      lista_id    = case when r.quadro_id is null then null else lista_id end,
      posicao     = case when r.quadro_id is null then null else posicao end
   where id = p_id;
end $$;

create or replace function public.recado_etiquetar(p_id bigint, p_etiquetas text[])
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not public.sessao_liberada() then raise exception 'Entre no sistema de novo'; end if;
  update public.recados set etiquetas = coalesce(p_etiquetas, '{}')
   where id = p_id and ((quadro_id is null and auth.uid() in (de_id, para_id)) or quadro_id in (select public.recados_meus_quadros()));
  if not found then raise exception 'Você não pode etiquetar este recado'; end if;
end $$;

revoke execute on function public.recado_mover(bigint, text, double precision) from public, anon;
revoke execute on function public.recado_editar(bigint, text, date) from public, anon;
revoke execute on function public.recado_passar(bigint, uuid) from public, anon;
revoke execute on function public.recado_etiquetar(bigint, text[]) from public, anon;
grant execute on function public.recado_mover(bigint, text, double precision) to authenticated;
grant execute on function public.recado_editar(bigint, text, date) to authenticated;
grant execute on function public.recado_passar(bigint, uuid) to authenticated;
grant execute on function public.recado_etiquetar(bigint, text[]) to authenticated;

-- ---------- Aviso de mensagem nova: no setor, avisa criador e responsável (menos quem escreveu) ----------
create or replace function public.recados_mensagem_nova()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare r public.recados;
begin
  select * into r from public.recados where id = new.recado_id;
  if r.quadro_id is not null then
    update public.recados set nova_msg_para = (new.autor_id <> r.para_id),
           nova_msg_de = (new.autor_id <> r.de_id and r.de_id <> r.para_id), ultima_msg_em = new.criado_em,
           resposta = case when new.autor_id = r.para_id then left(new.texto, 2000) else resposta end
     where id = r.id;
  elsif new.autor_id = r.de_id then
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

-- ---------- Desempenho: cartão de setor criado para si mesmo não conta ----------
do $$
declare v text; v_antes constant text := 'from public.recados r where r.para_id = u.id)';
begin
  select pg_get_functiondef(p.oid) into v from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname = 'desempenho_colaboradores';
  if v is null or position('r.quadro_id' in v) > 0 then return; end if;
  if position(v_antes in v) = 0 then raise exception 'desempenho_colaboradores mudou: conferir a contagem de recados'; end if;
  execute replace(v, v_antes, 'from public.recados r where r.para_id = u.id and not (r.quadro_id is not null and r.de_id = r.para_id))');
end $$;

select public.ligar_auditoria('recados_quadros');
select public.ligar_auditoria('recados_listas');
select public.ligar_auditoria('recados_tarefas');
select public.ligar_tempo_real('recados_quadros');
select public.ligar_tempo_real('recados_listas');
select public.ligar_tempo_real('recados_tarefas');
