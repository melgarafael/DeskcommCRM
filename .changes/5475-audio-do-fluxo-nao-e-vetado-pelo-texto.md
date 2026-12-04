---
impacto: nada_mudou
secao: corrigido
titulo: O passo de áudio do fluxo deixa de ser adiado por "mensagem repetida" por causa de um texto que não é enviado
---

Num fluxo com vários passos de áudio, a trava de mensagem repetida comparava o texto do passo, que não chega ao cliente: o áudio sai como mensagem de voz, sem legenda. Áudios diferentes com o mesmo texto eram adiados e, depois de três adiamentos, a sequência encerrava. Agora, no passo de áudio, a trava compara o arquivo de áudio. Áudios diferentes saem. O mesmo áudio enviado repetidas vezes pelo mesmo número continua sendo barrado, como qualquer mensagem repetida em massa. Texto, imagem, vídeo e documento seguem a regra de antes, porque nesses o texto vai junto. Nenhuma ação é necessária na atualização.

Contribuição de @webtecnica (#5496), a partir da issue #5475.
