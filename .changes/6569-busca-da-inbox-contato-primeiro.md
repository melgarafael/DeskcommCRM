---
impacto: capacidade_nova
secao: alterado
titulo: Inbox — a busca mostra primeiro o contato, depois as mensagens
---

A busca da Inbox passou a separar os resultados em dois blocos. Em cima,
"Contatos": as conversas da pessoa cujo nome ou telefone casou com o que foi
digitado. Embaixo, "Mensagens": as conversas em que o termo apareceu no texto.
Antes vinha tudo numa lista só, pela última mensagem, e procurar alguém pelo
nome podia trazer primeiro um grupo ou outro cliente que só citou esse nome. A
mesma conversa nunca aparece nos dois blocos. Para quem usa a API, nada muda:
`GET /api/v1/conversations` aceita o parâmetro opcional `busca_em`
(`contato` ou `mensagem`), e sem ele a resposta é a mesma de antes.
Contribuição de @guilhermeaa91-projects (#6569).
