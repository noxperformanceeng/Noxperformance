-- =====================================================================
-- 285 · Comprovante de pagamento anexado sozinho
--  · Conta baixada pelo extrato do Itaú, do Inter ou do BTG ganha um demonstrativo em PDF (valor, data, hora, quem recebeu, código do Pix), feito pela
--    função "comprovantes" e identificado como documento da NOX, não do banco. Vale de 23/10/2026 em diante.
--  · Comprovante oficial do Itaú que chega por e-mail (PDF compartilhado do aplicativo): o sistema lê o código da transação ou, no
--    boleto, valor, data e CNPJ, e anexa na conta certa. Se o pagamento ainda não apareceu no extrato, espera até 10 dias.
--  · Só lê e-mail de quem é da casa (administradores e financeiro) ou do próprio Itaú. Não paga, não baixa e não muda valor.
--  · Na resposta ao fornecedor (SQL 283) vai o oficial; sem ele, o demonstrativo.
--  Para desligar: select cron.unschedule('nox-comprovantes');
-- =====================================================================

create table if not exists public.comprovantes_email (
  id           bigint generated always as identity primary key,
  mensagem_id  text not null,
  arquivo      text not null,
  caminho      text not null,
  remetente    text not null,
  recebido_em  timestamptz not null,
  tipo         text not null check (tipo in ('pix', 'boleto', 'outro')),
  codigo       text,                       -- ID da transação Pix
  valor        numeric(14,2),
  pago_em      date,
  documento    text,                       -- CNPJ de quem recebeu, só números
  situacao     text not null default 'esperando' check (situacao in ('esperando', 'anexado', 'ja_tinha', 'sem_par')),
  titulos      bigint[] not null default '{}',
  criado_em    timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  unique (mensagem_id, arquivo)
);
create table if not exists public.comprovantes_mensagens (mensagem_id text primary key, lidos int not null default 0, lida_em timestamptz not null default now());
alter table public.comprovantes_email enable row level security;
alter table public.comprovantes_mensagens enable row level security;
revoke all on public.comprovantes_email, public.comprovantes_mensagens from anon;
revoke insert, update, delete, truncate on public.comprovantes_email from authenticated;
revoke all on public.comprovantes_mensagens from authenticated;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'comprovantes_email' and policyname = 'comprovantes_email_ver') then
    create policy comprovantes_email_ver on public.comprovantes_email for select to authenticated using ((select public.pode('pagar')));
  end if;
end $$;

---------------------------------------------------------------- demonstrativo: o que falta fazer
create or replace function public.demonstrativos_fila(p_limite int default 25) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (
    select p.id pagamento_id, t.id titulo_id, t.empresa_id, em.nome pagador, em.cnpj pagador_doc, c.banco, c.agencia, c.conta,
           coalesce(nullif(f.nome_fantasia, ''), f.nome) fornecedor, coalesce(nullif(btrim(t.documento), ''), 'Conta #' || t.id) referencia, t.parcela, t.parcelas,
           -l.valor valor_banco, p.valor + coalesce(p.juros, 0) + coalesce(p.multa, 0) - coalesce(p.desconto, 0) valor_conta,
           (select count(*) from public.pagamentos q where not q.estornado and q.conciliado and (q.id = l.pagamento_id or (q.identificador = l.id_operacao and q.conta_bancaria_id = l.conta_bancaria_id))) contas_juntas,
           l.data, l.data_hora, l.descricao,
           case when l.hash like 'itau:%' then l.linha_original->'counterpart' else jsonb_build_object('name', coalesce(nullif(btrim(l.linha_original->>'Nome Pagador/Recebedor'), ''),
             btrim(substring(l.descricao from '(?i)pix enviado (?:para )?([^·:]+)')))) end recebedor,
           case when l.hash like 'itau:%' then l.linha_original->'origin' else jsonb_build_object('identifier', l.linha_original->'detalhes'->>'endToEndId') end origem, l.id_operacao, l.id linha_id
      from public.extrato_lancamentos l
      join public.pagamentos p on not p.estornado and p.conciliado and (p.id = l.pagamento_id or (p.identificador = l.id_operacao and p.conta_bancaria_id = l.conta_bancaria_id))
      join public.titulos_pagar t on t.id = p.titulo_id join public.empresas em on em.id = t.empresa_id join public.contas_bancarias c on c.id = l.conta_bancaria_id
      left join public.fornecedores f on f.id = t.fornecedor_id
     where l.valor < 0 and l.data >= '2026-10-23' and c.tipo = 'corrente'
       and ((l.hash like 'itau:%' and l.linha_original->>'type' = 'lancamento' and coalesce(l.linha_original->'counterpart'->>'name', '') <> '') or c.banco ~* '(inter|btg)')
       and not exists (select 1 from public.titulos_anexos a where a.tipo = 'pagar' and a.titulo_id = t.id and a.categoria = 'comprovante' and (a.pagamento_id = p.id or a.pagamento_id is null))
     order by l.data desc, p.id desc limit least(p_limite, 50)) x $$;
revoke execute on function public.demonstrativos_fila(int) from public, anon, authenticated;
grant execute on function public.demonstrativos_fila(int) to service_role;

