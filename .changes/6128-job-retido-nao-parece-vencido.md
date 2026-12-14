---
impacto: nada_mudou
secao: corrigido
titulo: O job retido pelo canal não parece mais vencido, e o worker para de girar a fila
---

Quando o número do WhatsApp cai no meio de uma rajada, a fila guarda o job em vez de descartá-lo: o horário original fica no payload e a linha espera o canal voltar. A busca da rajada já ignorava esse job, mas o passo que empurra a janela não — e se a queda acontecesse entre os dois, o job seguia retido e, ao mesmo tempo, com cara de vencido. O worker então consultava a fila a cada 250 ms até o canal voltar, e o claim recusava o mesmo job a cada volta.

Agora a marca da retenção é lida por uma régua só, usada pela busca, pela extensão da janela, pelo claim, pelo relógio da fila e pela liberação. Job retido não conta como trabalho vencido — ele espera o canal voltar como sempre esperou — e, quando o canal volta, volta a ser elegível uma vez. Nada muda para quem nunca teve o canal fora do ar: nenhuma mensagem se perde e nenhuma sai em dobro, antes ou depois.

Contribuição de @webtecnica (#6200), a partir do relato de @angelusbr (#6128).
