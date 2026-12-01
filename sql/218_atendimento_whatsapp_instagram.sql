-- =====================================================================
-- 218 · Atendimento: WhatsApp e Instagram dentro do sistema, ligados ao CRM
--  · Tela nova Atendimento › WhatsApp e Instagram: a equipe lê e responde os clientes pelo sistema
--    (texto e foto/arquivo). Cada conversa fica gravada e ligada à ficha do cliente no CRM:
--      - se o telefone já está num lead do CRM, a conversa entra nesse lead (não cria outro);
--      - se o telefone é de um cliente cadastrado, o lead novo já nasce ligado ao cliente;
--      - senão, a primeira mensagem cria o lead sozinho (canal WhatsApp ou Instagram, etapa "novo").
--  · Mensagens que a equipe mandar pelo celular (quando o número estiver em coexistência) e as do
--    histórico entram na mesma conversa, uma única vez (cada mensagem tem o código da Meta, que não repete).
--  · Fotos, áudios, vídeos e documentos ficam guardados no sistema (área de arquivos privada "atendimento").
--  · Tokens da Meta ficam no cofre do banco (vault), gravados pelo administrador na tela Integrações;
--    nunca no código.
--  · Perfis: Comercial e Pós-venda veem e respondem. Nada é apagado.
--  · Não muda nada no número de WhatsApp da NOX: o sistema só passa a receber o que a Meta enviar
--    para ele depois que alguém ligar a conta (primeiro o número de teste da Meta).
-- =====================================================================

-- ---------- Contas ligadas (número de WhatsApp / perfil do Instagram) ----------
create table if not exists public.atendimento_contas (
  id            bigserial primary key,
  canal         text not null check (canal in ('whatsapp','instagram')),
  id_externo    text not null,                 -- WhatsApp: phone_number_id · Instagram: id da conta profissional
  waba_id       text,                          -- WhatsApp: id da conta WhatsApp Business
  nome          text not null,
  numero        text,                          -- número ou @ exibido
  teste         boolean not null default false, -- número de teste da Meta
  ativo         boolean not null default true,
  criado_em timestamptz not null default now(), criado_por uuid references public.usuarios(id),
  atualizado_em timestamptz not null default now(), atualizado_por uuid references public.usuarios(id),
  unique (canal, id_externo)
);
comment on table public.atendimento_contas is 'Números de WhatsApp e perfis do Instagram ligados ao atendimento do sistema';
create or replace trigger carimbo before insert or update on public.atendimento_contas for each row execute function public.carimbo_cadastro();

-- ---------- Conversas ----------
create table if not exists public.atendimento_conversas (
  id               bigserial primary key,
  conta_id         bigint not null references public.atendimento_contas(id),
  canal            text not null check (canal in ('whatsapp','instagram')),
  contato_externo  text not null,              -- WhatsApp: número do cliente (wa_id) · Instagram: id do cliente
  nome             text,
  telefone         text,
  usuario_ig       text,
  cliente_id       bigint references public.clientes(id),
  lead_id          bigint references public.crm_leads(id),
  ultima_msg_em    timestamptz,
  ultima_msg_texto text,
  ultima_do_cliente timestamptz,               -- abre a janela de 24 h para responder
  aguardando       boolean not null default false,
  responsavel_id   uuid references public.usuarios(id),
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  unique (conta_id, contato_externo)
);
create index if not exists atendimento_conversas_ult_idx on public.atendimento_conversas (ultima_msg_em desc);
create index if not exists atendimento_conversas_lead_idx on public.atendimento_conversas (lead_id);
comment on table public.atendimento_conversas is 'Conversas do WhatsApp e do Instagram, cada uma ligada ao lead do CRM';

