---
impacto: nada_mudou
secao: corrigido
titulo: O radar de risco mostra o negócio assim que uma etapa curta esfria
---

Numa etapa com janela de quatro horas, o negócio parado passa a aparecer em risco depois de quatro horas sem movimento e como crítico depois de doze. Antes, os dois podiam ficar escondidos até o dia seguinte, porque o radar só mostrava o que estava parado havia 24 horas ou mais. Etapas sem janela própria seguem com 24 horas, e o filtro explícito de horas mínimas (`min_hours`) continua valendo na API e no MCP.

Contribuição de @samirhvbr (#6218), a partir do relato de @franceschini-lucas (#1532).
