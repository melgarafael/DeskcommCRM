---
impacto: nada_mudou
secao: corrigido
titulo: Follow-ups: o anexo da mensagem em inglês
---

Com a interface em inglês, no construtor de Follow-ups o passo de mensagem com anexo mostrava em português a prévia do arquivo, «Remover anexo», «Como o arquivo aparece no WhatsApp», as explicações de figurinha e de vídeo bolinha, os rótulos «Imagem comum» e «Vídeo comum» e o aviso de falha no envio. As dez frases passam a ter linha em `lib/i18n/traducoes/en.json` (nove de `ActionForm.tsx` e a opção «Vídeo bolinha (nota de vídeo)» de `lib/followup/vocabulario.ts`). Nada muda para quem usa o sistema em português ou espanhol.

Contribuição de @tadatrolai, a partir da issue #6501.
