---
impacto: capacidade_nova
secao: adicionado
titulo: Desempenho mostra quantos contatos chegaram no período e de qual anúncio vieram
---

O Desempenho ganhou o cartão **Contatos novos**: escolhido o período (o mesmo seletor de até 90 dias dos outros painéis), ele mostra quantas pessoas chegaram e a quebra por **anúncio de primeiro toque**, com nome e quantidade. A leitura é do que já está gravado em `contacts.source_metadata` (`ad_id`, `ad_title`), pelo mesmo leitor que alimenta o cartão "Anúncio de origem" da conversa — nada de migration e nada gravado: é relatório de leitura. Quem chegou sem anúncio (importado, cadastro manual ou clique já anonimizado) aparece na linha explícita **Sem anúncio** e entra no rodapé **Total**: a soma das linhas por anúncio mais essa linha fecha exatamente com o total do período, e é isso que o teste prende. "Chegou" é a data da FICHA (`contacts.created_at`), não a do clique (`ad_captured_at`): cadastro antigo que clica num anúncio novo não infla a entrada do dia — o clique recente continua no cartão da conversa. Organização e recorte por papel seguem a RLS das outras rotas de métricas; cadastro absorvido por outro (`is_merged_into`) não conta duas vezes, a mesma régua da lista de contatos. Nenhuma configuração necessária.

Para quem escreve **módulo conectado**: `GET /api/v1/metrics/contatos-novos` passa a existir na área de análise (leitura, escopo `mcp:read`). É acréscimo — o `HOST_API_VERSION` **não** subiu e o instantâneo do contrato foi regenerado. O período acima do teto, ou com mais contatos do que a leitura consegue medir, é recusado com o motivo (422) em vez de devolver um total cortado.

Contribuição de @webtecnica (#5627).
