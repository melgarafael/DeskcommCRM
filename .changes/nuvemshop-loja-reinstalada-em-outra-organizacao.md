---
impacto: nada_mudou
secao: corrigido
titulo: A loja da Nuvemshop conectada em outra organização volta a receber os avisos da loja
---

Quando uma loja da Nuvemshop era conectada numa organização e depois em outra da mesma instalação, os avisos da loja (pedidos, produtos e os pedidos de exclusão e de dados de clientes) deixavam de ser entregues a qualquer uma das duas. Agora, ao conectar a loja na organização nova, a antiga é desconectada, perde as credenciais da loja e registra na auditoria dela que a loja passou para outra organização. Os avisos vão para a nova.

Os pedidos de exclusão e de dados de um cliente da loja passam a ser criados também nas organizações que já tiveram a loja, porque elas podem guardar dados recebidos dela naquela época.

O aviso de exclusão da loja inteira só apaga dados da organização que tem a loja hoje se a Nuvemshop confirmar que o app foi desinstalado dela. Se o app continua instalado ali, o aviso é tratado como resto da instalação anterior: vale para as organizações que tiveram a loja antes e não toca a atual. Se não for possível confirmar, ou se a organização anterior conectou outra loja depois, o pedido fica em revisão e nada é apagado.

Se duas organizações conectarem a mesma loja ao mesmo tempo, o aviso é recusado e o caso fica registrado na auditoria da plataforma. Uma loja que já estava presa nesse estado volta a receber os avisos ao ser conectada de novo na organização que deve ficar com ela.
