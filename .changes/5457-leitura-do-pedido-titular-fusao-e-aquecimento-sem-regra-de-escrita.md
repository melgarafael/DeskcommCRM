---
impacto: nada_mudou
secao: alterado
titulo: Ler os pedidos, os pedidos de titular, a fila de fusão e o aquecimento do canal deixa de conferir a regra de quem pode editá-los
---

As telas que leem os pedidos da loja, os pedidos de titular (LGPD), a fila de
fusão de contatos e o aquecimento do canal conferiam, linha por linha, a regra
de quem pode EDITAR esses dados, mesmo quando só liam. Isso deixava a leitura
mais lenta do que precisava ser.

A regra de edição passa a valer só para criar, alterar e apagar. Quem lê e quem
edita continua exatamente o mesmo, papel por papel.

Contribuição de @webtecnica, a partir da issue #5422.
