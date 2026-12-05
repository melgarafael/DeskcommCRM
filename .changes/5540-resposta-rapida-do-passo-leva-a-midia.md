---
impacto: capacidade_nova
secao: corrigido
titulo: Follow-up › a Resposta rápida escolhida no passo envia o texto e a imagem ou o áudio dela
---

No modo Modelo, o passo do follow-up que usava uma Resposta rápida enviava só o texto: a imagem e o áudio gravados nela ficavam de fora, sem aviso. Agora o passo envia o texto e os arquivos da Resposta rápida, do mesmo jeito que o Inbox. Com imagem, o texto vai como legenda. Com áudio, que não leva legenda, o texto sai numa mensagem própria antes da nota de voz. Entre uma mensagem e outra o envio respeita a pausa anti-banimento configurada no número.

Se um arquivo da Resposta rápida não estiver mais no armazenamento, o passo é pulado com o motivo, em vez de mandar o texto sozinho. O passo de áudio montado no próprio nó segue como antes: uma nota de voz, sem o texto. O editor do passo ganhou um aviso explicando esse comportamento. Nenhuma ação é necessária na atualização.

Contribuição de @webtecnica, a partir da issue #5277.
