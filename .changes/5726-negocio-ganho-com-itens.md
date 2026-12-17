---
impacto: capacidade_nova
secao: adicionado
titulo: webhook do negócio ganho leva os itens do pedido e ensina a imprimir na cozinha
---

O evento de saída `lead.won` passa a trazer `data.items` quando o negócio tem venda ligada: descrição, quantidade, preço unitário, desconto e total de cada item, numa lista fechada de campos que deixa de fora atendente, comissão e ids internos. Sem venda ligada, a chave não sai e o corpo fica como era. O guia de webhooks de saída ganhou a seção dos itens e uma receita de como um programa local do restaurante confere a assinatura, deduplica pelo `X-Webhook-Delivery` e imprime o pedido na térmica.
