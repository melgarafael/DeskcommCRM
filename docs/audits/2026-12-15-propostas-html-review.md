# Revisão — propostas com HTML no PDF

Estado: **em validação**. Revisão da Fase 2 do PRD local de propostas comerciais.
A seção de 23/12 prevalece sobre o registro histórico de 15/12.
Branch: `feature/propostas-fase1-restante`, após merge de `upstream/main`
`97f7249037` (merge local `0585385f89`). Sem push ou PR nesta revisão.


## Continuação da revisão — 23/12/2026

A branch foi atualizada com `upstream/main` `65d43aa86d`; a migration collisionou
com a 9730 incorporada ao oficial e foi renumerada para 9798. Recursos separados,
bucket privado e teto de 5 MB, mapeamento de campos do HTML, ajuste de fonte e
modelos somente HTML estão implementados. A preparação de proposta pelo MCP e
o quadro de campos no editor usam as variáveis do layout ativo.

Medições locais desta rodada:

- 73 arquivos de testes dirigidos (1.281 casos), aprovados. A cobertura inclui
  editor, preparação pelo MCP, PDF, envio, armazenamento, arquitetura e contratos
  de packaging; a suíte completa continua sendo medida pelo CI.
- `test:db` no Postgres 15: instalação e reaplicação integral do baseline;
  quatro arquivos de invariantes (24 casos), incluindo isolamento do bucket,
  modelos e propostas, aprovados.
- Três casos do Playwright com Chromium real, aprovados. Remover o ajuste por
  limites do texto faz o caso da caixa flexível reprovar; remover o isolamento
  entre marcador e placeholder solto faz um caso de mapeamento reprovar.
- Um layout de impressão fornecido pelo operador, com 15 campos, foi preenchido
  com dados fictícios e gerado em A4, uma página, sem pendências e sem recortes
  medidos nas caixas de texto. A arte do operador e o PDF ficam locais.
- O renderizador Linux foi exercitado em um contêiner de teste com o mesmo
  código, Chromium, fontes e restrições de rede, escrita, memória e socket da
  produção. Com o cache das fontes no tmpfs, três PDFs consecutivos levaram
  1.431, 1.573 e 924 ms; o texto e a página A4 foram conferidos.
- ESLint no diff sem erros; avisos existentes em testes e no efeito de
  inicialização do editor. `lint:channels`, `lint:role-rank`, `release:conferir`
  e verificação de colisão aprovados. O pré-voo recorta o fork; a referência de
  integração verificada foi `upstream/main`.
- `test:shell`: a primeira rodada precisou da tag da release oficial; a
  reexecução avançou até `waha-backup-volume.test.sh`, com sete falhas também
  reproduzidas no `upstream/main` neste Mac. O teste usa um compose sintético
  vazio. O CI Linux deve executar a suíte integral.

**Tela, em 23/12:** `propostas-layout-html.spec.ts` passou com build de produção
e banco fresco; execução e limites em `docs/testing/user-journey-map.md`.

**Gate pendente:** build da imagem inteira, typecheck integral e a jornada da
tela contra essa imagem. As tentativas de build local da imagem foram interrompidas durante a compilação do aplicativo nesta
máquina de 8 GB; a prova do renderizador isolado cobre o serviço, não a imagem
integral. O envio por canal externo real ainda não foi medido. O PR segue em
rascunho até as validações necessárias serem concluídas.

## Achados corrigidos

1. **Alta — migration em colisão.** A `9726` já foi incorporada à main pelo
   teto de vagas da agenda. O timestamp antigo também apareceu no PR #6355.
   `scripts/checar-colisao-de-migration.sh upstream/main` reprovou com exit 1;
   mediu 70 de 70 PRs abertos e apontou `9730` como próximo número livre.
   A migration de HTML, ainda local e não aplicada segundo a retomada, agora é
   `20261215223736_9730_modelo_proposta_layout_html.sql`; o espelho no baseline
   foi atualizado. Revalidar colisão antes de publicar: número não é reserva.
2. **Alta — incompatibilidade com o contrato atual de erros.**
   `lib/propostas/pdf-da-proposta.ts` devolvia falhas de HTML sem `code`,
   obrigatório no tipo `PdfDaProposta` da main atual. A rota de prévia também
   usa esse código para escolher 422 ou 500. Validação agora devolve
   `validation_failed`; falha do renderizador devolve `internal_error`.
   Testes verificam ambas as classificações.
3. **Alta — HTML abaixo do limite de bytes derruba a validação.**
   `lib/propostas/html/validar-html.ts` visitava a árvore recursivamente sem
   limite. Um HTML de 110 KB com 10 mil `div`s aninhadas reproduziu
   `RangeError: Maximum call stack size exceeded`: 1 falha e 16 casos verdes.
   A validação agora recusa profundidade superior a 128 antes da serialização.
   Mensagem com traduções EN/ES; regressão aprovada após a correção.
