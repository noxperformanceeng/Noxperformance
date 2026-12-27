# PCP inteligente — homologação observadora

## Evidência real em 27/12/2026
Consultas agregadas exclusivamente SELECT no projeto ERP, empresas 1 e 2, janela 01/11 a 26/12 inclusive (56 dias civis completos, São Paulo). Estados de pedido considerados: aberto, faturado, enviado, entregue; excluídos cancelados. São pedidos registrados, não prova de faturamento/consumo.
- 1.442 pedidos e 1.519 linhas; 74 linhas sem produto; apenas 2 linhas com produto vinculado diretamente a ficha ativa. As demais podem incluir produtos avulsos; não presumir que todas são kits.
- 1.594 produtos ativos que controlam estoque; 41 com mínimo positivo, 7 com lead time positivo.
- 19 compras aprovadas/enviadas sem encerramento de saldo, das quais 14 têm data prevista no cabeçalho; é necessário validar item, data, quantidade pendente, unidade e CNPJ.
- Nenhuma ordem em producao_ordens na consulta administrativa. Ausência não prova ausência de produção física.
- 16 movimentos tipo consumo (negativos) no período, além de ajustes, inventário e entradas de compra. Não classificar ajustes/inventário como consumo automaticamente.

## Implementação
Página `/pcp.html` no servidor exclusivo GET de homologação (8766). Chave pública publishable e token autorizado existente, nunca credencial service_role. O adaptador consulta dados mínimos de produtos, estruturas, pedidos/itens dos dois CNPJs (inclui canais diretos e distribuidores), compras/itens, OP, anúncios e estoque. Não lê cliente, valores, contatos ou credenciais de marketplace. Paginação limitada, identidade de conta conferida, escopo validado e falha fechada para fontes truncadas/falhas. RPC existente estoque_disponivel STABLE, com verificação de permissão no corpo, GET apenas com lista de produtos explicitamente delimitada; calcula físico, reservado e disponível líquido incluindo fora de local; não descontar novamente. Não se presume saldo zero para produto ausente. Visibilidade depende da sessão, e consultas não são atômicas. Nenhuma escrita, agendamento, envio ou persistência de dados reais.
 
Motor:
- Janela de 56 dias completos e recorte móvel de 28; maior média diária bruta, mínimo de duas semanas distintas de demanda para projeção. Full incluído apenas como sinal indireto de reposição futura; não como consumo imediato da fábrica. Datas em dias corridos, sem capacidade ou feriados validados.
- Usa quantidade registrada da linha do ERP (não multiplica pelo anúncio outra vez). Unidade comercial/multiplicador histórico e revisão da composição não foram integralmente homologados; sinalizar a estimativa como bruta, não MRP líquido. Explode componentes recursivamente, agrega compartilhados, não supõe opcionais, trava ciclos/duplicações/ausência de unidades. Não abate acabados/submontagens por falta de alocação confirmada.
- Mantém separação das demandas comerciais por CNPJ. Compara a demanda total uma única vez ao saldo global, não duplica o estoque para cada empresa. Sem separação física do pool, não gera quantidade de compra por CNPJ.
- Consumo físico registrado (tipo consumo, negativo, unidade exata) tem taxa e cobertura próprias se observado em duas semanas distintas. Não somar aos pedidos; não interpretar movimentações de ajuste/inventário como consumo.
- Mostra cobertura, ponto de reposição (mínimo + demanda diária × lead time) somente com parâmetros positivos, prioridade, riscos aos próximos 30 dias e anúncios potencialmente afetados. Dados incompletos são sinalizados. O ponto é uma referência, não ordem de compra.
- Cenário alternativo de compras: somente enviadas, quantidade pendente positiva após recebidas e canceladas, data futura, unidade igual e saldo não encerrado. Não desconta do risco-base. Não conta compras aprovadas não enviadas, vencidas ou sem conversão/unidade confirmada. OP aparecem como informação, jamais entram como disponibilidade confirmada.
- Prévia de pendência PCP/Compras/Almoxarifado sem destinatário real; nenhuma mensagem disparada. Não executável. Simulador com dois kits e defletor compartilhado, sem IDs reais. 

## Próximos portões
Revisar composição e vínculos; validar quantidade histórica e conversões; classificar eventos de consumo e apontamentos; definir estoque mínimo, lead time e calendário por componente; validar reservas, alocação pelo CNPJ e capacidade de produção. Confirmar risco e previsão durante período piloto com recebimentos realizados. Somente então propor MRP líquido com capacidade finita, compras/OP sugeridas, encaminhamento via sistema de recados e aprovações. Não implantar automaticamente na produção.
