---
impacto: capacidade_nova
secao: adicionado
titulo: A voz aceita outro serviço compatível com a Realtime API, como o Azure OpenAI
---

O agente de voz também pode usar outro serviço que fale a Realtime API da OpenAI, como o Azure OpenAI: no arquivo de ambiente, `VOICE_REALTIME_BASE_URL`, `VOICE_REALTIME_API_KEY` e, se o nome do modelo for outro, `VOICE_REALTIME_MODEL`. Sem elas, nada muda. Chave ou modelo preenchidos sem o endereço param o `voice-agent` na partida, com o motivo no log, para o áudio das ligações não seguir para a OpenAI sem você perceber.

Contribuição de @lzandonadi (#6796).
