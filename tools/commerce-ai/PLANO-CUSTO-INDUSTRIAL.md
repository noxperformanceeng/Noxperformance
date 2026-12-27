# Formação de custo industrial por empresa — etapa isolada

Nenhuma alteração em ERP, Supabase, credenciais, contas externas ou permissões.
O motor é determinístico, não treinamento de modelo. Uma estimativa interna não
é custo contábil, CMV, margem realizada, nem autorização para precificar.

## Evidências encontradas no ERP (metadados e consulta agregada somente leitura)

- `produto_estrutura`: produto, componente, quantidade, opcional, ativo, compra obrigatória.
- `produtos`: SKU, unidade, estado, fator de compra, custo de referência global.
- `produto_usinagem`: material, comprimento, perda, preço de serviço, produto material.
- `estoque_movimentos`: produto, unidade, quantidade, custo unitário, tipo, NF/pedido/recebimento;
  `nfe_entrada` e `pedidos_compra` possuem empresa_id. `locais_estoque` não
  tem empresa_id direto. O proprietário não pode ser deduzido apenas do local.
- `producao_ordens`, `producao_ordens_materiais`, `producao_apontamentos`
  trazem ordem, consumo previsto, quantidade, refugo, unidade, custo declarado;
  não possuem empresa_id direto. Confirmar vínculo fiscal/estoque e versão da estrutura.
- `maquinas_uso` informa máquina, data, horários, item textual e quantidade;
  `funcionarios` tem empresa e dados para cálculo de custo por hora, mas **não**
  se deve ler salários, nomes, dados bancários ou pessoais no laboratório. Um
  perfil agregado e aprovado por centro de custo é necessário. Tempo de máquina
  não identifica sozinho tarifa variável ou produto (item textual).
- Conferir semântica de `quantidade`, `fator`, perdas, custo líquido, situação
  de NF, devoluções, transferência e consumo antes de converter candidatos
  em fontes aprovadas. Não confundir transferência bancária com estoque transferido.

## Motor implementado

Entradas normalizadas e revisadas, por empresa/produto/SKU/unidade e vigência.
Método exclusivo: fabricar a partir de BOM + operações; adquirir por
amostra ponderada de recebimentos conciliados e custo líquido aprovado; ou
receber por transferência documentada de outra empresa. Nunca somar BOM da
empresa de origem ao custo de transferência no destinatário. Uma aquisição
ponderada em recebimentos selecionados não equivale à média do saldo atual;
custo histórico/CMV exigem controle de estoque, saídas e estornos.

Composição recursiva de submontagens, consumo líquido e conversão explícita
(ex.: mm para m); perda é fração da entrada: consumo bruto = líquido/(1-perda).
Só o acréscimo vai para perdas. Quantidades já brutas não são aceitas nessa
versão. Opcionais exigem decisão explícita; ciclos, duplicatas, falta de
empresa, unidade, vigência, fonte, custo ou operação bloqueiam resultado.
Operações variáveis por hora e minutos por unidade ou custo fixo por unidade
(método, tarifa e evidência revisados); separar energia/consumíveis variáveis
de depreciação e custos fixos. Sem dupla contagem de serviço, material e perda.
O motor usa racionais inteiros, arredonda por categoria no produto final e
retorna trilha de composição, fontes e candidato para o formato do agente de
rentabilidade anterior com `validado:false`. Nenhum candidato autoaprova preço.
A revisão financeira futura precisa confirmar identidade, vigência, fontes,
política e custo contábil aplicável no servidor autenticado.

## Consulta real local (opt-in)

Informe ID interno de **um produto vinculado** a canal acessível no painel
local. A consulta GET autenticada percorre estrutura ativa até 8 níveis,
100 produtos e 512 arestas, solicita campos mínimos de produtos e usinagem,
movimentos de entrada_compra dos últimos 180 dias, documentos por ID e empresa
dos canais do produto (até 500 IDs por fonte, em lotes). Sem XML, nomes,
salários, tokens privados ou dados bancários. Respeita RLS existente; cobertura
e semântica dependem de homologação autenticada. O painel mostra candidatos
de entrada com nota e pedido concordantes (incluindo vínculo entre eles),
quantidade/custo positivos e unidade coincidente, por empresa. Isso não
comprova custo líquido, posse, status fiscal, ausência de estorno ou custo
vigente. Dados truncados, sem escopo ou fontes incompletas bloqueiam candidatos.
A lista de folhas não é necessariamente BOM escolhida/aprovada; opcionais
constam para revisão. Nenhuma consulta grava ou aprova custo. Os valores
reais consultados ficam em memória na aba. Nesta etapa o adaptador foi
testado com respostas fictícias; as leituras reais foram só metadados e
consulta agregada de tipos/vínculos, não uma formação real de custo.

## Próxima homologação

1. Engenharia: validar 3–5 intakes reais, BOM, opcionais, etapas, consumo,
   rendimento e unidade. Definir versão/empresa de fabricação.
2. Compras/financeiro: validar custo líquido de entradas por empresa,
   deduplicar documentos/linhas, crédito tributário conforme contabilidade,
   frete de entrada, descontos, estornos e política de custo.
3. Produção: obter tarifas agregadas de mão de obra variável, operação e
   máquina/energia e tempos por SKU; medir rendimento real contra padrão.
4. Contabilidade: definir custo das transferências reais, regime e
   tratamento fiscal por CNPJ; separar contribuição de absorção/CMV.
5. Submeter divergências, faltas e candidatos a aprovação em homologação,
   criar perfil versionado por empresa/SKU no schema privado apenas após
   autorização explícita. Sem ativar executor. Reconciliar amostras de pedidos
   antes de permitir recomendações de preço, ADS ou promoção.
