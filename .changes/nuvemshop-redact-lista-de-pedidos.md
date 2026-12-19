---
impacto: nada_mudou
secao: corrigido
titulo: O pedido de exclusão de cliente vindo da Nuvemshop considera a lista de pedidos da loja
---

O webhook `customers/redact` da Nuvemshop passa a ler a lista de pedidos pelo nome que a documentação da plataforma usa, e o processamento do pedido aplica a anonimização a esses pedidos e aos registrados com o identificador do cliente na loja. Valores, status e datas dos pedidos continuam preservados. Um pedido já anonimizado que a loja reenvia não volta a ser ligado ao cliente, e a exclusão da loja inteira passa a anonimizar todos os pedidos e todos os contatos da organização antes de concluir, em lotes.
