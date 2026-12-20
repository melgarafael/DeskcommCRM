---
impacto: nada_mudou
secao: corrigido
titulo: Arrastar entre conectores do follow-up cria a aresta, e o rascunho avisa quando sobra nó sem ligação
---

No editor de follow-up, puxar de uma bolinha de saída até a bolinha de entrada de outro passo passa a criar a aresta de verdade, mesmo em fluxo longo e com a tela afastada. A bolinha tem agora uma área de toque maior que o desenho, então errar o ponto não vira mais arrasto do card. A aresta nasce ligada ao ramo de onde saiu e à entrada do passo de destino, e continua ligada assim depois de salvar e reabrir o fluxo. Puxar de uma saída que não existe no passo é ignorado em vez de criar uma ligação no lugar errado.

Na barra do canvas, um aviso aponta os passos sem nenhuma ligação e as arestas que não pousam em ramo nenhum — por exemplo, quando uma regra do nó foi apagada e a ligação ficou sem saída. O aviso some sozinho quando a ligação é corrigida.
