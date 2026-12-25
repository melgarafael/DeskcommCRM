---
impacto: nada_mudou
secao: alterado
titulo: O editor do agente avisa quando o histórico lido pode deixar toda resposta mais lenta
---

Em IA › Agentes, quando "Mensagens anteriores que ele lê" chega ao gatilho do resumo automático da conversa (`COMPACTION_TRIGGER_MESSAGES`, 40 por padrão), o editor avisa que esse resumo pode rodar a cada resposta, com duas chamadas a mais ao modelo antes de responder. O número do aviso é o que a instalação usa. Nada muda no comportamento do agente. Crédito: @pynbox.

Refs #6845.
