---
impacto: nada_mudou
secao: corrigido
titulo: Áudio por URL vira nota de voz nos canais que só aceitam opus, e o áudio nunca leva legenda
---

Um áudio publicado por URL — numa ação de automação, num passo de follow-up ou na API — era entregue **cru** aos números do WhatsApp Cloud API, do Zernio e do Datafy. Esses canais declaram `voiceNote: "opus-only"`: aceitam a flag de nota de voz e **não convertem** nada. O resultado era o `.mp3` com a flag e o destinatário recebendo um **anexo de música**, não a bolha de voz; e o envio ainda se registrava como enviado, sem nenhum aviso ao operador.

Agora o envio lê a capability do canal que vai receber e, quando ela é `opus-only` e o arquivo não é ogg/opus, converte **antes** de montar o envelope: baixa a URL, passa pelo mesmo conversor do upload do Inbox (ogg/opus mono, 24 kbps, 48 kHz, quadro de 20 ms) e grava pelo mesmo caminho de storage, assinando a URL do objeto convertido. Medido com um tom de 3 s: mp3 de 24.493 bytes e 3,000 s sai com 13.002 bytes e 3,0065 s em opus mono — a duração é preservada. Um áudio que **já** é ogg/opus não é baixado nem regravado: a URL original segue intacta (mesmos bytes, mesma duração).

Quando o link não dá para baixar, o envio é **recusado com motivo legível**: link que expirou ou respondeu 404 e arquivo acima do teto de nota de voz (16 MB) têm frase própria na conversa e código próprio no registro do envio — e nada é postado no canal. Se a **conversão** falhar (por exemplo, num processo sem ffmpeg), o áudio original segue como antes e o log registra um aviso, pela mesma regra do upload do Inbox: um áudio que talvez não saia como bolha é melhor que um envio que morre. Na mesma linha, a lista de formatos que o ffmpeg aceita ler ganhou `mp3`, `aac`, `amr` e `wav`: sem eles a conversão "falhava" devolvendo o original em silêncio, inclusive no upload do Inbox.

O áudio também continua saindo **sem legenda** no Zernio, como nos outros adapters — a legenda de imagem, vídeo e documento não mudou.

Crédito: @webtecnica.
