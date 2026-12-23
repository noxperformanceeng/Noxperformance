-- =====================================================================
-- 264 · Desenho técnico ligado ao Google Drive (os desenhos do sistema se atualizam sozinhos)
--  · O Paulo salva os desenhos no Drive (pasta DEFLETORES POR CARRO e outras). Um pequeno script do Google
--    (Apps Script), instalado uma vez com a conta da NOX, olha essas pastas a cada 15 minutos e manda ao
--    sistema os PDF e DXF novos ou alterados. O sistema acha a peça pelo código no começo do nome do arquivo
--    ("200.0230 - CAIXA BMW N20 - CORTE A LASER.dxf" → 2000230; "DF-053 - ... - MONTAGEM.pdf" → DF-053),
--    anexa o desenho novo no cadastro da peça e o anterior vira histórico (obsoleto).
--  · É o mesmo arquivo do cadastro de produtos: o que vale na tela Desenho técnico é o que vai nas cotações
--    e nos pedidos de compra.
--  · O script só lê o Drive (não apaga nem altera nada lá). Ele leva uma chave própria, que só serve para
--    mandar desenhos; no sistema fica guardada só a "impressão digital" da chave, no cofre (Vault).
--    Gerar o script de novo invalida a chave anterior.
--  · Tabelas novas: desenhos_drive (situação da ligação e as pastas) e desenhos_drive_arquivos (cada arquivo
--    do Drive que o sistema viu: importado, igual, sem código de peça ou erro). Só o servidor grava.
--  · Desfazer: no Google, apagar o acionador do script (Apps Script › Acionadores). Os desenhos já
--    importados ficam.
-- =====================================================================

create table if not exists public.desenhos_drive (
  id                int primary key default 1 check (id = 1),
  situacao          text not null default 'desligado',   -- desligado | aguardando (script gerado, ainda não falou) | ativo
  pastas            jsonb not null default '[]',          -- [{ id, nome }] pastas do Drive que o script olha (com as subpastas)
  chave_gerada_em   timestamptz,
  chave_gerada_por  uuid,
  ultima_conexao    timestamptz,
  arquivos_importados int not null default 0,
  ultimo_status     text,
  atualizado_em     timestamptz default now()
);
comment on table public.desenhos_drive is 'Desenho técnico · ligação com o Google Drive (Apps Script). Chave no Vault (desenhos_drive_chave, só o hash).';

create table if not exists public.desenhos_drive_arquivos (
  drive_id           text primary key,
  nome               text not null,
  pasta              text,
  modificado         timestamptz,
  tamanho            bigint,
  codigo             text,
  produto_id         bigint references public.produtos(id),
  produto_arquivo_id bigint references public.produto_arquivos(id) on delete set null,
  situacao           text not null,                       -- importado | igual | sem_codigo | erro
  mensagem           text,
  recebido_em        timestamptz default now()
);
create index if not exists desenhos_drive_arquivos_situacao on public.desenhos_drive_arquivos (situacao);

alter table public.desenhos_drive enable row level security;
alter table public.desenhos_drive_arquivos enable row level security;
revoke all on public.desenhos_drive, public.desenhos_drive_arquivos from anon;
revoke insert, update, delete on public.desenhos_drive, public.desenhos_drive_arquivos from authenticated;   -- só o servidor grava
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'desenhos_drive' and policyname = 'desenhos_drive_ver') then
    create policy desenhos_drive_ver on public.desenhos_drive for select to authenticated using ((select public.pode('desenhos')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'desenhos_drive_arquivos' and policyname = 'desenhos_drive_arquivos_ver') then
    create policy desenhos_drive_arquivos_ver on public.desenhos_drive_arquivos for select to authenticated using ((select public.pode('desenhos')));
  end if;
end $$;

insert into public.desenhos_drive (id, pastas)
values (1, '[{"id": "1E9njcX5502K28OxGiFIJux3g8oItyL0o", "nome": "DEFLETORES POR CARRO"}]')
on conflict (id) do nothing;

-- Hash (SHA-256) da chave do script no cofre (só o servidor chama)
create or replace function public.desenhos_drive_chave_guardar(p_hash text)
returns void language plpgsql security definer set search_path = public, vault
as $$
declare v_id uuid;
begin
  if p_hash !~ '^[0-9a-f]{64}$' then raise exception 'Hash inválido'; end if;
  select id into v_id from vault.secrets where name = 'desenhos_drive_chave';
  if v_id is null then perform vault.create_secret(p_hash, 'desenhos_drive_chave', 'Desenho técnico · chave do script do Google Drive');
  else perform vault.update_secret(v_id, p_hash, 'desenhos_drive_chave', 'Desenho técnico · chave do script do Google Drive'); end if;
end $$;

create or replace function public.desenhos_drive_chave_ler()
returns text language sql stable security definer set search_path = public, vault
as $$ select decrypted_secret from vault.decrypted_secrets where name = 'desenhos_drive_chave' $$;

revoke execute on function public.desenhos_drive_chave_guardar(text) from public, anon, authenticated;
revoke execute on function public.desenhos_drive_chave_ler() from public, anon, authenticated;
grant execute on function public.desenhos_drive_chave_guardar(text) to service_role;
grant execute on function public.desenhos_drive_chave_ler() to service_role;

select public.ligar_auditoria('desenhos_drive');
select public.ligar_tempo_real('desenhos_drive');
select public.ligar_auditoria('desenhos_drive_arquivos');
select public.ligar_tempo_real('desenhos_drive_arquivos');
