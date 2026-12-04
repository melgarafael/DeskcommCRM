---
impacto: nada_mudou
secao: corrigido
titulo: Registrar venda não grava mais em dobro quando a resposta se perde
---

Se a conexão caísse logo depois de a venda ser gravada, a tela mostrava erro e uma nova tentativa gravava a mesma venda outra vez, somando em dobro no valor do negócio e no painel. Agora a nova tentativa, mesmo fechando e reabrindo a janela com os mesmos dados, devolve a venda já gravada, dois cliques no mesmo instante registram uma vez só, e depois de um erro a lista de vendas é relida. Registrar de novo uma compra já confirmada continua criando uma venda nova.
