---
impacto: nada_mudou
secao: corrigido
titulo: WhatsApp oficial passa a informar a conta de mensagens da sessão ao enviar
---

Quando o mesmo número do WhatsApp está vinculado a mais de uma conta de mensagens, a Graph API pode recusar o envio com erro `meta_10` ou cobrar na conta errada. Os envios oficiais de texto, mídia, reação e modelo agora incluem a conta de mensagens (`messaging_account_id`) gravada na sessão, deixando a seleção explícita.

Quem tem uma única conta no número não nota mudança; sessões legadas sem o identificador continuam enviando sem o campo. Se o número migrou de conta depois de conectado, reconecte o canal para gravar a conta atual.

Crédito: @cleitonmacedosp. Refs #7110.
