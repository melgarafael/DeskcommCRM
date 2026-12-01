---
impacto: capacidade_nova
secao: corrigido
titulo: Pedido da Nuvemshop passa a vir da API da loja e chega com o cliente e o valor certos
---

O webhook de pedido da Nuvemshop não manda o pedido: manda só o identificador (`store_id`, `event`, `id`). Até aqui o consumidor tratava esse corpo como se fosse o pedido inteiro, e cada compra real virava uma linha de R$ 0,00, pendente e sem cliente — o resumo do contato e a lista de pedidos não mostravam nada, e a exportação de LGPD não achava o pedido.

Agora o identificador do webhook vira uma busca do pedido na API da loja, com a mesma credencial que o catálogo já usa. A linha nasce com o total, a moeda, a forma de pagamento, a situação de entrega, as datas e o id do cliente na loja (`customer_external_id`) — é por esse id que a exportação de LGPD encontra o pedido. O pedido também é vinculado a um contato que já exista na MESMA organização, procurado pelo id do cliente na loja, depois pelo e-mail e depois pelo telefone. Se nenhum contato corresponder, o pedido é gravado do mesmo jeito, com o vínculo vazio: o CRM não cria contato nem cruza organizações por conta própria.

Se a API da loja falhar (rede, limite de requisições, token vencido), o evento NÃO é dado por consumido: ele volta para a fila e é tentado de novo com espera crescente. As buscas respeitam o limite de 2 requisições por segundo da plataforma por loja, o que importa na primeira carga.

O pedido guarda só os dados do pedido (valores, situação e datas). Nome, e-mail, telefone, documento e endereço do cliente não são copiados para o registro bruto do pedido, então a anonimização de LGPD não depende de alcançá-los depois.

Não é preciso fazer nada na instalação. Os eventos de pedido que já estavam pendentes no log de eventos são processados no primeiro ciclo depois da atualização, um a um: o backlog antigo aparece ao longo desse primeiro ciclo, não todo de uma vez. Pedidos pagos, cancelados e atualizados na loja também passam a ser refletidos aqui, e não só a criação — o status nunca anda para trás.
