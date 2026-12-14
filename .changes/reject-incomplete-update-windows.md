---
impacto: nada_mudou
secao: corrigido
titulo: O agente da VPS recusa a janela de manutenção escrita pela metade
---

Se o campo de minuto ou de hora de `SYSTEM_UPDATE_WINDOW` termina em vírgula ou em barra (ex.: `*/5 15, * * *`), o agente agora avisa no `.update-agent.log` e executa a atualização pedida na próxima rodada, como já fazia com outras janelas inválidas. Antes, ele lia a expressão incompleta em silêncio e podia adiar a atualização.

Contribuição de @samirhvbr (#6084).
