---
impacto: nada_mudou
secao: corrigido
titulo: Excluir uma caixa de automação pelo toque, com o painel aberto no celular
---

No editor de automações, tocar numa caixa abre o painel dela. Abaixo de `lg` esse painel vira uma folha de baixo de `75vh` e cobre a barra de ações do editor, onde ficava o «Excluir caixa» (dentro de «Mais ações») — e fechar a folha desfaz a seleção. Resultado: a 375 px não havia como excluir uma caixa de automação pelo toque.

Agora o excluir da caixa também fica no rodapé do próprio painel, sempre visível e fora da área que rola — o mesmo lugar em que o excluir da ligação já ficava. A régua de quem pode sair é a mesma dos dois lugares: o gatilho nunca sai, e a caixa de condições que guarda um grupo preservado também não. O painel do gatilho continua sem excluir, e o botão da barra continua igual no desktop.
