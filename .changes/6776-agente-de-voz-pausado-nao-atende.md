---
impacto: nada_mudou
secao: corrigido
titulo: Agente de voz pausado pela API deixa de atender ligação
---

Pausar um agente de voz pela API (`POST /api/v1/ai/agents/[id]/pause`) agora cala a voz de verdade a partir da próxima ligação (a que está em andamento vai até o fim): os dois leitores do worker (`getActiveVoiceAgent`, o ativo da organização, e `getVoiceAgentById`, o agente escolhido pelo número) passam a exigir `paused_at` e `archived_at` nulos, além da mesma régua de canal `voice` e `is_active = true`. Com o agente do número pausado (ou arquivado), a ligação cai no agente de voz ativo e elegível da organização; sem nenhum elegível, o worker encerra a chamada sem abrir a sessão de voz.

A rota `/pause` continua igual — só grava `paused_at`; a régua única dos leitores de voz lê essa coluna, como o cabeçalho da rota já definia. A alternativa de recusar a pausa para o canal de voz não foi tomada.

Refs #6776.
