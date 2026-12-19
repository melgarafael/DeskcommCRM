---
impacto: nada_mudou
secao: corrigido
titulo: O pedido de exclusão de cliente vindo da Nuvemshop guarda só o identificador do cliente na loja
---

Ao receber da Nuvemshop o pedido de exclusão de um cliente, o registro do pedido guardava os dados de contato que vieram junto (e-mail, telefone e documento) e os mantinha depois da exclusão. Agora ele guarda só o identificador do cliente na loja, que é o que o processamento usa. Na atualização, os pedidos de exclusão já concluídos têm esses dados removidos do registro; os que ainda estão em andamento são limpos numa atualização seguinte, depois de concluídos.
