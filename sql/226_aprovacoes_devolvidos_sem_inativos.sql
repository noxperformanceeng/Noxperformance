-- =====================================================================
-- 226 · Aprovações: recusado e já inativado sai da lista "Devolvidos para você ajustar"  (pedido de melhoria #67)
--  · Categoria financeira ou produto recusado pelo master aparecia para quem criou, para sempre, na tela de
--    aprovações — mesmo depois de inativado (caso da categoria "Flauta de bico injetor" 3.08, criada em
--    duplicidade pela Danielle e recusada pela Leila).
--  · Agora a lista ignora os recusados que já estão inativos. Nada é apagado.
--  · Muda só a função minhas_aprovacoes (troca de 2 trechos). Rodar de novo não faz nada.
--  · Aplicado em 02/12/2026.
-- =====================================================================
do $mig$
declare d text;
begin
  d := pg_get_functiondef('public.minhas_aprovacoes'::regproc);
  if position('c.situacao is distinct from ''inativo''' in d) > 0 then return; end if;
  d := replace(d, 'from public.categorias_financeiras c where c.aprovacao = ''recusado'' and c.criado_por = v_eu',
                  'from public.categorias_financeiras c where c.aprovacao = ''recusado'' and c.criado_por = v_eu and c.situacao is distinct from ''inativo''');
  d := replace(d, 'from public.produtos p where p.aprovacao = ''recusado'' and p.criado_por = v_eu',
                  'from public.produtos p where p.aprovacao = ''recusado'' and p.criado_por = v_eu and p.situacao is distinct from ''inativo''');
  execute d;
end $mig$;
