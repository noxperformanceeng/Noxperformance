-- =====================================================================
-- 221 · Comentários do Instagram na tela "WhatsApp e Instagram"
--  · Aba nova "Comentários": os comentários dos posts da @ da NOX chegam sozinhos (busca a cada
--    minuto, junto com o Direct) e a equipe responde pelo sistema — a resposta sai pública, embaixo
--    do comentário, como resposta da NOX.
--  · Comentário novo de cliente fica "aguardando resposta" (em vermelho) até alguém responder ou
--    clicar "Marcar como respondido". Respostas dadas pelo app do Instagram também são gravadas.
--  · Na primeira busca entram os comentários antigos dos últimos posts, mas só os dos últimos 3 dias
--    ficam como "aguardando".
--  · Quem vê e responde: quem tem a tela WhatsApp e Instagram (hoje Comercial, RH e administradores).
--  · Nada existente muda. Para desfazer: basta não usar a aba (a tabela pode ficar).
-- =====================================================================

create table if not exists public.atendimento_comentarios (
  id              bigserial primary key,
  conta_id        bigint not null references public.atendimento_contas(id),
  externo_id      text,                                   -- código do comentário na Meta: não deixa repetir
  pai_id          bigint references public.atendimento_comentarios(id),  -- resposta → comentário de cima
  post_externo_id text not null,                          -- post (mídia) onde foi feito o comentário
  post_link       text,
  post_legenda    text,
  usuario_ig      text,                                   -- @ de quem comentou
  autor_externo_id text,
  texto           text,
  direcao         text not null check (direcao in ('entrada','saida')),
  origem          text not null check (origem in ('cliente','sistema','celular')),
  status          text not null default 'recebida' check (status in ('recebida','enviando','enviada','erro')),
  erro            text,
  aguardando      boolean not null default false,         -- só no comentário de cima
  ultima_em       timestamptz,                            -- última atividade da conversa (só no de cima)
  enviado_por     uuid references public.usuarios(id),
  comentado_em    timestamptz not null default now(),
  criado_em       timestamptz not null default now()
);
create unique index if not exists atendimento_comentarios_ext_uk on public.atendimento_comentarios (externo_id);
create index if not exists atendimento_comentarios_pai_idx on public.atendimento_comentarios (pai_id, comentado_em);
create index if not exists atendimento_comentarios_post_idx on public.atendimento_comentarios (post_externo_id);
create index if not exists atendimento_comentarios_lista_idx on public.atendimento_comentarios (ultima_em desc) where pai_id is null;
comment on table public.atendimento_comentarios is 'Comentários dos posts do Instagram da NOX e as respostas (pelo sistema e pelo app)';

-- Responder um comentário (a resposta vai embaixo do comentário de cima da conversa)
create or replace function public.atendimento_comentar(p_comentario bigint, p_texto text)
returns bigint language plpgsql security definer set search_path = public as $$
declare c public.atendimento_comentarios; v_id bigint;
begin
  if not (select public.pode('atendimento', 'alterar')) then raise exception 'Sem permissão para responder'; end if;
  select * into c from public.atendimento_comentarios where id = p_comentario;
  if not found then raise exception 'Comentário não encontrado'; end if;
  if c.pai_id is not null then select * into c from public.atendimento_comentarios where id = c.pai_id; end if;
  if c.externo_id is null then raise exception 'Comentário ainda sem código da Meta'; end if;
  p_texto := nullif(btrim(coalesce(p_texto, '')), '');
  if p_texto is null then raise exception 'Escreva a resposta'; end if;
  if length(p_texto) > 2200 then raise exception 'Resposta muito longa (máximo 2.200 caracteres)'; end if;
  insert into public.atendimento_comentarios (conta_id, pai_id, post_externo_id, post_link, post_legenda, texto, direcao, origem, status, enviado_por)
  values (c.conta_id, c.id, c.post_externo_id, c.post_link, c.post_legenda, p_texto, 'saida', 'sistema', 'enviando', auth.uid())
  returning id into v_id;
  update public.atendimento_comentarios set aguardando = false, ultima_em = now() where id = c.id;
  perform public.integracao_disparar('meta-enviar', jsonb_build_object('comentario', v_id));
  return v_id;
end $$;
revoke execute on function public.atendimento_comentar(bigint, text) from public, anon;
grant execute on function public.atendimento_comentar(bigint, text) to authenticated;

-- Tirar da lista de espera sem responder (ex.: "top", emoji)
create or replace function public.atendimento_comentario_dispensar(p_comentario bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not (select public.pode('atendimento', 'alterar')) then raise exception 'Sem permissão'; end if;
  update public.atendimento_comentarios set aguardando = false
   where id = (select coalesce(pai_id, id) from public.atendimento_comentarios where id = p_comentario);
end $$;
revoke execute on function public.atendimento_comentario_dispensar(bigint) from public, anon;
grant execute on function public.atendimento_comentario_dispensar(bigint) to authenticated;

-- ---------- Segurança ----------
alter table public.atendimento_comentarios enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'atendimento_comentarios' and policyname = 'ver atendimento_comentarios') then
    create policy "ver atendimento_comentarios" on public.atendimento_comentarios for select to authenticated
      using ((select public.pode('atendimento')));
  end if;
end $$;
grant select on public.atendimento_comentarios to authenticated;

select public.ligar_auditoria('atendimento_comentarios');
select public.ligar_tempo_real('atendimento_comentarios');
