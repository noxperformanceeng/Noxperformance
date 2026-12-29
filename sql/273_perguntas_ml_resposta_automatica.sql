-- =====================================================================
-- 273 · Perguntas do ML: a IA responde sozinha as perguntas simples (fase 1, decisão do Paulo em 28/12/2026)
--  · Vai sozinha só a sugestão de CONFIANÇA ALTA, sem alerta, sem link e de assunto simples: agradecimento e conversa
--    ("posso chamar vocês?"), garantia, instalação, medida e material, e "vende só o defletor?" (não vendemos separado).
--    Nas perguntas de 19/11 a 28/12 teriam ido sozinhas 27 de 415 (6,5%); a equipe enviou 24 delas sem mudar nada
--    e nas outras 3 só tirou a saudação ou acrescentou uma explicação.
--  · Nunca vai sozinha: compatibilidade, preço/desconto, estoque, prazo/frete, pós-venda (defeito, troca, devolução,
--    pedido atrasado), resposta que diz "não temos / não serve / infelizmente", ou confiança média/baixa.
--  · Antes de ir, a resposta fica 10 minutos na tela com o botão "Segurar". Se alguém mexer no texto, pedir nova
--    sugestão ou responder antes, o envio automático é cancelado para aquela pergunta.
--  · A resposta automática fica marcada como "Automática" (filtro e relatório da tela).
--  · Liga/desliga e minutos de espera: só o administrador, na própria tela. Desligar cancela as que estão esperando.
--  · Um agendamento a cada minuto envia as que já passaram da espera.
-- =====================================================================

alter table public.ml_perguntas add column if not exists auto_situacao text;          -- agendada · segurada · enviando · enviada
alter table public.ml_perguntas add column if not exists auto_envio_em timestamptz;   -- quando vai sozinha (se ninguém segurar)
alter table public.ml_perguntas add column if not exists auto_segurada_por uuid references public.usuarios(id);
alter table public.ml_perguntas add column if not exists auto_segurada_em timestamptz;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.ml_perguntas'::regclass and conname = 'ml_perguntas_auto_situacao_check') then
    alter table public.ml_perguntas add constraint ml_perguntas_auto_situacao_check
      check (auto_situacao in ('agendada', 'segurada', 'enviando', 'enviada'));
  end if;
end $$;
create index if not exists ml_perguntas_auto_idx on public.ml_perguntas (auto_envio_em) where auto_situacao = 'agendada';

insert into public.integracao_config (chave, valor) values ('perguntas_auto_ligado', 'sim'), ('perguntas_auto_minutos', '10')
on conflict (chave) do nothing;

-- A sugestão pode ir sozinha? (regras da fase 1)
create or replace function public.ml_pergunta_auto_pode(q public.ml_perguntas) returns boolean
language sql immutable set search_path = public as $$
  select q.sugestao is not null and q.sugestao_erro is null
     and q.sugestao_confianca = 'alta' and q.sugestao_alerta is null
     and coalesce(q.assunto, 'outro') in ('outro', 'garantia', 'instalacao', 'medida_material')
     and nullif(btrim(coalesce(q.sugestao_indicado, '')), '') is null
     and length(q.sugestao) <= 600
     -- sem link
     and q.sugestao !~* '(https?://|www\.|mercadoli)'
     -- resposta negativa perde venda se estiver errada: sempre passa pela equipe. Exceção: "não vendemos o defletor
     -- separado, só o kit completo" (regra da casa; de 29 vezes, a equipe enviou as 29 sem mudar)
     and regexp_replace(q.sugestao, '(infelizmente,? )?n[aã]o vendemos [^.!?]*separad[^.!?]*', '', 'gi')
         !~* '(n[aã]o (temos|tem |tenho|serve|atende|é compat|e compat|possu|trabalhamos|fabricamos|vendemos|fazemos)|infelizmente|incompat|indispon)'
     -- pergunta de compatibilidade, preço ou pós-venda, mesmo que a IA tenha classificado como outro assunto
     and q.texto !~* '(serv[ei]|compat|meu carro|adapt|desconto|pre[cç]o|valor|parcel|pix|frete|prazo|chega|entreg|estoque|defeito|quebr|vaz|devol|troca|reclam|atras|n[aã]o chegou|rastrei|compr[aeo]|meu pedido|nota fiscal|\mnf\M)'
$$;

