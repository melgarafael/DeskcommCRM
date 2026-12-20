---
impacto: nada_mudou
secao: corrigido
titulo: A loja da Nuvemshop conectada em outra organização volta a receber os avisos da loja
---

Quando uma loja da Nuvemshop era conectada numa organização e depois em outra da mesma instalação, os avisos da loja (pedidos, produtos e os pedidos de exclusão e de dados de clientes) deixavam de ser entregues a qualquer uma das duas. Agora, ao conectar a loja na organização nova, a antiga é desconectada, perde as credenciais da loja e registra na auditoria dela que a loja passou para outra organização. Os avisos e os pedidos de clientes vão para a organização nova.

Quando o aviso de exclusão da loja inteira chega até 7 dias depois de a loja ter sido conectada ou ter mudado de organização, ou quando a loja é conectada de novo depois da chegada do aviso, ele pode ser um resto da instalação anterior. Nesse caso nada é desconectado nem apagado: o pedido fica em revisão em LGPD › Solicitações, com o motivo explicado, e a exclusão só acontece se alguém aprová-la. Ao aprovar, o diálogo avisa que a loja será desconectada nesta empresa e que, se ela foi reinstalada aqui recentemente, o aviso provavelmente é da instalação anterior.

Se duas organizações conectarem a mesma loja ao mesmo tempo, o aviso é recusado e o caso fica registrado na auditoria da plataforma. Uma loja que já estava presa nesse estado volta a receber os avisos ao ser conectada de novo na organização que deve ficar com ela.
