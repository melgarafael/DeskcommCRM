---
impacto: nada_mudou
secao: corrigido
titulo: As ferramentas de fila avisam quando a leitura da fila falha
---

Quem opera a instalação não precisa fazer nada.

`crm_get_queue_status` devolve o tamanho da fila, a espera média e quantos atendentes podem atender agora. `crm_list_conversations` e `crm_get_conversation` devolvem, em `queue_position`, a posição da conversa na fila.

Quando a leitura das conversas da fila falhava e as demais leituras da ferramenta respondiam, `crm_get_queue_status` devolvia `queue_size: 0` e `avg_wait_seconds: 0`, e as outras duas devolviam `queue_position: null` para conversa que estava na fila. Agora, quando essa leitura falha, a ferramenta responde com erro, com a mesma mensagem que outras ferramentas já usam para falha interna: tentar de novo em instantes e, se repetir, informar o `request_id` a quem administra a instalação. O detalhe técnico fica no log do servidor, na linha com esse `request_id`.

Em `crm_get_queue_status`, a falha nas leituras que contam os atendentes sai com essa mesma mensagem.

Fila sem conversa segue respondendo `queue_size: 0`, e conversa que não está na fila segue com `queue_position: null`.
