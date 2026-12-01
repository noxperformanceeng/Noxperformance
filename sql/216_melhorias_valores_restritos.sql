-- =====================================================================
-- 216 · Melhorias e ajuste ERP: pedidos com valores da empresa ficam restritos
--  · Pedido "restrito" só aparece para o Paulo, a Leila (administradores) e quem pediu.
--    Os anexos dele seguem a mesma regra.
--  · O sistema marca sozinho como restrito quando o texto (ou a resposta) tem valor em dinheiro
--    junto com assunto sensível da empresa: faturamento, vendas do mês, lucro, margem, DRE, contas a
--    pagar/receber, fluxo de caixa, saldo, banco, extrato, impostos, parcelamentos, dívidas, salários,
--    folha, custo, precificação. Valor de ordem de compra, de pedido etc. continua aparecendo para todos.
--  · Pedido de Financeiro, RH, Dashboard ou dos painéis do ML/Shopee com anexo (print) também vira
--    restrito, porque o print pode mostrar valores.
--  · Pedidos de quem é do Financeiro ou do RH (hoje Danielle, Alexandre e Kawane) são SEMPRE restritos,
--    com ou sem valor no texto.
--  · Quem pede pode marcar "tem valores da empresa" por conta própria. O administrador pode liberar
--    ou restringir à mão; a decisão dele vale (o sistema não muda mais aquele pedido sozinho).
--  · Depende do 214 e do 215. Nada existente some: pedidos já abertos continuam como estão.
-- =====================================================================

alter table public.melhorias add column if not exists restrita boolean not null default false;
alter table public.melhorias add column if not exists restrita_manual boolean not null default false;

-- Texto com valor em dinheiro + assunto sensível da empresa?
create or replace function public.melhorias_tem_valor_sensivel(p_texto text)
returns boolean
language sql
immutable
set search_path = public
as $$
  with t as (select lower(translate(coalesce(p_texto, ''), 'ÁÀÂÃÄáàâãäÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÕÖóòôõöÚÙÛÜúùûüÇç',
                                                         'AAAAAaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuCc')) as x)
  select (x ~ '(r\$\s*-?\d|\d,\d{2}\M|\d+(\.\d+)?\s*(mil\M|milhao|milhoes|mi\M|k\M)|\d+(,\d+)?\s*%)')
     and (x ~ '(faturamento|faturo|faturamos|faturou|faturaram|receita|lucro|prejuizo|margem|\mdre\M|resultado do mes|contas? a pagar|contas? a receber|fluxo de caixa|saldo|extrato|\mbancos?\M|bancari|\mitau\M|\mbtg\M|mercado pago|imposto|icms|\mdas\M|irpj|csll|\mpis\M|cofins|simples nacional|parcelamento|divida|emprestimo|salario|folha de pag|\mfolha\M|holerite|adiantamento|decimo terceiro|13o salario|pro.?labore|rescis|\mcustos?\M|precifica|markup|vendas do mes|total de vendas|vendemos|ticket medio)')
  from t
$$;
revoke execute on function public.melhorias_tem_valor_sensivel(text) from public, anon;
grant execute on function public.melhorias_tem_valor_sensivel(text) to authenticated;

-- Guarda (reescrita do 214): mesmas regras de antes + a marcação de restrito
create or replace function public.melhorias_guarda()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_adm boolean := auth.uid() is null or public.eh_admin();   -- sem login = rotina do sistema
  v_auto boolean := public.melhorias_tem_valor_sensivel(coalesce(new.texto, '') || ' ' || coalesce(new.resposta, ''))
                    or exists (select 1 from public.usuarios u where u.id = new.autor_id and u.perfil_id in ('financeiro', 'rh'));
begin
  if tg_op = 'INSERT' then
    if not v_adm then
      new.situacao := 'nova'; new.resposta := null; new.prioridade := null; new.interna := false; new.origem := 'equipe';
      new.concluida_em := null; new.concluida_por := null; new.restrita_manual := false;
      if new.tipo = 'decisao' then new.tipo := 'melhoria'; end if;
      new.restrita := coalesce(new.restrita, false) or v_auto;
    else
      new.restrita_manual := coalesce(new.restrita, false) is distinct from v_auto;   -- o administrador decidiu diferente do automático
    end if;
    if new.situacao = 'feita' and new.concluida_em is null then new.concluida_em := now(); new.concluida_por := auth.uid(); end if;
    return new;
  end if;

  if not v_adm then
    if new.autor_id is distinct from old.autor_id or new.situacao is distinct from old.situacao
       or new.resposta is distinct from old.resposta or new.prioridade is distinct from old.prioridade
       or new.interna is distinct from old.interna or new.origem is distinct from old.origem
       or new.concluida_em is distinct from old.concluida_em or new.concluida_por is distinct from old.concluida_por
       or new.criado_em is distinct from old.criado_em or new.tipo = 'decisao'
       or new.restrita_manual is distinct from old.restrita_manual then
      raise exception 'Só o administrador muda a situação, a prioridade ou a resposta do pedido';
    end if;
    -- quem pediu pode restringir; liberar só se o texto não tiver valor sensível e o administrador não tiver decidido
    new.restrita := case when old.restrita_manual then old.restrita else coalesce(new.restrita, false) or v_auto end;
  else
    if new.restrita is distinct from old.restrita then new.restrita_manual := true;   -- decisão do administrador
    elsif not old.restrita_manual then new.restrita := new.restrita or v_auto;
    end if;
  end if;

  new.atualizado_em := now();
  if new.situacao = 'feita' and old.situacao is distinct from 'feita' then
    new.concluida_em := now(); new.concluida_por := auth.uid();
  elsif new.situacao <> 'feita' and old.situacao = 'feita' then
    new.concluida_em := null; new.concluida_por := null;
  end if;
  return new;
end $$;
revoke execute on function public.melhorias_guarda() from public, anon, authenticated;

-- Quem vê: pedido comum → todos; restrito → administrador e quem pediu; interno → só administrador
alter policy "ver melhorias" on public.melhorias
  using ((select public.sou_usuario_ativo()) and (
           (select public.eh_admin())
           or (not interna and (not restrita or autor_id = (select auth.uid())))));

-- Print em pedido de Financeiro, RH, Dashboard ou painéis de vendas → restrito (o print pode mostrar valores)
create or replace function public.melhorias_anexo_restringe()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.melhorias m set restrita = true
   where m.id = new.melhoria_id and not m.restrita and not m.restrita_manual
     and (m.area in ('financeiro', 'rh') or m.tela in ('Dashboard', 'Painel do Mercado Livre', 'Painel da Shopee'));
  return new;
end $$;
revoke execute on function public.melhorias_anexo_restringe() from public, anon, authenticated;

create or replace trigger melhorias_anexo_restringe after insert on public.melhorias_anexos
  for each row execute function public.melhorias_anexo_restringe();
