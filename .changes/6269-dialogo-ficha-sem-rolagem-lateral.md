---
impacto: nada_mudou
secao: corrigido
titulo: Diálogo "Nova conversa" e Ficha do contato não andam mais para os lados no celular
---

Em tela de 390 px, a coluna implícita do `grid` do diálogo crescia com um filho largo (lista de contatos e seletor de modelo), e o `overflow-y-auto` transformava o eixo X em rolagem: o conteúdo esticava até 435 px dentro de 388 px e o dedo arrastava a tela para os lados. O diálogo agora usa `minmax(0,1fr)` e trava o eixo X, o telefone das sugestões trunca, o seletor de modelo cabe na largura disponível e a gaveta lateral (Ficha do contato) também não aceita arrasto horizontal. No modo compacto, a linha da carteira quebra em vez de empurrar "Salvar carteira" para fora, e os campos de valor e o seletor nativo usam `text-base` no celular para não disparar o zoom do iOS. Nada a fazer na VPS.
