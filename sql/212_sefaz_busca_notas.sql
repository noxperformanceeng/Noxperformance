-- =====================================================================
-- 212 · Busca automática das NF-e na SEFAZ (Distribuição DF-e)
--  · Com o certificado A1 de cada CNPJ (SQL 185), o sistema passa a buscar sozinho, na SEFAZ, as notas fiscais
--    emitidas contra a NOX 30 e a NOX 37. Elas aparecem em Financeiro › Notas fiscais (origem "SEFAZ").
--  · A conversa com a SEFAZ sai do banco (extensão http, que usa OpenSSL): a SEFAZ pede o certificado no meio
--    da conexão, coisa que as funções do servidor não conseguem fazer.
--  · O certificado em formato PEM fica no mesmo cofre criptografado (Vault). Ninguém lê pela tela ou pela API.
--  · Situação em 01/12/2026: aplicado, mas a SEFAZ nacional (www1.nfe.fazenda.gov.br) recusa a conexão vinda dos servidores
--    do sistema (testado pela função e pelo banco: até a página pública do portal fecha a conexão). Por isso o agendamento
--    NÃO foi ligado. Caminho em avaliação: provedor de NF-e (que também resolve a emissão) ou consulta a partir de outra rede.
--  · Não muda nada no sistema enquanto não houver agendamento.
--  · Observação de segurança: as funções da extensão http pertencem ao administrador do Supabase e não dá para
--    tirar a permissão delas; elas ficam no esquema "extensions", que não é exposto pela API.
-- =====================================================================

create extension if not exists http with schema extensions;

-- Guarda o certificado em PEM (gerado do .pfx pela função sefaz-dfe na primeira consulta). Só o servidor.
create or replace function public.sefaz_cert_guardar_pem(p_empresa int, p_cert_pem text, p_key_pem text)
returns void language plpgsql security definer set search_path = public, vault as $$
declare v_id uuid; v_nome text;
begin
  foreach v_nome in array array['sefaz_cert_pem_' || p_empresa, 'sefaz_key_pem_' || p_empresa] loop
    select id into v_id from vault.secrets where name = v_nome;
    if v_id is null then
      perform vault.create_secret(case when v_nome like 'sefaz_cert_%' then p_cert_pem else p_key_pem end, v_nome, 'Certificado A1 SEFAZ (PEM) · empresa ' || p_empresa);
    else
      perform vault.update_secret(v_id, case when v_nome like 'sefaz_cert_%' then p_cert_pem else p_key_pem end, v_nome, 'Certificado A1 SEFAZ (PEM) · empresa ' || p_empresa);
    end if;
    v_id := null;
  end loop;
end $$;
revoke execute on function public.sefaz_cert_guardar_pem(int, text, text) from public, anon, authenticated;
grant execute on function public.sefaz_cert_guardar_pem(int, text, text) to service_role;

-- Envia um pedido SOAP à SEFAZ com o certificado da empresa e devolve a resposta. Só o servidor.
create or replace function public.sefaz_post(p_empresa int, p_url text, p_action text, p_corpo text)
returns table (status int, conteudo text) language plpgsql security definer set search_path = public, extensions, vault as $$
declare v_cert text; v_key text; r extensions.http_response;
begin
  select decrypted_secret into v_cert from vault.decrypted_secrets where name = 'sefaz_cert_pem_' || p_empresa;
  select decrypted_secret into v_key  from vault.decrypted_secrets where name = 'sefaz_key_pem_' || p_empresa;
  if v_cert is null or v_key is null then raise exception 'Certificado (PEM) não encontrado para a empresa %', p_empresa; end if;
  if p_url !~ '^https://[a-z0-9.]+\.fazenda\.(gov\.br|sp\.gov\.br)/' then raise exception 'Endereço não permitido'; end if;
  perform extensions.http_reset_curlopt();
  perform extensions.http_set_curlopt('CURLOPT_SSLCERT_BLOB', v_cert);
  perform extensions.http_set_curlopt('CURLOPT_SSLKEY_BLOB', v_key);
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT', '60');
  begin
    r := extensions.http(('POST', p_url, array[]::extensions.http_header[],
                          'application/soap+xml; charset=utf-8; action="' || p_action || '"', p_corpo)::extensions.http_request);
  exception when others then
    perform extensions.http_reset_curlopt();
    raise;
  end;
  perform extensions.http_reset_curlopt();
  return query select r.status::int, r.content::text;
end $$;
revoke execute on function public.sefaz_post(int, text, text, text) from public, anon, authenticated;
grant execute on function public.sefaz_post(int, text, text, text) to service_role;
