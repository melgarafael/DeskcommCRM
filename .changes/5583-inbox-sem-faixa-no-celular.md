---
impacto: nada_mudou
secao: corrigido
titulo: No celular, a lista do Inbox vai até a barra de baixo — a folga do botão "Nova conversa" entra na rolagem
---

No celular, a reserva de 64px que impede o botão flutuante "Nova conversa" de cobrir o
último cartão estava no contêiner da coluna, fora da área que rola. Ela virava uma faixa
fixa em branco entre o fim da lista e a barra de navegação de baixo, e nenhum cartão
passava por ali (#5583).

A reserva passou para o fim do conteúdo que rola: a lista ocupa a altura toda, a faixa
some, e a folga só aparece quando a pessoa chega ao último cartão — que continua inteiro
acima do botão. No computador nada muda: a regra só vale abaixo de 768px.

Contribuição de @yunshu0909, a partir da issue #5583.