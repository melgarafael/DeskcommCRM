#!/usr/bin/env bash
# Instala CRM + Supabase self-hosted na mesma VPS. As respostas humanas sao o
# dominio e o idioma da instalacao (APP_LOCALE); todo segredo e a conta inicial
# sao gerados localmente.

set -Eeuo pipefail

readonly ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
readonly KIT_DIR="$ROOT_DIR/hostgator-setup-kit"
readonly RUNTIME_DIR="$ROOT_DIR/.runtime"
readonly SUPABASE_DIR="$RUNTIME_DIR/supabase"
readonly CREDENTIALS_FILE="$RUNTIME_DIR/admin-credentials"
# O mesmo piso do install.sh (RAM_MINIMA_KB, lá explicado): uma VPS de "4 GB"
# reporta ~3.735.000 KB e não pode ser recusada. 8 GB seguem RECOMENDADOS.
# Vigiado por tests/shell/single-server-installer.test.sh.
readonly RAM_MINIMA_KB=3500000
# Piso de disco do modo single-server: o runbook pede "uns 40 GB livres"
# (.agents/skills/deskcomm-instalar/references/supabase-local.md:17), porque só
# as imagens do Supabase passam de 9 GB e o `docker pull` grava as camadas antes
# de o disco antigo ser liberado. Abaixo do piso o instalador AVISA e segue (ver
# `avisar_se_falta_disco`): o número é orientação do runbook, não uma recusa —
# uma VPS enxuta que já tem as imagens não pode ser barrada por ele.
# Vigiado por tests/shell/single-server-installer.test.sh.
readonly DISCO_MINIMO_KB=41943040

# shellcheck source=_common.sh
source "$KIT_DIR/_common.sh"
source "$KIT_DIR/_supabase-images.sh"
# SUPABASE_REF vem do _common.sh: o update.sh leva quem já instalou até ela.
# O SHA-256 é do setup.sh DESSA ref — bump de uma exige o da outra.
readonly SUPABASE_SETUP_URL="https://raw.githubusercontent.com/supabase/supabase/${SUPABASE_REF}/docker/setup.sh"
readonly SUPABASE_SETUP_SHA256="848973911bd5fa03dfd714b67bff4132e49b1b7777b6edb6ab0a9d9e85bc813c"
# shellcheck disable=SC2034  # lido pelas funções do _common.sh (nome do projeto, guardas)
PROJECT_DIR="$ROOT_DIR"
# Rede privada POR INSTALAÇÃO: com um nome fixo, uma segunda árvore na VPS
# ligaria o CRM dela ao Supabase desta (os apelidos supabase-db/-envoy colidem).
SINGLE_SERVER_NETWORK="$(nome_do_projeto_atual)_supabase"

usage() {
  cat <<'EOF'
Uso: bash hostgator-setup-kit/install-single-server.sh [--domain DOMINIO]
                                                    [--substituir-supabase-da-nuvem]

Instala na mesma VPS:
  - Supabase self-hosted oficial (Postgres 17, Auth, REST, Realtime e Storage);
  - app, worker, scheduler, WAHA, Redis/SRH e Caddy;
  - HTTPS e roteamento por um unico dominio.

Sem --domain, pergunta o dominio. O idioma da instalacao sai de APP_LOCALE no
ambiente ou no .env; se nao houver, pergunta 1) Portugues 2) Espanol
3) English 4) Francais (Enter = Portugues). Administrador, senha e todos os
segredos sao gerados automaticamente. A IA nasce desativada e pode ser
configurada depois pela interface.

Se o .env desta pasta ja aponta para um Supabase da nuvem (*.supabase.co), o
instalador para: seguir ligaria o CRM a um banco novo e vazio nesta VPS. Para
levar os dados, siga a migracao da issue #5433. Para descartar de proposito o
Supabase da nuvem e comecar do zero, use --substituir-supabase-da-nuvem (ou
SUBSTITUIR_SUPABASE_NUVEM=1).
EOF
}

