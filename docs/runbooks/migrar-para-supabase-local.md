# Runbook — migrar do Supabase da nuvem para o Supabase na mesma VPS

Para quem já tem o DeskcommCRM **em produção com o Supabase da nuvem** (com usuários, leads,
conversas, agentes, fluxos e anexos) e quer passar para o Supabase **na mesma VPS** (o modo
single-server) **sem perder os dados**. A razão mais comum é a cota do plano grátis
([`custo-e-cota-do-supabase.md`](custo-e-cota-do-supabase.md), §0.4, saída 3).

O que este runbook **não** é: instalação nova. Para instalação do zero, o caminho é um comando só,
o `install-single-server.sh` ([`.agents/skills/deskcomm-instalar/references/supabase-local.md`](../../.agents/skills/deskcomm-instalar/references/supabase-local.md)).
**Não rode o `install-single-server.sh` numa instalação com dados**: ele termina sempre no
`install.sh --yes`, que grava um dono novo e aplica o schema. Com o schema aplicado, o `restore.sh`
recusa o backup, porque só restaura em banco vazio (`hostgator-setup-kit/restore.sh:74-98`: conta
as tabelas de `public` e para se houver alguma).

Não existe script que faça esta migração: os passos abaixo são feitos à mão, com as funções que o
kit já tem. Cada passo diz o que conferir antes de seguir.

