---
impacto: nada_mudou
secao: corrigido
titulo: Ligação sem agente de voz elegível é recusada, e o agente pausado sai do seletor do número
---

Duas pontas da escolha do agente de voz foram alinhadas à regra que os leitores de voz já usam (canal `voice`, ligado, não pausado e não arquivado):

- **Ligar sem agente elegível:** `POST /api/v1/calls` agora confere se a organização tem ao menos um agente de voz elegível — `channel = 'voice'`, `is_active = true`, `paused_at` nulo e `archived_at` nulo — antes de criar a linha em `voice_calls` e antes de originar a chamada. Sem agente, responde 422 `sem_agente_de_voz` sem inserir linha nem chamar o ARI, em vez de deixar o destino tocar e a chamada cair muda quando o worker não acha agente. Vale para todos os modos da rota: `atenderAudioSocket` exige agente para qualquer ligação que chega pelo AudioSocket. Erro de leitura do banco continua sendo 500, não "sem agente".
- **Seletor do número:** `GET /api/v1/ai/agents/assignable?channel=voice` deixou de oferecer o agente de voz pausado (`paused_at` preenchido), que antes continuava no seletor porque a pausa mantém `is_active = true`. Agente de voz ativo e não pausado segue oferecido mesmo sem versão publicada.

O item (a) da issue — decidir, na ligação recebida sem agente, antes do Answer, entre mensagem e outro destino — é decisão de produto e ficou fora desta fatia.

Refs #6793.
