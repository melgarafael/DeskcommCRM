# Recuperação da ingestão depois de gravar a mensagem

O caso de regressão está em `tests/unit/recuperacao-waha-atravessa-a-ingestao.test.ts`.
Ele cobre a fronteira em que a mensagem já existe, mas a emissão de
`ai_agent.dispatch_requested` falhou. Uma reentrega precisa concluir o despacho sem
duplicar a mensagem nem repetir um despacho que já foi persistido.

## Caminho exercitado

O teste importa a rota global do webhook, a autenticação HMAC, o arquivamento,
o dispatcher, a ingestão, a deduplicação, `retomarPosEntradaWaha`, a pós-entrada e
o cron de replay reais. A falha é injetada na porta de banco de `emit_event`,
depois do INSERT da mensagem. O relógio avança além da espera real do replay.

O cliente de banco é um dublê em memória que armazena linhas e aplica filtros.
Auditoria e execução dos outros workers são portas substituídas. O dublê não
decide se a retomada é permitida. Todos os cenários exigem que nenhuma RPC
desconhecida tenha sido usada.

## Casos e resultados

| Caso                                                                  | Resultado exigido                     |
| --------------------------------------------------------------------- | ------------------------------------- |
| Falha depois de gravar a mensagem, seguida de replay e nova reentrega | Uma mensagem e um despacho persistido |
| Mensagem sem marco durável                                            | Não autoriza retomada                 |
| Despacho já persistido, com arquivo ainda em erro                     | Não emite um segundo despacho         |
| Marco aponta para arquivo de outra organização                        | Não autoriza retomada                 |
| Marco aponta para arquivo de outra sessão                             | Não autoriza retomada                 |
| Resposta humana posterior à mensagem interrompida                     | Não reabre o turno antigo             |

Em 06/12/2026, os seis casos passaram com um worker e Node.js 22. O lint do
arquivo e a verificação de tipos do arquivo com seus imports passaram. A
verificação de tipos incluiu a declaração oficial `types/public-env.d.ts`.

```bash
corepack pnpm exec vitest run tests/unit/recuperacao-waha-atravessa-a-ingestao.test.ts --maxWorkers=1
corepack pnpm exec eslint tests/unit/recuperacao-waha-atravessa-a-ingestao.test.ts
```

## Alcance e limites

Esta prova fecha a ligação entre módulos que antes eram testados separadamente.
Ela não representa PostgreSQL/RLS real, queda física de processo, envio pelo
WhatsApp, resposta do modelo, movimento de cartão pela interface ou retorno por
inatividade de uma hora. O botão Assumir sem mensagem posterior é uma fronteira
do worker, coberta em outros testes; não é anunciado como provado por estes seis
casos. A rota com token possui seus próprios testes e não é a rota percorrida aqui.

O teste usa `WAHA_INGESTAO_REPLICA_UNICA=true`. Nesse modo, uma chegada concorrente
pode ficar no arquivo durável até o replay, que seleciona registros após
`ESPERA_MS` e usa lote reduzido. Esse comportamento precisa entrar na medição de
latência do piloto; testes de correção não demonstram ganho de desempenho.

Os testes de interface, os invariantes completos de banco e os checks do CI
continuam necessários para declarar a mudança pronta para integração.
