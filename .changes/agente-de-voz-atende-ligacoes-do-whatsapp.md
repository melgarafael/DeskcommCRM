---
impacto: capacidade_nova
secao: adicionado
titulo: O agente de voz atende as ligações recebidas pelo WhatsApp (WaCalls), só entrada
---

O agente de voz ativo da organização (IA › Agentes, canal voz) passa a atender as ligações **recebidas** pelo WhatsApp via WaCalls, sem um atendente humano no navegador. A opção "Agente de voz atende ligações do WhatsApp" nasce **desligada** em Segurança › Organização; desligada, a chamada continua tocando no painel exatamente como antes.

Nesta fatia, o aceite da chamada é automático e registrado em `voice_calls` (`handled_by = 'ai'`, `ai_agent_id`, `status = 'connected'`, `answered_at`). Ficam para as próximas fatias: a ponte de áudio WaCalls ↔ OpenAI Realtime, a transcrição/ferramentas na chamada e a transferência para humano. As recusas já existentes são respeitadas (contato bloqueado, pessoal ou anonimizado; organização não operante; sem agente de voz ativo; saída nunca é atendida pela IA) e qualquer falha no aceite cai no caminho atual, tocando para um humano.
