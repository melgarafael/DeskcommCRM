---
impacto: nada_mudou
secao: alterado
titulo: O registro de pedidos repetidos da API fica só com o servidor
---

Quem integra pela API continua mandando o cabeçalho `Idempotency-Key` do mesmo jeito, e o pedido repetido recebe a mesma resposta. A tabela que guarda esse registro passa a ser lida e gravada só pelo servidor.
