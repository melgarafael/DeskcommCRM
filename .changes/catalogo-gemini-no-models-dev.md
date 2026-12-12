---
impacto: nada_mudou
secao: corrigido
titulo: Modelos novos do Gemini entram no catálogo sozinhos
---

O cron `sync-model-catalog` já descobria modelos nativos da OpenAI e da Anthropic
no catálogo público Models.dev, mas pulava o Google. Quem colava uma chave do AI
Studio só encontrava no seletor de agente os modelos Gemini que vieram em
migration — e modelo novo do Google exigia esperar uma release do DeskcommCRM.
Agora os modelos `google` entram na mesma rodada, com preço por milhão, janela de
contexto, suporte a ferramentas e visão. Se o agregador parar de publicar o
Google, a rodada falha fechada em vez de gravar meia descoberta.
