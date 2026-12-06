# Evidência de segurança — recuperação da ingestão

## Resultado observado

Em 06/12/2026, **288 testes passaram em 17 arquivos**, com um worker e Node.js 22.
O resultado bruto do Vitest indicou `success: true`, zero falhas e saída zero.
O lint dos cinco arquivos TypeScript alterados na revisão saiu com zero e sem
mensagens. A evidência agregada está em [ingestao-waha.json](./ingestao-waha.json):
comando, opções de execução, contagens por arquivo, casos principais e SHA-256 das fontes medidas.

Os hashes identificam os bytes da worktree que foram testados antes do commit.
A base é `0e2c123efc4792c0a8fa60e623e185cef40f3928`. O artefato não usa o próprio
hash ou o hash do commit que o contém, evitando uma referência circular.

## Fronteiras exercitadas

| Fronteira | Prova |
| --- | --- |
| Autenticação antes do arquivo recuperável | Nas duas rotas reais, ausência de assinatura exigida, assinatura incorreta, corpo adulterado e ausência de segredo retornam 401, sem arquivar/ingerir/despachar. O replay permanece vazio. |
| Organização confiável | Na rota por token, outra organização declarada no corpo não muda a organização da sessão autenticada. O controle positivo chega à falha injetada depois do INSERT e recupera uma vez. |
| Escopo da retomada | Marcador durável de outra organização ou sessão não autoriza retomar. |
| Idempotência | A mesma mensagem interrompida é recuperada uma vez; despacho já persistido impede repeti-lo. |
| Continuidade humana | Resposta humana posterior impede reabrir o turno antigo. O teste próprio de Assumir exercita a interrupção no worker, separadamente. |
| Falha de persistência | Falha transitória produz pedido de reentrega; não é anunciada como processamento concluído. |
| Configuração da instalação | O módulo real de ambiente recusa booleanos inválidos e datas de corte ambíguas ou impossíveis; defaults preservam instalações existentes. |

**Política de assinatura:** os casos sem assinatura têm a exigência habilitada
na configuração da instalação e no ambiente. O padrão do produto continua
permitindo entrada sem assinatura quando essa exigência está desligada,
registrando `valid_signature=false`. Assinatura presente inválida é recusada.
Esta contribuição não altera essa política nem amplia permissões.

## Como reproduzir e como o CI reprova

O JSON contém a seleção completa. O recorte integrado pode ser reproduzido com:

```bash
corepack pnpm exec vitest run tests/unit/recuperacao-waha-atravessa-a-ingestao.test.ts tests/unit/env-ingestao-waha.test.ts --maxWorkers=1
```

Ambos são alcançados pelo projeto `produto` em `vitest.config.ts` e pelo comando
`pnpm test:unit --project produto --shard=${{ matrix.parte }}/8` de
`.github/workflows/ci.yml`. O job agregado `verify` exige `success` de todas as
partes; parte ignorada ou cancelada não aprova. Não foi criado caminho especial
para deixar estes testes fora do gate.

Este relatório é **regressão focada com resultado de aprovação/reprovação**.
Não é um scanner de vulnerabilidades nem uma aprovação completa do CI. A falta
de permissão do aplicativo ECC para publicar Checks depende de quem administra
o aplicativo; esta mudança não tenta modificar ou contornar essa permissão.
O resultado do CI do novo PR precisa ser conferido depois da publicação.

## Conexões no sistema

As entradas são as duas rotas WAHA com resolução da sessão e autenticação antes
do arquivo. A recuperação usa `webhook_events_log`, passa por
`retomarPosEntradaWaha` e chega ao evento `ai_agent.dispatch_requested`.
`messages` alimenta a Inbox existente em `/app/inbox`; esgotar tentativas usa
`agent_inbox_items`, que alimenta a Central em `/app/ai/inbox`.

O mapa `docs/architecture/agent-turn.workflow.json` já descreve
entrada → ingestão → `event_log` → turno; a Central possui o mapa
`docs/architecture/central-avisos.architecture.json`. Não há tela nova.
Os knobs são da instalação, declarados em `.env.example` e validados em
`lib/env.ts`. O retry e o aviso de desistência são o mecanismo de recuperação;
o código não transforma erro persistente em silêncio nem em reenvio ilimitado.
Destino: núcleo, por pertencer à identidade, autorização e ingestão comum dos
canais. Nenhuma extensão precisa ser ativada para o caminho padrão funcionar.

## Limites da evidência

O banco da cadeia integrada é um dublê que armazena linhas e executa filtros;
auditoria e ativação de outros workers também são substituídas. Isso não prova
SQL/RLS, triggers, baseline completo, envio real de WhatsApp, modelo, interface,
queda física de processo ou retorno após uma hora. A validação de ambiente foi
medida pelo import real do módulo, sem subir contêiner. A rodada é direcionada,
com o alcance descrito caso a caso; os demais gates continuam necessários.


## Controle negativo

Depois do commit de código, desativar temporariamente somente a recusa HMAC da
rota global fez **um caso executado falhar**, como previsto: a resposta passou a
503 da falha injetada no despacho, onde o teste exigia 401. Os outros 14 casos
ficaram fora pelo filtro. Restaurar os bytes originais fez o mesmo caso passar
(saída zero), com os 14 restantes ainda fora pelo filtro. O SHA-256 antes e
depois é idêntico, e a árvore ficou limpa após a restauração. Esse controle
pontual está registrado no JSON e não aumenta a contagem da rodada de 288.
