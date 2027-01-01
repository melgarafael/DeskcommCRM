# Pagamentos na conversa: plano da Entrega 1

**Goal:** a pessoa cobra por Pix dentro da conversa, na conta da própria empresa, e o sistema marca pago sozinho.

**Architecture:** uma tabela (`pagamento_recebimentos`), um serviço em `lib/pagamentos/`, a porta de adaptadores já pronta (`lib/pagamentos/adaptadores/`). O aviso só acorda a conferência; quem prova é a leitura no gateway. Tudo atrás do módulo `link_de_pagamento`, desligado de fábrica.

**Spec:** `docs/superpowers/specs/2026-12-16-pagamentos-na-conversa-design.md`, seções 8 a 13.1. Este plano só registra o que ela deixa em aberto.

## Global Constraints

- A sessão nunca escreve em `pagamento_recebimentos` nem em `organization_payment_gateways`.
- Link, código Pix, descrição e documento do pagador nunca vão a log, auditoria, evento ou aviso.
- Só quem vence o compare-and-set dispara efeito.
- `lib/pagamentos` não importa credencial, tabela nem configuração de `lib/cobranca`.
- O modo manual (InfinitePay) fica como na 1.106.0, mais contato, origem, autor e prova.

## Tarefas

- [ ] **1. Banco e LGPD.** Migration 9837: colunas "1" da §8.3, estados `criando` e `a_conferir`, FK composta da conta, redação ao anonimizar **e** ao apagar o contato, eventos `pagamento.*` reservados ao servidor, avisos `pagamento_do_cliente` e `conta_de_recebimento`. Exportação e cópia do titular no mesmo commit. Teste: `tests/invariants/pagamento-na-conversa-cobranca.test.ts`.
- [ ] **2. Conta de recebimento.** `lib/pagamentos/conta.ts` (ler com credencial, conectar, trocar chave, trocar de conta, desconectar, prontidão), rota `/api/v1/pagamentos/conta`, capacidade `recebimento_conectado`.
- [ ] **3. Desfechos.** `lib/pagamentos/desfecho.ts`: função pura da tabela da §8.3. `lib/pagamentos/conferir.ts`: lê no gateway, aplica por compare-and-set, dispara efeitos.
- [ ] **4. Criar, entregar e cancelar.** `lib/pagamentos/{cobrar,entregar,cancelar}.ts` e as rotas da pessoa.
- [ ] **5. Sinal.** Caminho por conta na rota de aviso, consumidor dos eventos, cron `pagamentos-conferir`.
- [ ] **6. Telas.** Receber pagamentos, diálogo Cobrar, cartão no fio, Pagamentos de clientes; três idiomas; 390 px.
- [ ] **7. Provas.** `test:db`, e2e com o dublê, e a conta de teste do Asaas pela tela.

## Review Focus

- Aviso que chega antes de a criação gravar `provedor_ref`: casa pela `referencia`.
- Dois avisos do mesmo pagamento ao mesmo tempo: um efeito só.
- Pagamento que cruza com o cancelamento: vira "Pago — conferir", nunca "Cancelada".
- Contato apagado com cobrança aberta: continua sendo conferida, sem descrição, link e código.
- Chave que expira com cobranças abertas: nada é cancelado; a conferência volta com a chave nova.
