---
impacto: nada_mudou
secao: corrigido
titulo: A API de metas sem período passa a usar o mês no fuso da empresa
---

A API de metas sem período passa a usar o mês no fuso da empresa; antes, das 21h à meia-noite do último dia, respondia o mês seguinte. Para uma empresa em São Paulo, quem chamava `GET /api/v1/metrics/metas` sem `from` (uma integração, o MCP, o n8n) recebia nesse horário "a empresa ainda não definiu a meta deste mês", e em qualquer dia o realizado começava a contar às 21h do último dia do mês anterior. Agora o mês e o começo da contagem são os da empresa, iguais aos do modo TV. Quem manda `from` não vê diferença. Nada a fazer do seu lado.
