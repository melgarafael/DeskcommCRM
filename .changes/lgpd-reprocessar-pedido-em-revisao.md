---
impacto: capacidade_nova
secao: corrigido
titulo: Pedido de exclusão em revisão pode ser reprocessado, e a nova tentativa inclui os contatos que falharam
---

Quando a exclusão de uma loja inteira falhava em algum contato por um motivo passageiro, as novas tentativas automáticas não voltavam a esse contato, e o pedido acabava marcado como falho sem dizer por quê. Agora cada tentativa percorre de novo os contatos que ainda não foram excluídos, e o pedido que chega ao limite de tentativas continua em revisão com o motivo original. Na tela do pedido, o botão de aprovação passa a aparecer também para pedidos de exclusão em revisão, para refazer o processamento. Quando a loja envia e-mail ou telefone do cliente e nenhum contato é encontrado pelo identificador da loja, o pedido fica em revisão com o motivo `identificador_nao_buscado`, indicando que cabe uma busca manual.
