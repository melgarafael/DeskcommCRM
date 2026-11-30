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

Duas correções, no mesmo lugar: o enquadramento automático passou a ter teto de
1:1 (antes, enquadrar um nó só o ampliava até 2x, e o cartão crescia até a
coluna do painel), e na largura de celular o nó nasce centralizado e no topo,
numa coluna só, longe do canto do painel. No desktop a grade de criação
continua a mesma.

Contribuição de @webtecnica, a partir da issue #5464.
