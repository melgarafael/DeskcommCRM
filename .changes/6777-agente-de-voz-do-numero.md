---
impacto: nada_mudou
secao: corrigido
titulo: Ligação recebida usa o agente de voz escolhido no número da Telefonia
---

A chamada de entrada agora grava em `voice_calls.ai_agent_id` o agente escolhido em "Agente de voz" no número da Telefonia (`phone_numbers.default_ai_agent_id`); quando o número não tem agente, a coluna fica nula e o worker mantém a queda para um agente de voz ativo da organização. Nessa queda, a escolha passou a ser determinística: primeiro o agente marcado como padrão (`is_default`), depois o mais antigo (`created_at`), e o id escolhido é registrado em log.

Refs #6777.
