---
impacto: nada_mudou
secao: corrigido
titulo: Templates deixam de sair em turnos descartados quando o cliente manda mensagem nova
---

Quando um cliente mandava uma mensagem nova enquanto a IA ainda preparava a resposta, o envio de texto era descartado para o turno seguinte ler tudo e responder de uma vez, mas o envio de template não conferia essa guarda e ainda podia sair — tanto como primeira tentativa quanto depois que o texto já tinha sido barrado.

Agora o envio de template confere o mesmo descarte antes de disparar. Se chegou mensagem nova do cliente ou se o turno já foi descartado, nenhum template sai, e o turno seguinte lê a conversa inteira e responde com tudo junto. Turnos que já começaram a responder antes da mensagem nova seguem podendo concluir normalmente.

Contribuição de @pingshengyanyuren-a11y (#6166, issue #6124).