-- ---------- Mensagens ----------
create table if not exists public.atendimento_mensagens (
  id            bigserial primary key,
  conversa_id   bigint not null references public.atendimento_conversas(id),
  externo_id    text,                          -- código da mensagem na Meta (wamid / mid): não deixa repetir
  direcao       text not null check (direcao in ('entrada','saida')),
  origem        text not null check (origem in ('cliente','sistema','celular','historico')),
  tipo          text not null default 'text',
  texto         text,
  midia_caminho text,                          -- arquivo guardado no sistema (área "atendimento")
  midia_tipo    text,
  midia_nome    text,
  midia_externa text,                          -- id/URL da mídia na Meta, até baixar
  status        text not null default 'recebida'
                check (status in ('recebida','enviando','enviada','entregue','lida','erro')),
  erro          text,
  enviado_por   uuid references public.usuarios(id),
  enviada_em    timestamptz not null default now(),
  criado_em     timestamptz not null default now()
);
create unique index if not exists atendimento_mensagens_ext_uk on public.atendimento_mensagens (externo_id);   -- vazio pode repetir
create index if not exists atendimento_mensagens_conv_idx on public.atendimento_mensagens (conversa_id, enviada_em);
comment on table public.atendimento_mensagens is 'Mensagens do WhatsApp e do Instagram (recebidas, enviadas pelo sistema e pelo celular)';

-- ---------- Avisos recebidos da Meta (para conferir quando algo não aparecer) ----------
create table if not exists public.meta_eventos (
  id          bigserial primary key,
  recebido_em timestamptz not null default now(),
  objeto      text,
  payload     jsonb,
  erro        text
);
create index if not exists meta_eventos_data_idx on public.meta_eventos (recebido_em desc);
comment on table public.meta_eventos is 'Avisos brutos da Meta (WhatsApp/Instagram) e erros ao gravar; só administrador consulta';

-- ---------- Ligação com o CRM ----------
alter table public.crm_leads add column if not exists atendimento_conversa_id bigint references public.atendimento_conversas(id);

-- só os dígitos finais do telefone (DDD + número), para comparar "11 99999-9999" com "+55 11 9 9999 9999"
create or replace function public.tel_chave(p text)
returns text language sql immutable set search_path = public as $$
  select nullif(right(regexp_replace(coalesce(p, ''), '\D', '', 'g'), 10), '')
$$;
-- compara sem o nono dígito: 11 9 8888-7777 e 11 8888-7777 viram a mesma chave
create or replace function public.tel_chave8(p text)
returns text language sql immutable set search_path = public as $$
  select case when length(d) >= 10 then left(d, 2) || right(d, 8) end
    from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) x
$$;
-- (o número do WhatsApp vem com 55 na frente: tira o país antes)
create or replace function public.tel_sem_pais(p text)
returns text language sql immutable set search_path = public as $$
  select case when d like '55%' and length(d) >= 12 then substr(d, 3) else d end
    from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) x
$$;

