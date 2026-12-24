---
impacto: nada_mudou
secao: corrigido
titulo: A fila de pedidos da Nuvemshop avança quando a API não responde
---
As consultas de pedidos e catálogo da Nuvemshop passam a ter prazo de 15 segundos para responder por completo. A fila de pedidos da mesma loja pode continuar, e o pedido cuja leitura falhou volta ao fluxo de novas tentativas. Crédito: @samirhvbr.