---------------------------------------------------------------- comprovante oficial por e-mail
create or replace function public.comprovantes_remetentes() returns text[] language sql stable security definer set search_path = public as $$
  select array_agg(distinct lower(e)) from (select email e from public.usuarios where ativo and perfil_id in ('admin', 'financeiro') and email ~ '^[^\s@()]+@[^\s@()]+$'
    union all select 'comprovante@itau.com.br' union all select 'itaumail@itau.com.br' union all select 'itau@itau.com.br') x $$;
revoke execute on function public.comprovantes_remetentes() from public, anon, authenticated;
grant execute on function public.comprovantes_remetentes() to service_role;

-- Acha a conta do comprovante. Pix: pelo código da transação. Boleto e outros: valor, data e CNPJ, só se der um pagamento único
create or replace function public.comprovante_casar(p_id bigint) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.comprovantes_email; v_linhas bigint[]; v_pg jsonb;
begin
  select * into c from public.comprovantes_email where id = p_id and situacao = 'esperando' for update;
  if c.id is null then return null; end if;
  if c.codigo is not null then
    select array_agg(l.id) into v_linhas from public.extrato_lancamentos l where l.valor < 0 and l.data between c.pago_em - 3 and c.pago_em + 5 and l.linha_original->'origin'->>'identifier' = c.codigo;
  else
    select array_agg(l.id) into v_linhas from public.extrato_lancamentos l where l.hash like 'itau:%' and l.valor = -c.valor and l.data between c.pago_em and c.pago_em + 3
       and c.documento is not null and regexp_replace(coalesce(l.linha_original->'counterpart'->>'document', ''), '\D', '', 'g') = c.documento;
  end if;
  if coalesce(cardinality(v_linhas), 0) = 1 then
    select jsonb_agg(jsonb_build_object('pagamento_id', p.id, 'titulo_id', t.id, 'empresa_id', t.empresa_id)) into v_pg
      from public.extrato_lancamentos l join public.pagamentos p on not p.estornado and p.conciliado and (p.id = l.pagamento_id or (p.identificador = l.id_operacao and p.conta_bancaria_id = l.conta_bancaria_id))
      join public.titulos_pagar t on t.id = p.titulo_id where l.id = v_linhas[1];
    if v_pg is not null then return jsonb_build_object('id', c.id, 'caminho', c.caminho, 'arquivo', c.arquivo, 'valor', c.valor, 'pago_em', c.pago_em, 'pagamentos', v_pg); end if;
  end if;
  if c.criado_em < now() - interval '10 days' then update public.comprovantes_email set situacao = 'sem_par', atualizado_em = now() where id = c.id; end if;
  return null;
end $$;
revoke execute on function public.comprovante_casar(bigint) from public, anon, authenticated;
grant execute on function public.comprovante_casar(bigint) to service_role;

---------------------------------------------------------------- resposta ao fornecedor: oficial primeiro, demonstrativo na falta
create or replace function public.boletos_comprovante_anexos(p_ids bigint[]) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('caminho', x.caminho, 'mime', x.mime, 'demonstrativo', x.dem,
           'nome', case when x.dem then 'Demonstrativo de pagamento ' else 'Comprovante ' end || regexp_replace(public.reais_txt(x.valor), '^R\$\s*', '') || ' ' || to_char(x.pago_em, 'DD-MM-YYYY') || coalesce(substring(lower(x.nome) from '\.[a-z0-9]{2,5}$'), '')) order by x.id), '[]')
    from (select distinct on (b.id) b.id, b.valor, b.pago_em, a.caminho, a.nome, a.mime, coalesce(a.conferencia->>'demonstrativo', '') = 'true' dem from public.boletos_cancelar b
            join public.titulos_anexos a on a.tipo = 'pagar' and a.titulo_id = b.titulo_id and a.categoria = 'comprovante' and a.conferencia->>'ok' = 'true'
             and (a.pagamento_id is null or a.pagamento_id = b.pagamento_id) and a.tamanho < 5000000
           where b.id = any (p_ids) order by b.id, coalesce(a.conferencia->>'demonstrativo', '') = 'true', a.id desc limit 10) x $$;
revoke execute on function public.boletos_comprovante_anexos(bigint[]) from public, anon, authenticated;
do $$
declare d text := pg_get_functiondef('public.boletos_comprovante_texto(bigint[])'::regprocedure);
begin
  if d not like '%demonstrativo%' then
    d := replace(d, $x$case when public.boletos_comprovante_anexos(p_ids) <> '[]' then ', com o comprovante em anexo' else '' end$x$,
      $x$case when public.boletos_comprovante_anexos(p_ids) = '[]' then '' when public.boletos_comprovante_anexos(p_ids) @> '[{"demonstrativo": true}]' then ', com o demonstrativo do pagamento em anexo' else ', com o comprovante em anexo' end$x$);
    if d not like '%demonstrativo%' then raise exception 'boletos_comprovante_texto mudou: revisar'; end if;
    execute d;
  end if;
end $$;

select public.ligar_auditoria('comprovantes_email');
select public.ligar_tempo_real('comprovantes_email');

-- 5 minutos depois de cada baixa automática: demonstrativo do que foi baixado e comprovante que esperava o extrato
select cron.schedule('nox-comprovantes', '50 1,3,11-23/2 * * *', $c$select public.integracao_disparar('comprovantes', '{"acao":"rodar"}'::jsonb)$c$);
