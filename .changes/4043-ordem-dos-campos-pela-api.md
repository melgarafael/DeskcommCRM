---
impacto: capacidade_nova
secao: adicionado
titulo: A ordem dos campos do funil pode ser mudada pela API, sem recriar campo
---

Quem fala com o DeskcommCRM por API agora muda a ordem dos campos personalizados de um funil com `PATCH /api/v1/pipelines/{id}` e `ordem_dos_campos`: a lista das chaves, na ordem nova. A reordenação é uma permutação dos campos que já existem — opções, `mostrar_quando`, `obrigatorio_em`, `allow_new` e `multiple` seguem intactos, e nenhum dado gravado nos negócios muda. Ordem que cite chave inventada ou deixe campo de fora é recusada com 400, em vez de apagar o campo em silêncio.

Contribuição de @webtecnica (#4043).
