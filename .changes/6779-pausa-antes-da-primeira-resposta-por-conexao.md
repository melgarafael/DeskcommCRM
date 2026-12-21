---
impacto: capacidade_nova
secao: adicionado
titulo: "Opção por conexão para a IA não pausar antes da primeira resposta do contato (#6779)"
---

Prospecção externa no Instagram/Zernio: a primeira fala de acompanhamento sai pelo celular antes de o contato responder, e a ingestão chamava `pausarIaPorAtendimentoManual`, calando a IA por 60 minutos padrão justamente quando a primeira resposta do contato deveria acionar o agente.

A conta social ganhou a caixa **"Não pausar a IA antes da primeira resposta do contato (prospecção externa)"**, desligada por padrão, gravada em `channel_sessions.metadata` pela RPC `fn_definir_pausa_antes_da_primeira_resposta` (só troca a chave nova, preservando `disabled`, `ai_gate` e as demais). A ingestão do Zernio pula a pausa somente quando a conexão ligou **e** a conversa ainda tem `last_inbound_at` nulo; fora disso, ou em qualquer falha de leitura, pausa como hoje.

A opção análoga de prospecção do próprio CRM (`organizations.settings.prospeccao.nao_pausar_antes_da_primeira_resposta`) não muda. O segundo ponto da issue — retomar a mensagem `inbound_pendente_na_pausa` quando a pausa vencer — fica para outra fatia.
