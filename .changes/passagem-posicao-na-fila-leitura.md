---
impacto: nada_mudou
secao: corrigido
titulo: A passagem para humano deixa a posição na fila vazia quando a leitura da posição não conclui
---

Quem opera a instalação não precisa fazer nada.

Na resposta de fila de `crm_request_human_handoff`, a que traz `queued: true`, o campo `position` é a posição da conversa na fila.

Quando a leitura dessa posição voltava com erro, a resposta trazia `position: 1`. Agora, quando essa leitura não conclui, a resposta traz `position: null`, e os demais campos saem como na resposta de fila de sempre: a passagem já foi registrada e a conversa já entrou na fila. O detalhe técnico fica no log do servidor, na linha `[mcp] a ferramenta não concluiu`, com `onde` igual a `crm_request_human_handoff.posicao` e o `request_id` da chamada.

Quando a leitura responde, `position` segue trazendo o número.
