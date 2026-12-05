---
impacto: nada_mudou
secao: corrigido
titulo: O assunto dos e-mails de acesso acompanha o idioma da instalação
---

Numa instalação em espanhol (`APP_LOCALE=es`), o corpo dos e-mails de
confirmação de conta e de redefinição de senha já saía em espanhol, porque quem
o serve é o próprio app. O **assunto** continuava em português: o GoTrue o lê de
`GOTRUE_MAILER_SUBJECTS_*`, e os dois pontos do kit que gravam essa chave — o
`.env` do servidor único (`gravar_modelos_do_gotrue`) e o envio à nuvem
(`marca-emails.sh`) — escreviam a frase em português fixo. O resultado era meio
e-mail traduzido: « Confirma tu correo » no corpo, « Confirme seu e-mail » na
caixa de entrada.

Agora a frase de cada idioma é literal (`Confirma tu correo`,
`Restablecer tu contraseña`) e vem do mesmo lugar nos dois caminhos, escolhida
pelo `APP_LOCALE` do `.env` da instalação. O assunto que o operador escreveu à
mão continua intocado; só a semente em português que o próprio kit gravou numa
instalação hoje em espanhol é corrigida. Em português, nada muda — nem uma
palavra —, exceto o assunto de recuperação do `marca-emails.sh`, que passa a ser
o título do molde (« Redefinir sua senha »), igual ao do servidor único.

Quem já instalou: a atualização regrava o assunto no próximo `update.sh`; não é
preciso nenhuma ação.
