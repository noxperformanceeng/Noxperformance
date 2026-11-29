-- =====================================================================
-- 193 · Produto: marca "Impressão 3D" (peça produzida em impressão 3D)
--  · Cadastro de produto ganha um campo próprio e bem visível: "Impressão 3D".
--    Marcado = a peça é produzida em impressão 3D (ex.: anéis e guarnições em TPU).
--  · A lista de produtos mostra a etiqueta IMPRESSÃO 3D e ganha o filtro correspondente.
--  · Já vem marcado nos dois itens de TPU impresso que existem hoje: 4000741 (anel passa-fio da Amarok)
--    e 4000750 (guarnição do furo elíptico da caixa do Fastback). Para ajustar, é só marcar/desmarcar no cadastro.
--  · Não muda permissões nem apaga nada: só acrescenta uma coluna (sim/não, começa em "não").
-- =====================================================================

alter table public.produtos add column if not exists impressao_3d boolean not null default false;
comment on column public.produtos.impressao_3d is 'Peça produzida em impressão 3D (ex.: anel/guarnição em TPU). Aparece como etiqueta IMPRESSÃO 3D na lista de produtos.';

-- marca inicial (só liga; nunca desliga o que alguém já ajustou)
update public.produtos set impressao_3d = true
 where codigo in ('4000741', '4000750') and not impressao_3d;
