-- =====================================================================
-- 230 · RH › Lançamentos: o RH cancela lançamento feito à mão por engano (com motivo)
--  · Botão "Cancelar" nos lançamentos feitos na própria tela Lançamentos, enquanto a folha do mês está aberta.
--    Motivo obrigatório (ex.: "falta já entrou pela tela Faltas; lancei em dobro").
--  · O lançamento sai da folha (deixa de somar no líquido, DSR e INSS se refazem), mas não some:
--    fica guardado em "lançamentos cancelados", com o valor, o motivo, quem cancelou e quando, e aparece
--    riscado na janela do colaborador. Excluir de vez continua só com o master.
--  · Lançamento que vem de outra tela (Faltas, Ponto, VT, Adiantamento, Férias, 13º, cálculo automático)
--    não cancela aqui: corrige-se na tela de origem.
--  · Nada existente muda.
-- =====================================================================

create table if not exists public.rh_lancamentos_cancelados (
  id                  bigint primary key,                    -- mesmo número do lançamento cancelado
  funcionario_id      bigint not null references public.funcionarios(id),
  empresa_id          int references public.empresas(id),
  competencia         date not null,
  evento_id           bigint not null references public.rh_eventos(id),
  referencia          numeric(12,2),
  valor               numeric(12,2) not null,
  observacao          text,
  lancado_em          timestamptz,
  lancado_por         uuid,
  motivo              text not null check (length(btrim(motivo)) between 10 and 1000),
  cancelado_em        timestamptz not null default now(),
  cancelado_por       uuid references auth.users(id)
);
create index if not exists rh_lanc_cancelados_comp_idx on public.rh_lancamentos_cancelados (competencia, funcionario_id);

alter table public.rh_lancamentos_cancelados enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'rh_lancamentos_cancelados' and policyname = 'ver lancamentos cancelados') then
    create policy "ver lancamentos cancelados" on public.rh_lancamentos_cancelados for select to authenticated
      using ((select public.pode('lancamentos')) or (select public.pode('holerites')));
  end if;
end $$;
revoke all on public.rh_lancamentos_cancelados from anon;
revoke insert, update, delete on public.rh_lancamentos_cancelados from authenticated;   -- só pela função abaixo
grant select on public.rh_lancamentos_cancelados to authenticated;

create or replace function public.rh_cancelar_lancamento(p_id bigint, p_motivo text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare l public.rh_lancamentos;
begin
  if not public.pode('lancamentos', 'editar') then raise exception 'Sem permissão para cancelar lançamento'; end if;
  if length(btrim(coalesce(p_motivo, ''))) < 10 then raise exception 'Explique o motivo do cancelamento (pelo menos 10 letras)'; end if;
  select * into l from public.rh_lancamentos where id = p_id for update;
  if not found then raise exception 'Lançamento não encontrado'; end if;
  if l.origem <> 'lancamentos' then raise exception 'Este lançamento veio de outra tela: corrija na tela de origem'; end if;
  if public.rh_competencia_fechada(l.funcionario_id, l.competencia) then raise exception 'Folha do mês fechada: peça para reabrir'; end if;
  insert into public.rh_lancamentos_cancelados (id, funcionario_id, empresa_id, competencia, evento_id, referencia, valor, observacao,
         lancado_em, lancado_por, motivo, cancelado_por)
  values (l.id, l.funcionario_id, l.empresa_id, l.competencia, l.evento_id, l.referencia, l.valor, l.observacao,
          l.criado_em, l.criado_por, btrim(p_motivo), auth.uid());
  delete from public.rh_lancamentos where id = p_id;      -- os gatilhos refazem DSR e INSS e registram na auditoria
end $$;
revoke execute on function public.rh_cancelar_lancamento(bigint, text) from public, anon;
grant execute on function public.rh_cancelar_lancamento(bigint, text) to authenticated;

select public.ligar_auditoria('rh_lancamentos_cancelados');
select public.ligar_tempo_real('rh_lancamentos_cancelados');
