---
impacto: capacidade_nova
secao: corrigido
titulo: Integração que reenvia a criação de um lead com a mesma Idempotency-Key não cria mais um negócio duplicado
---

O `POST /api/v1/leads` passa a honrar o cabeçalho `Idempotency-Key`. Uma
integração que retenta a criação com a MESMA chave e o MESMO corpo recebe a
mesma resposta `201` da primeira vez, e o funil fica com um negócio só. Antes, a
rota ignorava o cabeçalho e cada reenvio abria um negócio novo para o mesmo
contato. A chave vale por 24 horas. Quem não manda o cabeçalho continua criando
como antes.

Se a sua integração chama esta rota, ela pode passar a receber três respostas
que antes não vinham daqui:

- `409 idempotency_conflict` — a mesma chave foi usada com um corpo diferente;
- `409 idempotency_in_progress` — a primeira requisição com essa chave ainda
  está em curso; tente de novo em instantes;
- `400 validation_error` — a `Idempotency-Key` enviada não é um UUID.

A tela de "Novo Lead" não muda: ela já manda uma chave nova a cada pedido.

Contribuição de @webtecnica, a partir da issue #5338 aberta por @franklinferre.
