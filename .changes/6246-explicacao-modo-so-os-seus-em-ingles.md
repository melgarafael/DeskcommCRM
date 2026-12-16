---
impacto: nada_mudou
secao: corrigido
titulo: A explicação do modo "Só os seus" aparece em inglês na Distribuição de atendimento
---

Com a interface em English, Configurações › Distribuição de atendimento mostrava em português a explicação do modo "Só os seus": o texto em português tinha mudado no #4381 e o catálogo inglês continuava só com a versão antiga como chave, que ainda dizia o contrário do comportamento atual (que a lista de Contatos não era recortada por este modo). A frase agora tem tradução em inglês em `lib/i18n/traducoes/en.json` e a chave antiga saiu do catálogo. Nada muda para quem usa o sistema em português.

Contribuição de @webtecnica, a partir da issue #6246.
