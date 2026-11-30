-- =====================================================================
-- 196 · RH: Benefícios do mês (prêmio assiduidade no Flash + cesta básica)
--  · Tela nova RH › Benefícios do mês: substitui a planilha "CONTROLE DE BENEFÍCIOS" do Google Drive.
--  · Uma linha por colaborador e mês: dias considerados, valor do prêmio (Flash), se recebe a cesta e o motivo
--    quando perde ou recebe proporcional. A tela sugere tudo pelas regras (advertência, suspensão, falta,
--    atraso, admissão, desligamento e férias) e o RH confere antes de aprovar.
--  · Ao aprovar, o prêmio entra somado em UM título "Prêmio assiduidade (Flash) MM/AAAA" e a cesta em UM título
--    "Cesta básica MM/AAAA" no contas a pagar (por empresa e vencimento, sem nomes), como já é com o VT.
--    O valor de cada pessoa fica só no RH. Cancelar ou voltar para "previsto" tira do contas a pagar
--    (se o título ainda não foi pago).
--  · O prêmio não vai para os Lançamentos da folha (é pago no cartão Flash, fora do holerite).
--  · Incluir: nível "criar"; alterar: nível "alterar"; APROVAR (ou mudar valor de aprovado): só o nível "Tudo"
--    (perfil RH e administradores). Nada é apagado (as linhas se cancelam).
-- =====================================================================

-- ---------- 1. Tabela ----------
create table if not exists public.rh_beneficios (
  id              bigserial primary key,
  funcionario_id  bigint not null references public.funcionarios(id),
  empresa_id      int references public.empresas(id),
  competencia     date not null check (extract(day from competencia) = 1),
  dias            numeric(5,2) not null default 30 check (dias between 0 and 31),   -- dias considerados (mês comercial de 30)
  premio_base     numeric(12,2) not null default 0,                                -- valor cheio do cadastro (prêmio assiduidade)
  perde_premio    boolean not null default false,                                  -- advertência, suspensão, falta…
  premio_valor    numeric(12,2),                                                   -- a pagar no Flash (em branco = base × dias ÷ 30)
  cesta           boolean not null default true,
  cesta_valor     numeric(12,2),                                                   -- em branco = valor da cesta no cadastro
  motivo          text,                                                            -- por que perdeu / proporcional (sugerido pela tela)
  data_pagamento  date,                                                            -- vencimento no contas a pagar
  situacao        text not null default 'previsto' check (situacao in ('previsto','aprovado','cancelado')),
  observacao      text,
  criado_em timestamptz not null default now(), criado_por uuid references public.usuarios(id),
  atualizado_em timestamptz not null default now(), atualizado_por uuid references public.usuarios(id)
);
create unique index if not exists rh_beneficios_uk on public.rh_beneficios (funcionario_id, competencia) where situacao <> 'cancelado';
create index if not exists rh_beneficios_comp_idx on public.rh_beneficios (competencia, empresa_id);
comment on table public.rh_beneficios is 'Benefícios do mês por colaborador: prêmio assiduidade (Flash) e cesta básica';

-- ---------- 2. Cálculo (antes de gravar) ----------
create or replace function public.rh_beneficio_calcular()
returns trigger language plpgsql set search_path = public as $$
declare f record;
begin
  -- aprovar joga o valor no contas a pagar: só quem tem a tela no nível "Tudo"
  if new.situacao = 'aprovado' and auth.uid() is not null and not public.pode('beneficios', 'total')
     and (tg_op = 'INSERT' or old.situacao is distinct from 'aprovado'
          or (new.premio_valor, new.cesta, new.cesta_valor, new.data_pagamento) is distinct from (old.premio_valor, old.cesta, old.cesta_valor, old.data_pagamento)) then
    raise exception 'Sem permissão para aprovar benefícios (precisa da tela Benefícios do mês no nível Tudo)';
  end if;
  select premio_assiduidade, cesta_basica into f from funcionarios where id = new.funcionario_id;
  if tg_op = 'INSERT' and coalesce(new.premio_base, 0) = 0 then new.premio_base := coalesce(f.premio_assiduidade, 0); end if;
  if new.perde_premio then new.premio_valor := 0;
  elsif new.premio_valor is null then
    new.premio_valor := round(coalesce(new.premio_base, 0) * least(new.dias, 30) / 30, 2);
  end if;
  if new.cesta and new.cesta_valor is null then new.cesta_valor := coalesce(f.cesta_basica, 0); end if;
  if not new.cesta then new.cesta_valor := null; end if;
  -- vencimento padrão: dia 5 do mês seguinte (o RH ajusta na tela)
  if new.data_pagamento is null then new.data_pagamento := (new.competencia + interval '1 month' + interval '4 days')::date; end if;
  return new;
