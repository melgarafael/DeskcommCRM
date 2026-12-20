# Turno de extensões e consulta de laudos — estado da prova

Referência: PR #3477, fonte `825512d5b5766c784018cb10cfef82b4dc36daf1` mais o
reparo de baseline e fixture descrito abaixo. Consumidor: `consulta-de-laudos`;
contrato em `docs/specs/extensoes-declarativas-v1.md`, seção “Gancho antes da IA”.
O host é genérico; categorias, perguntas e idiomas pertencem ao pacote.

## O que o CI mediu antes deste reparo

O [run 40381355864](https://github.com/melgarafael/DeskcommCRM/actions/runs/40381355864)
tem `head_sha=825512d5…` e executou a prévia
`3511916c99c377c71bec78ff56c79dcd5f5f00e4` sobre `028b40c118af…`.

- O **typecheck completo passou** no step `Typecheck` do
  [job 121778117144](https://github.com/melgarafael/DeskcommCRM/actions/runs/40381355864/job/121778117144).
  Isso encerra a dúvida sobre o TS2322 anterior nesse candidato, sem afirmar que
  um novo typecheck local foi executado depois deste reparo.
- Duas cercas reprovaram: o CHECK de `accepted_permissions` era recriado duas
  vezes no baseline, e a função da proposta 0800 estava depois da varredura de anon.
- Em pg15 e pg17, seis dos oito casos de
  `tests/invariants/extensoes-turno-consentimento.test.ts` falharam antes de medir
  seus efeitos: a fixture entregava um array JavaScript cru ao parâmetro JSONB;
  `pg` o serializava como array PostgreSQL, produzindo `22P02`. O replay integral
  ainda não foi provado por esses resultados.

## Reparo e verificação leve

A fixture agora serializa o aceite para JSONB, preservando o nulo e todas as
asserções. No baseline, a regra final fica num único bloco antes da varredura de
anon: a função conhece os **onze nomes** antes de conferir o CHECK. As migrations
0798/0800 mantêm o mesmo comportamento final; não há concessão nem backfill de
aceite. O bloco repetido do fim passou a apontar para essa definição única.

Em 26/10/2026, com um worker e sem paralelismo de arquivos, passaram **71 testes
em sete arquivos**, RC 0, em 5,69 s:

```sh
pnpm exec vitest run --maxWorkers 1 --no-file-parallelism \
  tests/unit/baseline-constraint-reconstruida.test.ts \
  tests/unit/varredura-anon-e-o-ultimo-bloco.test.ts \
  tests/unit/apendice-do-baseline-nao-diverge-da-cadeia.test.ts \
  tests/unit/apendice-do-baseline-espelha-a-migration.test.ts \
  lib/extensions/aceite-do-turno.test.ts \
  lib/agent-engine/agent/gancho-de-extensao.test.ts \
  lib/extensions/exemplo-turno-jornada.test.ts
```

ESLint do invariante alterado e `git diff --check`: RC 0. Essa rodada mede a
estrutura do baseline e os focos de unidade; **não é uma rodada verde de banco,
nem uma nova execução da suíte completa**.

## O que ainda precisa de prova real

O CI do reparo precisa executar os oito casos de banco, incluindo duas
organizações, viewer/admin, revisões, retry, atualização, leitura opcional e RPC
privada. O replay integral exige `psql -v ON_ERROR_STOP=1`, status 0, nenhum
ERROR/FATAL, aceite preservado e CHECK validado. O consumidor concede três nomes
(`turn.send`, `turn.handoff`, `turn.context`); onze é o tamanho do vocabulário,
não a quantidade de aceites desse pacote.

Continuam pendentes concorrência simultânea real, geração de
`lib/database.types.ts` pelo schema provado e jornada fresca pela tela. A jornada
deve medir instalação e aceite separado, patologia com passagem imediata,
biópsia/radiologia com apenas seus campos pendentes, saudação que não vira nome,
cinco idiomas, contexto com proveniência, atualização de quatro perguntas para
uma, reconfiguração, desativação/reativação, duas organizações e os dois caminhos
de provedor. Cada caso pelo agente precisa do par com o mesmo texto cru pela
função direta, conforme `docs/doctrine/prova-em-par.md`.

Os E2E genéricos de extensões não substituem essa jornada. Ainda não há evidência
visual nova de laudos para citar. O #3063 permanece aberto: a adaptação preserva
a contribuição e não anuncia a promessa cumprida antes do gancho na main e da
prova prevista nas decisões 139/167.

## Jornada de navegador preparada para o CI

`tests/e2e/extensoes-turno-laudos.spec.ts` acrescenta **uma** jornada de no máximo
240 s, incluindo setup e todos os subpassos. Ainda não foi executada: lint, parse
e cercas de cobertura não substituem o navegador nem o banco real.

A preparação encontrou uma omissão no DTO: `accept_permissions` aceitava no
máximo dois nomes, recusando com 422 o botão de contexto depois dos dois efeitos.
O teste novo em `lib/extensions/requests.test.ts` reproduziu **1 falha e 3 acertos**
com o schema anterior; o limite agora deriva de `PERMISSOES_DE_TURNO.length`.
Não muda as permissões, o aceite próprio nem concede algo por omissão. A rodada
dirigida posterior passou **89 testes em dez arquivos**, um worker, em 5,39 s;
inclui DTO, serviço/consentimento, corpus do consumidor e cercas do workflow.
ESLint dos seis TS alterados e parse dos quatro TS do E2E: RC 0.

A revisão fria posterior encontrou dois defeitos no caminho real da passagem.
O cliente da transação agora é descartado com erro quando query/rollback ficam
incertos; commit e recibo repetido saudáveis continuam reutilizando a conexão.
O envio sem modelo preserva custódia e entrega separadas: `queued` mantém a coleta,
mas grava cliente não avisado com o motivo canônico `na_fila_canal_fora`.
Não acrescenta reenvio nem retentativa geral. O teste novo
`tests/unit/extensoes-turno-desfechos-reais.test.ts` extrai e executa os nós reais
da transação, do envio e dos callbacks: **8 falhas/8 acertos antes, 16 acertos após**.
A rodada dirigida com testes vizinhos e a cerca documental passou **168 testes
em oito arquivos**, um worker, em 13,78 s. Isso mede os ramos com falhas dirigidas
nas bordas; não é execução de PostgreSQL nem prova visual do CI.

| ID | Medida prevista |
| --- | --- |
| TL01 | Admitir catálogo, instalar bytes exatos, nenhum aceite automático |
| TL02 | Viewer recusado; aceite de envio/passagem separado da leitura |
| TL03 | Biópsia, radiologia, patologia e escolha numérica; par com função pura |
| TL04 | Saudação não coletada como nome; devolução à IA nos dois SDKs |
| TL05 | OUTBOUND selecionado, aceite próprio e outra conversa do mesmo contato |
| TL06 | Outra organização não herda efeitos nem leitura opcional |
| TL07 | Reconfigurar, desligar e reativar não retomam respostas da revisão antiga |

As capturas desses IDs estão planejadas para o diretório
`evidence/extensoes/turno-laudos/`; ainda não há imagem nova observada para citar. O
`manifesto.json` dessa pasta registra os IDs concluídos, tempo e contadores sem
prompts, cabeçalhos ou respostas coletadas. O upload de evidências em sucesso
já existente no workflow inclui a pasta; falhas mantêm os artifacts do Playwright.

A instalação e os aceites passam pela UI/API reais. A fixture semeia somente
atores, conversas e agente publicado, adquire apenas seu próprio job e chama
`createInboundTurnHandler`; não usa a prévia, que exclui o gancho. O sink, as
guardas, o ledger e a passagem são os canônicos, com receiver WAHA HTTP local.
Cada rodada de coleta exige zero pedidos ao modelo e zero linhas em `llm_calls`.
A devolução exige tool call, mensagem física e checkpoint reais pelos SDKs
Anthropic Messages e OpenAI Responses contra receivers HTTP locais. O registry
troca somente o endpoint: não mede credenciais externas, inferência ou egress do
registry padrão. Os cinco idiomas continuam medidos pelo corpus literal unitário;
a jornada de navegador usa os ramos em inglês nos dois provedores.

A parte 2 do [e2e 40381355859](https://github.com/melgarafael/DeskcommCRM/actions/runs/40381355859)
levou 1078 s de job. Somar 180 s **estimados** resulta em 1258 s, com 182 s até o
orçamento de 1440 s e 422 s até o corte de 1680 s. A spec tem teto total de 240 s;
não foi medida a duração nem a nova vizinhança. O workflow ganha somente o item
da lista da parte 2, preservando as listas anteriores, os sete runners e os tetos.

Reprodução no runner canônico já semeado, com o app de produção iniciado:

```sh
pnpm exec playwright test tests/e2e/extensoes-turno-laudos.spec.ts --workers=1
```

## Distribuição do consumidor e limite do laboratório

O caminho versionado existente já contém `extensoes/pacotes/deskcomm/consulta-de-laudos-1.0.0.json`,
os metadados em `extensoes/loja.json` e a entrada derivada em `extensoes/catalogo.json`.
`scripts/gerar-catalogo-de-extensoes.ts --conferir` usa `parseManifest` e
`checkCompatibility` reais: passou nesta preparação, quatro pacotes, revisão 3.
Isso prova geração e integridade; não prova a publicação HTTP do domínio do catálogo.
O próprio gerador mantém a publicação como ato do dono (DEC-007); não foi encontrado
empacotamento desses arquivos no Dockerfile nem workflow de deploy do catálogo.

O CLI de `experiments/extensoes/catalog/catalog.py` é laboratório local e seu
`publish` ainda só valida `crm_cards`. A fixture nova valida os bytes pelo parser
do host e prepara o SQLite temporário usando os helpers de entry/storage do CLI;
`init`, `export` e `serve` continuam reais, assim como digest, download e instalação.
Não se afirma que essa escrita de fixture seja publicação oficial, nem se altera o
CLI experimental ou o contrato de capacidades para obter uma prova verde.

## Adaptação de 01–02/12/2026 — a fatia S1a com a main de hoje

A branch `extensao/gancho-no-turno-3477-d9530ddcb` parte da `main` (`d9530ddcb`) e
traz o head do #3477 (`f90b15eba`) por merge, com a `main` como primeiro pai. O que
mudou em relação ao texto acima:

- **Migration.** As propostas 0798/0800 (nunca aplicadas na `main`) viraram uma só,
  `supabase/migrations/20261219142619_9771_extensoes_permissao_de_turno.sql`. O
  vocabulário fechado tem **34 nomes** (as 9 de antes, com o `layout.apply` da 9767,
  as 22 `area.*` da spec 33 e as 3 de turno), e `fn_extensions_configure` parte da
  última definição da `main` (9767: a reserva e a revogação do token do módulo
  conectado, da 9441, e a validação de `configuration.layout`). Era a 9640 até
  19/12; foi renumerada para rodar DEPOIS da 9767, que redefine as mesmas funções.
  O espelho fica logo acima da varredura de `anon` (0116), o último bloco do
  baseline que cria função.
- **Aceite.** A `main` criou `lib/extensions/consentimento.ts` para o consentimento
  por ÁREA do módulo conectado. A política do aceite de TURNO mora agora em
  `lib/extensions/aceite-do-turno.ts` (antes `consentimento.ts` do #3477).
- **API do host.** `HOST_API_VERSION = 3`, e o host continua lendo a 2
  (`SUPPORTED_HOST_API_VERSIONS`): os três pacotes publicados 2–2 seguem na faixa.
- **Recibo da passagem.** A transação própria (`gravarPassagemComRecibo`) saiu: é a
  fatia S2, como parâmetro opcional de `registrarPassagem`. Os testes da transação
  citados acima saíram com ela.
- **Ponto de integração.** `tests/unit/gancho-de-extensao-no-turno.test.ts` roda
  `runAgentTurn` real e fixa a ordem portas da main → gancho → modelo (achado C' de
  27/11 no #3063). Passou localmente com 9 casos; tirar o filtro de opt-out, o
  `return` do público (#3722) ou o `return` depois do gancho deixa 1, 1 e 4 casos
  vermelhos.

- **Spec e2e na S1b.** `tests/e2e/extensoes-turno-laudos.spec.ts` e o registro dela
  em `.github/workflows/e2e.yml` ficam para a fatia S1b, porque o token do robô não
  tem o escopo `workflow`. As fixtures em `tests/e2e/fixtures/` ficam: um teste
  unitário as lê. As seções acima que citam a spec descrevem a S1b.

Continua sem prova aqui: o e2e TL01–TL07 (S1b), os oito casos de banco e o replay
do baseline. Os dois últimos rodam no CI do PR de adaptação.

## Round 3 (04/12/2026) — o turno fala só os idiomas do registro

**Decisão de forma:** V5, do Chefe (DES-2602). As menções a "cinco idiomas" nas seções
acima descrevem o estado anterior.

- **Uma âncora só.** `IDIOMAS_DO_TURNO`, `IdiomaDoTurno` e `TextoDoFluxo` em
  `lib/extensions/fluxo-do-turno.ts` são DERIVADOS de `REGISTRO_DE_IDIOMAS`: os idiomas
  de nível `completo`, hoje `pt-BR` e `es`. O detector (`PALAVRAS_DO_IDIOMA`) é
  `Record<IdiomaDoTurno, …>`, e a lista do pt-BR ganhou a classe fechada do português
  (artigos, contrações, auxiliares), que pesa contra o anglicismo de cortesia numa frase
  brasileira. Escrita devanágari dá `null` (vai para a IA).
- **Por quê.** O 2º registro (`["pt-BR","es","en","hi","hi-Latn"]`) respondia em idiomas
  que o produto não serve, e cada anglicismo de uma frase brasileira ("hello", "thanks",
  "ready") era um token novo para casar o gatilho `report` em inglês. Sem gatilho fora de
  pt-BR/es, errar o idioma deixa de ser visível ao cliente: o pior caso é a IA responder.
- **A cerca.** `tests/unit/extensoes-turno-so-idiomas-do-registro.test.ts`: as 50 frases de
  8 corpora (as 8 do FAIL #2 inclusive) afirmam a propriedade — nenhuma frase fora de
  pt-BR/es engaja o fluxo, e frase pt-BR/es que engaja o faz no próprio idioma —, mais a
  igualdade entre os códigos do turno e os `completo` do registro, e a recusa de pacote
  que declare idioma, gatilho ou texto fora deles.

### Fatia guardada: o fluxo em inglês e híndi do #3063

- **De quem é.** O fluxo de consulta de laudo em inglês, híndi (devanágari) e hinglish é
  de @guptasp82-jpg, PR #3063 (`044af6d40`), adaptado ao vocabulário do turno nos commits
  do #3477.
- **Onde está.** `extensoes/fatias/consulta-de-laudos-en-hi.json`, intacto: os 5 gatilhos
  `en`/`hi`/`hi-Latn` e os textos `en`/`hi`/`hi-Latn` das 6 perguntas e do aviso, com o
  caminho de cada um no pacote. Fica fora de `extensoes/pacotes/` e fora do catálogo:
  nenhum carregador o lê. Os termos de opção e os marcadores multilíngues (`pathology`,
  `बायोप्सी`, `name:`) seguem no pacote: casam por literal, sem depender do idioma.
- **Condição de entrada.** Cada idioma volta ao pacote quando estiver em
  `REGISTRO_DE_IDIOMAS` com nível `completo` e mantenedor. Hoje `en` é `em_construcao` sem
  mantenedor; `hi` e `hi-Latn` não existem no registro. Promover o idioma traz o turno junto
  (o tipo e a lista derivam); o compilador então cobra o vocabulário do detector em
  `PALAVRAS_DO_IDIOMA`. Nada aqui promete a data.
- **O pacote.** `consulta-de-laudos-1.0.0.json` passa a declarar `["pt-BR","es"]`. Não há
  versão nova nem retirada de vitrine: o pacote nasce neste PR, nunca foi publicado, e o
  `sha256`/`byte_length` do catálogo foram regenerados pelo script (revisão 5).
