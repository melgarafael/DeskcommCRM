---
impacto: nada_mudou
secao: corrigido
titulo: Anonimizar o contato apaga a transcrição das ligações dele
---

A transcrição das ligações (`voice_calls.transcript`) guarda, em texto, o nome e o endereço que a pessoa falou em voz. Ela deixava de ser apagada na anonimização do contato — a linha que a zerava entrou na 0348 e uma redefinição posterior da cascata, partida de uma cópia anterior, a desfez — e sobrevivia ligada ao contato, com a tela dizendo "anonimizado". Agora volta a ficar nula, junto do telefone, do dono e do autor da ligação, e um teste confere o corpo instalado da função para que a próxima redefinição não a perca de novo.

Contribuição de @webtecnica (#6031).
