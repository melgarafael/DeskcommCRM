# Evidência de regressão de segurança — atendimento

## Resultado observado

Em 06/12/2026, a seleção de **19 arquivos e 341 casos unitários** resultou, pela
última observação de cada caso, em **339 aprovações e duas falhas conhecidas**.
Há pendências de validação. O artefato [atendimento.json](./atendimento.json)
registra a seleção completa, comandos, contagens por execução e por arquivo,
limites e SHA-256 das fontes.

A primeira execução teve 337 aprovações e quatro falhas. Mover somente o
comentário da guarda para antes do bloco preservou os recortes textuais antigos;
a rechecagem dos dois arquivos afetados teve 23 aprovações e uma falha. O
arquivo do turno mudo teve 12/12 após o controle negativo e a restauração.
A consolidação substitui a observação anterior do mesmo caso: não soma
reexecuções nem o controle negativo aos 341 casos. Os nomes repetidos de casos
parametrizados são preservados por posição dentro do arquivo.

Permanecem as duas guardas textuais que o mantenedor assumiu ajustar na revisão:

- `tests/unit/operador-nao-rascunha-proposta.test.tsx` procura a construção de
  `maoDoOperador` no arquivo anterior à extração da composição das ferramentas.
- `tests/unit/saida-truncada-nao-vai-parcial.test.ts` exige a condição terminal
  anterior, sem `correcaoSemDesfecho`.

Os dois arquivos ficaram idênticos à base; nenhum teste foi ignorado ou
relaxado. A seleção completa e sua rechecagem retornaram saída 1 por essas
falhas. Não há resultado global de aprovação nem scanner de vulnerabilidades
executado nesta evidência.

## Fronteiras efetivamente exercitadas

| Fronteira | Medição realizada e alcance |
| --- | --- |
| Resposta do provedor sem ferramenta | O SDK real, com provedor dublê, aceita texto sem lançar `ToolChoiceViolationError`. A omissão sem tentativa anterior é classificada após a chamada; texto solto não é enviado ao cliente. Os testes do seam conferem ausência de escolha obrigatória na geração e no streaming. |
| Silêncio após veto anterior | O predicado preserva #2938/#4665. Remover somente essa exceção fez o caso correspondente falhar no controle negativo. Os dois controles integrados da base foram mantidos byte a byte, mas sua execução SQL permanece pendente. |
| Decisão de silêncio local | A ferramenta de decisão não chama escrita, envio ou handoff nos testes com SDK real. Tentativa paralela de envio impede ocultar um novo veto; motivo fora do enum é recusado. |
| Autoridade para o efeito terminal | A verificação estrutural executada exige `guardServiceEffect()` antes do log, dos catches, do caso e do aviso. Isso mede a posição da guarda no código; não executa a revogação SQL do claim. |
| Escrita do Operador | Testes com dependências dublês recusam fonte inválida, referência inventada, fronteira vencida e Assumir após a composição das ferramentas antes de chamar o executor canônico. Não constituem prova de RLS ou de persistência no PostgreSQL. |
| Autoria da evidência e leitura de mídia | A projeção e a validação reais recusam fonte indisponível e citação inventada, exigem referência inbound para qualificação, usam transcrição real de áudio e descartam descrição visual gerada. O mapa de leitores inclui o Operador como somente áudio; legenda real continua em `body`. |

## Comandos e verificações estáticas

O JSON contém os argumentos exatos das execuções, substituindo apenas os
caminhos temporários de relatórios/configuração por marcadores. A seleção
unitária usou `corepack pnpm exec vitest run --maxWorkers=1`, Node.js 22 e
heap de 1 GB. O recorte do controle de silêncio pode ser reproduzido com:

```bash
corepack pnpm exec vitest run lib/agent-engine/agent/turno-mudo.test.ts --maxWorkers=1
```

O ESLint dos arquivos TypeScript alterados saiu com **zero erros e dois avisos**
de `consistent-type-imports`, em linhas fora do ajuste revisto de
`inbound-turn.ts` e `agent-stage-sync.test.ts`. A rechecagem dos dois arquivos
TypeScript tocados ao concluir a revisão também saiu com zero.

O typecheck focado usa `tsconfig.typecheck.json`, os **oito arquivos TypeScript
revisados**, os tipos globais e suas dependências reais. A primeira tentativa,
com 1 GB, terminou por falta de memória. A única repetição, com **2 GB**, saiu
com **zero** e sem diagnósticos. A configuração temporária é reproduzida no
JSON com caminhos relativos. Não houve typecheck global ou build local.

## Controle negativo após o commit de código

Após `b0e84875d378e91291e228561d57732b30d1d596`, retirar temporariamente apenas
`t.tentativasAntesDaCorrecao === 0` do predicado de omissão produziu a falha
prevista no caso unitário de #2938/#4665: **11 passaram, um falhou, saída 1**.
Restaurar os bytes originais fez **12/12 passarem, saída zero**. O SHA-256 de
`turno-mudo.ts` antes e depois da restauração é
`48ed40f417a30bb55bdcef055626fe4f4abab63a34f455141989aed674210c4d`.
A árvore ficou limpa após a restauração. O controle não aumentou a contagem da
seleção de 341 casos e não simulou a revogação de um claim no banco.

## Execução SQL pendente no CI

Os novos cenários integrados de omissão com casos ligados/desligados e de
**Assumir durante a correção sem ferramentas** foram escritos e incluídos no
typecheck. A fixture usa snapshot real da fronteira, `claimJobs`,
`withServiceJob` e a RPC canônica `fn_conversation_assign`. **Não foram
executados localmente.** Sua confirmação depende do harness PostgreSQL do
repositório, inclusive dos gates PG15/PG17 e das dependências Docker/pgvector.

Continuam pendentes no CI os oito arquivos de invariantes associados às falhas
do PR original: `agent-send-template-turn`, `restricao-comercial-no-send-template`,
`mcp-previa-composta`, `previa-assistida-propoe-sob-pedido`,
`parada-apos-envio-final`, `handoff-avisa-o-lead`, `turno-nao-responde-duas-vezes`
e `turno-mudo-pede-uma-correcao`, sob `tests/invariants`.

## Identificação e limites

A base é `0e2c123efc4792c0a8fa60e623e185cef40f3928`; o commit de código medido
é `b0e84875d378e91291e228561d57732b30d1d596`, com árvore
`2b29c7636aaa7d27c77af22001ccd32d2d790962`. Os hashes do JSON identificam os
bytes dessas fontes e testes, sem incluir os próprios artefatos de evidência
ou o commit documental que os contém. Um hash identifica a versão; não amplia
a cobertura de execução descrita acima.

A rodada usa SDK real com provedores e dependências dublês onde indicado.
Não comprova SQL/RLS, envio real de WhatsApp, comportamento de provedor remoto,
interface, baseline de banco, aprovação completa de CI ou implantação. O novo
PR precisa executar os gates canônicos; o resultado não é herdado do PR
original. Os artefatos não alteram permissões do aplicativo ECC nem a decisão
dos checks do GitHub.
