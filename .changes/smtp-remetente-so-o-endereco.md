---
impacto: nada_mudou
secao: alterado
titulo: O envio por SMTP recusa remetente mal escrito no `.env`
---

A biblioteca que envia e-mail por SMTP foi atualizada (nodemailer 11). Ela não conserta mais
endereço mal escrito: se `SMTP_FROM_EMAIL` tiver dois e-mails, ou um endereço sem `@`, o envio falha.

Só confira se você configurou o SMTP pelo `.env`. `SMTP_FROM_EMAIL` deve ter um único endereço,
como `nao-responda@seudominio.com`. O nome que aparece para quem recebe vai em `SMTP_FROM_NAME`:
escrito junto do endereço, como `Nome <email@dominio.com>`, o e-mail ainda sai, mas o nome aparece
errado. Quem configurou o SMTP pela tela não precisa fazer nada.
