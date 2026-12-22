---
impacto: nada_mudou
secao: alterado
titulo: Falha interna numa ferramenta do MCP diz o que fazer e traz o request_id
---

Nas ferramentas do CRM usadas por IA relacionadas no fim deste parágrafo — por um agente de fora, pelo MCP, ou pelo assistente de atendimento do próprio CRM —, quando a leitura ou a gravação que a ferramenta faz não conclui por motivo interno, a mensagem de erro passa a dizer o que fazer: tentar de novo em instantes e, se repetir, informar o `request_id` a quem administra a instalação. O `request_id` vem escrito na própria mensagem. Vale para as ferramentas de pedidos e produtos, agentes de IA, memória e aprendizado da organização, atribuição de conversa e marcadores, passagem para humano, casos do turno, tarefas, honorários, hotelaria, diagnóstico do negócio, telefones do contato, pedidos de privacidade, reativação e encerramento de demanda.

Em dois casos em que parte da operação já tinha sido gravada antes da falha, a mensagem não manda tentar de novo: diz que parte já foi gravada e que é para conferir antes de repetir. São a passagem para humano que já foi registrada quando a entrada na fila não conclui, e o rascunho de um assistente que já foi salvo quando outro, da mesma chamada, falha. Na passagem para humano, a chamada repetida sobre uma conversa que já estava fora do atendimento automático passa a dizer isso, em vez de dizer que a conversa não saiu.

A inscrição em fluxo de acompanhamento devolve a mesma orientação pela ferramenta, pela API e pela automação. Um fluxo ativo sem versão, ou publicado sem o nó de início, continua com a mensagem que diz o que há com o fluxo.

A validação do acesso por token segue a mesma linha, no `/api/mcp` e nas rotas da API que aceitam token: quando o token não pôde ser conferido porque a leitura dele falhou na instalação, e não por ser inválido, a resposta diz que não foi possível validar o acesso agora e que vale tentar de novo.

Para quem administra, o detalhe técnico fica no log do servidor:

- nas ferramentas, na linha `[mcp] a ferramenta não concluiu`, com o mesmo `request_id` da mensagem e da auditoria;
- na inscrição em fluxo, na linha `[followup/enroll] a inscrição não concluiu`, com o `request_id` da mensagem;
- na publicação de uma versão de assistente que não entrou por motivo interno, na linha `[ai_agents/edicao] a publicação não concluiu`, com o `request_id` do pedido;
- no acesso, nas linhas `[mcp.auth] a leitura do token falhou` e `[mcp] a validação do acesso falhou`, com o `request_id` que a resposta devolve no cabeçalho `X-Request-Id`;
- a consulta do estado dos canais e a lista de mensagens do aparelho ignoradas mantêm a mensagem que já tinham e passam a registrar o detalhe (a primeira na linha das ferramentas; a segunda nas linhas `[aparelho-ignorado]`, com a organização e o canal).

O que não muda:

- Os códigos de erro das ferramentas (`listar_pedidos_falhou`, `falha_na_leitura`, `internal_error` e os demais) são os mesmos.
- Recusa de regra de negócio e de validação do pedido continuam com a mensagem de sempre.
- Token não reconhecido, revogado ou expirado continua recusado com a mesma mensagem e o mesmo status.
