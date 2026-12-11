---
impacto: nada_mudou
secao: corrigido
titulo: O Parar do painel da conversa pergunta à lista do cancel
---

Na seção **Follow-up** do painel da conversa, o botão Parar decidia sozinho para quais estados aparecer — e ficou para trás quando a rota do cancel passou a aceitar o `dormente` (#3263): a espera longa aparecia com o status e sem Parar, e quem operava precisava sair da conversa para desistir dela.

Agora o botão pergunta por `statusCancelavel`, a mesma `STATUS_CANCELAVEIS` (`lib/followup/vocabulario.ts`) que a rota do cancel, a fila e o dossiê já leem (#3434). Nenhuma tela muda hoje: o `dormente` continua com Parar e com Iniciar, e estado que a rota recusa (`completed`, `cancelled`, `dead` — 409 `already_terminal`) não ganha botão. O que muda é que a tela não diverge mais da rota em silêncio — a lista é uma só.

Crédito: @webtecnica.
