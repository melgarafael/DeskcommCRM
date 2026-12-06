---
impacto: nada_mudou
secao: corrigido
titulo: O audit das escritas do módulo conectado passa a registrar o módulo e a pessoa em todas as rotas
---

Quem escreve pelo módulo conectado deixa rastro na auditoria com o token do módulo, o nome do
módulo e a pessoa do contexto em **todas** as rotas servidas a módulo — antes, só quatro delas
(contatos, conversas, negócios e mensagens) preenchiam essa atribuição, e as demais gravavam a
escrita apenas com o token. A atribuição é registrada uma vez, na autenticação da requisição, e
colhida pelo escritor de auditoria; nenhuma rota mudou de comportamento, status ou payload, e a
metadata que a rota monta à mão continua valendo. Uma rota que auditava sem o identificador da
requisição (`agenda/tipos/reativar`) passou a levá-lo. Nada a fazer na atualização.
Crédito: @webtecnica.
