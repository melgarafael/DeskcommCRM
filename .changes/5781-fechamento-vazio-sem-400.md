---
impacto: nada_mudou
secao: corrigido
titulo: O fechamento do turno que volta vazio é corrigido em vez de falhar com 400 da Anthropic
---

Quando a primeira chamada de fechamento do turno (`purpose: checkpoint`) voltava sem texto, o pedido de correção reenviava essa resposta vazia como fala do assistente. A Anthropic recusa bloco de texto vazio (`400 text content blocks must be non-empty`), e esse erro pulava a correção e a reserva no modelo do agente: na aba Teste aparecia `422 preview_failed`, e num turno real a fila repetia o turno inteiro, inclusive a chamada principal.

Agora, com a primeira resposta vazia (ou só com espaços), a correção vai sozinha, logo depois da instrução de fechamento. Nada muda na tela e não há nada a fazer na atualização.
