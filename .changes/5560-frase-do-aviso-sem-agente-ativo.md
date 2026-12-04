---
impacto: nada_mudou
secao: corrigido
titulo: A passagem por sentimento negativo usa a frase do aviso configurada no agente
---

Quando a passagem para humano acontecia por sentimento negativo (`low_sentiment`) e a conversa
não tinha `active_ai_agent_id`, o aviso lia só esse campo e caía na frase padrão do produto —
mesmo com a «Frase do aviso de passagem» configurada em IA › Agentes.

Agora o caminho do sentimento usa a mesma régua do worker de clima: o agente ativo da conversa,
a versão publicada no número ou o agente único da organização. Se a leitura falhar, a frase padrão
continua saindo. Quem já tinha o agente ativo ainda em condições de atender continua igual; se esse
agente foi pausado ou arquivado, a escolha é refeita pela mesma régua do worker. As passagens
abertas por agente externo via MCP não mudam.

Contribuição de @yunshu0909, a partir da issue #5560.