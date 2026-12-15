---
impacto: capacidade_nova
secao: adicionado
titulo: Passo do follow-up envia figurinha e vídeo bolinha
---

No passo de mensagem do follow-up, quando o anexo é uma imagem .webp ou um vídeo, aparece a opção "Como o arquivo aparece no WhatsApp". Com ela, a imagem sai como figurinha (solta, sem balão) e o vídeo sai como vídeo bolinha (a nota de vídeo, recortada em círculo). Os dois saem sem legenda, como no próprio WhatsApp. A opção vale no número conectado por QR Code; nos outros canais o mesmo arquivo sai como imagem ou vídeo comum, e o passo nunca deixa de enviar por causa dela. A figurinha precisa ser .webp, de preferência quadrada (512 × 512): outra imagem sai como imagem comum. Fluxos já publicados não mudam, e nada precisa ser configurado.

Quem envia pela API ou pelo MCP com `type: "sticker"` também passa a mandar figurinha de verdade no número conectado por QR Code, quando o arquivo é .webp (antes saía como arquivo anexo); se não for .webp, ou se o canal não tiver figurinha, sai como imagem comum.

Crédito: @leonicolodimilennials-glitch.
