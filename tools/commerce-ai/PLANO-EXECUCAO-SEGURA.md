# Catálogo real e execução segura — fase 2

## Evidência real (27/12/2026, somente SELECT, sem copiar cadastros para o Git)
| Canal ERP | Empresa ERP | Linhas anúncios/variações | Ativas no cadastro | Sem produto vinculado |
|---|---|---:|---:|---:|
| Mercado Livre 30 (1) | 1 | 962 | 920 | 125 |
| Mercado Livre 37 (2) | 2 | 648 | 611 | 73 |
| Shopee (3) | 2 | 123 | 123 | 4 |
| Total | | 1733 | 1654 | 202 |

São linhas do cadastro sincronizado, não contagem de anúncios ao vivo. Foram verificadas as chaves das fontes e nenhuma duplicata apareceu na amostra de agregações: ml_itens 1475, ml_anuncio_semana 2833 (14 dias), ml_full_estoque 375, shopee_item_dia 555 (3 dias). As contagens mudam. O papel `nox_observer_readonly` ainda não existe na instância consultada. Não foi criado, e não foram inspecionados tokens/segredos.

## Uso
- Rodar `node tools/commerce-ai/servidor-homologacao.mjs`; opcionalmente configurar NOX_SUPABASE_PUBLISHABLE_KEY com chave pública local. Abrir http://127.0.0.1:8766/central-real.html. A tela pode ser acessada do laboratório antigo via link explícito para a origem separada.
- A central real exige uma sessão autorizada do ERP e chave publishable; usa exclusivamente GET na Data API e o mesmo escopo do cadastro existente. O catálogo valida canal, empresa e plataforma por manifesto verificado por SELECT, filtra por conta/SKU/anúncio e mostra variações e pendências; não armazena token ou conteúdo do catálogo. O usuário deve ter permissão de leitura sob RLS. A sessão browser não foi exercitada com token real nesta etapa; o SQL de agregação valida as fontes e os testes exercitam a integração GET simulada.
- Sem criação de papel, migration, grants, RPC, Edge Function, emissão de tokens ou escrita em banco/plataforma. A origem de leitura não oferece POST. Chave de serviço não aceita. A identidade dedicada, somente SELECT, continua pré-requisito para automação contínua e precisa de autorização de produção separada.

## Contratos e limites
- ML: status de item simples `PUT /items/{item_id}`, status paused/active, conforme documentação oficial https://developers.mercadolivre.com.br/pt_br/referencias-de-dominios-produtos-e-atributos-para-autopecas/servico-sincronizacao-de-publicacoes. Exibe prévia inerte; não disponibiliza transporte. Item com variações bloqueado até confirmação do efeito no pai.
- ML: estoque, prazo e preço ainda demandam verificação de modelo User Products/variação, logística, categoria, capacidade, saldo físico, margem e intervalo mínimo. Fonte: https://developers.mercadolivre.com.br/en_us/products-sync-listings. Não assumir estoque Full como saldo físico.
- Shopee: referência do portal oficial de unlist_item https://open.shopee.com/documents?module=89&type=1&id=622&version=2 não pôde ser aberta nesta etapa; não considerar contrato, assinatura ou escopos confirmados. Estados NORMAL/UNLIST são simulados; sem payload de escrita. Verificar APIs e autorização da loja, modo férias, variações/model_id e eventual estoque multi-local. ADS/promoções bloqueados.
- Prévia de toda ação real tem executavel:false; exige verificação remota de titularidade e estado, aprovação vinculada ao alvo e contexto, credencial segregada e reconciliação. Uma tela de prévia não constitui autorização.

## Laboratório de transporte
- No servidor SQLite de homologação (:8765), depois de aprovar e simular solicitação fictícia de pausa/reativação na central, testar cenário de conector: confirmação, rejeição, timeout ou divergência.
- Diário append-only, versão otimista, idempotência por comando e solicitação, validade e pausa global/por conta. Mudança de política invalida a simulação de transporte antiga. Não aceita IDs reais. Timeout/divergência exige releitura simulada; não reenvia alteração. A nova tentativa do mesmo alvo só é possível em outra solicitação após resolver estado incerto/divergente. Resultado mantém executada:false.
- Este laboratório não altera nem mesmo a fonte de catálogo simulado: representa apenas resultados fictícios de transporte. Não há executor de produção nem chamadas autenticadas aos marketplaces.

## Próxima entrega
Validar a documentação oficial Shopee autenticada e o modelo de cada anúncio; criar ambiente/contas de testes autorizadas, identificar vendedor/loja com GET e confirmar escopos. Só depois projetar adaptador de rede em ambiente segregado, com autenticação server-side, idempotência durável/outbox, verificação de estado imediatamente antes/depois, limites por conta, retries apenas de leitura e resolução manual de ambiguidade, sem credenciais no browser. Aprovação independente de preço/ADS/promoções e guardas de estoque/prazo. Não remover acesso do Caio até validar fluxos completos e contingência.
