---
impacto: nada_mudou
secao: corrigido
titulo: Execuções do agente, comandas e contratos de honorários mostram a lista inteira
---

Três listas cortavam os dados sem avisar: as execuções do agente mostravam só as
25 mais recentes, as comandas só as 50 últimas e os contratos de honorários só os
200 primeiros. Agora as três têm rodapé paginado e chegam a todos os registros.

As rotas `GET /api/v1/financeiro/comandas` e `GET /api/v1/honorarios/contratos`
ganharam o modo página (`page`, `per_page`, com `meta.total`); sem `page`,
respondem como antes.

Crédito: @rrfj10.
