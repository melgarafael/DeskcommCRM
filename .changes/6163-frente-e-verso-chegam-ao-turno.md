---
impacto: nada_mudou
secao: corrigido
titulo: O agente passa a ler os campos da foto de documento, e a frente e o verso chegam juntos no mesmo turno
---

Quando o cliente manda a foto de um RG, de uma CNH ou de um comprovante, o texto que a visão produzia era sempre uma descrição de uma ou duas frases — "foto de uma CNH, categoria AB" —, que nunca trazia nome, número do documento, CPF nem datas. Agora, quando a imagem é um documento, a visão transcreve os campos legíveis, um por linha, do jeito que estão escritos na foto; campo que não aparece ou está ilegível fica vazio, sem dedução nem preenchimento com dado de outro lugar. Imagem que não é documento continua com a descrição curta de antes.

A segunda foto do mesmo envio também deixa de se perder: quando o cliente manda frente e verso em sequência, as duas imagens vão no turno do agente, até o teto de duas por turno, em vez de só a última. Um texto no meio da sequência continua encerrando o lote, então a foto antiga não volta a ser enviada nem cobrada em todo turno seguinte.

Não há ação para quem opera a VPS.

Contribuição de @webtecnica (#6163).
