---
impacto: nada_mudou
secao: corrigido
titulo: Agente na OpenAI com o fechamento do turno no Claude não falha mais
---

Quando o agente responde com um modelo da OpenAI (GPT) e o fechamento do turno — o passo
que resume a conversa e grava o próximo passo — está num modelo da Anthropic (Claude), o
fechamento caía em todo turno em que o agente usava uma ferramenta: a OpenAI deixa um
bloco de texto vazio ao lado da chamada de ferramenta, e a Anthropic recusa o pedido
inteiro. A resposta ao cliente já tinha saído, mas o resumo do turno não era gravado e o
turno era re-tentado. Agora os blocos de texto vazios são retirados antes de qualquer
chamada a modelo, e a combinação de provedores funciona. Crédito: @jmpo.
