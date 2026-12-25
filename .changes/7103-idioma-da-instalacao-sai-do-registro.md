---
impacto: nada_mudou
secao: corrigido
titulo: O script que cria o dono aceita todos os idiomas do CRM
---

Quem cria a primeira organização pelo `scripts/bootstrap-owner.ts` com `APP_LOCALE=en` ou `APP_LOCALE=fr` recebia a organização em português. Agora o script aceita os mesmos idiomas do seletor do CRM, e um valor desconhecido continua virando português do Brasil. A instalação pelo kit da VPS não usa esse script, e organizações que já existem não mudam.

Contribuição de @tadatrolai, a partir da issue #7103
