---
impacto: nada_mudou
secao: corrigido
titulo: A trava da mensagem agendada conta do momento em que a rodada a pega e se renova durante o envio
---

A trava de cada mensagem agendada passa a contar do momento em que a rodada a pega, e se renova enquanto o envio está em andamento. Antes, num lote com envios lentos, a rodada seguinte podia pegar a mesma mensagem ainda a caminho e mandar de novo.

Contribuição de @tadatrolai.
