---
impacto: capacidade_nova
secao: corrigido
titulo: Clique duplo em "Registrar venda" não grava mais a mesma venda duas vezes
---

O `POST /api/v1/vendas` passa a honrar o cabeçalho `Idempotency-Key`. Um retry
que reenvia a MESMA chave com o MESMO corpo recebe a mesma venda `201` da
primeira vez, sem um segundo registro — e o gatilho do Valor não soma em dobro.
Antes, a rota ignorava o cabeçalho que o cliente já mandava e cada reenvio
gravava uma venda nova. A chave vale por 24 horas; quem não manda o cabeçalho
continua registrando como antes.

A janela "Registrar venda" também ganhou uma trava contra o clique duplo no
mesmo instante: dois cliques disparavam dois pedidos porque a flag de
"salvando" só mudava no render seguinte.

Chamadores que já mandam `Idempotency-Key` podem passar a receber:

- `409 idempotency_conflict` — a mesma chave foi usada com um corpo diferente;
- `409 idempotency_in_progress` — a primeira requisição com essa chave ainda
  está em curso; tente de novo em instantes.

A tela não muda: ela já manda uma chave nova a cada pedido.

Contribuição de @webtecnica, a partir da issue #5507.
