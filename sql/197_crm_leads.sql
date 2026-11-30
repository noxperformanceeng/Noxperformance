-- =====================================================================
-- 197 · Atendimento: CRM de leads (contatos de clientes e funil de vendas)
--  · Tela nova Atendimento › CRM · Leads: substitui a planilha "CONTROLE DE LEADS" (vendas@).
--  · Cada contato de cliente vira um lead: nome, telefone, canal (WhatsApp, Instagram, telefone, loja…),
--    o que procurou (peça/carro), etapa do funil (novo, em negociação, venda concluída, não fechado,
--    não desenvolvido, sem estoque, não responde), valor e pedido da venda, rastreio, pós-venda e avaliação.
--  · "Não desenvolvido" e "sem estoque" viram o relatório de demanda: o que os clientes pedem e a NOX não tem.
--  · Já fica pronto para o WhatsApp e o Instagram: as colunas conversa_canal / conversa_id vão ligar o lead à
--    conversa quando o atendimento estiver integrado (a conversa nova cria o lead sozinha).
--  · Perfil Comercial / Atendimento: incluir e alterar; Pós-venda: só consulta.
--  · Valor da venda fica numa tabela à parte (crm_lead_valores), que só quem vê o valor das vendas lê e grava
--    (tela Pedidos de venda ou "Ver valores da empresa"), a mesma regra do SQL 192. Os outros não recebem o valor.
--  · Nada é apagado: lead sai do funil mudando a etapa (fica na auditoria).
-- =====================================================================

create table if not exists public.crm_leads (
  id               bigserial primary key,
  nome             text,
  telefone         text,
  canal            text not null default 'whatsapp'
                   check (canal in ('whatsapp','instagram','telefone','mercado_livre','shopee','site','loja','indicacao','outro')),
  data_contato     date not null default current_date,
  interesse        text,                         -- o que o cliente procurou (peça / carro), como ele falou
  etapa            text not null default 'novo'
                   check (etapa in ('novo','em_negociacao','venda_concluida','nao_fechado','nao_desenvolvido','sem_estoque','nao_responde')),
  motivo_perda     text,                         -- por que não fechou (preço, prazo, desistiu…)
  vendido_por      text check (vendido_por in ('direta','mercado_livre','shopee','distribuidor')),
  pedido_ref       text,                         -- nº do pedido / orçamento (PV-…, ORC-…, nº do ML)
  pedido_id        bigint references public.pedidos_venda(id),
  cliente_id       bigint references public.clientes(id),
  rastreio         text,
  pos_venda        text not null default 'pendente' check (pos_venda in ('pendente','em_contato','concluido','nao_se_aplica')),
  avaliacao        text check (avaliacao in ('avaliado','sem_retorno','reclamacao','elogio')),
  proximo_contato  date,                         -- quando voltar a falar com o cliente
  responsavel_id   uuid references public.usuarios(id),
  conversa_canal   text,                         -- futuro: whatsapp / instagram (atendimento integrado)
  conversa_id      text,                         -- futuro: id da conversa no canal
  observacao       text,
  criado_em timestamptz not null default now(), criado_por uuid references public.usuarios(id),
  atualizado_em timestamptz not null default now(), atualizado_por uuid references public.usuarios(id)
);
create index if not exists crm_leads_data_idx on public.crm_leads (data_contato desc);
create index if not exists crm_leads_etapa_idx on public.crm_leads (etapa);
create index if not exists crm_leads_tel_idx on public.crm_leads (regexp_replace(coalesce(telefone, ''), '\D', '', 'g'));
create unique index if not exists crm_leads_conversa_uk on public.crm_leads (conversa_canal, conversa_id) where conversa_id is not null;
comment on table public.crm_leads is 'CRM: contatos de clientes (WhatsApp, Instagram, telefone…) e funil até a venda e o pós-venda';