-- Liga a conversa ao CRM: lead existente pelo telefone → cliente cadastrado → lead novo. Chamada pelo servidor.
create or replace function public.atendimento_ligar_crm(p_conversa bigint)
returns bigint language plpgsql security definer set search_path = public as $$
declare c public.atendimento_conversas; v_lead bigint; v_cli bigint; v_ch text;
begin
  select * into c from public.atendimento_conversas where id = p_conversa for update;
  if not found then return null; end if;
  if c.lead_id is not null then return c.lead_id; end if;
  v_ch := public.tel_chave8(public.tel_sem_pais(c.telefone));
  -- 1) lead já ligado a esta conversa, ou com o mesmo telefone (o mais recente)
  select id into v_lead from public.crm_leads where atendimento_conversa_id = c.id limit 1;
  if v_lead is null and v_ch is not null then
    select id into v_lead from public.crm_leads where public.tel_chave8(public.tel_sem_pais(telefone)) = v_ch
     order by (etapa in ('novo','em_negociacao','nao_responde')) desc, data_contato desc, id desc limit 1;
  end if;
  if v_lead is null and c.canal = 'instagram' and c.usuario_ig is not null then
    select id into v_lead from public.crm_leads where canal = 'instagram' and conversa_canal = 'instagram' and conversa_id = c.contato_externo limit 1;
  end if;
  -- 2) cliente cadastrado com o mesmo telefone/celular
  if v_ch is not null then
    select id into v_cli from public.clientes
     where public.tel_chave8(public.tel_sem_pais(celular)) = v_ch or public.tel_chave8(public.tel_sem_pais(telefone)) = v_ch
        or exists (select 1 from jsonb_array_elements(coalesce(contatos, '[]'::jsonb)) k where public.tel_chave8(public.tel_sem_pais(k->>'telefone')) = v_ch)
     order by id limit 1;
  end if;
  if v_lead is null then
    insert into public.crm_leads (nome, telefone, canal, data_contato, etapa, cliente_id, conversa_canal, conversa_id, atendimento_conversa_id, observacao)
    values (upper(coalesce(nullif(c.nome, ''), case when c.usuario_ig is not null then '@' || c.usuario_ig end, c.telefone)),
            c.telefone, c.canal, current_date, 'novo', v_cli, c.canal, c.contato_externo, c.id,
            'LEAD CRIADO PELA CONVERSA DO ' || upper(c.canal))
    returning id into v_lead;
  else
    update public.crm_leads set atendimento_conversa_id = coalesce(atendimento_conversa_id, c.id),
           cliente_id = coalesce(cliente_id, v_cli),
           telefone = coalesce(nullif(telefone, ''), c.telefone)
     where id = v_lead;
    select coalesce(v_cli, cliente_id) into v_cli from public.crm_leads where id = v_lead;
  end if;
  update public.atendimento_conversas set lead_id = v_lead, cliente_id = coalesce(cliente_id, v_cli), atualizado_em = now() where id = c.id;
  return v_lead;
end $$;
revoke execute on function public.atendimento_ligar_crm(bigint) from public, anon, authenticated;
grant execute on function public.atendimento_ligar_crm(bigint) to service_role;

