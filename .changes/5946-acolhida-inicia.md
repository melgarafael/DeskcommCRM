---
impacto: nada_mudou
secao: corrigido
titulo: A acolhida automática de quem abre PR voltou a acontecer
---

O workflow que dá as boas-vindas a quem abre um PR de fora parou de rodar em 2026-12-02, quando o GitHub passou a bloquear o evento que ele usava (`pull_request_target`) em repositório público. O workflow continuava registrado, o YAML era válido e nenhum check ficava vermelho: cada execução morria em `startup_failure` com zero jobs, e quem abria o primeiro PR não recebia resposta nenhuma. Ele passou a rodar pelo relógio, a cada dez minutos, sem depender de evento disparado por terceiro e sem baixar código de PR nenhum. Para quem já roda o sistema, nada muda: o workflow vive no GitHub, não na instalação.

Crédito: @webtecnica, sobre o relato do #5946.