-- responsável padrão = quem lançou; venda concluída sem pós-venda definido fica "pendente"
create or replace function public.crm_lead_regras()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then new.responsavel_id := coalesce(new.responsavel_id, auth.uid()); end if;
  if new.etapa <> 'venda_concluida' and new.pos_venda = 'pendente' then new.pos_venda := 'nao_se_aplica'; end if;
  if new.etapa = 'venda_concluida' and new.pos_venda = 'nao_se_aplica' then new.pos_venda := 'pendente'; end if;
  return new;
end $$;
revoke execute on function public.crm_lead_regras() from public, anon, authenticated;

create or replace trigger carimbo before insert or update on public.crm_leads for each row execute function public.carimbo_cadastro();
create or replace trigger regras before insert or update on public.crm_leads for each row execute function public.crm_lead_regras();

-- ---------- Tela e permissões ----------
insert into public.modulos (id, grupo, nome, ordem) values ('crm', 'comercial', 'CRM · Leads', 15)
on conflict (id) do nothing;
insert into public.permissoes (perfil_id, modulo_id, nivel) values
  ('comercial', 'crm', 'alterar'),
  ('pos_venda', 'crm', 'ver')
on conflict do nothing;

-- ---------- Segurança ----------
alter table public.crm_leads enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'crm_leads' and policyname = 'ver crm_leads') then
    create policy "ver crm_leads" on public.crm_leads for select to authenticated using ((select public.pode('crm')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'crm_leads' and policyname = 'incluir crm_leads') then
    create policy "incluir crm_leads" on public.crm_leads for insert to authenticated with check ((select public.pode('crm', 'criar')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'crm_leads' and policyname = 'alterar crm_leads') then
    create policy "alterar crm_leads" on public.crm_leads for update to authenticated
      using ((select public.pode('crm', 'alterar'))) with check ((select public.pode('crm', 'alterar')));
  end if;
end $$;
grant select, insert, update on public.crm_leads to authenticated;
grant usage, select on sequence public.crm_leads_id_seq to authenticated;

-- ---------- Valor da venda (só quem vê o valor das vendas) ----------
create table if not exists public.crm_lead_valores (
  lead_id        bigint primary key references public.crm_leads(id),
  valor          numeric(14,2),
  criado_em timestamptz not null default now(), criado_por uuid references public.usuarios(id),
  atualizado_em timestamptz not null default now(), atualizado_por uuid references public.usuarios(id)
);
comment on table public.crm_lead_valores is 'Valor da venda de cada lead do CRM (só para quem vê o valor das vendas)';
create or replace trigger carimbo before insert or update on public.crm_lead_valores for each row execute function public.carimbo_cadastro();
alter table public.crm_lead_valores enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'crm_lead_valores' and policyname = 'ver crm_lead_valores') then
    create policy "ver crm_lead_valores" on public.crm_lead_valores for select to authenticated
      using ((select public.pode('crm')) and ((select public.pode('pedidos')) or (select public.pode_acao('empresa.valores'))));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'crm_lead_valores' and policyname = 'incluir crm_lead_valores') then
    create policy "incluir crm_lead_valores" on public.crm_lead_valores for insert to authenticated
      with check ((select public.pode('crm', 'criar')) and ((select public.pode('pedidos')) or (select public.pode_acao('empresa.valores'))));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'crm_lead_valores' and policyname = 'alterar crm_lead_valores') then
    create policy "alterar crm_lead_valores" on public.crm_lead_valores for update to authenticated
      using ((select public.pode('crm', 'alterar')) and ((select public.pode('pedidos')) or (select public.pode_acao('empresa.valores'))))
      with check ((select public.pode('crm', 'alterar')) and ((select public.pode('pedidos')) or (select public.pode_acao('empresa.valores'))));
  end if;
end $$;
grant select, insert, update on public.crm_lead_valores to authenticated;

select public.ligar_auditoria('crm_leads');
select public.ligar_tempo_real('crm_leads');
select public.ligar_auditoria('crm_lead_valores');
select public.ligar_tempo_real('crm_lead_valores');
