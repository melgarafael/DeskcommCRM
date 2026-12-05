---
impacto: nada_mudou
secao: corrigido
titulo: Os blocos internos do turno falam o idioma da organização, inclusive o da nota de voz
---

Com a organização em espanhol, o agente ainda recebia blocos de instrução interna escritos em português, porque eles entraram no prompt depois do primeiro conserto de idioma e não tinham tradução: o bloco que ensina a registrar um item do banco de dados externo, o bloco que avisa que a resposta vai sair como nota de voz (ElevenLabs) e o bloco do modo em que o próprio agente decide falar (`falar: true`). Prosa em português no meio de um prompt em espanhol é justamente o que puxava o modelo de volta para o português no meio da conversa.

Os blocos agora passam pelo dicionário como os demais. Em espanhol, o texto chega no idioma do atendimento; em português, as frases continuam exatamente as de hoje, byte a byte. Nada muda para quem já atende em português e nenhuma configuração precisa ser refeita.

O bloco da agenda que monta a lista de ferramentas por ramo continua em português, exceção declarada no módulo de idioma do turno; ele fica para uma fatia própria.

Contribuição de @webtecnica (#4260).
