---
impacto: nada_mudou
secao: corrigido
titulo: A espera de automação ainda viva aparece no topo da lista de execuções
---

Uma regra que espera a janela de envio guarda a espera numa linha só, rechecada de tempos em tempos. A lista de execuções ordenava pela hora em que a espera começou, então uma espera longa e ainda viva afundava atrás das execuções novas. Agora cada execução registra quando foi vista pela última vez, a rechecagem atualiza esse horário, e a lista ordena por ele. As execuções antigas recebem a própria hora de criação, sem mudar a ordem do histórico. Nenhuma ação é necessária na atualização.

Contribuição de @webtecnica (#5520), a partir da issue #5278.
