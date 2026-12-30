# Pagamentos na conversa: plano da Entrega 2

**Goal:** o que vem depois de cobrar: reenviar, dar baixa à mão, encerrar no prazo e enxergar a devolução.

**Spec:** `docs/superpowers/specs/2026-12-16-pagamentos-na-conversa-design.md`, seções 8.3, 8.4 e 13.

## Decisões

- A baixa à mão apaga a cobrança no gateway antes de gravar. Se o cliente já tinha pago, vale a leitura.
- O motivo da baixa é um código fechado, sem texto livre: texto livre guardaria dado do cliente.
- Pago pelo código depois da baixa à mão é pagamento em dobro, avisado uma vez.
- Vencer sozinha é escolha de quem cobra (`valida_ate`); sem a caixa marcada, nada muda.
- A devolução muda a cobrança e avisa a equipe. O negócio fica como está.
- Não nascem os eventos `pagamento.expirado` e `pagamento.estornado`: o único consumidor seria o aviso à equipe, chamado direto. Eles nascem com a Entrega 6, que os consome.

## Fica para depois

Venda registrada (`crm_lead_sales`), vincular ao negócio uma cobrança já criada, a seção Cobranças na ficha do contato e o aviso de valor divergente no modo manual. Nenhum deles é pré-requisito da Entrega 4.

## Tarefas

- [x] Migration 9838 e bloco no `baseline.sql`
- [x] `baixa.ts`, vencimento na rodada, devolução em `desfecho.ts` e `conferir.ts`, limite por contato
- [x] Rotas `baixa` e `reenviar`, ações no cartão e na lista
- [ ] Prova pela tela (J84.8)
