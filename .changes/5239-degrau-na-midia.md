---
impacto: nada_mudou
secao: corrigido
titulo: A visão e a transcrição pelo modelo da conversa aplicam o degrau do Haiku 5.5
---

O worker de mídia precificava a visão da imagem e a transcrição feita pelo modelo da conversa com o preço puro da tabela, sem o degrau do Claude Haiku 5.5 — era o único dos dez chamadores da #5239 que ainda ficava fora da regra. Acima de 100 mil tokens de entrada, a Anthropic cobra 5× pela chamada inteira, e a linha de `llm_calls` (que a tela de Uso de IA e o teto de orçamento somam) saía até 5× abaixo da fatura. O número gravado passa a sair da mesma porta dos outros chamadores, e vale para o preço da tabela do motor e para o do catálogo da instalação; em chamadas de até 100 mil tokens nada muda, e nenhum outro modelo ganha faixa.
