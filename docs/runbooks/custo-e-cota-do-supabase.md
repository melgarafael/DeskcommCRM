# Runbook — “meu Supabase estourou a cota”

Para quem roda o DeskcommCRM numa VPS com Supabase (em especial o **plano free**,
cuja cota de egress é de 5 GB/mês e a de log ingerido, 1 GB por ciclo — §5) e
recebeu aviso de consumo, throttling ou cobrança. Também serve para quem só quer
saber **quanto o sistema parado custa**.

**Neste runbook:** [0. Qual das três cotas estourou](#0-qual-das-três-cotas-do-plano-grátis-estourou) ·
[Antes de rodar](#antes-de-rodar--a-pasta-e-o-psql) ·
[1. Meça antes de mexer](#1-meça-antes-de-mexer) ·
[2. Os três intervalos](#2-os-três-intervalos-que-governam-o-custo-do-worker) ·
[3. O worker ocioso](#3-o-que-o-worker-ocioso-custa-hoje) ·
[4. Disco](#4-espaço-em-disco-é-outra-cota-e-ela-não-se-resolve-com-intervalo) ·
[5. Log ingestion](#5-log-ingestion-é-outra-cota--o-aviso-log-ingestion-exceeded) ·
[6. Compute](#6-quando-o-compute-nano-do-plano-grátis-não-basta) ·
[7. Se ainda não fechar](#7-se-ainda-não-fechar)

## 0. Qual das três cotas do plano grátis estourou

O plano grátis tem cinco tetos que aparecem neste runbook, e eles não se parecem em nada quando
estouram. Três são de
**recurso** — 500 MB de banco, 1 GB de storage e 50k MAU ([`docs/SETUP.md:136`](../SETUP.md)) — e dois
são de **consumo**: egress (5 GB/mês, §3) e log ingerido (1 GB por ciclo, §5). Se o sistema parou e
você não sabe qual foi, comece pela tabela; as seções seguintes medem cada uma.

| cota | o que você vê | o que aparece no log | onde medir |
|---|---|---|---|
| **Banco, 500 MB** | tela “Algo deu errado” na página que não trata a falha; escrita devolve a mensagem genérica da rota | `[leads/attachments] insert falhou` com o texto do PostgREST em `detalhe` | Settings → Usage → Database size |
| **Storage, 1 GB** | upload falha com “Erro ao subir o arquivo.”; passada a carência, o **projeto inteiro** responde 402 e login, mensagens e agente param juntos | `[conversations.media] upload failed` / `[leads/attachments] upload falhou` | Settings → Usage → Storage |
| **MAU, 50k** | login recusa com credenciais inválidas, mesmo com a senha certa | `auth.login_failed`, campo `reason`, na auditoria | Settings → Usage → Auth |
| **Egress, 5 GB/mês** | tudo responde 402 até a virada do ciclo | erros `402` nas rotas, sem motivo traduzido | Settings → Usage → Egress (§3) |
| **Log, 1 GB/ciclo** | aviso “Log Ingestion Exceeded” por e-mail e no painel; nada para na hora | — (o aviso não existe no código) | Settings → Usage → Logs Ingest (§5.1) |

O número do painel é o oficial; o resto desta seção só diz o que procurar nele.

### 0.1. Banco — 500 MB

**Não existe mensagem de “banco cheio” em lugar nenhum do CRM.** Não há ramo para disco cheio
(`53100`) nem para banco em somente leitura: o tratamento é o `if (error)` genérico de cada rota. O
erro chega cru — a rota devolve o 500 dela e manda o texto do PostgREST para o log. Medido no caminho
de escrita de anexo:

- `logger.error("[leads/attachments] insert falhou", { detalhe: insertError?.message, requestId })`
  e `fail("internal_error", "Falha ao registrar anexo no banco de dados.", 500)`, em
  `app/api/v1/leads/[id]/attachments/route.ts:242-245`;
- numa página que lê o banco, a exceção não tratada sobe até a borda de erro e a pessoa vê
  **“Algo deu errado”** — `components/feedback/SegmentError.tsx:42`.

Passada a carência, a restrição é a do §5.2 — **banco em somente leitura** e **402** em toda
requisição —, então o primeiro sintoma tende a ser o de cota de consumo, não um erro de banco cheio.
O `/api/v1/health` **já separa o 402** desde a #5460: ele sai com
`causa: "cota_do_plano_estourada"` e `runbook` apontando para ESTE documento (§0.3.1). O `429`
continua em `resposta_inesperada`, e o `reason` do 402 também — de propósito, porque `reason` é o
campo antigo que os monitores já vigiam (§0.3.1).

Meça em **Settings → Usage → Database size**. Para saber qual tabela ocupa o espaço, o ranking de §4.

### 0.2. Storage — 1 GB

Storage é a cota que derruba o sistema inteiro, e isso está medido no próprio repo:
`app/api/v1/cron/media-retention/route.ts:10-13` registra que o bucket só crescia e que, numa
instalação no grátis, isso “vira restrição 402 do projeto inteiro — login, mensagens e agente param
juntos (medido em 23/09/2026 com 1,30 GB de órfãos)”.

Antes de chegar lá, o sintoma é **upload**:

- `console.error("[conversations.media] upload failed", upErr.message)` e
  `fail("internal_error", "Erro ao subir o arquivo.", 500)` —
  `app/api/v1/conversations/[id]/media/route.ts:121-122`;
- `logger.error("[leads/attachments] upload falhou", { detalhe: uploadError.message })` e
  `fail("internal_error", "Falha ao salvar arquivo no armazenamento.", 500)` —
  `app/api/v1/leads/[id]/attachments/route.ts:220-221`.

Nenhuma das duas distingue “a cota do projeto estourou” de “o objeto é grande demais”: quem está na
tela lê a mesma frase, e a diferença só existe no log.

**Não confunda com o teto por objeto.** O bucket `whatsapp-media` aceita 50 MB por arquivo
(`supabase/baseline.sql:7495`, espelhado em `lib/messaging/media/types.ts:7`); acima disso a rota
devolve **413** com texto próprio (`app/api/v1/leads/[id]/attachments/route.ts:172`) — é recusa do
objeto, não da cota, e não afeta o resto do sistema.

Meça em **Settings → Usage → Storage**. O que o repo já apaga sozinho está em §0.4.

### 0.3. Auth — 50k MAU

`app/actions/auth/signInWithPassword.ts:76-89`: **qualquer** erro do GoTrue vira `invalid_credentials`
para quem está na tela, e o motivo real vai para a auditoria (`auth.login_failed`, campo `reason`,
com `error?.message`). Não há ramo para cota de MAU — se o GoTrue começar a recusar por causa dela, a
pessoa lê “e-mail ou senha inválidos” com a senha certa.

50 mil usuários ativos no mês é difícil de alcançar numa instalação de uma empresa: trate esta linha
como conferência no painel (**Settings → Usage → Auth**), não como primeira suspeita.

### 0.3.1. O que o `/api/v1/health` diz quando a cota estoura

Com o projeto recusando tudo por cota, o check `supabase` do `GET /api/v1/health` passa a sair
`down` com estes campos (a decisão mora em `lib/net/causa-do-supabase.ts`, `causaDaResposta`):

| campo | valor | por que |
|---|---|---|
| `status` | `down` | o health do topo vira `unhealthy` e o HTTP sai `503` |
| `causa` | `cota_do_plano_estourada` | 402 é decidido SÓ pelo status: a cota não manda corpo que a denuncie |
| `runbook` | `docs/runbooks/custo-e-cota-do-supabase.md` | é este documento; o ponteiro é campo próprio porque `error` é redigido na rota pública |
| `reason` | `resposta_inesperada` | **não mudou**: é o que já saía no 402, e é o contrato de quem monitora de fora |
| `error` | a mensagem de ação | só inteira com `?verbose=1` + segredo interno; diz Settings → Usage, qual cota e "não reinicie" |

**Não reinicie o projeto.** Ao contrário do 522/PGRST002 (§6), aqui o projeto está no ar e
respondendo — reiniciar não devolve cota, e o ciclo de cobrança não muda por isso. A ação é a da
tabela do §0: medir em **Settings → Usage**, limpar o que dá (§0.4), ou subir de plano.

### 0.4. As saídas, em ordem de custo

| ordem | saída | o que resolve | o que não resolve |
|---|---|---|---|
| 1 | **Limpar** o que o repo já poda | banco (§4.1/§4.2) e mídia de `whatsapp-media` (abaixo) | espaço não volta ao disco na hora (§4.3); não toca os outros buckets |
| 2 | **Subir de plano** | as cotas do provedor, sem mexer na instalação | não é deste repo: preço e cotas mudam no provedor (§6) |
| 3 | **Autohospedar** o Supabase | a cota deixa de existir; o custo vira a VPS | instalação nova é um comando; migração com dados é à mão, pelo [runbook de migração](migrar-para-supabase-local.md) |

**1. Limpar — custo zero, e o que exatamente sai.** O cron `data-retention` roda às 04h40
(`docker/scheduler/entrypoint.sh:198`) e poda as tabelas que crescem sozinhas; o que ele apaga e as
alavancas (`JOB_QUEUE_RETENTION_DAYS`, `AUDIT_LOG_RETENTION_DAYS`, as de telemetria de IA) estão em
§4.1 e §4.2. Para o storage há dois crons, e eles trabalham em par:

- `media-retention`, às 05h20 (`docker/scheduler/entrypoint.sh:202`), enfileira o arquivo de mensagem
  mais velho que `organizations.media_retention_days` — padrão **365** dias, piso **30**
  (`supabase/migrations/20260926200200_0432_poda_de_midia.sql:35`) — e o órfão de conversa apagada;
  a rodada enfileira até 10 mil arquivos (`app/api/v1/cron/media-retention/route.ts:39-41`);
- `storage-redaction`, a cada 5 minutos (`docker/scheduler/entrypoint.sh:65`), drena essa fila pelo
  Storage API.

**O limite dessa limpeza:** a poda de mídia só toca o bucket `whatsapp-media`
(`supabase/migrations/20260926200200_0432_poda_de_midia.sql:47`). Foto de produto, logo da marca,
base de conhecimento e anexo de nota interna ficam em outros buckets e **não** saem por esses crons —
se o seu 1 GB é feito deles, limpar não resolve, e a saída é a 2 ou a 3. E `DELETE` devolve espaço
para reuso do Postgres, não para o sistema de arquivos: o painel continua mostrando o tamanho antigo
até as linhas novas ocuparem os buracos (§4.3).

**2. Subir de plano.** O caminho medido está em §6 — o compute Nano do grátis, o Micro do plano pago
e o exemplo de preço lido na doc do Supabase. As cotas de banco, storage e MAU de cada plano pago são
do provedor, não deste repo: confira na página de preços dele antes de contar com um número.

**3. Autohospedar o Supabase.** Para instalação **nova** o caminho é o do próprio guia de setup —
`ubuntu-local-installer.sh` sobe Supabase local em Docker (PostgreSQL com `pgvector`, Auth, PostgREST,
Storage e Realtime) — `docs/SETUP.md:11-25`. Na VPS, o kit tem o modo single-server, descrito em
`.claude/skills/deskcomm-instalar/references/supabase-local.md`.

Para quem **já tem dados no Supabase da nuvem**, não rode o `install-single-server.sh` por cima
(ele grava um dono novo e roda o `install.sh`; com o schema aplicado, o `restore.sh` recusa o
backup). O passo a passo da migração com dados está em
[`docs/runbooks/migrar-para-supabase-local.md`](migrar-para-supabase-local.md): subir o Supabase
local sem o `install.sh`, trocar as chaves do `.env`, restaurar o backup, religar o CRM com o
overlay, subir os anexos que estão no Storage da nuvem e voltar atrás se algo der errado.

Ele é manual. O `backup.sh` de uma instalação na nuvem não leva os anexos (o `storage-*.tgz` só sai
de uma instalação single-server, `hostgator-setup-kit/backup.sh:132-148`), então o runbook os baixa
com o Supabase CLI e os sobe pela API do Storage local. **Não existe migração automática neste
repositório**: são passos à mão, com uma janela em que o CRM fica parado, e todo mundo precisa
entrar de novo depois (as senhas continuam).

**Qual das duas escolher, quando a 1 não bastou.** Dados que importam e pressa → plano pago: é o
caminho que não pára o sistema e não depende de uma migração à mão. Instalação nova, ou dados
que podem recomeçar, com quem aceite cuidar de backup e atualização por conta própria → single-server,
que troca a cota por trabalho de operação.

## Antes de rodar — a pasta e o `psql`

Tudo abaixo roda **na VPS, por SSH**, de dentro da pasta da instalação, e o
`psql` é o do contêiner: a VPS instalada pelo kit não traz cliente de Postgres
no host. Rode este bloco uma vez na sessão e os comandos seguintes funcionam
copiando e colando. O porquê de cada linha está em
[`rodar-sql-na-vps.md`](./rodar-sql-na-vps.md).

```bash
P="$(find /root /opt /home /var/www -maxdepth 4 -name docker-compose.prod.yml 2>/dev/null | head -1)"
if [ -n "$P" ]; then cd "$(dirname "$P")" && pwd; else echo "instalação não encontrada"; fi
psql_vps() { bash -c 'source hostgator-setup-kit/_common.sh && load_env .env && psql_run "$@"' _ "$@"; }
psql_vps -c 'select 1'   # tem de responder 1
```

## 1. Meça antes de mexer

Nenhum número deste runbook substitui a medição da sua instalação — a sua rede, o
seu volume e os seus ajustes mudam a conta. Rode isto, não confie na memória:

```bash
# O que o worker está usando AGORA (os dois intervalos que governam o custo):
docker compose -f docker-compose.prod.yml logs worker | grep 'agent-engine pronto' | tail -1

# Quem mais fala com o banco, ordenado por número de chamadas:
psql_vps -c \
  "select calls, rows, left(query, 70) as consulta
     from pg_stat_statements order by calls desc limit 10;"

# Egress real do contêiner, em duas leituras espaçadas (a coluna 2 é bytes recebidos):
docker exec $(docker compose -f docker-compose.prod.yml ps -q worker) cat /proc/net/dev | grep eth0
sleep 120
docker exec $(docker compose -f docker-compose.prod.yml ps -q worker) cat /proc/net/dev | grep eth0
```

No painel do Supabase o número oficial está em **Settings → Usage**. É ele que
vale para cobrança; `/proc/net/dev` mede o contêiner e serve para atribuir a
origem.

**Quem chama a API do Supabase, por rota e por origem.** Os comandos acima olham o
Postgres e o worker; nenhum mostra quem chama o PostgREST, o Auth e o Realtime, que é
o que enche o log (§5.3). Isso se lê no painel do Supabase, não no `psql`: abra o
[Explorer](https://supabase.com/dashboard/project/_/explorer), escolha **Run SQL**,
troque a fonte da consulta para **Logs**, escolha o intervalo de tempo e rode:

```sql
select
  log_attributes['request.path'] as rota,
  case
    when log_attributes['request.headers.x_client_info'] ilike 'deskcomm-crm/%'
      then 'servidor: chave de serviço'
    when log_attributes['request.headers.x_client_info'] ilike '%createServerClient%'
      then 'servidor: sessão de usuário'
    when log_attributes['request.headers.x_client_info'] ilike '%createBrowserClient%'
      or log_attributes['request.headers.user_agent'] ilike 'Mozilla%'
      then 'navegador'
    else 'outra'
  end as origem,
  count() as chamadas
from logs
where source = 'edge_logs'
group by rota, origem
order by chamadas desc
limit 50;
```

| origem | quem costuma ser |
|---|---|
| `servidor: chave de serviço` | crons HTTP, webhooks, rotas do app e o worker (o motor do agente de IA incluído) que usam a `service_role` pelo `createAdminClient` |
| `servidor: sessão de usuário` | o app atendendo alguém logado. **Tela aberta aparece aqui**, porque ela chama o app e é o app que chama o Supabase |
| `navegador` | o que a aba chama direto no Supabase, como o Realtime |
| `outra` | cliente que não se identifica com nenhum dos nomes acima. Inclui as ferramentas de CRM do agente de IA, cujo cliente (`lib/agent-engine/edge/crm/mcp-client.ts`) não leva nome próprio, e os scripts de `scripts/` |

A consulta conta chamadas, não bytes: use para achar a origem, e o painel de uso para o
tamanho. **Ela ainda não foi rodada contra um projeto real**: os campos foram conferidos
na documentação ([campos do `edge_logs`](https://supabase.com/docs/guides/observability/log-field-reference),
[consulta de logs com SQL](https://supabase.com/docs/guides/observability/advanced-log-filtering),
lidas em 23/12/2026). Zero linhas não prova que não houve chamada: confira a fonte e o
intervalo.

## 2. Os três intervalos que governam o custo do worker

Todos vivem no `.env`, são opcionais, e o worker imprime os valores em vigor na
linha `agent-engine pronto` do log.

| chave | default | o que faz |
|---|---|---|
| `QUEUE_POLL_INTERVAL_MS` | `2000` | **Piso da espera ociosa.** Com a fila vazia, é quanto o worker dorme entre uma consulta e a próxima; com o recuo ligado (abaixo), o valor dobra a cada rodada ociosa até o teto. Com job agendado, ele acorda no vencimento e este valor só limita a soneca. |
| `QUEUE_IDLE_MAX_INTERVAL_MS` | vazio (desligado) | **Teto do recuo com a fila vazia.** Desligado, a instalação parada consulta o banco a cada piso — 3.880 consultas em 2h19 (~28/min) medidas na issue #3688. Com `60000`, cai para ~1/min. Mensagem de cliente acorda a fila na hora; a resposta da equipe a um caso da IA e os disparos agendados pelo cron podem esperar até o teto. |
| `QUEUE_CLAIM_RETRY_INTERVAL_MS` | `250` | Ritmo do *“havia trabalho e eu não peguei”* — todas as vagas de `QUEUE_MAX_CONCURRENCY` ocupadas, ou outro turno rodando para o mesmo contato. |

**Não passe `QUEUE_POLL_INTERVAL_MS` de 10000.** A conexão ociosa do pool expira
em 10 s; acima disso cada rodada volta a pagar TCP+TLS+startup, e o intervalo
maior passa a gastar **mais** do que economiza. O worker avisa no boot se você
cruzar essa linha. Ele também não deve chegar perto de `INBOUND_DEBOUNCE_MS`
(8000), senão o laço dorme através da janela de coalescência.

O teto do recuo (`QUEUE_IDLE_MAX_INTERVAL_MS`) fica **acima** dos 10 s de
propósito e não cai na mesma regra: depois de um sono longo a rodada reconecta
(499 B medidos contra 66 B), mas 1 rodada/min a 499 B continua ~4× mais barata
que 30 rodadas/min a 66 B. O que não vale é encurtar o **piso**.

**Valor inválido não derruba o worker.** Um `.env` com `QUEUE_IDLE_MAX_INTERVAL_MS=60s`
(ou o piso com typo) cai no comportamento de hoje — teto desligado / piso 2000 —
e escreve uma linha `[env] ... inválida (...)` no log do worker, em vez de
recusar o boot: uma instalação que não sobe por causa de um knob de ritmo fica
sem atendimento, que é pior que o ritmo antigo. Teto abaixo do piso é grampeado
no piso, com aviso na linha `agent-engine pronto` — recuo espaça consulta, nunca
acelera a fila.

A conta do recuo é uma função pura e testada (`lib/agent-engine/queue/recuo.ts`):
com a fila vazia a espera **dobra** por passada (2 s, 4 s, 8 s, 16 s, 32 s, teto)
e volta ao piso **na primeira passada com trabalho** — o piso é o atraso máximo
que um job novo paga, e é o que `tests/unit/fila-recuo-simulado.test.ts` prova
com relógio dublado.

Depois de editar o `.env`:

```bash
docker compose -f docker-compose.prod.yml --env-file .env up -d worker
```

(Numa VPS com proxy reverso próprio, o `up -d` do serviço `app` leva os **dois**
arquivos de compose — ver `docs/runbooks/deploy.md`. Para o `worker` não há
labels de roteamento, então esta linha basta.)

## 3. O que o worker ocioso custa hoje

Uma instalação sem nenhum atendimento consulta a fila com **um** `select` por
rodada — não com a transação de claim inteira. Medido no protocolo do Postgres,
com a fila vazia: a consulta do relógio custa **54 B** de egress contra **638 B**
da rodada de claim que existia antes da issue #258, e é servida pelo índice
parcial `idx_job_queue_claim` (Index Only Scan, 1 buffer, 0,010 ms com 50 mil
linhas na tabela — não degrada com o histórico).

O worker **não é a única origem** de consumo. O contêiner `scheduler` dispara os
crons HTTP do app, e cada um deles fala com o PostgREST; numa instalação parada
isso costuma ser a maior parte do que sobra. Se o seu número não fechar depois de
ajustar os intervalos, meça o `app` separadamente antes de mexer em mais nada.

**O backup (`backup.sh`) também conta no egress.** O `pg_dump` lê o banco
inteiro a cada rodada, pela conexão de banco do `.env`. O kit recomenda rodar
**todo dia** e esse continua sendo o padrão: backup é a rede de segurança do seu
dado. Para saber quanto ele custa no seu caso, olhe no dia seguinte em
**Settings → Usage → Egress**, na linha **Shared Pooler**. Na única medição que
temos (#2235, banco de ~160 MB), essa linha foi **1%** do egress do dia de pico;
o grosso era PostgREST, Auth e Realtime, isto é, telas abertas. Se no seu painel
o backup pesar, passe o cron para semanal (`0 3 * * 0`): o `update.sh` já faz um
backup antes de cada atualização.

## 4. Espaço em disco é outra cota (e ela não se resolve com intervalo)

O plano free também limita o **banco** (500 MB), e `job_queue`, `api_audit_log`
e as tabelas que a IA grava a cada turno (§4.2) crescem sem ninguém escrever
nelas de propósito. Se o seu aperto for de espaço e não de tráfego, comece
medindo — o ranking abaixo diz qual delas (se alguma) é o seu problema:

```bash
psql_vps -c \
  "select relname, pg_size_pretty(pg_total_relation_size(c.oid)) as tamanho
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r'
    order by pg_total_relation_size(c.oid) desc limit 10;"
```

### 4.1. Quem poda, e quando

O cron **`data-retention`** roda uma vez por dia (04h40, `docker/scheduler/entrypoint.sh`)
e apaga **em lotes** — nunca num DELETE só, que travaria a tabela pelo tempo
inteiro da varredura. O que ele apagou na última rodada:

```bash
psql_vps -c \
  "select created_at, metadata from api_audit_log
    where action = 'retention.sweep_run' order by created_at desc limit 5;"
```

Linha nenhuma quer dizer uma de duas coisas, e elas são diferentes: ou não havia
nada vencido para apagar (o normal), ou o cron não está rodando. Para separar:

```bash
docker compose -f docker-compose.prod.yml exec scheduler crontab -l | grep data-retention
docker compose -f docker-compose.prod.yml exec app \
  curl -fsS -H "Authorization: Bearer $INTERNAL_SECRET" \
  http://localhost:3000/api/v1/cron/data-retention
```

A resposta do `curl` traz um campo `*_tem_resto` por tabela podada
(`fila_tem_resto`, `auditoria_tem_resto`, `telemetria_de_ia_tem_resto`,
`ritmo_de_envio_tem_resto`, `copias_enviadas_tem_resto`, `checkpoints_tem_resto`
e os demais). **`true` em qualquer um significa que o teto por invocação foi atingido e sobrou trabalho para a rodada
seguinte** — normal na primeira poda de uma instalação antiga, e nada a fazer
além de esperar (ou disparar o `curl` acima algumas vezes).

Os tokens temporários que o agente cria a cada execução saem um dia depois de vencer.
Ficam os que a auditoria ou outro registro ainda cita (`tokens_temporarios_mantidos`),
para não perder quem fez o quê; eles saem depois que a auditoria vence.

### 4.2. As alavancas, e o que cada uma custa

Todas são opcionais e vivem no `.env`; os defaults funcionam sem editar nada.

| chave | default | o que faz |
|---|---|---|
| `JOB_QUEUE_RETENTION_DAYS` | `90` | Idade a partir da qual um job **terminal** (`done`/`failed`/`dead`) é apagado. Piso de **7** dias. |
| `AUDIT_LOG_RETENTION_DAYS` | `1825` (5 anos) | Idade a partir da qual uma linha de auditoria é expurgada. Piso de **90** dias. |

O que a poda da fila **nunca** toca: job `pending` (trabalho que ainda vai sair)
e `running` (com um worker agora), qualquer que seja a idade; e job `dead` cujo
aviso na Central ainda está **aberto** — esse tem dono, que é a pessoa que ainda
não olhou. Apagar um job leva junto, por FK, as linhas de `send_ledger` e
`before_send_traces` daquele run: um lead que não é contatado há mais que a
retenção volta a receber o aviso de "sou um assistente virtual", e o gate LGPD
volta a exigir base legal no primeiro toque de prospecção — os dois erram para o
lado de proteger a mais.

As tabelas que a IA grava a cada turno (migration 0587) têm alavanca própria, no
mesmo cron e com o piso também dentro do banco:

| chave | default | o que faz |
|---|---|---|
| `AI_TELEMETRY_RETENTION_DAYS` | `400` | `llm_calls`, `metrics`, `skill_activations`, `ai_router_decisions` e o traço do turno (`agent_turn_traces`, 9021). Piso de **100** dias. |
| `PACING_LEDGER_RETENTION_DAYS` | `2` | `pacing_ledger`. Piso de **2**; o último envio de cada número nunca sai. |
| `OUTBOUND_COPIES_RETENTION_DAYS` | `30` | `outbound_copies`. Piso de **7**; as últimas que o anti-repetição compara nunca saem. |
| `LEAD_CHECKPOINT_RETENTION_DAYS` | `180` | `lead_checkpoints` já superados. Piso de **30**; o vigente de cada atendimento nunca sai. |

O traço do turno tem um [leitor técnico pela API](../specs/leitor-tecnico-do-traco-do-turno.md), restrito a gerentes da organização. Ele explicita o limite consultável e projeta recibos sem mensagens livres de erro. É uma entrega parcial: a tela permanece na issue #3201; uma lista vazia não prova que houve expurgo.

`event_log` não tem poda de LINHA, de propósito: é o livro-razão que impede os
gatilhos de tempo de reenviarem WhatsApp. O conteúdo do evento já processado,
sim: aos 14 dias, sem variável de ambiente, as chaves de conteúdo saem do
`payload` e ficam as que os gatilhos conferem. Para ver a lista em vigor:
`grep -n 'v_chaves text' supabase/baseline.sql | tail -1`.

O piso do audit não é sugestão de estilo: ele mora **dentro** de
`fn_expurgar_auditoria_vencida`, então nem quem tem a chave de serviço apaga
rastro com menos de 90 dias por esse caminho. A função não aceita organização,
ator, ação nem id — só idade.

Depois de mudar qualquer uma delas:

```bash
docker compose -f docker-compose.prod.yml --env-file .env up -d app scheduler
```

### 4.3. Apagou e o banco não encolheu

Esperado. `DELETE` devolve o espaço para **reuso do Postgres**, não para o
sistema de arquivos — o painel do Supabase segue mostrando o tamanho antigo até
as linhas novas ocuparem os buracos. O cron **não** roda `VACUUM FULL` de
propósito: ele trava a tabela e exige o dobro do tamanho em disco livre, e fazer
isso sozinho de madrugada num banco de cliente é pior que a cota apertada. Se
você precisa do espaço de volta AGORA e aceita a janela de indisponibilidade
daquela tabela, rode para cada tabela que o ranking de §4 apontou (por exemplo
`job_queue`, `api_audit_log`, `llm_calls`, `metrics`, `pacing_ledger`), uma de
cada vez:

```bash
psql_vps -c "vacuum (full, analyze) public.<tabela>;"
```

Quanto está morto e ainda não foi reaproveitado, antes de decidir:

```bash
psql_vps -c \
  "select relname, n_live_tup, n_dead_tup, last_autovacuum
     from pg_stat_user_tables
    where relname in ('job_queue','api_audit_log','send_ledger','before_send_traces');"
```

## 5. Log ingestion é outra cota — o aviso “Log Ingestion Exceeded”

Se o aviso que chegou no e-mail de cobrança ou no banner do painel diz **“Log
Ingestion Exceeded”**, o aperto não é egress (§3) nem disco (§4): é o **volume de
log** que o Supabase ingeriu no ciclo. É a cota que estoura com o sistema
parado — e a que quase ninguém procura, porque o texto do aviso não aparece em
lugar nenhum do sistema.

### 5.1. O que a cota é

No plano free a cota incluída é de **1 GB de log ingerido por ciclo**, e o
excedente **não é cobrado**: a linha do free na tabela de preços é “Not billed”, e
o caminho para quem passa do teto é a restrição do §5.2, não a fatura
([*Manage Logs Ingest usage*](https://supabase.com/docs/guides/platform/manage-your-usage/logs-ingest),
lida em 06/11/2026).

O que conta é o que o Supabase **ingere** de todos os serviços do projeto —
Postgres, API gateway, Auth, Storage, Realtime, Edge Functions —, medido por byte.
Não é o que o seu contêiner escreve no `docker logs`. O número oficial está em
**Settings → Usage**, na linha “Logs Ingest”.

**A cobrança deste item ainda não começou.** A mesma página avisa que há uma
carência até o início de 2027 antes de a fatura valer, e o painel de uma
instalação no free mostra o mesmo texto (“Billing starts after the grace period
ends in early 2027”). Ou seja: a cota existe e é ela que dispara o aviso, mas o
excedente hoje não vira dinheiro — e isso muda sozinho. Confira a data na página
antes de contar com a carência.

E a restrição também ainda não vale para este item: a nota do lançamento da
cobrança de log diz que, por enquanto, os limites não são aplicados (“limits are
not yet enforced”, [*changelog 50925*](https://supabase.com/changelog/50925-logs-usage-based-pricing),
lida em 18/11/2026). O caminho do §5.2 — inclusive o segundo estouro sem
carência — passa a valer para o log quando o Supabase começar a aplicá-los.

### 5.2. O que o aviso significa, e por que a segunda vez é pior

O aviso não corta nada na hora. O caminho tem ordem, e a ordem é a informação:

| passo | o que acontece |
|---|---|
| 1. aviso | notificação no e-mail de cobrança da organização; o consumo acima da cota aparece no painel de uso |
| 2. carência | período antes de qualquer restrição — é a janela para corrigir sem queda |
| 3. Fair Use Policy | passada a carência, a restrição vem por serviço: **projeto pausado**, **banco em somente leitura**, novos projetos bloqueados e **402** para toda requisição à API. Vale para todos os projetos da organização |

**O segundo estouro não tem carência.** Depois que a carência termina, o painel
continua mostrando o aviso mesmo se o consumo voltar para baixo — é o registro de
que a organização já estourou. Estourando de novo, a restrição entra **sem** nova
carência; o aviso só some depois de vários ciclos abaixo do teto. A restrição por
cota cai sozinha quando a cota se renova no início do ciclo seguinte (com um
atraso curto depois da virada) ou na hora, se a organização passa para um plano
pago. ([*Billing FAQ — Fair Use Policy*](https://supabase.com/docs/guides/platform/billing-faq#fair-use-policy),
lida em 06/11/2026)

### 5.3. O que consome

O log cresce com o **número de chamadas**, não com o tamanho da resposta: cada
requisição que chega ao PostgREST, ao Auth e ao Realtime vira linha ingerida.
Duas medições do projeto, em instalações diferentes:

- **#2235** — um ciclo fechou com **99 GB contra o 1 GB do free**: pico de
  ~15 GB/dia entre 12 e 17/09 e, depois, **~0,3–0,5 GB/dia** em regime, sem
  ninguém mexer no sistema.
- **#4103** (relato da comunidade, 01–05/11) — **0,74 GB de 1 GB em cinco dias**,
  entre ~100 e ~164 MB por dia, numa instalação do kit com pouco volume de
  atendimento.

O que produz essas chamadas:

- **Cron duplicado.** O `event-log-drain` era chamado pelo contêiner `scheduler`
  (de minuto em minuto) **e** pelo crontab do host que o kit provisiona; na
  **#2235**, ~62% das chamadas `service_role` ao PostgREST eram da `event_log`.
  Desde a #2235 a linha do host é **vigia**: roda de 15 em 15 minutos e só
  dispara o dreno quando o contêiner `scheduler` desta instalação não está de pé
  (`hostgator-setup-kit/drain-watchdog.sh`). Instalação saudável: ~4 chamadas por
  hora em vez de 60, e a redundância continua existindo para o dia em que o
  scheduler cair. Se o seu número não caiu, confira as DUAS entradas antes de
  acusar o worker:

  ```bash
  docker compose -f docker-compose.prod.yml exec scheduler crontab -l | grep event-log-drain   # a linha de 1 min
  crontab -l | grep event-log-drain                                                             # a do host
  ```

  Uma linha de minuto no crontab do **host** é instalação anterior a este
  conserto: rode o `update.sh` (ele regrava a linha como vigia) ou troque a
  cadência à mão para `*/15`.
- **Painel aberto.** Telas com refetch de 5 s (painel de atualização, detalhe do
  compromisso, revisão de resposta) chamam PostgREST e `getUser` em laço: na
  **#2235**, ~264 req/min com abas abertas contra ~85–91/min com todas fechadas.
  Aba esquecida é chamada que continua com ninguém usando o sistema.

**A fila ociosa não está nessa lista.** A consulta dela vai direto ao Postgres pelo pool
`pg` (`faltaParaOProximoJob`, em `lib/agent-engine/queue/queue.ts`), sem passar pelo
PostgREST. Ligar o recuo da §2 alivia o banco e o Shared Pooler; no log ingerido e no
egress do PostgREST o efeito esperado é pequeno. É o que mediu **uma** instalação no
plano grátis, com um dia completo depois de ligar `60000`
([#3878](https://github.com/melgarafael/DeskcommCRM/issues/3878#issuecomment-7995067412)):

| por dia | antes | depois |
|---|---|---|
| consulta da fila | ~40,2 mil | ~1,4 mil (−96%) |
| egress do Shared Pooler | 19,5 a 20,1 MB | 18,4 MB |
| egress do PostgREST | 124 a 139 MB | 147 MB |
| log ingerido | ~170 a 190 MB | ~190 MB |

### 5.4. O que fazer — e o que não resolve

Meça antes, com a consulta por rota e origem da §1, e ataque a origem que ela apontar:

- Confira o `event-log-drain` no contêiner e no crontab do host (§5.3).
- Feche as abas do painel que ficam abertas o dia inteiro — o intervalo de refetch
  é do produto, não do `.env`.
- Espere **um ou dois dias** e olhe a tendência no painel de uso e no Logs
  Explorer antes de concluir: o volume varia de dia para dia, e uma leitura
  isolada engana (é o mesmo conselho da doc oficial).

**O que ajuda pouco nesta cota:** o recuo da fila (`QUEUE_IDLE_MAX_INTERVAL_MS=60000`
no `.env` e `up -d worker`, §2). Vale ligar pelo banco e pelo Shared Pooler, mas não
espere que ele sozinho tire a instalação do estouro de log (§5.3).

**O que não resolve:** ajustar a retenção ou rodar `VACUUM` (§4) não muda uma
linha de log ingerido — é outra cota, e nenhuma tabela encolhe por causa dela.
Também não basta pausar o projeto para “limpar” o consumo: pausar ou apagar para
de acumular, mas o que já foi ingerido no ciclo continua contando até a virada.

## 6. Quando o compute Nano do plano grátis não basta

O sintoma não é lentidão, é indisponibilidade: o projeto fica fora do ar **sem ninguém usando**, toda chamada a
`/rest/v1` responde `522` ou `503 PGRST002`, e o `/api/v1/health` diz `supabase: down` com
`reason: projeto_indisponivel`.

**O que foi medido, e em quantas instalações.** Uma instalação, em 29/10, no compute Nano (0,5 GB): ~6 h fora do ar,
que só voltou com *Restart project*. O schema tinha 213 tabelas, 584 funções, 684 policies, 759 índices e 222
triggers; a introspecção do schema cache do PostgREST leva ~722 ms com o banco saudável, contra o `statement_timeout`
de 8 s do papel `authenticator`. Naquela instalação, a Nano entrou em swap, esgotou o *Disk IO Budget*, e essa
consulta passou do teto: o cache se perdeu e o PostgREST ficou em laço. **Não está medido** se a Nano falha assim
em toda instalação: o plano grátis continua sendo o caminho documentado de instalação.

**Um segundo caso, relatado (dezembro de 2026, PR #7389).** Numa instalação de pequeno negócio no Nano, a memória
chegou a 78%, as consultas davam tempo esgotado e a tela de login não respondia; o painel do Supabase mostrava o
projeto como "Unhealthy". O *Restart project* devolveu o serviço, mas a memória voltou a 76% em poucas horas. A
troca para o Micro era o passo seguinte e ainda não foi testada nesse caso. O relato não traz os sinais que fecharam
o diagnóstico de 29/10 (`522`/`PGRST002`, swap, *Disk IO Budget* esgotado): são sintomas parecidos, não um segundo
caso medido do mesmo mecanismo.

**Se acontecer com você:** *Restart project* devolve o serviço. Se voltar a cair parado, subir o compute para
**Micro (1 GB)** é o próximo passo a testar: dá o dobro de memória à introspecção. **Não está medido que resolva:**
na instalação medida (29/10), quem devolveu o serviço foi o *Restart project*. Antes de trocar, confirme que é este ramo e não o
replay do gateway: `postgrest-replay-do-gateway.md` (seção "Outro ramo: falta de memória/IO") e
`supabase-sem-memoria-no-free.md`.

**Micro só existe em plano pago, e assinar não troca o compute.** O plano grátis roda o Nano e o Micro é dos planos
pagos, então este passo são dois atos: assinar um plano pago e depois trocar o compute do projeto. O projeto que veio
do grátis pode continuar no Nano (0,5 GB) dentro do plano pago, cobrado pelo preço do Micro, até você trocar. O
Supabase não troca sozinho porque a troca causa uma queda, em geral de menos de 2 minutos segundo a doc
([*Compute and Disk*](https://supabase.com/docs/guides/platform/compute-and-disk)).

O plano e os US$ 10/mês em créditos de compute são da organização, não de cada projeto: o crédito cobre um projeto no
Micro, e cada projeto a mais soma o compute dele. **Exemplo lido na doc oficial em 05/11/2026**, não orçamento: Pro
US$ 25/mês + Micro US$ 0,01344/h (~US$ 10/mês) − US$ 10 de crédito ≈ **US$ 25/mês** com um projeto; com dois projetos
no Micro, ≈ **US$ 35/mês**. Preço e crédito mudam; confira os valores e o que o crédito cobre em
<https://supabase.com/docs/guides/platform/manage-your-usage/compute> antes de trocar o compute.

## 7. Se ainda não fechar

Abra uma issue com: a saída dos comandos e da consulta da seção 1, a janela de tempo que
elas cobrem, e o painel **Usage** do Supabase no mesmo período. Medição sem a
janela declarada não compara — foi a única lacuna que a issue #258 deixou em
aberto.