-- Ligar a conversa a outro lead à mão (quando o cliente escreve de outro número)
create or replace function public.atendimento_trocar_lead(p_conversa bigint, p_lead bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not (select public.pode('atendimento', 'alterar')) then raise exception 'Sem permissão'; end if;
  if not exists (select 1 from public.crm_leads where id = p_lead) then raise exception 'Lead não encontrado'; end if;
  update public.crm_leads set atendimento_conversa_id = p_conversa where id = p_lead and atendimento_conversa_id is null;
  update public.atendimento_conversas set lead_id = p_lead,
         cliente_id = coalesce((select cliente_id from public.crm_leads where id = p_lead), cliente_id), atualizado_em = now()
   where id = p_conversa;
end $$;
revoke execute on function public.atendimento_trocar_lead(bigint, bigint) from public, anon;
grant execute on function public.atendimento_trocar_lead(bigint, bigint) to authenticated;

-- ---------- Responder pelo sistema (texto e/ou arquivo já enviado à área "atendimento") ----------
create or replace function public.atendimento_responder(p_conversa bigint, p_texto text, p_arquivo text default null,
                                                        p_arquivo_tipo text default null, p_arquivo_nome text default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare c public.atendimento_conversas; v_id bigint; v_tipo text;
begin
  if not (select public.pode('atendimento', 'alterar')) then raise exception 'Sem permissão para responder'; end if;
  select * into c from public.atendimento_conversas where id = p_conversa;
  if not found then raise exception 'Conversa não encontrada'; end if;
  p_texto := nullif(btrim(coalesce(p_texto, '')), '');
  if p_texto is null and p_arquivo is null then raise exception 'Escreva a resposta ou escolha um arquivo'; end if;
  if length(coalesce(p_texto, '')) > 4000 then raise exception 'Mensagem muito longa (máximo 4.000 caracteres)'; end if;
  if p_arquivo is not null and (storage.foldername(p_arquivo))[1] <> 'envios' then raise exception 'Arquivo inválido'; end if;
  if c.ultima_do_cliente is null or c.ultima_do_cliente < now() - interval '24 hours' then
    raise exception 'Passaram 24 horas desde a última mensagem do cliente: a Meta só deixa responder dentro desse prazo (fora dele, só com mensagem modelo aprovada)';
  end if;
  v_tipo := case when p_arquivo is null then 'text'
                 when p_arquivo_tipo like 'image/%' then 'image' when p_arquivo_tipo like 'video/%' then 'video'
                 when p_arquivo_tipo like 'audio/%' then 'audio' else 'document' end;
  insert into public.atendimento_mensagens (conversa_id, direcao, origem, tipo, texto, midia_caminho, midia_tipo, midia_nome, status, enviado_por)
  values (c.id, 'saida', 'sistema', v_tipo, p_texto, p_arquivo, p_arquivo_tipo, p_arquivo_nome, 'enviando', auth.uid())
  returning id into v_id;
  update public.atendimento_conversas set aguardando = false, responsavel_id = coalesce(responsavel_id, auth.uid()),
         ultima_msg_em = now(), ultima_msg_texto = coalesce(p_texto, '📎 ' || coalesce(p_arquivo_nome, 'arquivo')), atualizado_em = now()
   where id = c.id;
  perform public.integracao_disparar('meta-enviar', jsonb_build_object('mensagem', v_id));
  return v_id;
end $$;
revoke execute on function public.atendimento_responder(bigint, text, text, text, text) from public, anon;
grant execute on function public.atendimento_responder(bigint, text, text, text, text) to authenticated;

-- Marcar como respondida/lida sem responder (ex.: "ok", figurinha)
create or replace function public.atendimento_dispensar(p_conversa bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not (select public.pode('atendimento', 'alterar')) then raise exception 'Sem permissão'; end if;
  update public.atendimento_conversas set aguardando = false, atualizado_em = now() where id = p_conversa;
end $$;
revoke execute on function public.atendimento_dispensar(bigint) from public, anon;
grant execute on function public.atendimento_dispensar(bigint) to authenticated;

-- ---------- Segredos da Meta (cofre) — grava o administrador, lê só o servidor ----------
create or replace function public.meta_segredo_gravar(p_nome text, p_valor text)
returns void language plpgsql security definer set search_path = public, vault as $$
declare v_id uuid;
begin
  if not public.eh_admin() then raise exception 'Só administrador grava as chaves da Meta'; end if;
  if p_nome !~ '^meta_(app_secret|ig_app_secret|verify_token|token_wa_[0-9]+|token_ig_[0-9]+)$' then raise exception 'Nome inválido'; end if;
  p_valor := btrim(coalesce(p_valor, ''));
  if length(p_valor) < 8 then raise exception 'Valor muito curto'; end if;
  select id into v_id from vault.secrets where name = p_nome;
  if v_id is null then perform vault.create_secret(p_valor, p_nome, 'Meta (WhatsApp/Instagram)');
  else perform vault.update_secret(v_id, p_valor, p_nome, 'Meta (WhatsApp/Instagram)'); end if;
end $$;
revoke execute on function public.meta_segredo_gravar(text, text) from public, anon;
grant execute on function public.meta_segredo_gravar(text, text) to authenticated;

create or replace function public.meta_segredo(p_nome text)
returns text language sql stable security definer set search_path = public, vault as $$
  select decrypted_secret from vault.decrypted_secrets where name = p_nome and p_nome like 'meta\_%'
$$;
revoke execute on function public.meta_segredo(text) from public, anon, authenticated;
grant execute on function public.meta_segredo(text) to service_role;

-- quais chaves já estão gravadas (sem mostrar o valor) e o código de verificação do webhook (o admin cola na Meta)
create or replace function public.meta_status()
returns table (nome text, gravado boolean, atualizado_em timestamptz) language sql stable security definer set search_path = public, vault as $$
  select s.name::text, true, s.updated_at from vault.secrets s where s.name like 'meta\_%' and public.eh_admin()
$$;
revoke execute on function public.meta_status() from public, anon;
grant execute on function public.meta_status() to authenticated;

create or replace function public.meta_codigo_verificacao()
returns text language plpgsql security definer set search_path = public, vault, extensions as $$
declare v text;
begin
  if not public.eh_admin() then raise exception 'Só administrador'; end if;
  select decrypted_secret into v from vault.decrypted_secrets where name = 'meta_verify_token';
  if v is null then
    v := 'nox-' || encode(extensions.gen_random_bytes(12), 'hex');
    perform vault.create_secret(v, 'meta_verify_token', 'Meta: código de verificação do webhook');
  end if;
  return v;
end $$;
revoke execute on function public.meta_codigo_verificacao() from public, anon;
grant execute on function public.meta_codigo_verificacao() to authenticated;

-- ---------- Área de arquivos ----------
insert into storage.buckets (id, name, public, file_size_limit)
values ('atendimento', 'atendimento', false, 26214400)
on conflict (id) do nothing;

-- ---------- Tela e permissões ----------
insert into public.modulos (id, grupo, nome, ordem) values ('atendimento', 'comercial', 'WhatsApp e Instagram', 12)
on conflict (id) do nothing;
insert into public.permissoes (perfil_id, modulo_id, nivel) values
  ('comercial', 'atendimento', 'alterar'),
  ('pos_venda', 'atendimento', 'alterar')
on conflict do nothing;

-- ---------- Segurança ----------
alter table public.atendimento_contas enable row level security;
alter table public.atendimento_conversas enable row level security;
alter table public.atendimento_mensagens enable row level security;
alter table public.meta_eventos enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'meta_eventos' and policyname = 'admin meta_eventos') then
    create policy "admin meta_eventos" on public.meta_eventos for select to authenticated using ((select public.eh_admin()));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'atendimento_contas' and policyname = 'ver atendimento_contas') then
    create policy "ver atendimento_contas" on public.atendimento_contas for select to authenticated
      using ((select public.pode('atendimento')) or (select public.eh_admin()));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'atendimento_contas' and policyname = 'admin atendimento_contas') then
    create policy "admin atendimento_contas" on public.atendimento_contas for all to authenticated
      using ((select public.eh_admin())) with check ((select public.eh_admin()));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'atendimento_conversas' and policyname = 'ver atendimento_conversas') then
    create policy "ver atendimento_conversas" on public.atendimento_conversas for select to authenticated
      using ((select public.pode('atendimento')) or (select public.pode('crm')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'atendimento_mensagens' and policyname = 'ver atendimento_mensagens') then
    create policy "ver atendimento_mensagens" on public.atendimento_mensagens for select to authenticated
      using ((select public.pode('atendimento')) or (select public.pode('crm')));
  end if;
  -- arquivos: lê quem vê o atendimento; envia (pasta "envios") quem responde
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'atendimento ler') then
    create policy "atendimento ler" on storage.objects for select to authenticated
      using (bucket_id = 'atendimento' and ((select public.pode('atendimento')) or (select public.pode('crm'))));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'atendimento enviar') then
    create policy "atendimento enviar" on storage.objects for insert to authenticated
      with check (bucket_id = 'atendimento' and (storage.foldername(name))[1] = 'envios' and (select public.pode('atendimento', 'alterar')));
  end if;
end $$;
grant select on public.atendimento_conversas, public.atendimento_mensagens, public.meta_eventos to authenticated;
grant select, insert, update on public.atendimento_contas to authenticated;
grant usage, select on sequence public.atendimento_contas_id_seq to authenticated;

select public.ligar_auditoria('atendimento_contas');
select public.ligar_tempo_real('atendimento_contas');
select public.ligar_auditoria('atendimento_conversas');
select public.ligar_tempo_real('atendimento_conversas');
select public.ligar_auditoria('atendimento_mensagens');
select public.ligar_auditoria('meta_eventos');
select public.ligar_tempo_real('meta_eventos');
select public.ligar_tempo_real('atendimento_mensagens');
