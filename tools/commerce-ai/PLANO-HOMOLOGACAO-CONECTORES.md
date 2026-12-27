# Homologação dos conectores operacionais — fase 3

## Estado e escopo
Exclusivamente branch `nox-commerce-ai`, laboratório local, sem deploy, sem credenciais, sem chamadas aos marketplaces e sem mudanças em Supabase. Esta fase valida internamente os quatro fluxos para as três contas fictícias. Não comprova autorização ou funcionamento API em conta real. Não remove acessos de usuários.

| Operação | ML | Shopee |
|---|---|---|
| Pausar / reativar | Contrato de status de item documentado, prévia inerte e simulação | Modelo de estado fictício; contrato oficial/loja pendente |
| Estoque | Contrato condicional de item legado próprio, prévia inerte e simulação | Modelo fictício de estoque próprio simples; contrato oficial/loja pendente |
| Prazo | MANUFACTURING_TIME, prévia condicional e simulação | Modelo fictício de pré-venda; prazo padrão não convertido automaticamente; contrato oficial/loja pendente |

**O catálogo real permanece de leitura exclusiva e todas as prévias retornam executavel:false.** O laboratório de escrita fictícia rejeita IDs reais.

## Documentação e restrições
- ML status: https://developers.mercadolivre.com.br/pt_br/referencias-de-dominios-produtos-e-atributos-para-autopecas/servico-sincronizacao-de-publicacoes
- ML estoque e prazo: https://developers.mercadolivre.com.br/pt_br/referencias-de-dominios-produtos-e-atributos-para-autopecas/produto-sincronizacao-de-publicacoes
- ML categorias/limites e exclusão Flex/Full: https://developers.mercadolivre.com.br/en_us/public-and-private-resources/products-sync-listings
- ML multi-origem: https://developers.mercadolivre.com.br/pt_br/autenticacao-e-autorizacao/estoque-multi-origem e https://developers.mercadolivre.com.br/pt_br/autenticacao-e-autorizacao/gestao-de-estoque-multiorigem-user-products. Não enviar available_quantity do /items para User Products/multiorigem; estoque por localização requer contrato separado e controle de versão x-version. Bloqueado nesta entrega.
- Shopee: portal oficial https://open.shopee.com/documents?module=89&type=1&id=622&version=2 indisponível na consulta. Referências secundárias sugerem operações unlist_item, update_stock, update_item/pre_order e get_item_limit; não constituem verificação oficial. Nenhum payload de escrita ou assinatura Shopee implementados. Estoque de vendedor separado do Shopee, modelo/location, reservas/promoções e limites da categoria precisam de confirmação oficial.
- ML prazo máximo documental 45 dias, categoria/unidade permitem, Flex/Full incompatíveis; remoção é termo null (não implica capacidade imediata). Não projetar prazo real pelo valor do ERP sem conferir capacidade. Para o exemplo de unidade local, confirmar formato aceito na categoria antes de qualquer implementação de rede.
- ML quantidade zero pode provocar pausa; quantidade positiva pode reativar item pausado por falta de estoque. Bloqueio conservador de efeito implícito de status. Exige operação explícita e nova aprovação. A ação de estoque não representa transferência para Full.
- Piso de saldo líquido, reserva promocional e capacidade precisam de fonte confiável real; em laboratório são hipóteses declaradas, não inferências do ERP.

## Como testar
1. Rodar `node tools/commerce-ai/servidor-memoria.mjs`, abrir a Central de Operações no loopback 8765.
2. Em Controle de Autonomia, selecionar conta fictícia e cenário `homologacao_ativo` ou `homologacao_pausado`. Esses cenários **artificiais** substituem os fatos inválidos do cenário original apenas para testes; não corrigem a NOX real. Conceder N3 para a ação e aprovar como operador (pausa, estoque, prazo) ou diretor (reativação).
3. Solicitar e revalidar/simular. A simulação persiste evidência do contexto e estado esperado; pode usar estoque 2 ou prazo 4 dias como exemplos fictícios, considerando saldo físico 5, reserva operacional 1, estoque anunciado 3 e prazo inicial 2. Os limites de pré-venda Shopee 3–15 são exemplos de fixture, não limites oficiais.
4. Testar conector: confirmação, rejeição definitiva, timeout, divergência, ACK sem releitura, alvo trocado ou efeito colateral; compare antes, esperado e observado na central.
5. Timeout/ACK sem leitura, alvo incorreto, leitura incompleta ou resultado divergente não confirmam sucesso. Releitura fictícia compara empresa, conta, anúncio, variação, timestamp e todos os campos (status, estoque, prazo). Nunca reenvia uma mutação; nova ação para mesmo alvo bloqueada enquanto pendente; registro anterior v1 exige revisão manual se ficou incerto. Aprovações antigas sem evidência v2 exigem nova solicitação.
6. Revalidação usa política, calendário e pendências de auditoria imediatamente antes do teste. Idempotência e diário append-only são mantidos na SQLite local. Não há atualização real nem da própria fonte fictícia: cada cenário é uma simulação independente.

## Próxima fase necessária antes de liberar escrita
- Verificar documentação Shopee autenticada, elegibilidade e escopos das aplicações ML/Shopee, identidade de vendedor/loja e inventário dos modelos de estoque (por item, variação, User Products, Full, multiorigem).
- Criar ambiente de teste verdadeiramente segregado com contas e credenciais de teste, mediante autorização; nunca testar mutações em produção.
- Implementar transporte server-side com credenciais segregadas, outbox, aprovação vinculada à versão e evidência real, pré-leitura autorizada, leitura pós-operação, resposta parcialmente bem-sucedida, rate limits, política de compensação, auditoria e tratamento de concorrência. Para ML multi-origem, chave/versão por localização; Shopee estoque por modelo/localização. Nenhum desses passos de rede está habilitado nesta fase.
- Depois validar operação completa de Caio, cobertura de exceções e retirada controlada de acessos, mantendo contingência de administrador.
