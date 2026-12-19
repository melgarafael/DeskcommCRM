---
impacto: capacidade_nova
secao: corrigido
titulo: Pedido de exclusão em revisão pode ser reprocessado, e a nova tentativa inclui os contatos que falharam
---

Quando a exclusão de uma loja inteira falhava em algum contato por um motivo passageiro, as novas tentativas automáticas não voltavam a esse contato, e o pedido acabava marcado como falho sem dizer por quê. Agora cada tentativa percorre de novo os contatos que ainda não foram excluídos, e o pedido que chega ao limite de tentativas continua em revisão com o motivo original. Na tela do pedido, o botão de aprovação passa a aparecer também para pedidos de exclusão em revisão, para refazer o processamento; um pedido aprovado que esgota as tentativas volta à revisão em vez de ficar marcado como falho. A exclusão de loja inteira alcança só os contatos que já existiam quando o pedido chegou.
