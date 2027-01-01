---
impacto: nada_mudou
secao: corrigido
titulo: Mensagens enviadas em grupos do WhatsApp passam a mostrar entregue e lida
---
Mensagens enviadas pelo CRM ou pelo agente de IA em grupos conectados por WAHA ficavam paradas em enviada (um tique) mesmo depois de os participantes receberem e lerem. Agora o status avança para entregue assim que o primeiro participante recebe e para lida assim que o primeiro lê, sem voltar para trás com recibos atrasados e sem marcar a mensagem inteira como falha se um único participante falhar.

A atualização passa a assinar o evento `message.ack.group` nos três arquivos de compose do WAHA; quem atualiza pelo `update.sh` tem o contêiner do WAHA recriado automaticamente, sem edição manual. Quem sobe só o `app` ou mantém o WAHA fora do compose precisa reaplicar o serviço `waha` (ou incluir `message.ack.group` em `WHATSAPP_HOOK_EVENTS`) para os recibos de grupo começarem a chegar.
