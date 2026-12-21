---
impacto: nada_mudou
secao: corrigido
titulo: Falha ao conectar a voz não derruba mais as outras ligações, e a voz aceita outro serviço
---

Quando a conexão com a IA de voz demorava mais de 2 segundos para abrir, o Asterisk desligava a chamada e o `voice-agent` caía, levando junto as ligações em andamento. Agora a linha recebe silêncio enquanto a sessão abre, e uma falha encerra só a ligação dela. Uma sessão recusada (chave errada ou sem acesso ao modelo) também passa a encerrar a chamada na hora.

O agente de voz também pode usar outro serviço que fale a Realtime API da OpenAI, como o Azure OpenAI: no arquivo de ambiente, `VOICE_REALTIME_BASE_URL`, `VOICE_REALTIME_API_KEY` e, se o nome do modelo for outro, `VOICE_REALTIME_MODEL`. Sem elas, nada muda.