validar_dominio() {
  local dominio="$1"
  [[ "$dominio" =~ ^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$ ]]
}

# A escolha do idioma → o código que o produto reconhece. A tabela é a MESMA do
# `install.sh` (`codigo_do_idioma` de lá): os códigos são os do registro
# (`pt-BR`, `es`, `en`, `fr`, `uk`), e quem acrescentar idioma acrescenta nas duas pontas.
codigo_do_idioma() {  # codigo_do_idioma <''|1|2|3|4|5|pt-BR|es|en|fr|uk> → pt-BR|es|en|fr|uk
  case "$1" in
    ''|1|pt-BR) printf 'pt-BR' ;;
    2|es)       printf 'es' ;;
    3|en)       printf 'en' ;;
    4|fr)       printf 'fr' ;;
    5|uk)       printf 'uk' ;;
    *) return 1 ;;
  esac
}

ler_env() {
  local arquivo="$1" chave="$2" linha
  linha="$(grep -E "^${chave}=" "$arquivo" | tail -1 || true)"
  linha="${linha#*=}"
  linha="${linha#\"}"; linha="${linha%\"}"
  linha="${linha#\'}"; linha="${linha%\'}"
  printf '%s' "$linha"
}

# #5531: devolve 0 se o NEXT_PUBLIC_SUPABASE_URL do .env é um projeto da nuvem
# (host *.supabase.co). Compara o HOST, não um pedaço da URL: um domínio próprio
# como supabase.company.com.br não é nuvem.
supabase_da_nuvem_no_env() {
  local arquivo="$1" url host
  [[ -f "$arquivo" ]] || return 1
  url="$(ler_env "$arquivo" NEXT_PUBLIC_SUPABASE_URL)"
  host="${url#*://}"; host="${host%%/*}"; host="${host%%:*}"
  host="$(printf '%s' "$host" | tr '[:upper:]' '[:lower:]')"
  [[ "$host" == *.supabase.co ]]
}

# Avisa sobre o disco ANTES de o primeiro `docker pull` acontecer (#5459): quem
# descobre a falta no meio dos ~9 GB de imagens do Supabase perde o download
# inteiro. Mede com `espaco_livre_kb`/`kb_em_gb` (_common.sh) e diz os dois
# números, no estilo da mensagem de RAM.
#
# Só avisa, nunca aborta — e `df` quebrado também não aborta, pelo mesmo motivo
# de `checar_espaco_para_atualizacao` (_common.sh): trocar um risco por uma
# instalação garantidamente recusada é pior. Vigiado por
# tests/shell/single-server-installer.test.sh.
avisar_se_falta_disco() {  # 0 sempre; aviso na tela quando mede e falta
  local livre
  if ! livre="$(espaco_livre_kb "$ROOT_DIR")"; then
    c_ylw "⚠ não consegui medir o espaço livre em disco (df falhou) — sigo sem a checagem de espaço."
    return 0
  fi
  if (( livre < DISCO_MINIMO_KB )); then
    c_ylw "⚠ O modo single-server baixa cerca de 9 GB de imagens do Supabase e recomenda uns $(kb_em_gb "$DISCO_MINIMO_KB") livres em disco. Esta VPS tem aproximadamente $(kb_em_gb "$livre"). Sigo assim mesmo; se o download falhar, libere espaço antes de repetir."
  fi
  return 0
}

