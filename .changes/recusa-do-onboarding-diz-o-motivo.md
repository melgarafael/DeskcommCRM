---
impacto: nada_mudou
secao: corrigido
titulo: Recusa do onboarding diz o motivo — papel ou segundo fator — em vez de "sessão expirou"
---

Duas actions do wizard respondem com texto para a tela, e o `catch` das duas
trocava **qualquer** recusa do contexto por "Sua sessão expirou. Entre de novo.".
Enquanto a única recusa possível era sessão vencida, a frase estava certa. Agora
o contexto também recusa por papel e por segundo fator — e aí ela manda a pessoa
fazer o que não resolve: entrar de novo devolve a mesma sessão `aal1` e a mesma
recusa, sem dizer por quê.

Passou a existir uma régua só (`recusaEmTexto`): motivo de **acesso** — papel ou
segundo fator — vai para a tela com a mensagem do próprio erro ("Confirme a
verificação em duas etapas", "Só um administrador da empresa segue neste passo");
o resto continua com o padrão que cada action escreve.

Contribuição de @webtecnica (#6054).
