---
impacto: nada_mudou
secao: corrigido
titulo: A acolhida automática de PR de fork volta a rodar
---
Em 2 de dezembro o GitHub passou a bloquear o evento `pull_request_target` em repositório público, a menos que um administrador crie uma policy de eventos que o permita. O workflow que dá boas-vindas a quem abre PR de fork disparava por esse evento, e desde então todo run dele terminava em `startup_failure` — sem job, sem log, e sem ninguém notar do lado de quem contribui. O gatilho passou a ser a conclusão do `ci`, que é um evento privilegiado que a policy padrão não bloqueia, com a mesma regra de antes: o job não faz checkout, não usa action de terceiro, declara só `pull-requests: write` e não interpola dado do PR dentro de `run:`.

O que muda para quem contribui: a mensagem chega quando o `ci` do PR termina, não no instante em que o PR abre. Para quem nunca contribuiu, ela chega depois de alguém liberar os workflows. Voltar a acolher no instante do `opened` depende de uma policy de eventos que só administrador do repositório cria — está descrito no cabeçalho do workflow e no PR.

Não há nada a fazer em instalação existente: é CI do repositório, não do produto.
