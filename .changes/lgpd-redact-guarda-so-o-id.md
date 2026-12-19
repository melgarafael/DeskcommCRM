---
impacto: nada_mudou
secao: corrigido
titulo: O pedido de exclusão de cliente vindo da Nuvemshop guarda só o identificador do cliente na loja
---

Ao receber da Nuvemshop o pedido de exclusão de um cliente, o registro do pedido guardava os dados que vieram junto (e-mail, telefone e documento) e os mantinha depois da exclusão. Agora o documento nunca é guardado; e-mail e telefone só ficam enquanto o pedido está aberto e o cliente ainda não foi encontrado no CRM, e servem para uma nova tentativa de encontrá-lo. Quando o pedido é concluído, fica só o identificador do cliente na loja. Na atualização, os pedidos de exclusão já concluídos têm esses dados removidos do registro.
