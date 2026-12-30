# Nova tag com nome e cor (#5012)

Tela: `/app/settings/tags`. Capturas geradas pelo caso `#5012` de
`tests/e2e/qa-l12-tags-radar.spec.ts` no CI
([run 51776610276](https://github.com/melgarafael/DeskcommCRM/actions/runs/51776610276), parte 3,
head `490bd0db42`) e abertas uma a uma. Os dados são de teste, e quem opera é um gerente.

| Captura | O que mostra |
|---|---|
| `01-nova-tag-preenchida.png` | O formulário aberto, com o nome digitado, a cor verde-água marcada e a prévia da etiqueta |
| `02-criada-na-lista.png` | A etiqueta na lista com a cor escolhida, antes de qualquer uso (tudo em zero), e o aviso "Tag criada" |
| `03-nome-repetido-recusado.png` | O mesmo nome em maiúsculas e em vermelho: recusado, e a etiqueta da lista continua verde-água |
| `04-no-celular-390.png` | O mesmo formulário em 390 px, com o aviso da recusa ainda na tela |

O mesmo caso confere no banco a cor gravada, antes e depois da recusa, e que a busca de etiquetas
do contato já devolve a etiqueta nova.

**O que as capturas não provam:** o tema escuro, a tela em outro idioma e a recusa numa organização
com mais de 200 etiquetas que contenham o nome digitado.
