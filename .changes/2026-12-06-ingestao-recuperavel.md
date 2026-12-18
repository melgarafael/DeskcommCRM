---
impacto: capacidade_nova
secao: adicionado
titulo: Instalações de réplica única podem recuperar mensagens após falha temporária
---

Em uma instalação com uma única réplica da aplicação, `WAHA_INGESTAO_REPLICA_UNICA=true` limita o processamento a uma mensagem por vez. O CRM arquiva a entrada antes de confirmá-la e retoma uma mensagem interrompida quando ela ainda é a mais recente e o agente não foi acionado. O replay aguarda dois minutos e lê até cinco entradas por rodada. `WAHA_REPLAY_NOT_BEFORE` limita opcionalmente a recuperação a partir da data informada. Com a configuração padrão, conversas diferentes continuam em paralelo.
