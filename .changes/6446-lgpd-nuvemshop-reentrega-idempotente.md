---
impacto: nada_mudou
secao: corrigido
titulo: A mesma notificação LGPD da Nuvemshop não cria mais dois pedidos de titular
---

Quando a Nuvemshop reentrega a mesma notificação LGPD — `customer/redact`, `customer/data_request` ou `store/redact` —, a segunda entrega agora recebe `idempotent` e não abre outro pedido de titular nem outro evento para o worker. O log do webhook passou a ser gravado depois do pedido, então uma falha no meio ainda deixa a reentrega criar o pedido. No pedido de dados, o `data_request.id` do corpo distingue um pedido novo do mesmo titular de uma repetição da mesma entrega.

Contribuição de @webtecnica.
