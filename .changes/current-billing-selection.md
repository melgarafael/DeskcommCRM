---
impacto: nada_mudou
secao: corrigido
titulo: O faturamento em lote envia só os atendimentos marcados na tela
---

Em **Comandas › Atendimentos sem comanda**, o total, o botão e o pedido enviado ao servidor
passam a usar a mesma seleção: só os atendimentos que ainda estão na lista e têm preço.
Antes, depois de faturar um lote e marcar o que sobrou, o total mostrava o valor certo, mas o
pedido levava também os atendimentos já faturados, e o servidor recusava o lote inteiro.
Atendimento que sai da lista ou perde o preço sai da seleção e do total. Depois de faturar, o
botão espera a lista atualizar antes de aceitar outro lote. Com 50 marcados, a tela explica o
limite por lote e deixa trocar um atendimento por outro.

Crédito: @samirhvbr (#6090).
