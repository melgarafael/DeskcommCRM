---
impacto: nada_mudou
secao: corrigido
titulo: No ARM64 sem o plugin buildx, a atualização manda instalar o pacote em vez de culpar o registro
---

Numa VPS ARM64 cujo Docker não tem o plugin `buildx`, o `update.sh` recusava a atualização dizendo que o registro estava inacessível e que a versão não estava completa para linux/arm64 — mas a imagem estava publicada; o que faltava era o plugin que consulta o índice OCI. A pessoa ia procurar problema de rede ou de registro numa VPS cuja rede estava boa. Agora o pré-voo do ARM64 pergunta pelo plugin antes de falar com o registro e, quando ele falta, repete a mensagem que o preflight geral já dava: o plugin não está instalado e o pacote a instalar é o desta VPS (`docker-buildx` no Ubuntu/Debian, `docker-buildx-plugin` no repositório oficial do Docker), com o comando de atualização para repetir. O resto do comportamento é o de antes: com o plugin instalado, imagem de fato ausente em ARM64 continua sendo recusada como plataforma ausente, e registro fora do ar continua sendo dito como registro fora do ar. Nada a fazer em quem já atualiza normalmente.

Contribuição de @webtecnica (#5821).
