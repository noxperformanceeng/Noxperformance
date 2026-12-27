# Custos reais, rentabilidade e precificação — contrato de homologação

**Somente desenvolvimento. Sem migração, escrita, credenciais ou dados comerciais reais no Git.**
O agente recebe custos e perfis de despesas validados por empresa, produto, canal,
anúncio, variação, vigência, cenário e fonte. Não estabelece tratamento fiscal.

## Fontes existentes (metadados consultados)

| Fonte existente | Uso possível | O que não inferir |
|---|---|---|
| `canais_venda.empresa_id` → `empresas.id`, `regime`, `ativa` | Identificar o CNPJ responsável (ID interno) e regime cadastrado | Não deduzir alíquota, não trocar CNPJ de uma venda |
| `produtos.custo_referencia`, `custo_referencia_em` | Cobertura e pendências do cadastro | Referência global não é custo validado por CNPJ |
| `produto_estrutura` | BOM, quantidade e opcionais | Não somar opcionais, kit ou submontagem duas vezes; validar unidade e versão |
| `produto_fornecedores`, `estoque_movimentos.custo_unitario`, `produto_usinagem.preco_servico` | Candidatos para custo de aquisição/material/terceiros | Cotação não é NF; movimento sem rastreio de empresa/local não prova custo da empresa |
| `impostos_mes` | Conciliação por empresa e competência, detectar pendências | Não dividir tributos totais pelo faturamento e usar como alíquota marginal de SKU |
| `encargos_tipos`, `extrato_lancamentos` | Classificar despesas e reconciliar repasses, taxas, fretes, etc. | Não subtrair tarifa duas vezes do líquido; classificação/revisão e alocação obrigatórias |

A consulta agregada de cobertura e os metadados foram lidos sem alteração do
banco; não registrar contagens ou valores empresariais reais neste repositório.
Tabelas de referência, empresas e outras fontes têm RLS ativa e SELECT do papel
authenticated; escopo efetivo ainda precisa de sessão de homologação. A consulta
de custos opcional lê somente regime/status das empresas dos canais e
identificador/referência/data dos produtos vinculados; não calcula margem real.

## Formar custo unitário por CNPJ

Proposta para homologação com engenharia, produção, compras, financeiro e contabilidade:
1. Identificar empresa dona do estoque e empresa vendedora, documentar aquisição
   ou transferência entre elas e a versão do custo. No CNPJ vendedor utilizar o
   custo aplicável e evitar duplicar insumos/produção da outra empresa.
2. Validar BOM, fator de conversão de unidade, consumos e perdas, custo de
   aquisição efetivo (frete de entrada, impostos recuperáveis/não recuperáveis
   conforme contador), mão de obra e serviços variáveis, embalagem e outros
   custos variáveis. Revisar ciclo, produto inativo, componentes opcionais,
   versões, qualidade/competência e dupla contagem. Custo fixo/estrutura industrial
   separado para análise de lucro completo; não misturar com contribuição.
3. Aprovar perfil de custo por empresa + produto + SKU e intervalo de vigência,
   registrar evidências e responsável. Componentes ausentes não viram zero;
   zero explícito e justificado é aceito. Perfil sem cobertura completa bloqueia.
4. Validar por venda o documento fiscal e os encargos (empresa, produto,
   NCM, UF/origem/destino, operação, regime efetivo, créditos e regra vigente).
   Não usar percentual fixo de Simples, Lucro Presumido ou qualquer regime sem
   aprovação contábil. O modelo local só suporta valores fixos e percentuais
   sobre a receita do produto dentro de faixas explícitas. Tributos, taxas,
   fretes e benefícios com outra base, regras não lineares ou mudança de
   jurisdição exigem cálculo fiscal externo validado ou nova faixa/perfil.
5. Separar tarifas por conta/canal/tipo de anúncio/faixa, promoções com desconto
   pago pelo vendedor, subsídios confirmados e frete. Definir rateio de despesas
   por pedido/linha e de ADS de conta sem atribuição por item. Não assumir que
   tarifa fixa de pedido equivale a tarifa por unidade em carrinho múltiplo.

## Cálculo implementado

Cenário de pedido unitário em BRL: receita do produto após desconto do vendedor
antes das deduções. Custos e valores fixos em centavos inteiros, taxas em pontos-base.
Contribuição = receita menos custo variável unitário menos despesas variáveis
(tarifas, frete, tributos efetivos homologados, ADS, reserva de devoluções,
financeiros e outras). Contribuição / receita é a margem de contribuição, não
lucro líquido. Sem lucro projetado quando faltam campos validados. O preço de
equilíbrio e o preço de meta são calculados **por faixa**; cada preço é reavaliado
por centavo com arredondamento conservador, sem supor monotonicidade através de
tarifas ou faixas. Denominador inviável ou faixa sem preço que cumpra o cálculo
gera ausência de piso; um resultado conservador não é mínimo exato. Não extrapolar
para faixas desconhecidas. Limite ADS é valor **unitário** que mantém a meta,
não orçamento, ROAS ótimo, aumento de verba ou promessa de resultados.
Reajuste/promoção só pode ser analisado para revisão por diretor com preço recente,
histórico de reajustes, capacidade e calendário confirmados, margem alvo e perfil
correto. Limites de 15% margem, 7 dias de intervalo e 5% de variação são exemplos
de laboratório; substituir por política explicitamente aprovada. Não fracionar
reajuste grande para burlar limite. Sem execução de marketplace.

## Realizado e integração futura

O contrato separado de contribuição realizada exige linha única de pedido
liquidada/conciliada, receita produto após desconto, frete recebido/créditos
confirmados, deduções/reembolso, custo histórico líquido do estoque (mesma
empresa/produto/SKU) e alocação validada. Custo estornado por devolução deve ser
tratado na origem antes do valor líquido; registrar reembolso uma única vez,
não somar reserva projetada no realizado. Registro de exemplo não comprova
conciliação. Duplicatas bloqueadas e subtotal parcial explícito por empresa/conta;
não há ligação ainda com as linhas reais de pedidos/extratos, nem total consolidado
de CNPJs.

Centralizar futuramente os perfis e suas versões em schema privado, com RLS
escopada por empresa, trilha append-only, validação no servidor, revisão financeira,
política versionada e teste de isolamento de CNPJ. Não aplicar SQL enquanto Paulo
não aprovar e houver homologação separada. O validador de decisões legado do
laboratório continua demonstrativo, com fórmula simplificada e sem executor;
o novo núcleo de rentabilidade deverá ser a guarda obrigatória na futura
aprovação de preços, promoções ou ADS reais. Nunca confiar em flags de validação
enviadas pelo cliente como autorização de produção; carregar perfis aprovados
e evidência por serviço autenticado.

Próxima etapa: formar e aprovar custos reais por empresa/SKU, fechar regras de
rateio e perfis fiscais com financeiro/contador, reconciliar amostras de pedidos
de cada conta antes de habilitar recomendações financeiras.
