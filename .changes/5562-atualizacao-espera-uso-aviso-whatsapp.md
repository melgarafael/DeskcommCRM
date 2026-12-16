---
impacto: capacidade_nova
secao: adicionado
titulo: Atualização pode esperar tempo sem uso e avisar no WhatsApp quando a janela de manutenção passa
---

O pedido de atualização agora pode esperar um tempo mínimo sem uso no CRM antes de começar, além da janela de manutenção que já existia. O app mede mensagens recentes, ações humanas e trabalho em andamento (envio na fila ou turno de IA) e devolve ao agente do host apenas o motivo agregado, sem conteúdo de conversas; o motivo fica no log do agente, no agendamento do pedido e na resposta ao segundo clique da tela. Para ligar essa espera, defina `SYSTEM_UPDATE_IDLE_MINUTES` no `.env` (por exemplo, `30`); sem essa chave o comportamento continua o de antes.

Quando a janela de manutenção passa sem o pedido iniciar, o agente avisa o app uma vez por ocorrência da janela. O app registra o fato na auditoria e tenta enviar o aviso pelo WhatsApp usando o mesmo transporte de avisos do CRM, com destino e conexão definidos em `SYSTEM_UPDATE_WHATSAPP_TO` e `SYSTEM_UPDATE_WHATSAPP_CHANNEL_ID`. Sem esses dois valores o fato fica registrado na auditoria e no log, sem envio pelo WhatsApp.

O que fica de fora nesta fatia: a política de atualização pela tela (Fluxo atual, Versão aprovada, Automática), a escolha do número e da conexão remetente na tela, o botão de aviso de teste, a margem antes do fim da janela e o aviso quando uma instalação já iniciada falha.

Contribuição de @webtecnica, a partir da issue #5562.
