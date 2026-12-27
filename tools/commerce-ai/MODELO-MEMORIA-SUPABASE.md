# Projeto de memória centralizada — não aplicado

O SQLite do laboratório demonstra persistência e recuperação; não é o banco central do ERP. Esta proposta não contém migração executável nem concede permissões.

| Entidade futura | Conteúdo mínimo |
|---|---|
| commerce_decisao | UUID, conta/canal real, anúncio/variação, vínculo produto validado, ação, antes/depois, fonte e instante dos dados, versão da política, exceções, causa e risco |
| commerce_diario | decisão/evento, sequência imutável, transição, ator autenticado, instante servidor, justificativa, idempotência |
| commerce_excecao | conta/SKU/global autorizado; vigência, motivo e confirmação de retorno |
| commerce_revisao | decisão, autor/revisor, classificação, orientação, evidência, revisão anterior |
| commerce_resultado | execução identificada, revisão, métrica/unidade, janelas, amostras, fonte, limitações, qualidade, delta |
| commerce_politica | versão imutável, regras, limites, aprovador, vigência |

Antes da migração: confirmar chaves reais e relacionamento conta/CNPJ, anúncios, SKU, produto e usuários no banco; usar RLS com escopo por conta e função autenticada (não confiar em papel selecionado no navegador); preservar isolamento entre CNPJs. Negar permissões por padrão; não expor tabela/serviço privilegiado a clientes. A API interna deve validar transições, autoria, versão otimista, idempotência, contexto atual e políticas antes de gravar atomicamente. Não gravar tokens, dados pessoais desnecessários ou segredos em histórico ou prompt. Auditoria somente append, acesso restrito, backup/restauração e retenção definidos pela NOX. Somente uma migração revisada e aprovada separadamente poderá criar estruturas, políticas e grants, primeiro em ambiente não produtivo.

## Aprendizado controlado
1. Capturar ação do Caio no ERP e contexto verificável, inclusive alternativas e razão.
2. Registrar decisão, aprovação ou correção humana; política vigente sempre prevalece.
3. Quando houver execução real comprovada, correlacionar identificador idempotente, instante, estado confirmado e métricas confiáveis de janelas comparáveis. Não atribuir causalidade só por antes/depois; controlar sazonalidade, preço, ADS, estoque, férias e observações simultâneas. Margem depende de custos/tarifas validados.
4. Recuperar orientação mais recente não descartada para mesma conta/SKU/ação; separar orientação humana de evidência observada. Bloquear sugestão se dado ou contexto estiver inválido. Nunca ampliar para outras contas sem revisão explícita.
5. Propor novas políticas somente em fila, com evidência e revisão de Paulo; versionar e testar retrospectivamente. Não alterar limites, permissões ou habilitar execução automaticamente.

Próxima homologação: testar RLS por usuário/conta, isolamento CNPJ, concorrência e idempotência, recuperação de backup e dados reais somente em leitura; medir taxa de correção, recomendações úteis, margem e rejeições. Aprovação de implantação, integração com ERP e execução externa são etapas distintas.
