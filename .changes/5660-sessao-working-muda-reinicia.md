---
impacto: capacidade_nova
secao: adicionado
titulo: A sessão que diz `WORKING` e está muda é reiniciada sozinha, no máximo duas vezes por hora, e avisa na Central quando não resolve
---

O CRM passa a enxergar o envio que o transporte ACEITOU e nunca foi confirmado: linha `sent` com
`ack` nulo ou `0` depois de cinco minutos. Era o buraco do #5557 — 21 envios aceitos, `ack 0` para
sempre, o número exibido como conectado e nada chegando. Antes, o detector só olhava `sending` e
`failed`, e o caso real não aparecia em nenhum dos dois.

A régua é uma só (`lib/channels/sinal-do-envio-sem-ack.ts`), com episódio limitado: contam apenas os
envios posteriores à última confirmação (ou à última mudança de status da conexão), e só em conexão
que confirma entrega por mensagem — num canal sem `ack`, todo envio pareceria preso.

Quem age continua sendo o vigia de 5 min (`app/api/v1/cron/channel-health`): sessão `WORKING`, sem
entrada há mais de uma hora e com envio sem confirmação é reiniciada pelo `/restart` do transporte,
que não desloga e não pede QR. O teto é de 2 reinícios por sessão em 60 min, com 5 min entre
tentativas; estourou, abre **um** aviso na Central dizendo desde que hora a sessão não recebe, e o
mesmo aviso se resolve quando ela volta a receber. `FAILED`, `SCAN_QR_CODE` e `STOPPED` nunca são
reiniciados por aqui.

Cada reinício entra na auditoria como `channel.session_restarted`, já no catálogo do painel — é dele
que sai a contagem do teto e é por ele que se audita o que o CRM fez sozinho. A hora do aviso sai no
idioma **e no fuso** da organização: o contêiner roda em UTC, e sem isso o "não recebe desde 16:50"
mostraria a hora do servidor.

Nada muda para quem não tem sessão travada: nenhuma migration, nenhuma configuração nova, nenhum
envio é cancelado.
