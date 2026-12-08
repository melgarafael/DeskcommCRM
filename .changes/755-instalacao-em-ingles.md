---
impacto: capacidade_nova
secao: adicionado
titulo: A instalação oferece inglês — e o .env aceita APP_LOCALE=en
---

O instalador oferecia dois idiomas (`pt-BR` e `es`) enquanto o produto já tinha três: o inglês está no registro de idiomas e no catálogo de traduções. Quem instalava para um cliente de língua inglesa escolhia entre português e espanhol; e no modo `--yes` (o do `.env` preenchido) a instalação **parava** em `APP_LOCALE inválido` se o `.env` dissesse `en`.

Agora o menu pergunta `1) Português  2) Español  3) English` e o `.env` aceita `APP_LOCALE=en`. O idioma escolhido nasce na organização (`organizations.locale` — é ela que responde pelos convidados que ainda não escolheram) e na preferência do dono, o mesmo caminho que o espanhol já percorria.

Os três códigos moram numa **tabela única** (`codigo_do_idioma`), usada tanto pela validação da resposta quanto pela normalização do que vai para o `.env` e para o banco. Duas listas divergem no primeiro idioma novo, e a divergência é muda: valor que a validação aceita e a normalização não conhece é gravado como português, sem erro nenhum.