-- Ao gravar a sugestão: agenda ou cancela o envio automático. Ao mexer na pergunta: cancela.
create or replace function public.ml_pergunta_auto_avaliar() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_ligado boolean; v_min int;
begin
  -- alguém respondeu pela tela (respondida_por preenchido) → não há mais envio automático
  if tg_op = 'UPDATE' and new.enviando_em is distinct from old.enviando_em and new.respondida_por is not null
     and new.auto_situacao in ('agendada', 'enviando') then
    new.auto_situacao := null; new.auto_envio_em := null;
  end if;
  -- pessoa pediu nova sugestão → segura (quem está mexendo decide)
  if tg_op = 'UPDATE' and auth.uid() is not null and new.sugestao_em is null and old.sugestao_em is not null
     and new.auto_situacao = 'agendada' then
    new.auto_situacao := 'segurada'; new.auto_envio_em := null; new.auto_segurada_por := auth.uid(); new.auto_segurada_em := now();
  end if;
  -- confirmação do envio automático: a função do ML grava "sistema"; aqui vira "automatica"
  if tg_op = 'UPDATE' and new.auto_situacao = 'enviando' and new.resposta is not null and old.resposta is null then
    new.auto_situacao := 'enviada';
    if new.resposta_origem = 'sistema' then new.resposta_origem := 'automatica'; end if;
  end if;
  -- sugestão nova ou mudou: agenda se puder ir sozinha
  if (tg_op = 'INSERT' and new.sugestao is not null) or (tg_op = 'UPDATE' and new.sugestao is distinct from old.sugestao) then
    select coalesce((select valor from integracao_config where chave = 'perguntas_auto_ligado'), 'nao') = 'sim',
           coalesce(nullif((select valor from integracao_config where chave = 'perguntas_auto_minutos'), '')::int, 10)
      into v_ligado, v_min;
    if v_ligado and new.situacao = 'UNANSWERED' and new.resposta is null and new.resposta_pendente is null
       and coalesce(new.auto_situacao, '') not in ('segurada', 'enviando', 'enviada')
       and public.ml_pergunta_auto_pode(new) then
      new.auto_situacao := 'agendada'; new.auto_envio_em := now() + make_interval(mins => v_min);
    elsif new.auto_situacao = 'agendada' then
      new.auto_situacao := null; new.auto_envio_em := null;
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.ml_pergunta_auto_avaliar() from public, anon, authenticated;
create or replace trigger auto_resposta before insert or update on public.ml_perguntas
  for each row execute function public.ml_pergunta_auto_avaliar();

-- Envia as que passaram da espera (agendamento a cada minuto). Interna: ninguém chama pela tela.
create or replace function public.ml_perguntas_enviar_automaticas() returns int
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  if coalesce((select valor from integracao_config where chave = 'perguntas_auto_ligado'), 'nao') <> 'sim' then return 0; end if;
  for r in
    select id from public.ml_perguntas
     where auto_situacao = 'agendada' and auto_envio_em <= now()
       and situacao = 'UNANSWERED' and resposta is null and resposta_pendente is null
       and (enviando_em is null or enviando_em < now() - interval '2 minutes')
     order by auto_envio_em limit 20
     for update skip locked
  loop
    update public.ml_perguntas q set resposta_pendente = q.sugestao, usou_sugestao = true, respondida_por = null,
           enviando_em = now(), resposta_erro = null, auto_situacao = 'enviando', atualizado_em = now()
     where q.id = r.id and public.ml_pergunta_auto_pode(q);
    if found then
      perform public.integracao_disparar('ml-perguntas', jsonb_build_object('acao', 'responder', 'id', r.id));
      n := n + 1;
    else
      update public.ml_perguntas set auto_situacao = null, auto_envio_em = null where id = r.id;
    end if;
  end loop;
  return n;
end $$;
revoke execute on function public.ml_perguntas_enviar_automaticas() from public, anon, authenticated;

-- Botão "Segurar" (e segurar sozinho quando alguém começa a mexer no texto)
create or replace function public.ml_pergunta_segurar(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not (select public.pode('perguntas_ml', 'alterar')) then raise exception 'Sem permissão'; end if;
  update public.ml_perguntas set auto_situacao = 'segurada', auto_envio_em = null, auto_segurada_por = auth.uid(),
         auto_segurada_em = now(), atualizado_em = now()
   where id = p_id and auto_situacao = 'agendada';
end $$;
revoke execute on function public.ml_pergunta_segurar(bigint) from public, anon;
grant execute on function public.ml_pergunta_segurar(bigint) to authenticated;

-- Configuração: todos da tela veem; só o administrador muda
create or replace function public.ml_perguntas_auto_config() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (select public.pode('perguntas_ml')) then raise exception 'Sem permissão'; end if;
  return jsonb_build_object(
    'ligado', coalesce((select valor from integracao_config where chave = 'perguntas_auto_ligado'), 'nao') = 'sim',
    'minutos', coalesce(nullif((select valor from integracao_config where chave = 'perguntas_auto_minutos'), '')::int, 10));
end $$;
revoke execute on function public.ml_perguntas_auto_config() from public, anon;
grant execute on function public.ml_perguntas_auto_config() to authenticated;

create or replace function public.ml_perguntas_auto_definir(p_ligado boolean, p_minutos int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not (select public.eh_admin()) then raise exception 'Só o administrador liga ou desliga a resposta automática'; end if;
  if p_minutos is null or p_minutos < 5 or p_minutos > 120 then raise exception 'Espera entre 5 e 120 minutos'; end if;
  insert into integracao_config (chave, valor) values ('perguntas_auto_ligado', case when p_ligado then 'sim' else 'nao' end)
    on conflict (chave) do update set valor = excluded.valor;
  insert into integracao_config (chave, valor) values ('perguntas_auto_minutos', p_minutos::text)
    on conflict (chave) do update set valor = excluded.valor;
  if not p_ligado then
    update public.ml_perguntas set auto_situacao = null, auto_envio_em = null, atualizado_em = now() where auto_situacao = 'agendada';
  end if;
end $$;
revoke execute on function public.ml_perguntas_auto_definir(boolean, int) from public, anon;
grant execute on function public.ml_perguntas_auto_definir(boolean, int) to authenticated;

do $$ begin
  if not exists (select 1 from cron.job where jobname = 'nox-ml-perguntas-auto') then
    perform cron.schedule('nox-ml-perguntas-auto', '* * * * *', 'select public.ml_perguntas_enviar_automaticas()');
  end if;
end $$;
