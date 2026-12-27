# Homologação observadora com dados reais — etapa 11

## Ambiente

Servidor Node dedicado, em outra origem local, **sem SQLite, endpoints de
escrita, proxy de rede, cookies, acesso a arquivos do ERP ou executor**.
Não é projeto Supabase adicional nem clone de dados: nenhuma infraestrutura
paga, migração, função, webhook, credencial ou permissão é criada no projeto
de produção. Não há deploy. O ambiente lê dados já sincronizados pelo ERP,
não acessa as APIs do Mercado Livre ou Shopee.

No checkout da branch `nox-commerce-ai`, use uma versão do Node 22+ que
suporte os módulos utilizados (testado em Node 24):

```sh
node tools/commerce-ai/servidor-homologacao.mjs
```

Abra http://127.0.0.1:8766/ no computador que estiver rodando o servidor.
O ambiente anterior (simulações e memória SQLite fictícia) permanece em
outra porta e não é usado pelo observador real.

## Conexão

1. Obtenha a chave **publishable** do projeto existente (painel Supabase,
   configuração pública, ou variável local `NOX_SUPABASE_PUBLISHABLE_KEY`).
   Nunca use service_role, secret key ou senha.
2. Use uma sessão vigente de usuário autorizado do ERP, obtida de forma
   segura com seu administrador. A sessão é informada **diretamente na
   página local**, nunca por chat, Git, arquivo, log ou variável do servidor.
   Não copie credenciais de outro usuário. Não há login/refresh implementado.
3. Confirme os IDs internos dos três canais no ERP. A preconsulta exige
   exatamente os três IDs, duas contas ML, uma Shopee e dois CNPJs; outro
   escopo, resposta parcial ou ambígua interrompe a coleta antes dos anúncios.
4. Se desejar, informe uma raiz industrial vinculada para o diagnóstico
   de estrutura e recebimentos. Não há custo industrial homologado.
5. Execute a rodada; ao terminar, use Cancelar e limpar sessão.

A chave publishable não é credencial privilegiada. A sessão usa RLS do
ERP: permissões de leitura por CNPJ precisam ser homologadas pelo
administrador. O cliente limita apenas suas próprias chamadas; não muda
nem garante permissões do usuário no banco. O JWT é verificado pelo
Supabase; a checagem de formato/issuer/exp/role local impede configurações
indevidas, não substitui autenticação e autorização no servidor.

## Proteções

- Servidor HTTP em loopback, somente GET para arquivos fixos e configuração
  pública, sem acesso ao servidor de simulações e seu banco local.
- CSP permite rede apenas à origem local e ao Supabase conhecido.
- Transporte confere origem, endpoint REST, tabela e seleção explícita
  conhecida, GET sem corpo/cookies/redirecionamento. Máximo de 180 GET
  e dois minutos por rodada (parâmetros iniciais a medir); paginação
  limitada, escopos de canal/produto/empresa existentes.
- Nenhuma escrita, chamada RPC, DDL, migração, API de marketplace,
  notificação ou consulta de segredos. Não armazena token, linhas reais
  nem avaliações em SQLite, localStorage, Git, arquivos ou servidor.
- Cancelamento e descarte do estado da aba. Captura em instantes diferentes:
  não é snapshot transacional de todas as tabelas, nem prova de consistência
  integral. Fonte vazia/RLS parcial não equivale a ausência de problemas.
- Para garantir capacidade de escrita zero inclusive fora da aplicação,
  será necessário homologar uma identidade de leitura com restrições no
  banco; não foi criada nesta etapa. Não use usuário privilegiado.

## Primeira avaliação

O motor chama leitura, triagem do observador, análise comercial (oito
semanas), diagnóstico de custo por empresa, auditoria complementar,
diagnóstico de uma raiz industrial quando escolhido e diretoria executiva.
Não habilita calendário real, custeio validado, captura automática de
decisões humanas nem execução. Inteligência comercial mantém resultados
provisórios com calendário não validado. Contagens de sinais/pendências
podem sobrepor-se, e sinais comerciais já são limitados pelos especialistas.

A revisão independente apresenta até 100 achados não avaliados por vez.
O revisor anexa uma referência de evidência e uma justificativa, e registra
procedente/improcedente/inconclusiva. Parecer manual não autenticado na
memória da aba, não vira regra, não prova acurácia geral ou eficácia
financeira; inconclusivos são separados. Não existe confirmação do Caio
como verdade de referência. Não persiste entre recarregamentos e não
notifica ninguém. Não há captura automática de decisões reais do Caio,
logs de mudanças, baseline contrafactual ou resultados medidos nesta etapa.

## Verificação / critérios de evolução

- Testes automatizados de escopo, proibição de transporte de escrita,
  fontes parciais, orçamento, revisão independente e isolamento HTTP.
- Leitura SQL autorizada via conector, exclusivamente SELECT, para conferir
  metadados de contas e pequena amostra de anúncios/produtos. Avaliar a
  amostra como parcial no motor local: não comprova autenticação REST
  ou políticas RLS. Nenhum dado de negócio da amostra é versionado.
- Próximo passo: sessão REST autenticada real no ambiente local, conferência
  de cobertura por empresa/conta, tempo de coleta, validade da sincronização,
  calendário (inclui férias Shopee), disponibilidade das fontes e validação
  de custos por CNPJ. Se qualquer requisito falhar, não ampliar autonomia.
- Após homologação com permissão explícita, projetar identidade de leitura
  mínima, memória protegida de avaliações reais com retenção limitada,
  coleta recorrente e comparação com decisões reais observadas (não
  inferidas). Revisão independente e métricas verificáveis devem preceder
  qualquer escalada de autoridade. Não criar tarefas ou disparar ações
  automaticamente antes de autorização em etapa separada.
