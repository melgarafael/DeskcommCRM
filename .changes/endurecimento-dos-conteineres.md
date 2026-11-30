---
impacto: nada_mudou
secao: alterado
titulo: Os contêineres do compose sobem sem ganhar privilégio depois de iniciados, e os serviços Node sem capability nenhuma
---

Todo serviço do `docker-compose.prod.yml` passa a subir com `no-new-privileges`: nenhum processo
dentro do contêiner ganha dono novo por setuid/setgid ou file-capability no `exec`. É a trava que
transforma "binário auxiliar com bit setuid" em caminho morto.

Os quatro serviços que rodam Node (`app`, `worker`, `scheduler`, `voice-agent`) recebem também
`cap_drop: [ALL]` — nenhum deles abre porta privilegiada nem usa capability alguma. `caddy` e
`asterisk` ficam **fora** do `cap_drop` de propósito: os dois precisam de `NET_BIND_SERVICE` para 80/443
e 5060, e derrubar a capability ali derrubaria o proxy e o SIP. `waha`, `redis`, `srh` e `wacalls` ficam
com a trava e sem o `cap_drop`, para não arriscar quem não foi medido.

Nada muda para quem opera: sem migração, sem reinício extra, sem configuração nova. O que muda é o que
acontece se um processo do contêiner for comprometido.

O teste `tests/shell/endurecimento-do-compose.test.sh` é a catraca: ele conta os serviços e exige a
trava em todos, então **serviço novo que nascer sem endurecimento reprova o CI** — que é o que evita o
endurecimento se perder na próxima revisão.
