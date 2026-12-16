---
impacto: nada_mudou
secao: corrigido
titulo: Chaves do catálogo em inglês, assunto de e-mail e idioma do instalador de servidor único
---

Três defeitos da triagem do francês (#6282) foram corrigidos. Em `lib/i18n/traducoes/en.json`, as quatro chaves corrompidas por uma substituição em massa — que trocou "Google" por "Claude Opus 5.5" ou "Anthropic Agenda" — saem do catálogo, e a quarta passa a ser exatamente o texto em português que o componente usa. O assunto dos e-mails de acesso agora segue o idioma da instalação também em inglês: `idioma_da_instalacao` e `assunto_do_email_de_acesso` reconhecem `en`, e uma instalação com `APP_LOCALE=en` recebe "Confirm your email" e "Reset your password", como o corpo. O `install-single-server.sh` deixou de gravar `APP_LOCALE pt-BR` fixo: lê o ambiente ou o `.env`, pergunta o idioma quando não há valor (1) Português, 2) Español, 3) English) e usa a mesma tabela de códigos do `install.sh`. Nada muda para quem já usa o sistema em português.
