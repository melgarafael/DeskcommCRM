---
impacto: nada_mudou
secao: corrigido
titulo: O pedido LGPD de cliente da Nuvemshop alcança a organização que teve a loja antes
---

Quando uma loja da Nuvemshop é reconectada em outra organização, a que perdeu a loja ainda pode guardar pedidos daquele cliente. Os avisos de exclusão e de solicitação de dados de cliente agora entregam a ela um pedido LGPD derivado, só quando ela tem pedido local daquele cliente (`customer_external_id` igual ao id do titular na loja). O pedido derivado leva apenas o id do cliente na loja — nunca e-mail, telefone, documento ou o id do pedido da outra organização — e tem ponteiro de idempotência próprio, para a reentrega do aviso não duplicar. Organização que já teve a loja e não tem pegada do cliente não recebe nada. O pedido derivado nunca executa sozinho: espera que quem administra a organização antiga o aprove ou recuse.
