-- =====================================================================
-- 277 · Leitor de boletos: conta de consumo e código escrito no e-mail
--  · Conta de telefone, água, luz e gás tem um código de 48 números, sem o vencimento dentro dele. O leitor agora entende
--    esse código e pega o vencimento do texto da fatura. Guia de imposto fica de fora (já entra pela contabilidade).
--  · Código de boleto escrito no texto do e-mail, sem o boleto em PDF: grava o código na conta. Se o PDF chegar depois, anexa.
--  · As regras não mudam: só grava com fornecedor, valor e vencimento batendo. O que não bate vai para conferir.
--    Não paga, não cria conta e não muda valor.
--  · Ao gerar um script novo, os e-mails que não tinham boleto reconhecido são lidos de novo.
-- =====================================================================

alter table public.boletos_email add column if not exists codigo text check (codigo ~ '^8\d{47}$');   -- código inteiro da conta de consumo; "linha" guarda os 47 primeiros

create or replace function public.boleto_consumo_receber(p_codigo text, p_valor numeric, p_vencimento date, p_mensagem text, p_recebido timestamptz, p_remetente text, p_arquivo text, p_caminho text,
  p_empresa bigint, p_cnpjs text[], p_numeros text[], p_problema text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_id bigint; v_novo boolean;
begin
  if p_codigo !~ '^8\d{47}$' or coalesce(p_valor, 0) <= 0 or p_vencimento is null then raise exception 'Código de consumo inválido'; end if;
  insert into public.boletos_email (linha, codigo, valor, vencimento, empresa_id, cnpjs, numeros, problema, mensagem_id, recebido_em, remetente, arquivo, caminho)
  values (left(p_codigo, 47), p_codigo, p_valor, p_vencimento, p_empresa, coalesce(p_cnpjs, '{}'), coalesce(p_numeros, '{}'), p_problema, p_mensagem, p_recebido, p_remetente, p_arquivo, p_caminho)
  on conflict (linha) do nothing returning id into v_id;
  v_novo := v_id is not null;
  if not v_novo then select id into v_id from public.boletos_email where linha = left(p_codigo, 47); end if;
  return public.boleto_email_avaliar(v_id) || jsonb_build_object('id', v_id, 'repetido', not v_novo);
end $$;

-- E-mails sem boleto reconhecido voltam para a fila (só os que ainda estão na janela de 30 dias do script)
create or replace function public.boletos_email_reler() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.boletos_email_mensagens set mensagem_id = mensagem_id || '_relido' || id where boletos = 0 and mensagem_id not like '%\_relido%' and recebido_em > now() - interval '31 days';
  get diagnostics n = row_count; return n;
end $$;

revoke execute on function public.boleto_consumo_receber(text, numeric, date, text, timestamptz, text, text, text, bigint, text[], text[], text) from public, anon, authenticated;
revoke execute on function public.boletos_email_reler() from public, anon, authenticated;
grant execute on function public.boleto_consumo_receber(text, numeric, date, text, timestamptz, text, text, text, bigint, text[], text[], text) to service_role;
grant execute on function public.boletos_email_reler() to service_role;

-- boleto_email_avaliar (275): quatro trechos passam a considerar a conta de consumo. O resto da função fica igual.
do $$
declare d text := pg_get_functiondef('public.boleto_email_avaliar(bigint)'::regprocedure); r record;
begin
  if d like '%b.codigo%' then return; end if;   -- já aplicado
  for r in select * from (values
    ('elsif v_estranho is not null and b.liberado_por is null then', 'elsif v_estranho is not null and b.codigo is null and b.liberado_por is null then'),   -- fatura de telefone cita CNPJ de parceiros
    ('''\D'', '''', ''g'') = b.linha;', '''\D'', '''', ''g'') = coalesce(b.codigo, b.linha);'),
    ('elsif b.liberado_por is null and exists (select 1 from public.boletos_email h', 'elsif b.liberado_por is null and b.codigo is null and exists (select 1 from public.boletos_email h'),   -- consumo não tem banco no código
    ('set codigo_barras = b.linha,', 'set codigo_barras = coalesce(b.codigo, b.linha),')) v(de, para) loop
    if (length(d) - length(replace(d, r.de, ''))) / length(r.de) <> 1 then raise exception 'Trecho não encontrado: %', r.de; end if;
    d := replace(d, r.de, r.para);
  end loop;
  execute d;
end $$;
