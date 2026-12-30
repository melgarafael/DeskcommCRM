---
impacto: nada_mudou
secao: corrigido
titulo: Abrir o PDF de uma proposta não grava mais um erro falso no log
---

O PDF já abria normalmente, mas cada abertura no Inbox registrava
`messages.media.sign_failed` no log do servidor. Agora esse erro só aparece
quando o arquivo da mensagem não pôde mesmo ser preparado.
