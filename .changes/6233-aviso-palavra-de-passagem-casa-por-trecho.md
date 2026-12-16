---
impacto: nada_mudou
secao: corrigido
titulo: Campo de palavras de passagem avisa que a palavra casa por trecho e dispara com menu de robô
---

O campo de palavras de passagem do agente agora avisa que as palavras casam por
trecho (atendente também casa atendentes, e qualquer palavra casa dentro de
outra) e que também disparam a passagem quando quem responde é o menu de um robô
do outro lado. O aviso sugere evitar palavras que aparecem em menus e saudações
automáticas, como desconto, atendente, responsável ou dono. A doc do agente
repete a mesma nota.

O casamento por substring e o disparo da palavra configurada diante do menu de
robô continuam como estavam. Aplicar a guarda de robô também à palavra
configurada é decisão do mantenedor na issue #6233.

Contribuição de @webtecnica, a partir da issue #6233.
