---
impacto: capacidade_nova
secao: adicionado
titulo: Instalações de réplica única podem recuperar mensagens após falha temporária
---

A opção `WAHA_INGESTAO_REPLICA_UNICA` vem desligada por padrão, e nada muda para quem não a ativar: conversas diferentes continuam sendo processadas em paralelo. Ligada, numa instalação com uma única réplica da aplicação, ela limita o processamento a uma mensagem por vez. O CRM arquiva a entrada antes de confirmá-la e retoma uma mensagem interrompida quando ela ainda é a mais recente e o agente não foi acionado. A mensagem que chega enquanto outra está sendo processada perde a vez, fica para o replay e espera no mínimo dois minutos; o replay lê até cinco entradas por rodada. `WAHA_REPLAY_NOT_BEFORE` só vale com a opção ligada e limita a recuperação às entradas recebidas a partir da data informada.
