---
impacto: capacidade_nova
secao: alterado
titulo: As listas do CRM ganham o mesmo rodapé paginado da fila de follow-ups
---

Contatos, empresas, pessoas, propostas, importações (e o detalhe de cada uma),
chamadas, ouvidoria, a lista do funil, prospecção, cold call, explorador de
dados, campanhas da Meta, inscrições de cadências, captações de webhooks, links
rastreáveis e etiquetas passam a usar o mesmo rodapé: 20, 50 ou 100 por página,
"Mostrando x–y de N" e páginas numeradas.

Onde a origem só pagina por cursor (a lista de contatos, a lista do funil e as
inscrições de cadências), o rodapé avança e volta pelas páginas sem inventar um
total. As rotas de empresas, pessoas, propostas, importações e chamadas ganharam
o modo página (`page`, `limit`, com `meta.total`); sem `page`, respondem como
antes.

Crédito: @rrfj10.
