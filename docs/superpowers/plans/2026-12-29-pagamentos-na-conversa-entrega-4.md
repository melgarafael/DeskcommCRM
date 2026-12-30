# Pagamentos na conversa: plano da Entrega 4 (a IA cobra)

**Goal:** o agente de atendimento pede uma cobrança, o servidor decide o valor, o sistema entrega o link e o código, e o cliente é avisado quando o pagamento é conferido.

**Spec:** `docs/superpowers/specs/2026-12-16-pagamentos-na-conversa-design.md`, seções 10, 11.1, 12 e 13.

## Decisões

- **Entrega dentro do turno.** O motor põe no contexto da ferramenta quem entrega (`ctx.entregarCobranca`). Sem ele não há ferramenta: token externo, Operador e follow-up não a veem (`apenasNoTurno` no catálogo) e o handler recusa.
- **O modelo aponta, o servidor resolve o preço:** código do catálogo com quantidade, ou o total da proposta aceita do contato. Valor combinado na conversa nunca sai sozinho: vira `sugerida`.
- **Uma cobrança por mensagem do cliente:** `chave_de_idempotencia = ia:<id da mensagem>`, que já é única por empresa. Dispensa a coluna `pedida_na_mensagem_id`.
- **"Manda de novo"** é a mesma ferramenta: pendente igual (contato, valor, descrição) reentrega.
- **`sugerida`** nunca tocou o gateway. A pessoa abre o Cobrar preenchido; a promoção acontece na mesma linha. Sem resposta em 24 h, a rodada a cancela.
- **Freio por agente:** 3 cobranças da IA canceladas pela equipe em 7 dias → só sugere, até um administrador religar.
- **Ajustes da empresa** (prazo, aviso ao cliente, texto) em `organizations.settings.pagamentos`, com um schema só.
- **Aviso ao cliente** pela porta de saída, como automação, só com `conferido_no_gateway`.
- O link e o código saem mascarados em toda porta que devolve corpo de mensagem ao modelo.

## Fica para depois

- Sinal cadastrado do serviço: não há coluna de sinal no banco.
- Envio por modelo aprovado fora das 24 h: a IA responde ao cliente, então está sempre dentro da janela; o aviso de pagamento fora dela não sai.
- Marcar canais sem número identificado: por ora a IA não cobra neles.
- Taxa por agente em Pagamentos de clientes (Entrega 5).

## Tarefas

- [ ] Migration 9839, bloco no `baseline.sql`, vocabulário, tipos
- [ ] `ajustes.ts`, `freio.ts`, `pedido-da-ia.ts` e seus testes
- [ ] `crm_solicitar_pagamento` no catálogo, com `apenasNoTurno`
- [ ] Entregador no turno, `cobrancaId` até a mensagem, máscara
- [ ] Sugestão: aviso, promoção pelo Cobrar, descarte, vencimento
- [ ] Aviso ao cliente
- [ ] Receber pagamentos: ajustes, quais agentes podem cobrar, religar
- [ ] Prova pela tela e pela ferramenta (J84.9)
