---
impacto: nada_mudou
secao: corrigido
titulo: Recusas ao salvar a nova campanha não viram erro não tratado no console
---

Na Nova campanha, quando a criação é recusada (ex.: 409 "Este canal não envia campanhas."), a mensagem continua aparecendo na tela como sempre — mas a rejeição da promessa não escapa mais como `Uncaught (in promise)` no console, o que em instalação com Sentry virava ruído de erro sem nada quebrado para o operador (#6378).

Contribuição de @tadatrolai, a partir da issue #6378.
