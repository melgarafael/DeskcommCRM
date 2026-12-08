---
impacto: capacidade_nova
secao: adicionado
titulo: O quadro do funil pode ser lido por partes, com cursor
---

`GET /api/v1/pipelines/{id}/board` passa a aceitar `?limite=` (1 a 500) e `?cursor=`. Com `?limite=`, a resposta traz só aquele pedaço de cards, na ordem do quadro (`position_in_stage`, desempatada por `id`), e o envelope devolve `meta.cursor` e `meta.has_more` para pedir a página seguinte — o banco lê o pedaço, não o funil inteiro. Sem os parâmetros novos, a resposta é exatamente a de antes, e a tela atual não muda. O total por etapa calculado no banco e o "carregar mais" de cada coluna contra o servidor vêm na fatia seguinte.
