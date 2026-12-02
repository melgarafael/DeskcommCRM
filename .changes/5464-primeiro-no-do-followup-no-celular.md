---
impacto: nada_mudou
secao: corrigido
titulo: No celular, o primeiro nó de um fluxo novo de follow-up não nasce mais embaixo do painel de zoom
---

No editor de follow-up em tela de celular (375 px) o primeiro nó de um fluxo
novo nascia por baixo do painel de zoom, que fica no canto inferior esquerdo. O
painel tem precedência de empilhamento sobre os cartões, então o toque em
«editar o nó» abria o painel e o nó ficava inalcançável até alguém arrastar o
fundo do canvas — coisa que quem está montando o fluxo pela primeira vez não
tem como adivinhar.

Duas correções, no mesmo lugar: o enquadramento automático (ao abrir o fluxo,
no «Organizar» e no botão de encaixar do painel) passou a ter teto de 1:1 e a
deixar livre a coluna do painel à esquerda (antes, enquadrar um nó só o
ampliava até 2x, e mesmo em 1:1 o cartão centrado entrava na coluna a 320, 360
e 375 px), e na largura de celular o nó nasce no topo, numa coluna só, longe do
canto do painel. No desktop a grade de criação continua a mesma.

Contribuição de @webtecnica, a partir da issue #5464.
