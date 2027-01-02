---
impacto: nada_mudou
secao: corrigido
titulo: O passo Repetir do follow-up lê a quantidade inteira da resposta
---

O passo Repetir usava só os dois primeiros algarismos da resposta. Com isso, uma resposta de 002 encerrava o passo sem nenhuma volta, e 100 virava 10. Agora o fluxo lê a quantidade inteira e respeita o máximo de voltas que você configurou. Crédito: @samirhvbr.
