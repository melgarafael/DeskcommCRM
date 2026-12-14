---
impacto: nada_mudou
secao: corrigido
titulo: A devolução ao rodízio passa a entender por "resposta humana" a mesma régua da devolução por prazo
---

A devolução ao rodízio dava a conversa como respondida a qualquer saída com `sent_via` `user` ou `external_device`. Três coisas que não são alguém respondendo seguravam a conversa com quem não respondeu: a reação de emoji (gravada como `user`), o aviso de sistema do aparelho e o histórico importado depois da entrega — este último porque a comparação é por `created_at`, que numa linha importada é a hora da importação, não a da conversa. E o envio por token em nome de uma pessoa (`sent_via` `system` com `sent_on_behalf_of_user_id`) não contava, então a conversa saía de quem tinha acabado de responder.

Agora o rodízio usa a régua que a devolução por prazo já usava (e o gatilho de atividade do vendedor): conta `user`, `crm` e `external_device`, mais o envio em nome de uma pessoa; não contam reação, aviso de sistema e histórico importado. A mudança vale nas duas camadas — no filtro do cron e na função que solta o dono sob o lock do banco —, então uma resposta que entra durante a rodada também é respeitada.

Quem não respondeu volta ao rodízio como antes; a marca de 24 h e o teto de duas devoluções não mudam. Nada a fazer na instalação.

Contribuição de @webtecnica, a partir da issue #6123.
