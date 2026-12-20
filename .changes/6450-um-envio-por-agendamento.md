---
impacto: nada_mudou
secao: corrigido
titulo: Mensagem agendada sai uma vez só mesmo quando a trava do envio vence
---

Uma mensagem agendada passa a sair uma única vez por ocorrência também quando a trava do cron vence com o envio ainda em andamento. Antes, se o envio passasse do teto da renovação da trava, ou se a marcação de `sent` e a gravação do desfecho falhassem as duas, a rodada seguinte reencontrava a linha de `messages` em `queued` e chamava o provedor de novo — o cliente recebia a mesma mensagem duas vezes. Agora o envio de cada ocorrência é idempotente pelo id fixo da linha: se ela já existe, a rodada seguinte a reaproveita sem falar com o provedor. Se o processo cair entre gravar e enviar, a mensagem fica na fila: no WhatsApp via WAHA o vigia reenvia sozinho; nos outros canais ela fica parada e aparece como aviso na Central. Não há migration nem ação para quem opera a VPS.
