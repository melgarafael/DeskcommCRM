---
impacto: nada_mudou
secao: corrigido
titulo: Passagem para humano, inscrição em fluxo e edição de assistente: o que a resposta diz na falha interna
---

O que a passagem para humano, a inscrição em fluxo de acompanhamento (individual e em lote) e a edição e publicação de assistente respondem quando uma leitura ou gravação não conclui por motivo interno. O detalhe técnico fica no log do servidor.

**Passagem para humano (`crm_request_human_handoff`).**

- Quando a passagem já foi registrada e a leitura de quem pode receber não conclui (por motivo interno, ou porque o número da conversa não foi encontrado, `routing_channel_invalid`), a conversa segue para a fila, como quando ninguém pode receber naquele momento, e a resposta é a de fila (`queued: true` e a posição). A causa fica no log do servidor.
- Quando a passagem já foi registrada e a conferência do atendimento ou a entrada na fila não conclui por motivo interno, a mensagem diz que parte já foi gravada e que é para conferir antes de repetir. Quando a conferência do atendimento para numa recusa com nome (`service_boundary_stale`, por exemplo), a mensagem traz o nome e diz que a passagem já foi registrada e que não é para repetir.
- Quando o próprio registro da passagem não conclui por motivo interno, a resposta diz para tentar de novo em instantes e traz o `request_id`.
- A chamada sobre uma conversa que já tem uma pessoa como responsável responde que ela já estava fora do atendimento automático.
- A chamada sobre uma conversa que não está no atendimento automático (contato marcado para atendimento humano, canal desativado e casos parecidos) responde que a passagem não foi registrada e que ninguém foi avisado por aquela chamada.

**Inscrição em fluxo de acompanhamento.** Pela ferramenta `crm_enroll_followup_flow` e pela rota `POST /api/v1/ai/followups/enrollments`: quando o banco recusa a inscrição por uma regra de dados, a mensagem diz que repetir o mesmo pedido não muda o resultado e pede para conferir o fluxo e o contato; quando a abertura do atendimento do contato, a leitura do assistente do fluxo ou a leitura do negócio do atendimento não responde, a mensagem traz a orientação de tentar de novo, com o `request_id`. Pela automação, nos dois casos, a ação que inicia o fluxo fica registrada como falha, com `internal_error`.

**Inscrição em lote (`POST /api/v1/ai/followups/enrollments/bulk`).** Quando uma leitura do lote não responde, a resposta vem no formato de erro da API, com o `request_id`. Se parte do lote já tinha sido inscrita, a mensagem diz quantos contatos já entraram e pede para conferir antes de repetir; com parte do lote já inscrita, qualquer outra exceção no meio do lote responde do mesmo jeito. Quando a inscrição de um contato não conclui por motivo interno (a abertura do atendimento, a leitura do assistente do fluxo ou a do negócio), esse contato sai na lista com `motivo: internal_error` e o lote segue para os demais.

**Edição e publicação de assistente.** Quando a leitura da versão não responde, a publicação responde erro interno onde respondia versão não encontrada: `internal_error` no lugar de `version_not_found` na tela e na ferramenta `crm_publish_ai_agent_version`, e 500 `internal_error` no lugar de 404 `version_not_found` na rota `POST /api/v1/ai/agents/{id}/publish`. Salvar rascunho e reverter para uma versão seguem a mesma linha. Pela tela: a leitura do assistente que não responde sai como `internal_error` no lugar de `not_found`; a da versão de origem, como `internal_error` no lugar de `version_not_found`; quando a lista de versões ou o maior número de versão não é lido, a resposta é `internal_error` e nenhuma versão é criada; e, quando a gravação não conclui, o código de erro é o mesmo de antes. As ferramentas `crm_save_ai_agent_draft` e `crm_rollback_ai_agent` recebem esses mesmos resultados e respondem `internal_error` com a orientação do que fazer e o `request_id`. Em `crm_save_ai_agent_draft`, a leitura da versão de partida que não responde sai do mesmo jeito, no lugar de `versao_nao_encontrada`. Em todos esses casos, a causa fica no log.

Para quem administra, as linhas novas no log do servidor, com o identificador do pedido quando há um:

- `[mcp] a ferramenta não concluiu`, com `onde` igual a `crm_request_human_handoff.passagem`, `crm_request_human_handoff.elegiveis`, `crm_request_human_handoff.atendimento` ou `crm_save_ai_agent_draft.ler_versao`;
- `[followup/enroll] a inscrição não concluiu`, com `onde` igual a `atendimento`, `agente_do_fluxo` ou `demandas`;
- `[followups/bulk] o lote não concluiu`, com `onde` (a tabela que não respondeu, ou `excecao`) e, quando o lote já tinha começado, quantos contatos já tinham sido inscritos;
- `[ai_agents/edicao] a edição não concluiu` e `[ai_agents/publish] a leitura da versão não concluiu`.

O que não muda: o conjunto de códigos de erro (`internal_error`, `version_not_found`, `conflict` e os demais), as recusas de regra de negócio e o formato das respostas de sucesso. Não há nada a fazer.
