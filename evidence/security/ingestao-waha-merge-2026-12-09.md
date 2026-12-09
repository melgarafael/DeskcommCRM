# Evidência da integração da ingestão com a main — 09/12/2026

## Qual árvore foi medida

A recuperação do PR #5761, no head público `605a212beb52a3c4a5050b8c67d7317aa265e26f`,
foi integrada por merge normal à main `372da285844473469b8b724b75cef98b2466cd11`.
O commit local de código é `284e0c2ec761e3afdc97c764354619caf5b04b1e`, com esses dois pais,
e sua árvore é `5ca65e685be3272fb889e46decc2147839636bff`.

Não foi necessária resolução manual de código. Foram preservados o filtro de organização
na atualização de tentativas do replay, o reconhecimento de ecos de convite, o nome dos
arquivos recebidos em grupos e o contrato de `PROXY_ECHO_URL`. A contenção continua
opcional e desligada por padrão. O fragmento de versão foi mantido para o ajuste que o
mantenedor assumiu no PR.

## Resultados locais desta integração

**326 testes passaram em 20 arquivos**, sem falhas nem casos ignorados, com saída zero.
A execução usou Node.js 22, um worker e limite de heap de 1536 MB, em uma worktree sem
arquivos de ambiente da instalação. Os valores de aplicação eram sintéticos.

O recorte anterior de 17 arquivos foi acompanhado pelos testes de eco de convite (2),
grupos (23) e cliente admin com filtro de tenant (13). Isso mede a combinação dos dois
lados do merge. O ESLint dos 15 arquivos TypeScript do PR passou sem avisos; `lint:channels`
e `git diff --check` contra a main incorporada também terminaram com saída zero.

A seleção completa, as contagens por arquivo, os comandos e os hashes SHA-256 das fontes
estão em [ingestao-waha-merge-2026-12-09.json](./ingestao-waha-merge-2026-12-09.json).
O lockfile da árvore medida é idêntico ao lockfile da instalação de dependências usada.
O único acréscimo ao `package.json` vindo da main é um script; não mudou versões.

## Controle negativo do filtro de organização

Depois de commitar o merge de código, foi retirada temporariamente somente a chamada
`.eq("organization_id", linha.organization_id)` do update das tentativas do replay.
A previsão era um caso vermelho. O caso R3 de
`tests/unit/admin-client-exige-filtro-de-tenant.test.ts` falhou exatamente nessa cadeia de
`webhook_events_log`: **1 falha, 12 casos fora do filtro, saída 1**.

Restaurar os bytes originais fez o mesmo caso passar: **1 aprovado, 12 fora do filtro,
saída 0**. Os SHA-256 antes e depois são idênticos, e todos os hashes da rodada de 326
foram conferidos após a restauração. Apenas o caso selecionado foi repetido nessa etapa.
Esta prova mede a cerca estrutural R3; não substitui isolamento contra Postgres real.

## CI histórico e validação ainda necessária

Os artefatos [ingestao-waha.md](./ingestao-waha.md) e
[ingestao-waha.json](./ingestao-waha.json) continuam identificando a rodada local de
**06/12/2026**. Os resultados de CI abaixo pertencem exclusivamente ao head `605a212…`:

- [CI: verify e invariants](https://github.com/melgarafael/DeskcommCRM/actions/runs/47696196859): aprovado.
- [E2E](https://github.com/melgarafael/DeskcommCRM/actions/runs/47696196884): aprovado.
- [Build e tamanho](https://github.com/melgarafael/DeskcommCRM/actions/runs/47696196897): aprovado.
- [Imagens](https://github.com/melgarafael/DeskcommCRM/actions/runs/47696196888): aprovado.

**Esses resultados históricos não validam o novo merge.** Na produção deste relatório,
os gates do novo head ainda não tinham sido medidos. A suíte do produto e as cercas são
incluídas pelo workflow existente; nenhum teste foi retirado do CI ou de seu gate.

## Limites e interpretação

Esta rodada é regressão focada, não execução da suíte inteira nem scanner de
vulnerabilidades. Não foram executados typecheck global, build, invariantes com Postgres,
E2E, WAHA real, envio externo, tela, modelo de IA ou encerramento físico do processo.
A cadeia integrada usa banco em memória com filtros e dublês nas dependências externas.
A validação das variáveis importa o módulo real, sem subir contêiner.

A política de assinatura permanece a mesma: sem assinatura, a recusa depende da exigência
habilitada; assinatura presente inválida é recusada. O replay continua respeitando os
limites de organização, sessão, idempotência e intervenção humana exercitados pelo recorte.
As conexões com Inbox, Central e o evento de despacho são as descritas no relatório
original; a integração não introduz nova superfície ou configuração.
