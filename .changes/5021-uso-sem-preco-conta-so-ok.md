---
impacto: nada_mudou
secao: corrigido
titulo: Admin › Uso conta só o que de fato ficou sem preço
---

O contador de "chamadas sem preço" da tela de Uso somava toda chamada com custo
nulo. Passam a ficar de fora as chamadas que terminaram em erro — o provedor
recusou e nada foi cobrado — e as transcrições de áudio feitas pelo serviço da
própria instalação, que têm custo nulo legítimo. A régua é a mesma que o
orçamento de IA já usa.

Numa instalação com 2.461 transcrições com erro, o número cai para o que é
divergência de verdade. `ai_cost_cents`, `ai_invocations_count` e os tokens não
mudam: as chamadas que falharam continuam contadas como chamadas.
