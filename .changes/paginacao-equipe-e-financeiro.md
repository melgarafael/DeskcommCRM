---
impacto: capacidade_nova
secao: alterado
titulo: Equipe, convites, atendentes, tokens, lançamentos, LGPD e auditoria com rodapé paginado
---

As listas de **Equipe** (membros, convites e atendentes), **Tokens de API**,
**Lançamentos financeiros**, **Pedidos LGPD** e **Auditoria** passam a usar o
mesmo rodapé das demais tabelas: 20, 50 ou 100 por página, "Mostrando x–y de N"
e páginas numeradas. A auditoria, que só pagina por cursor, avança e volta pelas
páginas sem inventar um total.

Membros, convites e atendentes deixam de parar na primeira fatia do banco: uma
equipe com mais de mil convites ou atendentes aparece inteira. A rota
`GET /api/v1/financeiro/lancamentos` ganhou o modo página (`page`, `per_page`,
com `meta.total`); sem `page`, responde como antes.

Crédito: @rrfj10.
