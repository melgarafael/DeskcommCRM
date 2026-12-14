---
impacto: nada_mudou
secao: corrigido
titulo: O webhook do Datafy pede a reentrega quando a gravação falha
---

O canal Datafy reusa a mesma ingestão do canal oficial. Quando o banco recusava a gravação de uma mensagem, o desfecho `failed` só entrava na lista de desfechos: a entrega terminava em sucesso, o arquivo do webhook fechava como `processed` — sem motivo — e o parceiro recebia 200, que ele lê como "guardei" e não reentrega. A mensagem do cliente sumia, e o arquivo dizia que deu certo.

Agora a falha do lote é decidida como na rota direta da Meta: transitória (o banco não respondeu agora) responde 503 com `Retry-After`, e a reentrega do parceiro grava a mensagem uma vez só; permanente responde 200 com o corpo cru arquivado como `error` e o motivo em `error_message`, porque repetir não mudaria nada. Vale para a mensagem recebida, o eco do app e o contato da agenda — os três eventos que gravam por essa entrada. Nenhuma ação para quem opera a VPS; o `webhook_events_log` passa a mostrar o motivo em vez de `processed` sem explicação.

Contribuição de @webtecnica (#6119), a partir do relato de @angelusbr.
