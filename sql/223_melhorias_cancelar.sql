-- =====================================================================
-- 223 · Melhorias e ajuste ERP: quem pediu pode cancelar o pedido, com motivo obrigatório
--  · Botão "Cancelar pedido" para quem fez o pedido, enquanto ele está Nova ou Em análise.
--  · O motivo é obrigatório (pelo menos 10 letras) e fica guardado e visível no pedido
--    (ex.: "descobri que lançando a falta pela tela Ponto o desconto sai sozinho").
--  · O pedido cancelado vai para a aba "Não vão ser feitas", marcado como "Cancelado por quem pediu".
--  · Duas colunas novas, uma função nova e a regra de proteção dos pedidos (melhorias_guarda) ganha a exceção do
--    cancelamento; o resto dela fica igual à 216. Para desfazer: tirar o botão da tela.
-- =====================================================================

alter table public.melhorias add column if not exists cancelamento_motivo text
  check (cancelamento_motivo is null or length(btrim(cancelamento_motivo)) between 10 and 1000);
alter table public.melhorias add column if not exists cancelado_em timestamptz;

-- Guarda: além das regras de antes, deixa quem pediu cancelar (Nova/Em análise → descartada, com motivo)
create or replace function public.melhorias_guarda()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_adm boolean := auth.uid() is null or public.eh_admin();
  v_auto boolean := public.melhorias_tem_valor_sensivel(coalesce(new.texto, '') || ' ' || coalesce(new.resposta, ''))
                    or exists (select 1 from public.usuarios u where u.id = new.autor_id and u.perfil_id in ('financeiro', 'rh'));
  v_cancela boolean := false;
begin
  if tg_op = 'INSERT' then
    if not v_adm then
      new.situacao := 'nova'; new.resposta := null; new.prioridade := null; new.interna := false; new.origem := 'equipe';
      new.concluida_em := null; new.concluida_por := null; new.restrita_manual := false;
      new.cancelamento_motivo := null; new.cancelado_em := null;
      if new.tipo = 'decisao' then new.tipo := 'melhoria'; end if;
      new.restrita := coalesce(new.restrita, false) or v_auto;
    else
      new.restrita_manual := coalesce(new.restrita, false) is distinct from v_auto;
    end if;
    if new.situacao = 'feita' and new.concluida_em is null then new.concluida_em := now(); new.concluida_por := auth.uid(); end if;
    return new;
  end if;

  -- cancelamento pelo próprio autor
  v_cancela := old.autor_id = auth.uid() and old.situacao in ('nova', 'analise') and new.situacao = 'descartada'
               and length(btrim(coalesce(new.cancelamento_motivo, ''))) >= 10;
  if v_cancela then new.cancelado_em := now(); end if;

  if not v_adm then
    if new.autor_id is distinct from old.autor_id
       or new.resposta is distinct from old.resposta or new.prioridade is distinct from old.prioridade
       or new.interna is distinct from old.interna or new.origem is distinct from old.origem
       or new.concluida_em is distinct from old.concluida_em or new.concluida_por is distinct from old.concluida_por
       or new.criado_em is distinct from old.criado_em or new.tipo = 'decisao'
       or new.restrita_manual is distinct from old.restrita_manual
       or (not v_cancela and (new.situacao is distinct from old.situacao
                              or new.cancelamento_motivo is distinct from old.cancelamento_motivo
                              or new.cancelado_em is distinct from old.cancelado_em)) then
      raise exception 'Só o administrador muda a situação, a prioridade ou a resposta do pedido';
    end if;
    new.restrita := case when old.restrita_manual then old.restrita else coalesce(new.restrita, false) or v_auto end;
  else
    if new.restrita is distinct from old.restrita then new.restrita_manual := true;
    elsif not old.restrita_manual then new.restrita := new.restrita or v_auto;
    end if;
  end if;

  new.atualizado_em := now();
  if new.situacao = 'feita' and old.situacao is distinct from 'feita' then
    new.concluida_em := now(); new.concluida_por := auth.uid();
  elsif new.situacao <> 'feita' and old.situacao = 'feita' then
    new.concluida_em := null; new.concluida_por := null;
  end if;
  -- reaberto pelo administrador: deixa de ser "cancelado por quem pediu"
  if old.situacao = 'descartada' and new.situacao <> 'descartada' then new.cancelamento_motivo := null; new.cancelado_em := null; end if;
  return new;
end $$;
revoke execute on function public.melhorias_guarda() from public, anon, authenticated;

-- Cancelar o próprio pedido (a regra de alteração da tabela só deixa o autor mexer em pedido "Nova")
create or replace function public.melhoria_cancelar(p_id bigint, p_motivo text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.sou_usuario_ativo() then raise exception 'Sem acesso'; end if;
  if length(btrim(coalesce(p_motivo, ''))) < 10 then raise exception 'Explique o motivo do cancelamento (pelo menos 10 letras)'; end if;
  update public.melhorias set situacao = 'descartada', cancelamento_motivo = btrim(p_motivo)
   where id = p_id and autor_id = auth.uid() and situacao in ('nova', 'analise');
  if not found then raise exception 'Só quem fez o pedido pode cancelar, e só enquanto ele está Nova ou Em análise'; end if;
end $$;
revoke execute on function public.melhoria_cancelar(bigint, text) from public, anon;
grant execute on function public.melhoria_cancelar(bigint, text) to authenticated;
