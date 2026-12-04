---
impacto: nada_mudou
secao: corrigido
titulo: O áudio do cliente que é transcrito depois da espera agora recebe resposta
---

Quando a transcrição de um áudio do cliente demorava mais que a espera do agente (120 segundos), o agente respondia que não conseguia ouvir o áudio e, quando a transcrição ficava pronta minutos depois, nada mais acontecia: a pergunta do áudio ficava sem resposta. Agora, quando a transcrição fica pronta, o agente responde ao conteúdo do áudio uma vez. Ele não responde se uma pessoa da equipe assumiu a conversa ou já respondeu, se a conversa foi encerrada, ou se o cliente mandou outra mensagem depois do áudio. Nesse último caso, quem responde é o turno da mensagem nova, e ele só leva o áudio em conta se a transcrição já estiver pronta quando ele roda. Nenhuma ação é necessária na atualização.

Contribuição de @webtecnica (#5488), a partir da issue #5309.
