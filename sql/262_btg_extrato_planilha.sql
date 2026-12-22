-- =====================================================================
-- 262 · BTG 30: extrato automático pela planilha do Google (sem custo)
--  · A API do BTG só existe no Plano Avançado (R$ 200/mês). No Plano Básico o BTG tem as "Tarefas
--    automatizadas": a NOX 30 ligou a tarefa "Envia movimentação de entrada e saída da conta PJ para Google
--    Planilhas", e o BTG escreve cada movimentação na planilha "Extrato BTG 30" (pasta FINANCEIRO - NOX).
--  · Na tela Integrações, o administrador gera um pequeno script para colar na própria planilha
--    (Extensões › Apps Script). A cada 15 minutos o script manda as linhas novas para o sistema, que grava
--    na conciliação do Banco BTG 30, igual a um extrato importado (sem duplicar: a chave é o
--    "Identificador" que o BTG põe em cada linha).
--  · O script leva uma chave própria, que só serve para mandar o extrato do BTG. No sistema fica guardada
--    só a "impressão digital" da chave, no cofre (Vault). Gerar de novo invalida a anterior.
--  · O alarme diário (SQL 249/255) passa a avisar se a planilha parar de falar com o sistema por mais de
--    5 horas (planilha apagada, script desligado, Google recusou). Não avisa por falta de movimento: o
--    BTG 30 passa dias sem mexer.
--  · Quem edita a planilha consegue pôr linhas na conciliação: ela fica só na pasta FINANCEIRO - NOX, sem
--    compartilhar com mais ninguém.
--  · Desfazer: na planilha, Extensões › Apps Script › Acionadores › apagar o acionador. As linhas já
--    gravadas ficam.
-- =====================================================================

-- Situação da ligação por empresa (sem segredos)
create table if not exists public.btg_planilha (
  empresa_id        bigint primary key references public.empresas(id),
  conta_bancaria_id bigint references public.contas_bancarias(id),
  situacao          text not null default 'desligado',   -- desligado | aguardando (chave gerada, script ainda não falou) | ativo
  chave_gerada_em   timestamptz,
  chave_gerada_por  uuid,
  ultima_conexao    timestamptz,                 -- última vez que o script da planilha falou com o sistema
  ultima_data       date,                        -- último dia com lançamento recebido
  linhas_recebidas  int not null default 0,      -- total de lançamentos novos gravados pela planilha
  ultimo_status     text,
  atualizado_em     timestamptz default now()
);
comment on table public.btg_planilha is 'BTG · extrato pela planilha do Google (Tarefas automatizadas do BTG + Apps Script). Chave no Vault (btg_planilha_chave_<empresa>, só o hash).';
alter table public.btg_planilha enable row level security;
revoke all on public.btg_planilha from anon;
revoke insert, update, delete on public.btg_planilha from authenticated;   -- só o servidor grava
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'btg_planilha' and policyname = 'btg_planilha_ver') then
    create policy btg_planilha_ver on public.btg_planilha for select to authenticated using ((select public.pode('integracoes', 'ver')));
  end if;
end $$;

-- Guarda o hash (SHA-256) da chave do script no cofre (só o servidor chama)
create or replace function public.btg_planilha_chave_guardar(p_empresa bigint, p_hash text)
returns void language plpgsql security definer set search_path = public, vault
as $$
declare v_id uuid; v_nome text := 'btg_planilha_chave_' || p_empresa;
begin
  if p_hash !~ '^[0-9a-f]{64}$' then raise exception 'Hash inválido'; end if;
  select id into v_id from vault.secrets where name = v_nome;
  if v_id is null then perform vault.create_secret(p_hash, v_nome, 'BTG · chave do script da planilha · empresa ' || p_empresa);
  else perform vault.update_secret(v_id, p_hash, v_nome, 'BTG · chave do script da planilha · empresa ' || p_empresa); end if;
end $$;

-- Lê o hash guardado (só o servidor chama)
create or replace function public.btg_planilha_chave_ler(p_empresa bigint)
returns text language sql stable security definer set search_path = public, vault
as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'btg_planilha_chave_' || p_empresa;
$$;

revoke execute on function public.btg_planilha_chave_guardar(bigint, text) from public, anon, authenticated;
revoke execute on function public.btg_planilha_chave_ler(bigint) from public, anon, authenticated;
grant execute on function public.btg_planilha_chave_guardar(bigint, text) to service_role;
grant execute on function public.btg_planilha_chave_ler(bigint) to service_role;

-- Alarme diário (SQL 249 → 255): o trecho dos bancos passa a olhar também a planilha do BTG.
-- Troca só a lista de bancos da função que está no ar (o resto, inclusive o RHiD, fica como está).
-- O script fala a cada 15 min mesmo sem movimento, então "sem conexão há 5 h" já indica problema.
-- Sem certificado no BTG: a coluna de vencimento vai vazia.
do $$
declare v text := pg_get_functiondef('public.rotinas_alarme()'::regprocedure);
        a text := $s$select 'Inter', empresa_id, ultimo_status, ultima_busca, certificado_ate from public.inter_api where situacao = 'ativo') b$s$;
begin
  if position('btg_planilha' in v) > 0 then return; end if;
  if position(a in v) = 0 then raise exception 'rotinas_alarme: trecho do Inter não encontrado — alarme do BTG não incluído'; end if;
  v := replace(v, a, $s$select 'Inter', empresa_id, ultimo_status, ultima_busca, certificado_ate from public.inter_api where situacao = 'ativo'
             union all
             select 'BTG', empresa_id, ultimo_status, ultima_conexao, null::timestamptz from public.btg_planilha where situacao = 'ativo') b$s$);
  execute v;
end $$;
revoke execute on function public.rotinas_alarme() from public, anon, authenticated;

select public.ligar_auditoria('btg_planilha');
select public.ligar_tempo_real('btg_planilha');