domain="${DOMAIN:-}"
substituir_nuvem="${SUBSTITUIR_SUPABASE_NUVEM:-0}"
while (($#)); do
  case "$1" in
    --domain)
      shift
      (($#)) || die "--domain exige um dominio."
      domain="$1"
      ;;
    --substituir-supabase-da-nuvem)
      substituir_nuvem=1
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *) usage >&2; exit 2;;
  esac
  shift
done

# Este instalador sobe o app e a API do Supabase desta VPS. Com uma restauração sem
# as regras de acesso conferidas, ele para antes de perguntar ou mudar qualquer coisa.
recusar_instalacao_com_acesso_pendente
if api_parada; then
  die "A API do Supabase desta VPS está desligada de propósito: a restauração feita nele não terminou, e este instalador a ligaria.
Para concluir, aponte o .env para esse banco, termine a restauração e rode bash hostgator-setup-kit/update.sh --to <a versão instalada> --force.
Ele confere as regras de acesso e a liga. O passo a passo para recomeçar está em docs/runbooks/migrar-para-supabase-local.md.
Nada foi alterado."
fi

# #5531 — ANTES de perguntar o domínio e de criar qualquer coisa (.runtime,
# Supabase local, credenciais): numa pasta cujo .env usa o Supabase da nuvem, o
# fim deste script troca NEXT_PUBLIC_SUPABASE_URL pelo Supabase local, que nasce
# vazio — o CRM subiria sem nenhum dado. Só segue com a saída explícita.
if [[ "$substituir_nuvem" != "1" ]] && supabase_da_nuvem_no_env "$ROOT_DIR/.env"; then
  die "Esta instalação usa o Supabase da nuvem ($(ler_env "$ROOT_DIR/.env" NEXT_PUBLIC_SUPABASE_URL)): os seus dados estão lá.
Seguir com o instalador single-server ligaria o CRM a um banco NOVO e VAZIO nesta VPS.
Para trazer os dados para esta VPS, siga a migração: https://github.com/melgarafael/DeskcommCRM/issues/5433
Para descartar o Supabase da nuvem e começar do zero, rode de novo com --substituir-supabase-da-nuvem (ou SUBSTITUIR_SUPABASE_NUVEM=1).
Nada foi alterado."
fi

if [[ -z "$domain" ]]; then
  read -r -p "Dominio do CRM (ex: crm.suaempresa.com.br): " domain
fi
domain="$(printf '%s' "$domain" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
validar_dominio "$domain" || die "Dominio invalido. Informe somente o host, sem https:// nem caminho."

# ── O idioma da instalação (#6284) ──────────────────────────────────────────
# Antes o `.env` recebia `APP_LOCALE pt-BR` fixo: uma instalação single-server
# não tinha como nascer em espanhol nem em inglês, nem por variável de
# ambiente. A escolha segue a do install.sh — mesma tabela (`codigo_do_idioma`)
# e o ambiente/.env já preenchido manda, para a reexecução preservar o idioma.
# Sem valor, pergunta o menu; sem terminal, o `read` vazio cai em pt-BR.
idioma_do_ambiente="${APP_LOCALE:-}"
if [[ -z "$idioma_do_ambiente" && -f "$ROOT_DIR/.env" ]]; then
  idioma_do_ambiente="$(ler_env "$ROOT_DIR/.env" APP_LOCALE)"
fi
if [[ -z "$idioma_do_ambiente" ]]; then
  printf 'Idioma do sistema — 1) Português  2) Español  3) English  4) Français  5) Українська (Enter = Português): ' >&2
  read -r idioma_do_ambiente || true
fi
APP_LOCALE="$(codigo_do_idioma "${idioma_do_ambiente:-}")" || APP_LOCALE="pt-BR"
unset idioma_do_ambiente
# A porta do gateway do Supabase no host (loopback). O padrão da ref é 8000, que
# num Coolify é a do painel. Validada aqui, antes de baixar qualquer coisa; é
# gravada no .env do Supabase mais abaixo, porque o dc_supabase roda com `env -i`
# e só lê de lá — e é de lá que o update.sh a herda.
if [[ -n "${API_GW_HTTP_PORT:-}" ]]; then
  [[ "$API_GW_HTTP_PORT" =~ ^[1-9][0-9]{3,4}$ ]] && (( API_GW_HTTP_PORT >= 1024 && API_GW_HTTP_PORT <= 65535 )) \
    || die "API_GW_HTTP_PORT inválida ('${API_GW_HTTP_PORT}'): use um número entre 1024 e 65535, por exemplo 8001."
fi

command -v docker >/dev/null 2>&1 || die "Docker nao esta instalado. Rode primeiro ubuntu-production-installer.sh."
docker info >/dev/null 2>&1 || die "Nao foi possivel acessar o daemon Docker."
command -v curl >/dev/null 2>&1 || die "curl nao encontrado."
command -v jq >/dev/null 2>&1 || die "jq nao encontrado."
command -v openssl >/dev/null 2>&1 || die "openssl nao encontrado."

mem_kb="$(awk '/MemTotal:/ {print $2}' /proc/meminfo)"
if [[ "${mem_kb:-0}" -lt "$RAM_MINIMA_KB" && "${SINGLE_SERVER_ALLOW_LOW_MEMORY:-0}" != "1" ]]; then
  die "O modo single-server exige pelo menos 4 GB de RAM e recomenda 8 GB. Esta VPS tem aproximadamente $((mem_kb / 1024)) MB."
fi

# Disco depois da RAM e ANTES do primeiro download de imagem (o `dc_supabase up`
# mais abaixo puxa os ~9 GB do Supabase). Fica aqui, e não lá embaixo, porque o
# aviso só é útil antes de o operador esperar o download inteiro. Vigiado por
# tests/shell/single-server-installer.test.sh.
avisar_se_falta_disco

# Cloudflare Tunnel não combina com o Supabase self-hosted: neste modo é o Caddy
# que publica as seis APIs do Supabase (Auth, REST, Realtime, Storage...) pelo
# Caddyfile.single-server. Com o Caddy desligado, o túnel não tem para onde
# mandar /auth/v1* e o CRM sobe sem conseguir logar. Recusa ANTES de gerar
# segredo, baixar imagem ou subir contêiner — falha cedo e barata.
_rp_cloudflared="${REVERSE_PROXY:-}"
if [[ -z "$_rp_cloudflared" && -f "$ROOT_DIR/.env" ]]; then
  _rp_cloudflared="$(ler_env "$ROOT_DIR/.env" REVERSE_PROXY)"
fi
if [[ "$_rp_cloudflared" == "cloudflared" ]]; then
  die "O modo single-server não suporta REVERSE_PROXY=cloudflared: as APIs do Supabase dependem do Caddy. Use o proxy padrão (Caddy), ou o Cloudflare Tunnel apenas com o Supabase na nuvem."
fi
unset _rp_cloudflared

# Invariante 8 (docs/doctrine/packaging.md), ANTES de baixar ou subir qualquer
# coisa: uma segunda árvore do CRM na VPS não sobe um Supabase por cima do da
# primeira, nem deixa um Supabase órfão para o install.sh recusar depois.
recusar_projeto_de_outra_arvore || die "Instalação interrompida para não derrubar o CRM que já está no ar nesta VPS."
recusar_supabase_de_outra_arvore || die "Instalação interrompida para não derrubar o Supabase de outra instalação nesta VPS."

# ARM64: os dois conjuntos são sondados ANTES de .runtime, rede, credenciais e
# setup. Uma WAHA personalizada (inclusive Plus) vinda do .env existente é
# preservada pela sonda, e o install.sh repetirá a mesma conferência antes de
# subir o CRM. Em AMD64 segue como antes: a sonda exige `docker buildx`.
plataforma="$(plataforma_oci_do_host "$(uname -m 2>/dev/null || true)" 2>/dev/null || true)"
if [[ "$plataforma" = linux/arm64 ]]; then
  if [[ -f "$ROOT_DIR/.env" ]]; then load_env "$ROOT_DIR/.env"; fi
  step "Conferindo imagens publicadas do CRM, WAHA e Supabase para $plataforma"
  release_tag="$(ultima_release_estavel)"
  [[ "$release_tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] \
    || die "Não encontrei release numérica publicada; nenhuma parte do Supabase foi criada."
  waha_efetiva="${WAHA_IMAGE:-$(imagem_waha_padrao_para_host)}"
  preflight_instalacao "${release_tag#v}" "$plataforma" "$waha_efetiva" \
    || die "Imagens do CRM ou WAHA incompletas para $plataforma; nenhuma parte do Supabase foi criada."
  preflight_supabase_da_ref "$SUPABASE_REF" "$plataforma" \
    || die "Imagens do Supabase incompletas para $plataforma; nenhuma parte foi criada."
fi

mkdir -p "$RUNTIME_DIR"
chmod 700 "$RUNTIME_DIR"

if [[ ! -f "$SUPABASE_DIR/.env" ]]; then
  step "Preparando o Supabase self-hosted ${SUPABASE_REF}"
  setup_tmp="$(mktemp)"
  trap 'rm -f "${setup_tmp:-}"' EXIT
  curl -fsSL --max-time 30 "$SUPABASE_SETUP_URL" -o "$setup_tmp"
  checksum="$(sha256sum "$setup_tmp" | awk '{print $1}')"
  [[ "$checksum" == "$SUPABASE_SETUP_SHA256" ]] || die "O instalador oficial do Supabase nao passou na verificacao SHA-256."
  # O setup.sh oficial imprime NOME=valor de cada segredo que gera (service_role,
  # JWT_SECRET, senha do Postgres): a saída inteira vai para um arquivo que só o
  # root lê, e a tela recebe só os passos (`===>`), ao vivo.
  setup_log="$RUNTIME_DIR/supabase-setup.log"
  (umask 077 && : > "$setup_log")
  # umask 022 FIXO: o setup.sh grava os init-scripts do Postgres em volumes/db/, e
  # com um umask restrito no terminal (077 ou 027) eles nasceriam ilegíveis a outros — o
  # Postgres do contêiner não os lê e o Supabase não sobe, sem mensagem que aponte
  # a causa. Quem protege os segredos é o .runtime 700, criado acima.
  (umask 022 && cd "$ROOT_DIR" && sh "$setup_tmp" -y --skip-deps --ref "$SUPABASE_REF" --project-dir ".runtime/supabase") 2>&1 \
    | tee "$setup_log" | { grep --line-buffered '^===>' || true; } \
    || die "O instalador oficial do Supabase falhou. A saída completa está em $setup_log (contém as chaves geradas; não compartilhe)."
  rm -f "$setup_tmp"
  trap - EXIT
fi

cp "$KIT_DIR/supabase-single-server.override.yml" "$SUPABASE_DIR/docker-compose.deskcomm.yml"
docker network inspect "$SINGLE_SERVER_NETWORK" >/dev/null 2>&1 \
  || docker network create "$SINGLE_SERVER_NETWORK" >/dev/null

supabase_env="$SUPABASE_DIR/.env"
set_env_var "$supabase_env" SUPABASE_PUBLIC_URL "https://${domain}"
set_env_var "$supabase_env" API_EXTERNAL_URL "https://${domain}/auth/v1"
set_env_var "$supabase_env" SITE_URL "https://${domain}"
set_env_var "$supabase_env" ADDITIONAL_REDIRECT_URLS "https://${domain}/auth/confirm,https://${domain}/**"
# ── E-mails de acesso: o GoTrue busca o MOLDE no app (#2109) ────────────────
# A função mora no _common.sh porque o update.sh também a chama, para quem
# instalou antes deste conserto (o porquê está lá). A base é a INTERNA do app,
# pela rede privada, e não o domínio público (#2587, o porquê também está lá). Gravada ANTES do
# `dc_supabase up -d --wait` de baixo: no primeiro boot o auth já nasce
# configurado, e numa re-execução o compose recria o contêiner cujo ambiente
# mudou.
# `gravar_modelos_do_gotrue` lê `APP_LOCALE` do .env do app para escolher o
# assunto dos e-mails de acesso: o arquivo precisa existir e já estar no idioma
# escolhido antes desta chamada (#6284).
[[ -f "$ROOT_DIR/.env" ]] || { umask 077; : > "$ROOT_DIR/.env"; chmod 600 "$ROOT_DIR/.env"; }
app_env="$ROOT_DIR/.env"
set_env_var "$app_env" APP_LOCALE "$APP_LOCALE"
gravar_modelos_do_gotrue "$supabase_env" "$BASE_INTERNA_DO_APP" "$app_env"
# Confirmacao de e-mail fica LIGADA: sem ela qualquer pessoa cria conta com
# um e-mail que nao e dela. Fixada aqui, e nao herdada do default do Supabase,
# para que um bump do SUPABASE_REF nao a desligue calado. Vigiado por
# tests/shell/single-server-installer.test.sh.
set_env_var "$supabase_env" ENABLE_EMAIL_AUTOCONFIRM false
set_env_var "$supabase_env" PROXY_DOMAIN "$domain"
set_env_var "$supabase_env" CERTBOT_EMAIL "admin@${domain}"
set_env_var "$supabase_env" SINGLE_SERVER_NETWORK "$SINGLE_SERVER_NETWORK"
# ── #2099: o Traefik da hospedagem também publica as APIs do Supabase ───────
# O Caddyfile.single-server roteia as seis prefixos do Supabase para o Envoy
# (`@supabase`); o docker-compose.traefik.yml foi escrito para Supabase
# EXTERNO e manda tudo para o app. Sem a rota, `/auth/v1/*` chega ao app — e o
# app não responde 404 por acaso: o pedido cai no CRM, que devolve 307 para
# `/login` com o `next` de volta (medido numa instalação real). O login do CRM
# só falha depois, com a instalação já verde.
#
# Até o #2933 quem denunciava isso era, SEM QUERER, o `v_sb_key()` do
# install.sh: ele batia na URL PÚBLICA e o 404 do app virava "chave inválida".
# O #2933 passou essa conferência a perguntar ao gateway INTERNO
# (`SUPABASE_INTERNAL_URL`), que é o certo atrás de Cloudflare laranja — e com
# isso a instalação perdeu a única prova de que a rota pública existe. Quem a
# devolve agora é a sonda `sondar_rota_publica_do_supabase` (`_common.sh`),
# chamada no FIM do install.sh só quando `REVERSE_PROXY=traefik`: ela bate em
# `${DOMAIN}/auth/v1/settings` com a anon key e morre, citando o #2099, se quem
# responder for o app — 404 ou o 3xx para `/login` (#2945).
#
# As etiquetas moram em supabase-single-server.override.yml e existem em todo
# modo; quem decide se o Traefik enxerga o Envoy é a chave gravada AQUI, ANTES
# do `dc_supabase up -d --wait`: no primeiro boot o contêiner já nasce com a
# rota, e numa re-execução o compose o recria porque o label mudou.
compose_file="docker-compose.yml:docker-compose.deskcomm.yml"
if [ "${REVERSE_PROXY:-caddy}" = "traefik" ]; then
  set_env_var "$supabase_env" TRAEFIK_ENABLE true
  set_env_var "$supabase_env" TRAEFIK_HOST "$domain"
  # Entrypoint/certresolver fora do padrão só chegam pelo ambiente de quem
  # instala: o install.sh descobre os dele (entrypoints_do_traefik) DEPOIS
  # desta subida, e a fase 2 — que depende da rota — já passou. Os defaults são
  # os mesmos do docker-compose.traefik.yml.
  set_env_var "$supabase_env" TRAEFIK_ENTRYPOINT "${TRAEFIK_ENTRYPOINT:-websecure}"
  set_env_var "$supabase_env" TRAEFIK_CERTRESOLVER "${TRAEFIK_CERTRESOLVER:-letsencrypt}"
  # Traefik em BRIDGE (Coolify, Dokploy): ele só alcança o Envoy numa rede que
  # os dois compartilhem. Com TRAEFIK_NETWORK exportado, um terceiro arquivo põe
  # o api-gw nessa rede e manda o Traefik procurá-lo nela. Sem a variável
  # (Traefik em modo host, como na Hostinger), nada muda: o host alcança
  # qualquer bridge.
  if [ -n "${TRAEFIK_NETWORK:-}" ]; then
    docker network inspect "$TRAEFIK_NETWORK" >/dev/null 2>&1 \
      || die "A rede Docker '${TRAEFIK_NETWORK}' (TRAEFIK_NETWORK) não existe. Confira o nome da rede do seu proxy com: docker network ls"
    cp "$KIT_DIR/supabase-single-server.traefik.yml" "$SUPABASE_DIR/docker-compose.deskcomm-traefik.yml"
    set_env_var "$supabase_env" TRAEFIK_NETWORK "$TRAEFIK_NETWORK"
    compose_file="${compose_file}:docker-compose.deskcomm-traefik.yml"
  fi
else
  # Gravado explicitamente, não deixado em aberto: uma re-execução em modo
  # Caddy sobre uma árvore que já foi Traefik desliga a rota, em vez de deixar
  # um `true` órfão interpolando.
  set_env_var "$supabase_env" TRAEFIK_ENABLE false
fi
set_env_var "$supabase_env" COMPOSE_FILE "$compose_file"
set_env_var "$supabase_env" COMPOSE_PROJECT_NAME "$(projeto_do_supabase)"
[[ -n "${API_GW_HTTP_PORT:-}" ]] && set_env_var "$supabase_env" API_GW_HTTP_PORT "$API_GW_HTTP_PORT"
gw_port="$(ler_env "$supabase_env" API_GW_HTTP_PORT)"

step "Subindo o Supabase local"
dc_supabase up -d --wait

anon_key="$(ler_env "$supabase_env" ANON_KEY)"
service_key="$(ler_env "$supabase_env" SERVICE_ROLE_KEY)"
postgres_password="$(ler_env "$supabase_env" POSTGRES_PASSWORD)"
[[ -n "$anon_key" && -n "$service_key" && -n "$postgres_password" ]] \
  || die "O Supabase nao gerou ANON_KEY, SERVICE_ROLE_KEY ou POSTGRES_PASSWORD."
postgres_password_uri="$(jq -rn --arg value "$postgres_password" '$value|@uri')"

if [[ -f "$CREDENTIALS_FILE" ]]; then
  owner_email="$(ler_env "$CREDENTIALS_FILE" OWNER_EMAIL)"
  owner_password="$(ler_env "$CREDENTIALS_FILE" OWNER_PASSWORD)"
else
  owner_email="admin@${domain}"
  owner_password="$(openssl rand -hex 16)"
  umask 077
  {
    printf 'OWNER_EMAIL=%s\n' "$owner_email"
    printf 'OWNER_PASSWORD=%s\n' "$owner_password"
  } > "$CREDENTIALS_FILE"
  chmod 600 "$CREDENTIALS_FILE"
fi

[[ -f "$ROOT_DIR/.env" ]] || { umask 077; : > "$ROOT_DIR/.env"; chmod 600 "$ROOT_DIR/.env"; }
set_env_var "$app_env" DOMAIN "$domain"
set_env_var "$app_env" ACME_EMAIL "admin@${domain}"
# #2099: quem ja tem um proxy reverso proprio nas portas 80/443 (a topologia
# que o unico_traefik() do kit documenta) exporta REVERSE_PROXY=traefik antes de
# chamar este instalador. Gravar "caddy" fixo sobrescrevia a escolha e o Caddy
# subia batendo de frente com o proxy da hospedagem. O default continua caddy:
# sem a variavel no ambiente, nada muda para quem ja instala hoje.
set_env_var "$app_env" REVERSE_PROXY "${REVERSE_PROXY:-caddy}"
set_env_var "$app_env" SINGLE_SERVER 1
set_env_var "$app_env" SINGLE_SERVER_NETWORK "$SINGLE_SERVER_NETWORK"
set_env_var "$app_env" PSQL_DOCKER_NETWORK "$SINGLE_SERVER_NETWORK"
set_env_var "$app_env" SUPABASE_INTERNAL_URL "http://127.0.0.1:${gw_port:-8000}"
set_env_var "$app_env" NEXT_PUBLIC_SUPABASE_URL "https://${domain}"
set_env_var "$app_env" NEXT_PUBLIC_SUPABASE_ANON_KEY "$anon_key"
set_env_var "$app_env" SUPABASE_SERVICE_ROLE_KEY "$service_key"
set_env_var "$app_env" SUPABASE_DB_URL "postgresql://postgres:${postgres_password_uri}@supabase-db:5432/postgres"
# Imagens: nao se grava nada aqui. O install.sh resolve a ultima versao
# publicada das TRES imagens e grava numero de versao (nunca tag movel).
set_env_var "$app_env" OWNER_EMAIL "$owner_email"
set_env_var "$app_env" OWNER_PASSWORD "$owner_password"
set_env_var "$app_env" APP_NAME DeskcommCRM
set_env_var "$app_env" APP_LOCALE "$APP_LOCALE"
# IA: nenhuma chave e gravada, entao ela nasce sem credencial (desligada) e o
# fim do install.sh aponta o caminho em IA > Credenciais. Chaves NAO sao
# zeradas: re-rodar este script nao pode apagar uma chave posta depois.
set_env_var "$app_env" SENTRY_DSN off

step "Configurando o CRM sem perguntas adicionais"
cd "$ROOT_DIR"
bash "$KIT_DIR/install.sh" --yes

# Cadastro público do GoTrue (#1653): `DISABLE_SIGNUP` (chave oficial do .env
# do Supabase) acompanha o modo de cadastro da instalação. Em instalação nova
# sem `SIGNUP_MODE` o modo é `aberto`, o .env copiado do Supabase já traz
# `DISABLE_SIGNUP=false` e a função nem mexe no arquivo — o passo existe para
# `SIGNUP_MODE=so_convite` declarado no .env e para reinstalação por cima de um
# banco que já está em "só convite".
if sincronizar_signup_mode_do_gotrue; then
  dc_supabase up -d --no-deps auth
fi

# E-mail de acesso (esqueci a senha, confirmar cadastro): o GoTrue passa a usar
# o SMTP do CRM. Sem SMTP no CRM, o aviso fica no fim, onde o dono o lê.
#
# #2755 — o aviso diz POR QUE rodar o update.sh: o app não leva o SMTP de
# /admin/email ao GoTrue, quem leva é o `sincronizar_smtp_do_gotrue` de lá. Sem o
# porquê, "rode o update.sh" na tela final parecia ordem sem motivo — a MESMA
# correção que a saída do update.sh recebeu. Cuidado com o par: os dois textos
# vivem separados (este arquivo é shell, com saída em ASCII), e é o teste de
# shell que cobra o porquê nos dois.
load_env "$app_env"
sincronizar_limite_de_tentativas_do_gotrue
if sincronizar_smtp_do_gotrue; then
  dc_supabase up -d --no-deps auth
  aviso_email="O e-mail de acesso (senha, cadastro) sai pelo SMTP configurado no CRM."
else
  aviso_email="ATENCAO: sem SMTP, 'esqueci a senha' e a confirmacao de cadastro NAO enviam e-mail.
Configure em /admin/email e rode bash hostgator-setup-kit/update.sh (ele roda mesmo sem versao nova) - e ele que leva o SMTP ao servico de login."
fi

cat <<EOF

Credenciais iniciais (arquivo protegido com permissao 600):
  usuario: ${owner_email}
  arquivo: ${CREDENTIALS_FILE} (OWNER_PASSWORD)

Supabase, banco, Auth, APIs, CRM, WhatsApp, Redis e proxy estao nesta VPS.
A IA inicia desativada; configure um provedor depois em Agente de IA.
${aviso_email}
EOF