end $$;

-- ---------- 3. Aprovado → contas a pagar (título consolidado do RH, como o VT) ----------
create or replace function public.rh_beneficio_lancar()
returns trigger language plpgsql set search_path = public as $$
declare v_ok boolean;
begin
  if tg_op = 'DELETE' then
    perform public.rh_titulo_sincronizar('premio_assiduidade', old.id, false, old.funcionario_id, 0, null, old.competencia, '5.01.006', '');
    perform public.rh_titulo_sincronizar('cesta_basica', old.id, false, old.funcionario_id, 0, null, old.competencia, '5.02.001', '');
    return old;
  end if;
  v_ok := new.situacao = 'aprovado';
  perform public.rh_titulo_sincronizar('premio_assiduidade', new.id, v_ok and coalesce(new.premio_valor, 0) > 0, new.funcionario_id,
    new.premio_valor, new.data_pagamento, new.competencia, '5.01.006', 'Prêmio assiduidade (Flash) ' || to_char(new.competencia, 'MM/YYYY'));
  perform public.rh_titulo_sincronizar('cesta_basica', new.id, v_ok and new.cesta and coalesce(new.cesta_valor, 0) > 0, new.funcionario_id,
    new.cesta_valor, new.data_pagamento, new.competencia, '5.02.001', 'Cesta básica ' || to_char(new.competencia, 'MM/YYYY'));
  return new;
end $$;

create or replace trigger carimbo before insert or update on public.rh_beneficios for each row execute function public.carimbo_cadastro();
create or replace trigger empresa before insert or update of funcionario_id on public.rh_beneficios for each row execute function public.rh_empresa_do_funcionario();
create or replace trigger calcular before insert or update on public.rh_beneficios for each row execute function public.rh_beneficio_calcular();
create or replace trigger lancar after insert or update or delete on public.rh_beneficios for each row execute function public.rh_beneficio_lancar();
revoke execute on function public.rh_beneficio_calcular(), public.rh_beneficio_lancar() from public, anon, authenticated;

-- ---------- 4. Tela e permissões ----------
insert into public.modulos (id, grupo, nome, ordem) values ('beneficios', 'rh', 'Benefícios do mês (Flash e cesta)', 79)
on conflict (id) do nothing;
insert into public.permissoes (perfil_id, modulo_id, nivel) values ('rh', 'beneficios', 'editar')
on conflict do nothing;

-- ---------- 5. Segurança ----------
alter table public.rh_beneficios enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'rh_beneficios' and policyname = 'ver rh_beneficios') then
    create policy "ver rh_beneficios" on public.rh_beneficios for select to authenticated using ((select public.pode('beneficios')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'rh_beneficios' and policyname = 'incluir rh_beneficios') then
    create policy "incluir rh_beneficios" on public.rh_beneficios for insert to authenticated with check ((select public.pode('beneficios', 'criar')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'rh_beneficios' and policyname = 'alterar rh_beneficios') then
    create policy "alterar rh_beneficios" on public.rh_beneficios for update to authenticated
      using ((select public.pode('beneficios', 'alterar'))) with check ((select public.pode('beneficios', 'alterar')));
  end if;
end $$;
grant select, insert, update on public.rh_beneficios to authenticated;
grant usage, select on sequence public.rh_beneficios_id_seq to authenticated;

select public.ligar_auditoria('rh_beneficios');
select public.ligar_tempo_real('rh_beneficios');
