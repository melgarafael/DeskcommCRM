---
impacto: nada_mudou
secao: corrigido
titulo: Filtro de risco do Admin › LGPD não esvazia mais a página
---

No `GET /api/v1/admin/lgpd/requests`, o filtro `risk_level` era aplicado em memória depois do corte da página (`limit`). Com 50 pedidos abertos de outro nível na frente, a página voltava vazia com `has_more: false` e `cursor: null`, escondendo o pedido procurado na página seguinte. Agora o recorte de `due_at` do nível entra na consulta antes do corte (exato para `expired`) e a rota pagina em laço até encher a página filtrada ou esgotar os candidatos, pela mesma régua de `computeRiskLevel`. A ordem (`due_at`, `received_at`), os demais filtros, o `limit`, o `cursor`/`has_more` e a exclusão de pedidos encerrados em filtro de risco seguem iguais; sem `risk_level`, a paginação continua a de antes.
