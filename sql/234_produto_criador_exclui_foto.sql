-- =====================================================================
-- 234 · Correção de cadastro: quem cadastrou pode excluir foto/arquivo do próprio produto
--  · Hoje só o master exclui foto de produto. Quando o master devolve um cadastro pedindo para trocar a foto
--    (ex.: TINTA SPRAY AMARELO com foto da lata preta), quem cadastrou consegue anexar a nova, mas não tira a errada.
--  · Agora quem cadastrou o produto também pode excluir fotos e arquivos dele, enquanto o produto ainda não
--    foi aprovado (aguardando aprovação, devolvido para correção ou recusado). Depois de aprovado, só o master.
--  · Sem drop: só ajusta a regra "exclusao so master". Para desfazer: voltar a regra para (select eh_admin()).
-- =====================================================================

alter policy "exclusao so master" on public.produto_arquivos
  using ((select public.eh_admin())
         or exists (select 1 from public.produtos p
                     where p.id = produto_arquivos.produto_id and p.criado_por = (select auth.uid())
                       and p.aprovacao in ('pendente', 'recusado')));
