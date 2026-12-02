---
impacto: nada_mudou
secao: alterado
titulo: Ler a administração da conta deixa de conferir a regra de quem pode editá-la
---

As telas que leem os tokens de API, as integrações de loja, as fontes de
captação por webhook, a camada de proteção do agente e a opção de chamada de
voz conferiam, linha por linha, a regra de quem pode EDITAR esses dados, mesmo
quando só liam. Isso deixava a leitura mais lenta do que precisava ser.

A regra de edição passa a valer só para criar, alterar e apagar. Quem lê e quem
edita continua exatamente o mesmo, papel por papel.

Contribuição de @webtecnica, a partir da issue #5422.
