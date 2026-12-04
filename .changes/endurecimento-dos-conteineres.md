---
impacto: nada_mudou
secao: alterado
titulo: Os contêineres do compose sobem sem ganhar privilégio depois de iniciados, e os serviços Node e o agendador sem capability que não usam
---

Todo serviço do `docker-compose.prod.yml` passa a subir com `no-new-privileges`: nenhum processo
dentro do contêiner ganha dono novo por setuid/setgid ou file-capability no `exec`. É a trava que
transforma "binário auxiliar com bit setuid" em caminho morto.

Os três serviços que rodam Node (`app`, `worker`, `voice-agent`) recebem também `cap_drop: [ALL]` —
nenhum deles abre porta privilegiada nem usa capability alguma. O `scheduler` recebe `cap_drop: [ALL]`
com uma exceção, `cap_add: [SETGID]`: ele não é Node, é o `crond` rodando como root, que chama
`setgroups` antes de cada rotina. Sem essa capability ele seguiria vivo, com o healthcheck verde, e não
rodaria rotina nenhuma (envio agendado, follow-up, retenção). O `caddy` fica **fora** do `cap_drop`
porque precisa de `NET_BIND_SERVICE` para abrir 80/443; o `asterisk` fica fora porque não foi medido
com o drop. `waha`, `redis`, `srh` e `wacalls` ficam com a trava e sem o `cap_drop`, pelo mesmo motivo.

Nada muda para quem opera: sem migração, sem reinício extra, sem configuração nova. O que muda é o que
acontece se um processo do contêiner for comprometido.

O teste `tests/shell/endurecimento-do-compose.test.sh` é a catraca: ele conta os serviços e exige a
trava em todos, então **serviço novo que nascer sem endurecimento reprova o CI**. Também reprova pôr
`cap_drop` no `caddy` ou no `asterisk`, tirar a `SETGID` do `scheduler` ou dar a ele qualquer outra
capability — que é o que evita o endurecimento se perder na próxima revisão.
