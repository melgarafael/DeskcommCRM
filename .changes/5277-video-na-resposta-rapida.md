---
impacto: capacidade_nova
secao: adicionado
titulo: Respostas rápidas aceitam vídeo MP4, e o passo de follow-up envia a mídia com o tipo certo
---

Uma Resposta rápida agora pode levar um vídeo MP4, sozinho ou junto com texto, imagem e áudio. O cadastro e a edição aceitam o arquivo com prévia, a barra do Inbox mostra o botão com ícone próprio (🎬) e o envio põe o vídeo na fila de anexos com a legenda, do mesmo jeito que já fazia com imagem e áudio. O teto do vídeo é 16 MB — o mesmo do áudio e o do WhatsApp oficial —, e o farejador confere a caixa `ftyp` e a marca do arquivo, não o nome nem o tipo declarado pelo navegador: um M4A de áudio, que tem a mesma caixa, é recusado como vídeo em vez de entrar por engano.

No modo Modelo do passo de follow-up, a mídia da Resposta rápida passa a sair com o tipo lido do caminho (`video` para o MP4, `audio` para o áudio, `image` para o resto) — antes, qualquer arquivo que não fosse áudio saía como imagem, e o vídeo seria recusado pelo canal. Uma Resposta rápida leva no máximo um vídeo, pela mesma razão do áudio: dois vídeos seriam uma fila, não um tipo.

Contribuição de @webtecnica (#5277).