4. **Média — peça nova sem mapa de arquitetura.** Acrescentado
   `docs/architecture/propostas-html.architecture.json` com entrada pelo editor,
   resolução dos dados da organização, serviço isolado, prévia/envio e retorno
   ao operador. O mapa declara os limites da evidência de runtime.

## Validação executada

- Node 22, Vitest com um worker: **90 casos em 7 arquivos**, aprovados.
  Inclui validação HTML, documento, variáveis, montagem PDF e handlers de
  prévia, edição do modelo e preenchimento do documento.
- Segunda rodada: **459 casos em 6 arquivos**, aprovados. Inclui geração real
  de PDF no Mac e tentativa de JavaScript/rede local, editor React,
  contratos de imagem/portas/standalone e coerência dos mapas.
- ESLint nos quatro arquivos de código/teste alterados pela correção: exit 0.
- ESLint em todos os arquivos TS/TSX/MJS do diff de aplicação/testes:
  exit 0, sem erros e com dois avisos em linhas já presentes na upstream:
  tipo `import()` no teste do modelo e setState em efeito do editor.
- `release:conferir`: exit 0, sem escrever versão ou changelog.
- `git diff --check`: aprovado.
- `test:shell`: **não aprovado**. Parou em
  `tests/shell/update-toma-a-trava.test.sh`: `flock: command not found` no Mac.
  Não tratar os testes seguintes como executados.
- Primeira tentativa de typecheck: heap padrão de 2 GB esgotado.
  Repetição com 6 GB encerrada pelo revisor após aproximadamente dez minutos
  sem resultado; log em `/tmp/propostas-review-typecheck.log`.
  **Typecheck inconclusivo, não aprovado.** Reexecutar em ambiente com recursos
  disponíveis; ausência de diagnóstico não certifica tipos.

Os comandos usaram os CLIs do `node_modules` com Node 22; onde necessário,
`corepack pnpm` forneceu o pnpm 9.15.9. A suíte unitária inteira e o build
completo não foram executados nesta revisão.

## Aceite e limites pendentes

- Colar/enviar HTML, listar/copiar variáveis, remover HTML e usar negócio na
  prévia têm implementação; os testes dirigidos exercitam partes desses
  caminhos. Não equivalem a aceite visual da instalação completa.
- **RF-02 é parcial:** só há imagens/fontes incorporadas no HTML, dentro dos
  2 MB do documento. Upload de recursos separados, armazenamento por
  organização e teto total de 5 MB não estão implementados nesta branch.
- O HTML de exemplo do PRD não foi comparado visualmente nesta revisão.
- Não medidos: Docker completo e socket em produção; install/update do
  baseline e isolamento no banco; tela após o merge; PDF recebido por
  WhatsApp; latência de até 5 s em produção; equivalência visual entre prévia
  e envio. Docker estava indisponível (`docker.sock` ausente).
- Há evidências históricas na pasta `evidence/proposta-html`, mas elas
  antecedem este merge e não certificam o estado atual.
- Não há story ou sprint-status específico desta Fase 2 nos artefatos
  localizados; o PRD e a retomada foram usados como contrato/contexto.

## Pendências de baixa prioridade (AI-Review)

- [ ] [AI-Review][Low] Resolver o aviso de tipo `import()` em
  `app/api/v1/settings/proposal-templates/[slug]/route.test.ts:23`.
- [ ] [AI-Review][Low] Reavaliar a inicialização por sessionStorage que gera
  aviso de setState no efeito em
  `app/app/settings/tenant/proposals/modelos/[slug]/_client.tsx:92`.

## Living System Checklist

1. Entrada: `EditorDeModelo`, POST/PATCH de modelos com organização da sessão.
2. Saída: `montarPdfDaProposta` → `gerarPdfDoHtml`; prévia e envio existentes.
3. Registro: PATCH emite `proposal_template.saved`; envio guarda HTML no
   snapshot, audita `proposal.sent` e emite atividade `proposal_sent`.
4. Tela: editor de modelos, `DocumentoCanvas`, prévia PDF e timeline do envio.
5. Porta: caminho existente de Configurações → Propostas → Modelos.
6. Anti-morte: erro de geração retorna ao operador; envio continua bloqueado
   quando há campos obrigatórios pendentes. Recuperação no contêiner não provada.
7. Configuração: `layout_html` no modelo; campo vazio retorna ao layout padrão.
8. Continuidade: usa o fluxo de propostas e sua cadeia de envio já existentes;
   esta revisão não certificou jornada passando pelo agente.
9. Retorno: a pessoa confere a prévia, corrige HTML/dados e tenta novamente.
   Não há aprendizado automático do layout.
10. Mapa: `propostas-html.architecture.json`, com entrada e saída concretas.

Destino: **núcleo + infraestrutura**. O modelo opcional personaliza o módulo de
propostas já distribuído; o serviço de PDF fornece isolamento para o HTML da
organização. A operação sem HTML segue usando o renderizador existente.
