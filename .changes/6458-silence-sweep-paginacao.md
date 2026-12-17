---
impacto: nada_mudou
secao: corrigido
titulo: A varredura de silêncio lê todas as conversas da organização, inclusive acima de 1000
---

Em organizações com mais de 1.000 conversas ativas, a leitura da varredura de
silêncio (`lib/followup/silence-sweep.ts`) era uma única consulta sem paginação:
o PostgREST cortava o resultado em 1.000 linhas sem avisar, e conversas além da
primeira página nunca eram avaliadas — podendo deixar de gerar follow-up ou de
silenciar contatos. A leitura agora percorre as páginas com o helper
`lerPaginado`, com ordem determinística e aviso estruturado se o teto de 5.000
linhas for atingido. O restante do comportamento (filtros, janela, embutido da
última mensagem e decisões em memória) permanece igual; não há migration nem ação
necessária do operador.
