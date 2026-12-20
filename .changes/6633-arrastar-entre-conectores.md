---
impacto: nada_mudou
secao: corrigido
titulo: Arrastar entre conectores do follow-up cria a conexão no ramo de onde saiu, e o rascunho avisa quando sobra passo sem conexão
---

No editor de follow-up, puxar de uma bolinha de saída até a bolinha de entrada de outro passo cria a conexão no ramo de onde o arrasto saiu e na entrada do passo de destino, e ela continua presa a esses pontos depois de salvar e reabrir o fluxo. Puxar de uma saída que não existe no passo é ignorado, em vez de criar uma conexão no lugar errado. A bolinha ganhou uma área de toque maior que o desenho, para ficar mais fácil de pegar quando a tela está afastada.

Na barra do canvas, um aviso aponta os passos sem nenhuma conexão e as conexões que não pousam em ramo nenhum — por exemplo, quando uma regra do passo foi apagada e a conexão ficou sem saída. O aviso some sozinho quando a conexão é corrigida.
