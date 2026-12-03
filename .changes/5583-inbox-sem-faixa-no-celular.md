---
impacto: nada_mudou
secao: corrigido
titulo: No celular, some a faixa fixa no fim da lista do Inbox e a folga do botão "Nova conversa" entra na rolagem
---

No celular, a reserva que impede o botão flutuante "Nova conversa" de cobrir o último
cartão estava no contêiner da coluna, fora da área que rola. Ela virava uma faixa fixa de
64px em branco entre o fim da lista e a barra de baixo, e nenhum cartão passava por ali
(#5583).

A reserva passou para o fim do conteúdo que rola e passou a somar a área segura do rodapé
— o botão e a barra já a descontam em pontos diferentes. A faixa fixa some; a folga só
aparece quando a pessoa chega ao último cartão, que continua inteiro acima do botão,
inclusive em iPhone de tela cheia. No computador nada muda: a regra só vale abaixo de
768px.

Abaixo de 640px resta o vão de 8px entre a grade e a barra de baixo que já existia (o
`<main>` usa `p-4` e a altura da grade desconta `--space-6`); de 640px a 767px o `sm:p-6`
casa com a conta e o vão é zero. Ele não é a faixa desta issue e fica como está.

Contribuição de @yunshu0909, a partir da issue #5583.