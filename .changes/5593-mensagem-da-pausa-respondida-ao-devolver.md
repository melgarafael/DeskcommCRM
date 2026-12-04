---
impacto: nada_mudou
secao: corrigido
titulo: Com "Continuar a conversa ao devolver" ligada, o agente responde à mensagem que o cliente mandou durante a pausa
---

Quando o cliente escrevia com a conversa pausada (passagem para humano ou equipe respondendo pelo aparelho) e a equipe clicava em "Devolver ao automático" sem responder, ninguém respondia a essa mensagem até o cliente escrever de novo. Com a opção "Continuar a conversa assim que a equipe devolver ao automático" ligada no agente, a devolução agora põe na fila a resposta à mensagem que ficou pendente, como se ela tivesse acabado de chegar. Mensagens com mais de 24 horas não são respondidas, e o evento da devolução registra o motivo `pendencia_antiga`. Com a opção desligada (o padrão), nada muda.

Relatado na comunidade.
