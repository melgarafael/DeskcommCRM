---
impacto: nada_mudou
secao: corrigido
titulo: Retomada do catálogo continua depois de o lease do turno vencer
---

A apresentação do catálogo envia uma mensagem por vez dentro do turno do agente. Se a execução caísse entre um item e o seguinte, com o lease da fila já vencido, o turno era fechado como concluído — porque ele já tinha respondido o primeiro item — e o restante do catálogo simplesmente não saía para o cliente. Agora a fila lê o plano congelado no próprio job e devolve o turno para a fila quando ainda há item por enviar: a retomada continua do ponto em que parou, sem repetir as mensagens já entregues. O turno que só respondeu continua sendo fechado como concluído, e nada muda no caminho sem apresentação.
