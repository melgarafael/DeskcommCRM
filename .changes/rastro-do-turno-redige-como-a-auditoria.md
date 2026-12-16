---
impacto: nada_mudou
secao: corrigido
titulo: O registro do executor antigo de agentes redige as ferramentas como a auditoria redige
---

O executor antigo de agentes, que grava em `ai_agent_runs` e hoje só é chamado por um script de prova, passa a guardar das ferramentas que declaram como redigir a própria auditoria (entre elas as das integrações Feegow e Amigo) só o que a auditoria guarda: os argumentos pela mesma redação, e o resultado só pela forma — as chaves, quantos itens vieram, se deu certo e o código do erro. O motor que atende no WhatsApp registra em outro lugar e não muda. Nenhuma ação para quem opera a VPS.
