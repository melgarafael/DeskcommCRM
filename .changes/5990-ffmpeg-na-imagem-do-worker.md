---
impacto: nada_mudou
secao: corrigido
titulo: O follow-up com áudio por URL chega como nota de voz no worker
---

Um áudio publicado por URL (ação de automação, passo de follow-up, API) enviado por um canal que não converte (`opus-only`) vira nota de voz convertendo o arquivo com `ffmpeg` antes do envelope. O app já tinha o binário na imagem; o **worker**, que é quem executa o passo de follow-up, não — e a conversão falhava em silêncio: o original seguia como anexo de música e o log registrava `messages.send.audio_por_url_sem_conversao`.

A imagem do worker passou a instalar o `ffmpeg` pela mesma receita da imagem do app (`apk add --no-cache ffmpeg`), então o follow-up converte como o envio feito pela tela. Nada muda para quem já tem a instalação: a correção chega junto com a imagem nova da versão, sem editar `.env` nem compose.

Contribuição de @webtecnica (#5990).
