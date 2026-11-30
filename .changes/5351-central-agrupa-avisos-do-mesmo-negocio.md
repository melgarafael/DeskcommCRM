---
impacto: capacidade_nova
secao: adicionado
titulo: Central de avisos › os avisos abertos do mesmo negócio aparecem numa linha só
---

Um cliente parado chegava à Central como vários avisos de tipos diferentes (a
etapa, o lead parado, o follow-up, a espera de resposta), cada um numa linha, e
o aviso que pedia decisão se perdia no meio. Agora os avisos do mesmo negócio
viram uma linha só, que mostra o mais grave e diz quantos avisos o negócio tem.
"Ver os avisos" abre cada um, com o seu próprio "Marcar resolvido": resolver um
não fecha os outros.

A contagem da aba "Abertos", o sino e o som continuam contando aviso por aviso,
e a API `GET /api/v1/ai/inbox` segue devolvendo um item por aviso, como antes.

Contribuição de @webtecnica, a partir da issue #5351.
