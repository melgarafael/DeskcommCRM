---
impacto: nada_mudou
secao: corrigido
titulo: O amarelo de aviso fica legível como texto pequeno no tema claro
---

O produto escreve aviso em texto direto com a cor do selo — `text-warning` em dezenove lugares, do motivo da pausa da campanha ao aviso de agenda externa sem sincronizar. No tema claro essa cor era `#b07a2b`, a mesma do preenchimento do selo, e como texto sobre a superfície elevada media **3,34:1**: abaixo do piso de 4,5:1 da WCAG AA, e justamente nas letras pequenas de quem atende o dia inteiro.

O token desceu um degrau de luminosidade dentro da mesma matiz e do mesmo croma (`h` 72,6° → 72°, C 0,114), o que leva o par mais apertado a 4,73:1 e ainda melhora o rótulo branco em cima do preenchimento de aviso (3,71 → 5,24). Nenhuma tela mudou de cor de família; o selo continua âmbar.

O teste `tests/unit/contraste-dos-tokens-de-base.test.ts` passou a medir a cor cheia de estado como texto, nas três superfícies e nos dois temas, e a calcular a razão em vez de comparar hex. Onde o piso ainda não fecha — o verde de sucesso no claro e o vermelho de erro no escuro — o caso está declarado no mesmo arquivo com a razão medida e o motivo: escurecer o verde da Sage o aproxima do accent a ponto de a reconciliação de semânticas girar a cor da marca, e clarear o vermelho do escuro reordena os movimentos que `branding-contraste.test.ts` congela. Para esses dois, a tinta de texto é a variante `-fg`, que já passa nas três superfícies.
