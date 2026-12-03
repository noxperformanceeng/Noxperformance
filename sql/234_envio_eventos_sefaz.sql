-- =====================================================================
-- 234 · Envio das respostas da NOX à SEFAZ (manifestação) — opção 1 escolhida pelo Paulo em 03/12/2026
--  · O endereço de eventos da SEFAZ (www.nfe.fazenda.gov.br) usa certificado da ICP-Brasil, que o servidor do banco
--    não reconhece. Nova conexão sefaz_post_evento: igual à sefaz_post (com o certificado A1 da NOX), mas sem checar o
--    certificado do site, e PRESA a esse único endereço e só para envio de eventos (envEvento). Só a função
--    sefaz-manifestar usa (ninguém da equipe consegue chamar).
--  · Conferência pelo caminho seguro: quando a busca de notas (www1, conexão verificada) trouxer de volta a resposta
--    registrada pela NOX, a fila marca "conferido pela busca da SEFAZ" (confirmado_dfe_em).
--  Para desfazer: compras_config.sefaz_eventos_ativo = false (para de enviar). Ver o resultado do teste no fim do arquivo.
-- =====================================================================

create or replace function public.sefaz_post_evento(p_empresa integer, p_corpo text)
returns table(status integer, conteudo text) language plpgsql security definer set search_path to 'public', 'extensions', 'vault' as $$
declare v_cert text; v_key text; r extensions.http_response;
  c_url constant text := 'https://www.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx';
  c_action constant text := 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4/nfeRecepcaoEvento';
begin
  if position('<envEvento' in coalesce(p_corpo, '')) = 0 then raise exception 'Só envio de eventos da NF-e'; end if;
  select decrypted_secret into v_cert from vault.decrypted_secrets where name = 'sefaz_cert_pem_' || p_empresa;
  select decrypted_secret into v_key  from vault.decrypted_secrets where name = 'sefaz_key_pem_' || p_empresa;
  if v_cert is null or v_key is null then raise exception 'Certificado (PEM) não encontrado para a empresa %', p_empresa; end if;
  perform extensions.http_reset_curlopt();
  perform extensions.http_set_curlopt('CURLOPT_SSLCERT_BLOB', v_cert);
  perform extensions.http_set_curlopt('CURLOPT_SSLKEY_BLOB', v_key);
  perform extensions.http_set_curlopt('CURLOPT_SSL_VERIFYPEER', '0');   -- site da SEFAZ com certificado ICP-Brasil (ver cabeçalho)
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT', '60');
  begin
    r := extensions.http(('POST', c_url, array[]::extensions.http_header[],
                          'application/soap+xml; charset=utf-8; action="' || c_action || '"', p_corpo)::extensions.http_request);
  exception when others then
    perform extensions.http_reset_curlopt();
    raise;
  end;
  perform extensions.http_reset_curlopt();
  return query select r.status::int, r.content::text;
end $$;
revoke execute on function public.sefaz_post_evento(integer, text) from public, anon, authenticated;
grant execute on function public.sefaz_post_evento(integer, text) to service_role;

-- Conferência: a resposta da NOX volta pela busca de notas (conexão verificada)
alter table public.nfe_manifestacoes add column if not exists confirmado_dfe_em timestamptz;
comment on column public.nfe_manifestacoes.confirmado_dfe_em is 'A resposta voltou pela busca de notas da SEFAZ (conexão verificada): confirma que foi registrada de verdade';

create or replace function public.nfe_manifestacao_vista(p_chave text, p_tp text)
returns void language sql security definer set search_path = public as $$
  update public.nfe_manifestacoes set confirmado_dfe_em = coalesce(confirmado_dfe_em, now())
   where chave = p_chave and tipo = case p_tp when '210200' then 'confirmacao' when '210210' then 'ciencia'
                                              when '210220' then 'desconhecimento' when '210240' then 'nao_realizada' end;
$$;
revoke execute on function public.nfe_manifestacao_vista(text, text) from public, anon, authenticated;

do $$
declare d text; n text;
begin
  d := replace(pg_get_functiondef('public.nfe_registrar(integer, text, bigint, text)'::regprocedure), E'\r\n', E'\n');
  if position('nfe_manifestacao_vista' in d) = 0 then
    n := replace(d, '  if xpath_exists(''//n:resEvento'', x, ns) then
',
'  if xpath_exists(''//n:resEvento'', x, ns) then
    -- SQL 234: resposta da própria NOX voltando pela busca de notas = conferência
    perform public.nfe_manifestacao_vista((xpath(''//n:resEvento/n:chNFe/text()'', x, ns))[1]::text, (xpath(''//n:resEvento/n:tpEvento/text()'', x, ns))[1]::text);
');
    n := replace(n, '  if xpath_exists(''//n:infEvento'', x, ns) then
',
'  if xpath_exists(''//n:infEvento'', x, ns) then
    perform public.nfe_manifestacao_vista((xpath(''//n:infEvento/n:chNFe/text()'', x, ns))[1]::text, (xpath(''//n:infEvento/n:tpEvento/text()'', x, ns))[1]::text);
');
    if n = d or (length(n) - length(replace(n, 'nfe_manifestacao_vista', ''))) / 22 <> 2 then raise exception 'nfe_registrar: trecho não encontrado'; end if;
    execute n;
  end if;
end $$;

-- Resultado do teste (03/12): a conexão passa da checagem do certificado, mas a SEFAZ derruba a conversa
-- (SSL_ERROR_SYSCALL) até com envio vazio. O componente http do banco não deixa forçar a versão TLS 1.2 e a função
-- (Deno) não aceita o pedido de certificado no meio da conexão. Envio continua DESLIGADO (sefaz_eventos_ativo = false).
