# Recuperação da ingestão depois de gravar a mensagem

O caso de regressão está em `tests/unit/recuperacao-waha-atravessa-a-ingestao.test.ts`.
Ele cobre a fronteira em que a mensagem já existe, mas a emissão de
`ai_agent.dispatch_requested` falhou. Uma reentrega precisa concluir o despacho sem
duplicar a mensagem nem repetir um despacho que já foi persistido.

## Caminho exercitado

O teste importa as duas rotas do webhook, a autenticação HMAC, o arquivamento,
o dispatcher, a ingestão, a deduplicação, `retomarPosEntradaWaha`, a pós-entrada e
o replay reais. A falha é injetada na porta de banco de `emit_event`,
depois do INSERT da mensagem. O relógio avança além da espera real do replay.

O cliente de banco é um dublê em memória que armazena linhas e aplica filtros.
Auditoria e execução dos outros workers são portas substituídas. O dublê não
decide se a retomada é permitida. Todos os cenários exigem que nenhuma RPC
desconhecida tenha sido usada.

## Casos e resultados

| Caso | Casos | Resultado exigido |
| --- | ---: | --- |
| Falha depois de gravar a mensagem, seguida de replay e nova reentrega | 1 | Uma mensagem e um despacho persistido |
| Mensagem sem marco durável | 1 | Não autoriza retomada |
| Despacho já persistido, com arquivo ainda em erro | 1 | Não emite um segundo despacho |
| Marco aponta para arquivo de outra organização ou sessão | 2 | Não autoriza retomada |
| Resposta humana posterior à mensagem interrompida | 1 | Não reabre o turno antigo |
| Sem assinatura, assinatura incorreta, corpo adulterado ou sem segredo, nas duas rotas | 8 | HTTP 401, sem arquivo recuperável, mensagem ou despacho; replay vazio |
| Outra organização no corpo da rota por token | 1 | O escopo continua sendo o da sessão autenticada; recuperação única |

Em 06/12/2026, os **15 casos passaram** com um worker e Node.js 22, dentro da
rodada de **288 casos em 17 arquivos**. O lint dos cinco arquivos TypeScript
alterados nesta revisão passou sem erro ou aviso. Os resultados, hashes das
fontes e comando completo estão em
[`evidence/security/ingestao-waha.json`](../../evidence/security/ingestao-waha.json).

```bash
corepack pnpm exec vitest run tests/unit/recuperacao-waha-atravessa-a-ingestao.test.ts --maxWorkers=1
corepack pnpm exec eslint tests/unit/recuperacao-waha-atravessa-a-ingestao.test.ts
```

**A ausência de assinatura foi testada com exigência habilitada** na configuração
da instalação e no ambiente. No comportamento padrão do produto, sem essa
exigência, um webhook sem assinatura pode ser aceito e fica marcado como não
verificado. Assinatura presente incorreta é recusada; este PR não muda a política.

## Ambiente e custo do modo de réplica única

`tests/unit/env-ingestao-waha.test.ts` importa a validação real de `lib/env.ts`.
Seus 16 casos conferem defaults, escolhas explícitas, erros de booleano,
instantes ISO 8601 com fuso, datas inválidas ou ambíguas e a fase de build.
Isso prova a validação ao carregar o módulo, não a partida de um contêiner completo.

As opções são voluntárias: ausência de `WAHA_INGESTAO_REPLICA_UNICA` preserva o
paralelismo, e ausência de `WAHA_REPLAY_NOT_BEFORE` preserva todo o acervo elegível.
Com contenção habilitada, uma chegada concorrente pode ficar no arquivo durável
até o replay: torna-se elegível após dois minutos, e cada rodada lê até cinco
entradas. Rajadas e novas falhas podem acrescentar espera. Não é coordenação
entre múltiplas réplicas e não demonstra ganho de desempenho.

O corte opcional permite retomar após indisponibilidade sem reabrir entradas
antigas que a equipe já tratou por outro caminho e decidiu revisar manualmente.
As linhas continuam no arquivo; ficam fora do replay enquanto o corte estiver
configurado. O corte é da instalação, não do corpo do webhook, e não filtra
novas chegadas nem seleciona clientes.

## Alcance e limites

Esta prova fecha a ligação entre módulos testados separadamente. Ela não
representa PostgreSQL/RLS real, queda física de processo, envio pelo WhatsApp,
resposta do modelo, movimento de cartão pela interface ou retorno por uma hora
de inatividade. O botão Assumir sem mensagem posterior é uma fronteira do worker,
coberta pelo teste direcionado próprio; não é anunciado como provado pela cadeia
de replay. A suíte completa, invariantes de banco, interface e checks do novo PR
continuam necessários antes da integração.