> **Provado em 22/12/2026 numa VPS de teste, com uma origem substituta.** No lugar do projeto da
> nuvem entrou um Supabase autohospedado na mesma VPS, com o login e o Storage numa versão mais
> nova que a do kit (GoTrue v2.200.0 e Storage v1.112.8, contra v2.196.0 e v1.74.0). Ele tinha
> dono, um segundo usuário, 25 leads, 25 conversas, 28 mensagens e 4 anexos. Os blocos abaixo foram
> colados no terminal como estão nos passos 0, 1.1, 1.3, 1.4, 2, 3, 4 (com um dump de cada versão),
> 5 (o `update.sh --force --to` e a alternativa `dc up -d`), 6, 7, 8 e no
> [recomeço](#recomeçar-só-o-supabase-local). No fim, todas as contagens bateram com as da origem,
> os 4 anexos voltaram com o mesmo sha256, o dono e o segundo usuário entraram pela API de login do
> Supabase local e o `/api/v1/health` respondeu saudável. A execução trouxe três correções:
> o [reparo de `auth.identities`](#41-conferir-os-vínculos-de-login) depois do restore, a
> conferência de arquivo no passo 7 e o recomeço em dois blocos. O laço dessa conferência foi
> escrito depois da prova: ele faz o mesmo pedido que, na prova, baixou cada arquivo e conferiu o
> sha256, mas não foi colado como está.
>
> **⚠ Este roteiro ainda não foi executado de ponta a ponta contra um projeto da nuvem.**
> Continua sem prova:
>
> - os comandos de Storage da CLI (passos 1.2 e 1.5) contra a nuvem. Os anexos da prova saíram por
>   um script que baixa pela API do Storage, e da CLI só foi lida a ajuda das versões 2.120.0 e 3.7.0;
> - um dump tirado **da nuvem**: a versão do Postgres de lá, os papéis e donos de objeto que só
>   existem lá, as extensões, e uma distância de versão do login maior que a medida;
> - o acesso por `https://<domínio>` (Caddy com certificado de verdade), a entrada pela tela do CRM
>   e o WhatsApp. A prova falou com o Supabase pela rede interna da VPS;
> - o ramo `REVERSE_PROXY=traefik` do passo 2;
> - o tempo da janela de manutenção com um banco de tamanho real (o da prova tinha 580 KB).
>
> Por isso, **não apague o projeto da nuvem** até o passo 7 conferir tudo e a equipe trabalhar uns
> dias no Supabase local: enquanto ele existir, o passo 8 volta sem perder nada. Se você rodou este
> roteiro, conte na issue [#5433](https://github.com/melgarafael/DeskcommCRM/issues/5433) o que
> funcionou e o que não.

**Neste runbook:** [0. Antes de começar](#0-antes-de-começar) ·
[1. Backup e cópia dos anexos da nuvem](#1-backup-e-cópia-dos-anexos-da-nuvem) ·
[2. Subir o Supabase local sem o install.sh](#2-subir-o-supabase-local-sem-o-installsh) ·
[3. Trocar as chaves no .env](#3-trocar-as-chaves-no-env) ·
[4. Restaurar o banco](#4-restaurar-o-banco-no-supabase-local) ·
[5. Religar o CRM com o overlay](#5-religar-o-crm-com-o-overlay) ·
[6. Subir os anexos](#6-subir-os-anexos-para-o-storage-local) ·
[7. Conferir](#7-conferir) ·
[8. Voltar atrás](#8-voltar-atrás) ·
[9. Depois de migrar](#9-depois-de-migrar)

## 0. Antes de começar

Todos os comandos rodam como o usuário que instalou, **dentro da pasta do clone** (a que tem o
`.env` e o `docker-compose.prod.yml`).

Vários blocos começam com a mesma linha, que carrega as funções do kit (`dc`, `dc_supabase`,
`set_env_var`…) no seu terminal:

```bash
source hostgator-setup-kit/_common.sh; set +euo pipefail; PROJECT_DIR=$PWD; load_env .env
```

O `set +euo pipefail` não é enfeite: o `_common.sh` liga `set -euo pipefail`, e num terminal
interativo isso faz o primeiro comando que falhar (um `grep` sem resultado, por exemplo) **fechar
a sessão SSH**.

```bash
uname -m; nproc; free -m; df -h /
command -v docker jq curl openssl file
git describe --tags --exact-match HEAD      # a versão instalada; anote
grep -E '^(REVERSE_PROXY|SINGLE_SERVER|SUPABASE_DB_ADMIN_URL|SUPABASE_DOCKER_NETWORK|SUPABASE_SSL_ROOT_CERT)=' .env
ss -tlnp | grep -E ':(80|443|8000) '
```

- **Memória e disco:** os mesmos de uma instalação single-server — o instalador recusa abaixo de
  ~4 GB de RAM e recomenda 8 GB; conte uns 40 GB livres **mais** o tamanho do banco e dos anexos
  duas vezes (o backup e a cópia). Ver "Antes de instalar" em `supabase-local.md`.
- **Versão:** `git describe` tem de responder uma tag (`v1.125.0`, por exemplo). Sem tag, rode antes
  `bash hostgator-setup-kit/update.sh` para a instalação ficar numa versão publicada.
- **Proxy:** `REVERSE_PROXY=cloudflared` não combina com o single-server (quem publica as APIs do
  Supabase é o Caddy). Com Traefik da hospedagem (`REVERSE_PROXY=traefik`), o passo 2 grava as
  chaves a mais no `.env` do Supabase, como o `hostgator-setup-kit/install-single-server.sh`.
- **Porta 8000 ocupada:** escolha outra (por exemplo 8001) e use-a no passo 2.
- **Janela de manutenção:** do passo 1.3 ao passo 5 o CRM fica **parado** (ninguém entra, o agente
  não responde). Avise a equipe. O tempo depende do tamanho do banco e dos anexos; não foi
  cronometrado.
- **O que muda para quem usa:** todo mundo precisa **entrar de novo** (as sessões caem, porque o
  segredo que assina o login é outro); as **senhas continuam** as mesmas (elas vão no dump, em
  `auth.users`). Quem usava login social configurado no painel do Supabase (Google etc.) perde esse
  botão até ele ser configurado no Supabase local.
- **Cota já estourada:** o `pg_dump` e o download dos anexos contam no egress do projeto da nuvem.
  Se o projeto já está restrito (responde 402), o backup do passo 1 pode falhar — nesse caso, suba
  o plano por um mês para conseguir migrar.

## 1. Backup e cópia dos anexos da nuvem

### 1.1. Guarde o `.env` atual

É ele que leva você de volta (passo 8):

```bash
( umask 077; cp .env .env.nuvem )
```

### 1.2. Instale e ligue o Supabase CLI ao projeto da nuvem

O download dos anexos usa o [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started).
Ele pode rodar na VPS ou na sua máquina (aí, leve a pasta para a VPS com `scp` e compare o
`sha256sum` dos dois lados).

Os comandos de Storage abaixo **não foram rodados** contra um projeto da nuvem
([documentação da CLI](https://supabase.com/docs/reference/cli/supabase-storage)). O alvo deles
muda com a versão da CLI, e errar o alvo não dá erro:

- **CLI 3.x:** sem `--remote`, os comandos de Storage falam com um Supabase **local**
  (`127.0.0.1:54321`), não com o projeto ligado. Medido em 22/12/2026 com a 3.7.0: `storage ls`
  sem `--remote` respondeu com sucesso, mostrando `Target: local stack` e os buckets de outro
  Supabase da mesma máquina.
- **CLI 2.x:** a opção é `--linked` (ajuda da 2.120.0).

```bash
supabase --version                               # anote: 2.x ou 3.x
supabase login                                   # abre o navegador para autorizar
supabase link --project-ref <ref-do-projeto>     # o ref está na URL do painel
supabase storage ls --experimental --remote ss:///   # CLI 3.x; na 2.x, troque --remote por --linked
```

A lista tem de ser a dos buckets do projeto da nuvem (`whatsapp-media`, `brand-logos`…). Se aparecer
`local stack`, o comando não falou com a nuvem.

### 1.3. Pare o CRM

Daqui em diante nada novo pode entrar no banco da nuvem, senão fica fora do backup:

```bash
source hostgator-setup-kit/_common.sh; set +euo pipefail; PROJECT_DIR=$PWD; load_env .env
dc stop app worker scheduler waha
```

### 1.4. Backup do banco

```bash
bash hostgator-setup-kit/backup.sh
ls -lt backups/ | head -5
```

Anote o arquivo `backups/db-<data>.sql.gz` que acabou de sair (e o `waha-<data>.tgz` ao lado, com
as sessões do WhatsApp). Como a instalação ainda **não** é single-server, este backup **não** leva
os anexos (`hostgator-setup-kit/backup.sh:132-148`) — eles vêm no passo 1.5.

### 1.5. Baixe os anexos de cada bucket

Para cada bucket listado no passo 1.2:

```bash
mkdir -p "$HOME/storage-nuvem"
supabase storage cp --experimental --remote -r ss:///<bucket> "$HOME/storage-nuvem/"   # 2.x: --linked
find "$HOME/storage-nuvem" -maxdepth 1 -type d        # uma pasta por bucket
find "$HOME/storage-nuvem/<bucket>" -type f | wc -l   # quantos arquivos vieram
```

A cópia fica **fora** da pasta do clone de propósito: dentro dela, a árvore do git fica suja e a
atualização do passo 5 sobe o app sem a revisão carimbada (`APP_REVISION` vazio).

Anote a contagem de cada bucket: ela é conferida no passo 7. Se o `cp` gravou os arquivos direto em
`~/storage-nuvem/` (sem a pasta do bucket), mova-os para `~/storage-nuvem/<bucket>/` antes de
seguir — o passo 6 tira o nome do bucket do primeiro nível de pasta.

## 2. Subir o Supabase local sem o install.sh

Este passo repete, à mão, a parte do `hostgator-setup-kit/install-single-server.sh` que vem
**antes** do `install.sh --yes` (do `mkdir -p "$RUNTIME_DIR"` até o `dc_supabase up -d --wait`).
Quando este runbook e o instalador discordarem, vale o instalador.

Primeiro, a guarda de outra cópia do repo. Ela é um bloco só dela porque, colada no terminal, não
tem como interromper o que vem depois:

```bash
source hostgator-setup-kit/_common.sh; set +euo pipefail; PROJECT_DIR=$PWD; load_env .env
recusar_supabase_de_outra_arvore && echo "ok: pode seguir"
```

**Só siga se aparecer `ok: pode seguir`.** Se aparecer uma mensagem sobre contêineres criados por
outra cópia do repo, há um Supabase de outra pasta nesta VPS: pare aqui e resolva isso antes.

```bash
DOMINIO="$DOMAIN"                              # o domínio do CRM, já gravado no .env
REDE="$(nome_do_projeto_atual)_supabase"
SHA="$(sed -n 's/^readonly SUPABASE_SETUP_SHA256="\(.*\)"/\1/p' hostgator-setup-kit/install-single-server.sh)"
echo "dominio=$DOMINIO rede=$REDE ref=$SUPABASE_REF sha=$SHA"
```

Os três valores precisam aparecer preenchidos. Depois, baixe e confira o instalador oficial do
Supabase **na mesma ref** que o kit fixa. Ele **gera** os segredos (`JWT_SECRET`, `ANON_KEY`,
`SERVICE_ROLE_KEY`, `POSTGRES_PASSWORD`), então roda **uma vez só**: se `.runtime/supabase/.env` já
existe (você está repetindo este passo), o bloco não o roda de novo — igual ao
`hostgator-setup-kit/install-single-server.sh`. Rodar de novo gravaria segredos que não batem com o
banco já criado em `volumes/db/data` nem com o `.env` do CRM do passo 3.

```bash
mkdir -p .runtime && chmod 700 .runtime
if [ -f .runtime/supabase/.env ]; then
  echo "o Supabase local já foi preparado: o setup.sh NÃO roda de novo (os segredos ficam)"
else
  curl -fsSL --max-time 30 "https://raw.githubusercontent.com/supabase/supabase/${SUPABASE_REF}/docker/setup.sh" -o /tmp/supabase-setup.sh
  if echo "$SHA  /tmp/supabase-setup.sh" | sha256sum -c -; then
    ( umask 077; : > .runtime/supabase-setup.log )
    ( umask 022; sh /tmp/supabase-setup.sh -y --skip-deps --ref "$SUPABASE_REF" --project-dir .runtime/supabase ) \
      >> .runtime/supabase-setup.log 2>&1 && echo "setup ok" || echo "setup FALHOU: veja .runtime/supabase-setup.log"
  else
    echo "o setup.sh baixado não confere com o SHA-256 do kit: não rode"
  fi
  rm -f /tmp/supabase-setup.sh
fi
```

Siga só com `setup ok` (ou com a linha de "já foi preparado"). Se o `setup.sh` falhou **nesta
primeira vez**, o banco local ainda não tem nada: apague a pasta inteira com
`sudo rm -rf .runtime/supabase` e repita o bloco. Depois do passo 4, não — aí ela tem o banco. O log tem as chaves geradas: **não
compartilhe**. O `umask 022` é de propósito (o porquê está no instalador). Agora o arquivo do kit,
a rede privada e a configuração do `.env` do Supabase:

```bash
cp hostgator-setup-kit/supabase-single-server.override.yml .runtime/supabase/docker-compose.deskcomm.yml
docker network inspect "$REDE" >/dev/null 2>&1 || docker network create "$REDE"
SB=.runtime/supabase/.env
set_env_var "$SB" SUPABASE_PUBLIC_URL "https://${DOMINIO}"
set_env_var "$SB" API_EXTERNAL_URL "https://${DOMINIO}/auth/v1"
set_env_var "$SB" SITE_URL "https://${DOMINIO}"
set_env_var "$SB" ADDITIONAL_REDIRECT_URLS "https://${DOMINIO}/auth/confirm,https://${DOMINIO}/**"
gravar_modelos_do_gotrue "$SB" "$BASE_INTERNA_DO_APP"
set_env_var "$SB" ENABLE_EMAIL_AUTOCONFIRM false
set_env_var "$SB" PROXY_DOMAIN "$DOMINIO"
set_env_var "$SB" CERTBOT_EMAIL "admin@${DOMINIO}"
set_env_var "$SB" SINGLE_SERVER_NETWORK "$REDE"
ARQUIVOS="docker-compose.yml:docker-compose.deskcomm.yml"
if [ "${REVERSE_PROXY:-caddy}" = "traefik" ]; then
  # o Traefik da hospedagem publica /auth/v1, /rest/v1… do Supabase (#2099)
  set_env_var "$SB" TRAEFIK_ENABLE true
  set_env_var "$SB" TRAEFIK_HOST "$DOMINIO"
  set_env_var "$SB" TRAEFIK_ENTRYPOINT "${TRAEFIK_ENTRYPOINT:-websecure}"
  set_env_var "$SB" TRAEFIK_CERTRESOLVER "${TRAEFIK_CERTRESOLVER:-letsencrypt}"
  if [ -n "${TRAEFIK_NETWORK:-}" ]; then   # Traefik em bridge (Coolify, Dokploy)
    cp hostgator-setup-kit/supabase-single-server.traefik.yml .runtime/supabase/docker-compose.deskcomm-traefik.yml
    set_env_var "$SB" TRAEFIK_NETWORK "$TRAEFIK_NETWORK"
    ARQUIVOS="${ARQUIVOS}:docker-compose.deskcomm-traefik.yml"
  fi
else
  set_env_var "$SB" TRAEFIK_ENABLE false
fi
set_env_var "$SB" COMPOSE_FILE "$ARQUIVOS"
set_env_var "$SB" COMPOSE_PROJECT_NAME "$(projeto_do_supabase)"
# só se a porta 8000 estiver ocupada:
# set_env_var "$SB" API_GW_HTTP_PORT 8001
dc_supabase up -d --wait && dc_supabase ps
```

Com `REVERSE_PROXY=traefik`, o bloco faz o mesmo que o ramo traefik do instalador: liga a rota do
Traefik para as APIs do Supabase. Entrypoint e certresolver fora do padrão (`websecure`,
`letsencrypt`) e a rede do Traefik em bridge (`TRAEFIK_NETWORK`) vêm do ambiente: exporte-os antes
do bloco, se a sua hospedagem usa outros. Sem a rota, `/auth/v1` cai no CRM, que devolve 307 para
`/login`, e ninguém entra.

Todos os serviços têm de estar `running`/`healthy`. O banco local nasce **vazio** de tabelas do
produto, e é isso que o `restore.sh` exige:

```bash
dc_supabase exec -T db psql -U postgres -tAc "select count(*) from pg_tables where schemaname='public'"   # 0
```

## 3. Trocar as chaves no `.env`

O `.env` do CRM passa a apontar para o Supabase local. São as mesmas chaves que o instalador grava
(`hostgator-setup-kit/install-single-server.sh`, bloco `set_env_var "$app_env" ...`), **menos**
`OWNER_EMAIL`/`OWNER_PASSWORD` — o dono já existe, ele vem no dump.

```bash
source hostgator-setup-kit/_common.sh; set +euo pipefail; PROJECT_DIR=$PWD; load_env .env
SB=.runtime/supabase/.env
PORTA="$(valor_do_env "$SB" API_GW_HTTP_PORT)"; PORTA="${PORTA:-8000}"
SENHA_URI="$(jq -rn --arg v "$(valor_do_env "$SB" POSTGRES_PASSWORD)" '$v|@uri')"
REDE="$(nome_do_projeto_atual)_supabase"
set_env_var .env SINGLE_SERVER 1
set_env_var .env SINGLE_SERVER_NETWORK "$REDE"
set_env_var .env PSQL_DOCKER_NETWORK "$REDE"
set_env_var .env SUPABASE_INTERNAL_URL "http://127.0.0.1:${PORTA}"
set_env_var .env NEXT_PUBLIC_SUPABASE_URL "https://${DOMAIN}"
set_env_var .env NEXT_PUBLIC_SUPABASE_ANON_KEY "$(valor_do_env "$SB" ANON_KEY)"
set_env_var .env SUPABASE_SERVICE_ROLE_KEY "$(valor_do_env "$SB" SERVICE_ROLE_KEY)"
set_env_var .env SUPABASE_DB_URL "postgresql://postgres:${SENHA_URI}@supabase-db:5432/postgres"
```

Agora apague as linhas que **não podem** continuar apontando para a nuvem, e confira:

```bash
sed -i -E '/^(SUPABASE_DB_ADMIN_URL|SUPABASE_DOCKER_NETWORK|SUPABASE_SSL_ROOT_CERT)=/d' .env
grep -c '^SUPABASE_DB_ADMIN_URL=' .env                                      # tem de dar 0
grep -cE '^(SUPABASE_DOCKER_NETWORK|SUPABASE_SSL_ROOT_CERT)=' .env          # tem de dar 0
unset SUPABASE_DB_ADMIN_URL SUPABASE_DOCKER_NETWORK SUPABASE_SSL_ROOT_CERT
env | grep -cE '^(SUPABASE_DB_ADMIN_URL|SUPABASE_DOCKER_NETWORK|SUPABASE_SSL_ROOT_CERT)='   # tem de dar 0
```

**Não siga para o passo 4 sem os três `0`.** O `unset` existe porque o `load_env` dos blocos
anteriores fez `export` dessas chaves no terminal. Apagar a linha do `.env` não tira o valor da
sessão, e o `update.sh` do passo 5 herdaria a URL da nuvem (o `load_env .env` dele só sobrescreve as
chaves que estão no arquivo). Abrir um terminal novo resolve o mesmo problema. O porquê de apagar:

- `SUPABASE_DB_ADMIN_URL` com a string da nuvem vence a `SUPABASE_DB_URL` em todo backup, restore e
  atualização (`url_do_schema` em `hostgator-setup-kit/_common.sh`). O `restore.sh` ainda recusaria
  (o banco da nuvem não está vazio), mas o `update.sh --force` do passo 5 reaplica o baseline por
  essa URL, ou seja, **no projeto da nuvem**.
- `SUPABASE_DOCKER_NETWORK` e `SUPABASE_SSL_ROOT_CERT` são de outros arranjos (Supabase próprio em
  outra pasta, CA da nuvem).

O `.env.nuvem` do passo 1.1 já guarda os valores apagados; por isso o `sed` não deixa outra cópia.

O resto do `.env` (domínio, WhatsApp, chave de criptografia das credenciais, IA, SMTP) **fica como
está**: é ele que abre o que o dump traz cifrado.

## 4. Restaurar o banco no Supabase local

```bash
bash hostgator-setup-kit/restore.sh backups/db-<data>.sql.gz
```

Ele confere o arquivo, confere que o banco local está vazio, pede `RESTAURAR` e, ao fim, compara
tabela a tabela o que o dump declara com o que entrou. O sucesso é a linha
`✓ banco restaurado — N tabela(s) de public/auth conferidas`, que só sai depois de o script
reaplicar o `baseline.sql` e conferir as regras de acesso. Enquanto isso, a API do Supabase local
fica parada; se a conferência das regras não fechar, ela continua parada até o passo 5 concluí-la.
O CRM, que você parou no passo 1.3, segue parado até lá. No meio aparecem **centenas** de
erros, e são esperados: na prova foram 398 e 459, quase todos `permission denied for schema auth`
(e `storage`, `realtime`), `must be owner of table ...`, `already exists` e `Non-superuser owned
event trigger`. O dump traz `auth`, `storage` e `realtime`, que o Supabase novo já tem e cujos
donos não são a role `postgres`. O mesmo script devolve as sessões do WhatsApp do `waha-<data>.tgz`
ao lado.

O aviso `Não achei storage-<data>.tgz ao lado do dump: o banco voltou, os ANEXOS não` também é
esperado aqui: os anexos vêm no passo 6.

Se a conferência **não fechar** (linhas `FALTA` ou `DIFERENTE`), o banco local ficou incompleto e
o `restore.sh` não roda de novo por cima. Siga a mensagem que ele imprimir e
[recomece o Supabase local](#recomeçar-só-o-supabase-local) antes de tentar outra vez.

**Se a linha que não fecha é de `auth.users`, `auth.identities` ou `auth.mfa_factors`**, ou se aparece
`column ... does not exist` numa delas, recomeçar **não** conserta: o mesmo dump falha do mesmo jeito.
A causa provável é o login (o schema `auth`) do projeto da nuvem estar numa versão mais nova que a
do Supabase local que o kit fixa. Nesse caso, pare aqui e [volte à nuvem pelo passo 8](#8-voltar-atrás):
a nuvem não foi tocada e não perde nada. Conte o erro na issue
[#5433](https://github.com/melgarafael/DeskcommCRM/issues/5433).

O que foi medido em 22/12/2026, com um dump do GoTrue v2.200.0 e do Storage v1.112.8 restaurado no
v2.196.0 e no v1.74.0 do kit: `auth.users` e `storage.objects` entraram completos. Ficaram de
fora as tabelas que a versão do kit ainda não tem (`auth.scim_*`, `auth.mfa_recovery_*` e as de
ciclo de vida do Storage) e `auth.one_time_tokens` (`column "expires_at" ... does not exist`).
Na prova elas estavam vazias ou eram descartáveis, então nada se perdeu. Hoje o `restore.sh` lista
essas tabelas num aviso, com o esperado e o obtido, e segue: só `auth.users`, `auth.identities` e
`auth.mfa_factors` fazem o restore parar com erro. Uma distância de versão
maior pode atingir `auth.users`, e isso não foi medido.

### 4.1. Conferir os vínculos de login

Até o conserto do #6835, o `restore.sh` deixava `auth.identities` **vazia** e dizia que deu certo.
Medido nos dois dumps da prova, inclusive no da mesma versão: o dump tinha 2 linhas e o banco ficou
com 0. O `pg_dump` grava
as tabelas de `auth` em ordem alfabética, então `identities` e `mfa_factors` entram **antes** de
`users`. Num Supabase novo, a chave estrangeira para `auth.users` já existe nesse momento, e as duas
cargas falham com `violates foreign key constraint`. A conferência do `restore.sh` olhava só `public` e
`auth.users`, por isso não via a perda. As sessões (`auth.sessions`, `auth.refresh_tokens`) se
perdiam do mesmo jeito.

Agora o `restore.sh` repete, depois da carga principal, a carga de toda tabela de `auth` que ficou
vazia, e para com erro se `auth.users`, `auth.identities` ou `auth.mfa_factors` não fecharem com o
dump. O bloco abaixo continua valendo como conferência: com os dados já no banco, a carga repetida
não grava nada em dobro. Use o mesmo dump do passo 4:

```bash
source hostgator-setup-kit/_common.sh; set +euo pipefail; PROJECT_DIR=$PWD; load_env .env
DUMP=backups/db-<data>.sql.gz
for t in identities mfa_factors; do
  gunzip -c "$DUMP" | sed -n '/^COPY auth\.'"$t"' /,/^\\\.$/p' | pg_container -i postgres:17-alpine psql "$(url_do_schema)"
done
for t in users identities mfa_factors; do
  no_dump="$(gunzip -c "$DUMP" | awk -v c="COPY auth.$t " 'index($0, c) == 1 { d = 1; next } d && /^\\\.$/ { exit } d { n++ } END { print n + 0 }')"
  no_banco="$(pg_container postgres:17-alpine psql "$(url_do_schema)" -tAc "select count(*) from auth.$t")"
  echo "auth.$t: dump=$no_dump banco=$no_banco"
done
```

Siga só quando as três linhas tiverem `dump` igual a `banco`. Se o bloco for rodado duas vezes, a
segunda imprime `duplicate key value violates unique constraint` e não grava nada em dobro.
Se alguma linha não fechar (por exemplo `column ... does not exist` em `auth.mfa_factors`), não
abra para a equipe: [volte à nuvem pelo passo 8](#8-voltar-atrás) e conte na issue
[#5433](https://github.com/melgarafael/DeskcommCRM/issues/5433).
Na prova, o login por senha funcionou mesmo **sem** `auth.identities` (o dono entrou com 0
linhas). O que quebra sem elas, como o login social, não foi medido. O bloco devolve as
identidades de qualquer jeito.

## 5. Religar o CRM com o overlay

Com `SINGLE_SERVER=1` no `.env`, o kit sobe o CRM com o `docker-compose.single-server.yml` (rede do
Supabase e o `Caddyfile.single-server` com as rotas de `/auth/v1`, `/rest/v1`, `/storage/v1`…). O
jeito que reaplica o schema na versão instalada, leva o SMTP do CRM ao login do Supabase e confere
a saúde no fim é a própria atualização, forçada para a **mesma** versão:

```bash
bash hostgator-setup-kit/update.sh --force --to "$(git describe --tags --exact-match HEAD)"
```

Ele também faz um backup antes (agora do banco local, com os anexos — ainda vazios). Se você só
quer subir os contêineres, sem reaplicar nada:

```bash
source hostgator-setup-kit/_common.sh; set +euo pipefail; PROJECT_DIR=$PWD; load_env .env
dc up -d && dc ps
```

`docker compose` à mão leva **os dois arquivos** (`-f docker-compose.prod.yml -f
docker-compose.single-server.yml`): sem o segundo, o site abre e ninguém entra.

## 6. Subir os anexos para o Storage local

Os buckets e as linhas de `storage.objects` vieram no dump; os **arquivos** não. Eles sobem pela
API do Storage local (a mesma que o CRM usa), um a um, com a chave `service_role` local e
`x-upsert: true` (o arquivo entra e a linha que já existe é atualizada):

```bash
source hostgator-setup-kit/_common.sh; set +euo pipefail; PROJECT_DIR=$PWD; load_env .env
CHAVE="$SUPABASE_SERVICE_ROLE_KEY"
ORIGEM="$HOME/storage-nuvem"
find "$ORIGEM" -type f | while IFS= read -r f; do
  rel="${f#"$ORIGEM"/}"; bucket="${rel%%/*}"; caminho="${rel#*/}"
  caminho_url="$(printf '%s' "$caminho" | jq -sRr 'split("/") | map(@uri) | join("/")')"
  curl -fsS -o /dev/null -X POST "${SUPABASE_INTERNAL_URL}/storage/v1/object/${bucket}/${caminho_url}" \
    -H "Authorization: Bearer ${CHAVE}" -H "apikey: ${CHAVE}" -H "x-upsert: true" \
    -H "Content-Type: $(file -b --mime-type "$f")" --data-binary @"$f" \
    || echo "FALHOU: $rel"
done
```

Toda linha `FALHOU:` é um arquivo que não entrou. As causas comuns são o tipo do arquivo fora do que
o bucket aceita (`allowed_mime_types`) e o tamanho acima do `file_size_limit` do bucket — os dois
vêm do produto e valem igual na nuvem, então um arquivo que estava lá deveria entrar aqui. Rode o
laço de novo só para os que falharam.

## 7. Conferir

```bash
source hostgator-setup-kit/_common.sh; set +euo pipefail; PROJECT_DIR=$PWD; load_env .env
bash hostgator-setup-kit/healthcheck.sh
pg_container postgres:17-alpine psql "$(url_do_schema)" -c "select bucket_id, count(*) from storage.objects group by 1 order by 1"
curl -s "https://${DOMAIN}/auth/v1/settings" -H "apikey: ${NEXT_PUBLIC_SUPABASE_ANON_KEY}" | jq '{disable_signup, external}'
```

A contagem por bucket **não prova que os arquivos subiram**: ela vem das linhas que o dump trouxe.
Na prova, ela já batia (1 e 3) **antes** do passo 6, com nenhum arquivo no disco, e o download
devolvia 500. Quem prova é abrir cada arquivo copiado no passo 1.5:

```bash
find "$HOME/storage-nuvem" -type f | while IFS= read -r f; do
  rel="${f#"$HOME/storage-nuvem"/}"
  rel_url="$(printf '%s' "$rel" | jq -sRr 'split("/") | map(@uri) | join("/")')"
  curl -fsS -o /dev/null "${SUPABASE_INTERNAL_URL}/storage/v1/object/${rel_url}" \
    -H "Authorization: Bearer ${SUPABASE_SERVICE_ROLE_KEY}" -H "apikey: ${SUPABASE_SERVICE_ROLE_KEY}" \
    || echo "NÃO ABRE: $rel"
done
```

- Nenhuma linha `NÃO ABRE:` quer dizer que todo arquivo está lá. Se o passo 6 repete `FALHOU:` para
  os mesmos arquivos, não reabra para a equipe: [volte à nuvem pelo passo 8](#8-voltar-atrás) e
  conte na issue [#5433](https://github.com/melgarafael/DeskcommCRM/issues/5433). Na prova, o
  Storage v1.74.0 do kit aceitou todos os arquivos baixados do v1.112.8, inclusive os com espaço
  no nome. As duas versões medidas, ambas instaladas por nós, recusam igualmente nome com acento
  (`InvalidKey`). Se a nuvem também recusa, um arquivo assim não existe lá para ser copiado; isso
  não foi medido na nuvem.
- Se o `curl` para `https://${DOMAIN}` acima não responde nada, o domínio ainda não chega no Caddy
  desta VPS (DNS ou certificado). Esta parte não foi provada: a prova não tinha domínio público.
- Entre no CRM com o **seu e-mail e a sua senha de sempre**; abra uma conversa com foto e um lead
  com anexo; confira que o WhatsApp está conectado e que uma mensagem nova chega.
- Mais SQL de conferência, se precisar: [`rodar-sql-na-vps.md`](rodar-sql-na-vps.md).

Só **depois** de conferir, avise a equipe que pode voltar (e que todos precisam entrar de novo).

## 8. Voltar atrás

Enquanto o projeto da nuvem existir, voltar é trocar o `.env` de volta. **O que entrou no banco
local depois da troca não volta junto** — por isso, decida antes de reabrir para a equipe.

```bash
source hostgator-setup-kit/_common.sh; set +euo pipefail; PROJECT_DIR=$PWD; load_env .env
dc down                                   # derruba o CRM no modo single-server
( umask 077; cp .env.nuvem .env )
unset SINGLE_SERVER SINGLE_SERVER_NETWORK PSQL_DOCKER_NETWORK SUPABASE_INTERNAL_URL
source hostgator-setup-kit/_common.sh; set +euo pipefail; PROJECT_DIR=$PWD; load_env .env
dc up -d && bash hostgator-setup-kit/healthcheck.sh
dc_supabase stop                          # para o Supabase local, sem apagar os dados
```

`dc down` antes de trocar o `.env` derruba os contêineres com os arquivos certos (com o overlay);
depois da troca, `dc up -d` sobe só com o `docker-compose.prod.yml` e o `Caddyfile` normal. O
`unset` é o que garante isso: o `.env` da nuvem não tem `SINGLE_SERVER`, e sem ele o `1` que o
primeiro `load_env` exportou continuaria valendo na sessão. As
sessões dos usuários continuam válidas na nuvem, porque o segredo de lá não mudou.

### Recomeçar só o Supabase local

Para tentar o passo 4 de novo (restore incompleto, por exemplo), apague o banco local **e só ele**:

```bash
source hostgator-setup-kit/_common.sh; set +euo pipefail; PROJECT_DIR=$PWD; load_env .env
dc stop app worker scheduler waha
dc_supabase down
sudo rm -rf .runtime/supabase/volumes/db/data .runtime/supabase/volumes/storage
```

`.runtime/supabase/volumes/db/data` é o banco: **apagar é perder o banco local**. Confira com
`grep -E '^SUPABASE_DB_URL=' .env` que o `.env` aponta para `supabase-db` (local) antes de apagar.
A nuvem não é tocada por estes comandos. Quando o `rm` terminar, suba o banco vazio:

```bash
dc_supabase up -d --wait
dc_supabase exec -T db psql -U postgres -tAc "select count(*) from pg_tables where schemaname='public'"   # 0
```

São dois blocos de propósito. Na prova, colado num bloco só, o `dc_supabase up -d --wait` que vinha
depois do `sudo rm` apareceu na tela e **não rodou**, e o banco ficou parado (`service "db" is not
running`). A causa provável é o `sudo` (1.9.17 na prova): ele lê e descarta o que foi colado à
frente. Depois, volte ao passo 4 e siga
os passos 4.1, 5 e 6. O recomeço também apaga os anexos já subidos.

## 9. Depois de migrar

1. **Backup diário:** o cron do `backup.sh` continua o mesmo; no single-server ele passa a salvar
   também os anexos. Combine uma cópia fora do servidor — agora o banco mora só nesta VPS.
2. **E-mails de acesso** ("esqueci a senha"): saem pelo SMTP do CRM. Se não chegar, configure em
   `/admin/email` e rode `bash hostgator-setup-kit/update.sh` — é ele que leva o SMTP ao login.
3. **2FA:** se alguém não conseguir passar da verificação em duas etapas, remova o fator dele com
   `bash hostgator-setup-kit/reset-mfa.sh <email>` e ele cadastra outro.
4. **O projeto da nuvem:** deixe-o como está por alguns dias, como caminho de volta (passo 8). Só
   pause ou apague depois de conferir que nada faltou. A pasta `~/storage-nuvem/` e o `.env.nuvem`
   podem sair junto: o `.env.nuvem` tem as chaves do projeto da nuvem.
5. **Atualizar** é pela tela ou `update.sh`, como antes; no single-server ele também leva o
   Supabase local até a versão fixada pelo kit. O resto da operação está em `supabase-local.md`.
