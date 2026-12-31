#!/usr/bin/env bash
# Helpers compartilhados pelos scripts do kit. Sourced, não executado direto.
set -euo pipefail

# Idioma da CLI (t(), IDIOMA_CLI) — ver o cabeçalho de _i18n.sh. Sourced aqui
# porque update.sh e os demais scripts do kit sourceiam _common.sh sem passar
# por install.sh; instalação já em andamento no mesmo processo (install.sh)
# mantém a escolha, já exportada em DESKCOMM_IDIOMA_CLI.
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/_i18n.sh"
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/_manifestos.sh"

COMPOSE="docker-compose.prod.yml"
COMPOSE_TRAEFIK="docker-compose.traefik.yml"
COMPOSE_NPM="docker-compose.npm.yml"
COMPOSE_CLOUDFLARED="docker-compose.cloudflared.yml"
# Overlay que constrói as imagens no lugar de puxá-las. Existe no repo com
# `pull_policy: never` nas três imagens e sai do MESMO commit que o `git
# checkout` deixou no disco — é o caminho de quem não consegue usar as imagens
# publicadas (ver construir_aqui_e_subir, abaixo).
COMPOSE_BUILD="docker-compose.build.yml"

# ── Arquitetura das imagens publicadas ───────────────────────────────────────
# O CI publica app, worker, scheduler e agente de voz em linux/amd64 e
# linux/arm64. O instalador escolhe também a imagem oficial WAHA NOWEB ARM64;
# Redis, Caddy e SRH já publicam manifestos ARM64. Sem reconhecer a arquitetura
# aqui, uma VPS A1 seria recusada antes de chegar ao fluxo que já tem imagens
# nativas para ela.
#
# A decisão fica pura no argumento para os testes simularem a arquitetura sem
# depender do runner. A leitura de `uname -m` é o único ponto ligado ao host.
arquitetura_suportada_pelo_kit() {
  case "${1:-}" in
    x86_64|amd64|aarch64|arm64) return 0 ;;
    *) return 1 ;;
  esac
}

# WAHA publica NOWEB em tags distintas por arquitetura. O instalador grava
# essa referência no .env; `enter_project` também cobre um .env antigo sem a
# variável. A tag é fixa e corresponde à mesma versão funcional em ambas.
# Bumpar é junto com o `docker-compose.prod.yml`, e a tag que sai entra em
# `waha_pin_antigo_do_kit`, para quem já instalou acompanhar.
imagem_waha_padrao_para_arquitetura() {  # <arquitetura> → imagem; pura no argumento
  case "${1:-}" in
    aarch64|arm64) printf '%s' 'devlikeapro/waha:noweb-arm-2026.11.1' ;;
    *)             printf '%s' 'devlikeapro/waha:latest-2026.11.1' ;;
  esac
}
imagem_waha_padrao_para_host() {
  imagem_waha_padrao_para_arquitetura "$(uname -m 2>/dev/null || true)"
}

# Quem já roda em ARM (#1266) tem no .env o WAHA que o install.sh antigo
# gravava — `devlikeapro/waha` e, desde 13/08/2026, `latest-…` —, e esses
# índices só têm linux/amd64. Troca SÓ esses valores conhecidos (e o vazio,
# em que o default do compose seria o amd64); qualquer outra escolha do
# operador, WAHA Plus inclusive, fica intacta. Pura nos argumentos.
waha_amd64_conhecido_em_arm() {  # waha_amd64_conhecido_em_arm <arquitetura> <WAHA_IMAGE do .env> → 0 = trocar
  case "${1:-}" in aarch64|arm64) ;; *) return 1 ;; esac
  case "${2:-}" in
    ""|devlikeapro/waha|devlikeapro/waha:latest|devlikeapro/waha:latest-2026.7.2|devlikeapro/waha:latest-2026.10.1|devlikeapro/waha:latest-2026.11.1) return 0 ;;
  esac
  return 1
}

# O pin que o kit gravava ANTES, nas duas arquiteturas. Em 30/11/2026 o
# WhatsApp passou a recusar a versão do WhatsApp Web embutida no 2026.7.2
# (2.3000.1043857760): as sessões NOWEB caíam com "Connection Failure" logo
# depois do "logging in" e nem sessão nova conseguia pedir QR. Só o 2026.8.1 em
# diante entende WAHA_NOWEB_WA_VERSION=auto-web (o 2026.7.2 loga "invalid
# format" e segue com a embutida), então quem tem este pin no .env só sai dele
# trocando a imagem. O 2026.10.1 que veio depois conecta e envia, mas o NOWEB
# dele para de receber mensagens (devlikeapro/waha#2346, corrigido na
# 2026.11.1; #5548). Troca SÓ os pins que o próprio kit gravou; uma tag que o
# operador escolheu (outro digest, WAHA Plus) fica como está. Pura no argumento.
waha_pin_antigo_do_kit() {  # waha_pin_antigo_do_kit <WAHA_IMAGE do .env> → 0 = trocar
  case "${1:-}" in
    devlikeapro/waha:latest-2026.7.2|devlikeapro/waha:noweb-arm-2026.7.2) return 0 ;;
    devlikeapro/waha:latest-2026.10.1|devlikeapro/waha:noweb-arm-2026.10.1) return 0 ;;
  esac
  return 1
}

# O padrão do WAHA que o `enter_project` exportou veio do kit que estava no
# disco quando ele rodou. No `update.sh` esse é o kit da versão de ORIGEM: ele
# roda antes do checkout, e a releitura do kit depois do checkout não reavalia
# variável já exportada. Com `WAHA_IMAGE` fora do `.env`, o Compose preferia
# esse ambiente ao padrão do compose novo, e o WAHA era recriado na imagem
# velha (#5975, v1.124.0 → v1.143.0 em x86_64).
#
# Troca SÓ no ambiente, nunca no `.env`, e só quando o valor exportado é um
# padrão do kit: a marca `WAHA_IMAGE_PADRAO_DO_KIT` (de um `enter_project` a
# partir deste conserto) ou, para kits de antes dela, um pin de
# `waha_pin_antigo_do_kit`. A escolha do operador — no `.env` ou exportada à
# mão — fica como está.
reavaliar_waha_padrao_no_ambiente() {  # reavaliar_waha_padrao_no_ambiente <envfile>
  local no_env
  no_env="$(sed -n 's/^WAHA_IMAGE=//p' "${1:-.env}" 2>/dev/null | tail -1 | tr -d "\"'")"
  [ -z "$no_env" ] || return 0
  if [ -z "${WAHA_IMAGE:-}" ] \
     || [ "${WAHA_IMAGE}" = "${WAHA_IMAGE_PADRAO_DO_KIT:-}" ] \
     || waha_pin_antigo_do_kit "$WAHA_IMAGE"; then
    WAHA_IMAGE="$(imagem_waha_padrao_para_host)"
    WAHA_IMAGE_PADRAO_DO_KIT="$WAHA_IMAGE"
    export WAHA_IMAGE WAHA_IMAGE_PADRAO_DO_KIT
  fi
}

# ── JÁ EXISTE UMA INSTALAÇÃO REAL AQUI? (#1266, corrigido pelo #1778) ───────
#
# A guarda do #1042 vivia no TOPO dos dois scripts, e por isso matava antes de
# chegar ao `construir_aqui_e_subir` (#1060/#1143) — a recuperação por build
# local para uma arquitetura sem imagem publicada. As duas mudanças tinham
# teste verde isoladamente e ninguém rodou as duas juntas: o resultado foi um
# `exit 1` na PRIMEIRA linha, que deixava uma instalação existente nessa
# arquitetura sem poder rodar `update.sh` de novo, e sem bandeira nenhuma.
#
# O sinal NÃO pode ser o estado do DIRETÓRIO. "compose + `.env`" chega junto
# numa instalação NOVA: o `.env` pode ter sido copiado de outra máquina, gerado
# por automação, ou deixado por uma rodada anterior do `--yes` que parou no
# meio. Com esse critério, um `install.sh --yes` numa VPS de arquitetura sem
# imagem publicada e com o `.env` já preenchido passava pela guarda como se
# fosse instalação existente e ia construir as imagens na própria VPS (15–25
# min) — exatamente o que a guarda do #1042 existe para impedir. E o `.env` sozinho nunca provou nada: o
# `git clone` de uma instalação nova pode trazer um `.env` de exemplo.
#
# O sinal do DIRETÓRIO entra como CONDIÇÃO, nunca como prova: sem compose nem
# `.env` não há nem nome de projeto para procurar, e o marcador — que só o
# install.sh escreve, e sempre ao lado do `.env` — é o mesmo par sem prova.
#
# O que prova é o que a instalação DEIXOU no Docker, e a guarda pergunta ao
# Docker diretamente. `nome_do_projeto_compose` mora mais abaixo, no bloco de
# proxy/nome de projeto; por isso o cálculo do nome fica em uma função só, e o
# resto a chama por nome em tempo de execução (o shell resolve a chamada
# quando ela acontece, não quando o arquivo é lido) — o que deixa esta função
# aqui em cima, onde a guarda precisa dela, sem depender da ordem do arquivo.
#
# O volume do Postgres NÃO entra: ele só existe no modo single-server e some
# junto com o `down -v` que o próprio kit ensina como receita de "recomeçar" —
# quem o encontrasse seria uma instalação derrubada, não uma instalação real.
MARCA_INSTALACAO_NOME=".deskcomm-instalado"

# O nome do projeto Docker DESTA instalação, na ordem que importa. O
# COMPOSE_PROJECT_NAME do `.env` manda quando existe (é o nome que os
# contêineres carregam no label); o derivado do diretório é o que o Compose
# usaria sem ele, e as duas entradas são testadas. Errar o nome faria a guarda
# não achar o contêiner de quem JÁ TEM instalação — e a recusa voltaria a matar
# a recuperação do #1775, que é exatamente o que o sinal de contêiner
# existe para não fazer.
#
# O derivado do diretório é REPETIDO aqui, e não chamado de
# `nome_do_projeto_compose`: essa função mora ~500 linhas abaixo deste ponto, e
# a guarda roda no TOPO do arquivo, quando ela ainda não existe (chamar por nome
# aqui daria "command not found" e a recusa do #1042 viraria um erro de
# sintaxe). A fórmula é a de lá — minúsculo, só [a-z0-9_-], com os `_`/`-` do
# INÍCIO aparados — e `tests/shell/` mede as duas cópias iguais.
nomes_do_projeto_da_instalacao() {  # nomes_do_projeto_da_instalacao <diretório>
  local dir="$1" declarado derivado
  declarado="$(sed -n 's/^[[:space:]]*COMPOSE_PROJECT_NAME=//p' "$dir/.env" 2>/dev/null \
    | head -1 | tr -d '\r' | tr -d '"'"'" | tr -d '[:space:]')"
  derivado="$(basename "$dir" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-')"
  derivado="${derivado#"${derivado%%[!_-]*}"}"
  # Um valor fora do que o Compose aceita como nome é melhor ignorado do que
  # procurado: o `--filter` não valida, e o nome errado devolve vazio — que é a
  # mesma resposta de "não achei", e é a que manda recusar.
  case "$declarado" in
    ''|*[!a-z0-9_-]*) ;;
    *) printf '%s\n%s\n' "$declarado" "$derivado" ; return 0 ;;
  esac
  printf '%s\n' "$derivado"
}

# Há contêiner (rodando OU parado) do projeto compose informado? O `-a` conta o
# que está parado: quem instalou e parou o CRM tem instalação do mesmo jeito, e
# parar o stack é uma pausa, não um desinstalar. `docker` fora do PATH (ou sem
# permissão no socket) devolve 1, que é a resposta que manda RECUSAR — nunca
# adivinhar instalação a partir de um `docker` que não respondeu.
conteiner_do_projeto_existe() {  # conteiner_do_projeto_existe <projeto compose>
  [ -n "${1:-}" ] || return 1
  command -v docker >/dev/null 2>&1 || return 1
  [ -n "$(docker ps -a -q --filter "label=com.docker.compose.project=$1" 2>/dev/null)" ]
}

instalacao_real_do_kit_aqui() {
  local d nome
  for d in "$PWD" "$PWD/deskcommcrm"; do
    [ -f "$d/$COMPOSE" ] && [ -f "$d/.env" ] || continue
    [ -f "$d/$MARCA_INSTALACAO_NOME" ] && return 0
    while IFS= read -r nome; do
      [ -n "$nome" ] || continue
      conteiner_do_projeto_existe "$nome" && return 0
      conteiner_do_projeto_existe "$nome-supabase" && return 0
    done <<EOF
$(nomes_do_projeto_da_instalacao "$d")
EOF
  done
  return 1
}

# O install.sh grava este marcador com a stack no ar, para que a guarda de
# arquitetura reconheça a instalação pelo QUE ELA DEIXOU, e não pelo que veio
# pronto no diretório. `chmod 600` pelo mesmo rigor do `.env`: o arquivo não é
# segredo, mas também não é para vazar.
marcar_instalacao_feita() {  # marcar_instalacao_feita [versão]
  # `local` um por linha, e o segundo já com o valor montado: no mesmo `local`,
  # o nome da esquerda ainda não existe quando a direita é avaliada, e com
  # `set -u` o `local dir=… marca="$dir/…"` morre em "unbound variable" — o
  # arquivo nunca era gravado e a instalação que deu certo mesmo assim é que
  # escondia o defeito.
  local dir="${PROJECT_DIR:-$PWD}"
  local marca="$dir/$MARCA_INSTALACAO_NOME"
  { printf 'instalado_em=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || echo desconhecido)"
    printf 'versao=%s\n' "${1:-}"; } > "$marca" 2>/dev/null || return 1
  chmod 600 "$marca" 2>/dev/null || true
}

# Ecoa: amd64 | arm64 | recuperar | nova
#
# A decisão é PURA no que recebe: `uname` e a leitura do disco ficam fora, para
# o teste simular as três respostas sem depender do runner nem de um diretório
# de verdade. Quem traduz em mensagem é `verificar_arquitetura_do_kit`.
veredito_da_arquitetura() {  # veredito_da_arquitetura <arquitetura> [0=nova | 1=instalação existente]
  local arch="${1:-}" existe="${2:-0}"
  case "$arch" in
    x86_64|amd64) printf 'amd64'; return 0 ;;
    aarch64|arm64) printf 'arm64'; return 0 ;;
  esac
  [ "$existe" = 1 ] && { printf 'recuperar'; return 0; }
  printf 'nova'
}

verificar_arquitetura_do_kit() {
  local arch existe=0
  arch="$(uname -m 2>/dev/null || t "desconhecida")"
  # O sinal de "instalação real" SÓ é perguntado quando a arquitetura não é
  # suportada. Em amd64 ou arm64 o veredito já está definido e a guarda
  # atravessa, então perguntar seria trabalho inútil — e, com o critério do
  # #1778, trabalho que chama o `docker` no TOPO do install.sh, antes de
  # qualquer passo do instalador. A seção 4 do teste de #1778 mede isso em
  # x86_64.
  if ! arquitetura_suportada_pelo_kit "$arch"; then
    instalacao_real_do_kit_aqui && existe=1
  fi

  case "$(veredito_da_arquitetura "$arch" "$existe")" in
    amd64|arm64) return 0 ;;
    recuperar)
      # O update.sh relê este arquivo depois do checkout da versão nova, e a
      # guarda roda de novo no topo: sem esta trava o dono lia o mesmo aviso
      # duas vezes na mesma atualização. A variável não é exportada, então a
      # trava vale para ESTE processo e nenhum script filho herda o silêncio.
      [ -n "${_DESKCOMM_AVISO_ARQ_DADO:-}" ] && return 0
      _DESKCOMM_AVISO_ARQ_DADO=1
      # `printf` e não c_ylw: este ponto roda no TOPO do arquivo, e as cores só
      # são definidas algumas linhas abaixo (é a mesma razão do `printf` da
      # recusa logo abaixo). O aviso vai para o STDERR, como a recusa: o
      # agent.sh manda a saída do update.sh para arquivo e o dono lê o fim dela.
      printf '%s\n' \
        "⚠ $(t "Este servidor usa arquitetura '{1}', e as imagens publicadas do DeskcommCRM são linux/amd64 e linux/arm64." "$arch")" \
        "  $(t "Como esta instalação JÁ EXISTE, sigo em frente: as imagens da versão alvo serão construídas nesta própria VPS.")" \
        "  $(t "Leva de 15 a 25 minutos. Uma instalação NOVA exige x86_64/amd64 ou ARM64/aarch64 com imagens publicadas.")" >&2
      return 0 ;;
  esac

  printf '%s\n' \
    "✖ $(t "Este servidor usa arquitetura '{1}', mas o DeskcommCRM não publica imagens para ela (linux/amd64 e linux/arm64 estão disponíveis)." "$arch")" \
    "  $(t '  Use uma VPS x86_64/amd64 ou ARM64/aarch64. Repetir o download não resolve.' | sed 's/^  //')" >&2
  return 1
}

# Este arquivo é compartilhado por várias ferramentas. A limitação de imagem só
# deve bloquear os dois caminhos que realmente instalam/atualizam contêineres.
# update.sh sourceia aqui antes de qualquer trabalho; install.sh sourceia depois
# de localizar/clonar o repo, mas ainda antes de consultar ou baixar imagens do
# DeskcommCRM.
_deskcomm_chamador="${BASH_SOURCE[1]:-}"
_deskcomm_chamador="${_deskcomm_chamador##*/}"
case "$_deskcomm_chamador" in
  install.sh|update.sh) verificar_arquitetura_do_kit || exit 1 ;;
esac
unset _deskcomm_chamador

# Proxy reverso desta instalação. Vem do .env (load_env), com default 'caddy' —
# ou seja, toda instalação que já existe continua exatamente como está.
#
#   caddy   → o kit sobe o próprio Caddy nas portas 80/443 (VPS "cru")
#   traefik → a VPS JÁ tem um Traefik nessas portas (Hostinger, Coolify,
#             Dokploy...). Entra o override, que desliga o Caddy e publica o app
#             por labels. Ver o cabeçalho de docker-compose.traefik.yml.
#   npm     → a VPS JÁ tem um Nginx Proxy Manager nessas portas (não lê labels
#             Docker — o roteamento é manual, na UI dele). Entra o override, que
#             desliga o Caddy e garante o `app` na rede/IP que o Proxy Host
#             espera. Ver o cabeçalho de docker-compose.npm.yml.
#   cloudflared → a instalação está ATRÁS DE NAT: nada pode publicar porta e o
#             acesso é resolvido pelo Cloudflare Tunnel. Entra o override, que
#             desliga o Caddy e sobe o `cloudflared` falando com app:3000 pela
#             rede interna. A configuração do túnel mora no painel da Cloudflare;
#             o .env guarda só CLOUDFLARE_TUNNEL_TOKEN. Ver o cabeçalho de
#             docker-compose.cloudflared.yml. NÃO é suportado no single-server
#             (install-single-server.sh recusa): lá o Caddy publica também as
#             APIs do Supabase.
#
# Todo `docker compose` do kit passa por aqui: com proxy externo, um comando sem
# o override subiria o Caddy e ele iria bater de frente com o proxy da hospedagem.
dc() {
  # Overlay da CA do Supabase (#829): só com a variável declarada, o arquivo da
  # CA existindo no disco (ca_do_supabase_ok) E o overlay no MESMO checkout — o
  # install.sh chama dc() antes do clone, e um -f apontando para arquivo que
  # não existe derruba o compose no meio da instalação. Entra por ÚLTIMO, depois
  # dos overlays de modo e de proxy, que é a ordem em que o compose aplica.
  local -a ca=()
  if ca_do_supabase_ok && [ -f docker-compose.supabase-ca.yml ]; then ca=(-f docker-compose.supabase-ca.yml); fi
  # Rede do Supabase self-hosted no MESMO host: sem este overlay o compose recria
  # app/worker/scheduler só nas redes do CRM e `supabase-db` deixa de resolver.
  if rede_do_supabase_ok && [ -f docker-compose.supabase-rede.yml ]; then ca+=(-f docker-compose.supabase-rede.yml); fi
  if trabalhadores_ligados; then ca+=(-f "$COMPOSE_TRABALHADORES"); fi
  if [ "${SINGLE_SERVER:-0}" = "1" ]; then
    # #2099: o single-server também respeita o proxy da hospedagem. Os dois
    # ramos eram `if SINGLE_SERVER` → return ANTES do seletor, então o
    # docker-compose.traefik.yml (ou npm) nunca entrava aqui: o Caddy do
    # single-server subia e perdia o bind das 80/443 para o Traefik/NPM que já
    # estava lá. Junta os dois: o overlay do proxy vem DEPOIS do overlay do
    # single-server, e o padrão (sem a variável) continua só o single-server.
    case "${REVERSE_PROXY:-caddy}" in
    traefik) docker compose -f "$COMPOSE" -f docker-compose.single-server.yml -f "$COMPOSE_TRAEFIK" ${ca[@]+"${ca[@]}"} "$@" ;;
    npm)     docker compose -f "$COMPOSE" -f docker-compose.single-server.yml -f "$COMPOSE_NPM" ${ca[@]+"${ca[@]}"} "$@" ;;
    *)       docker compose -f "$COMPOSE" -f docker-compose.single-server.yml ${ca[@]+"${ca[@]}"} "$@" ;;
    esac
    return
  fi
  case "${REVERSE_PROXY:-caddy}" in
  traefik) docker compose -f "$COMPOSE" -f "$COMPOSE_TRAEFIK" ${ca[@]+"${ca[@]}"} "$@" ;;
  npm)     docker compose -f "$COMPOSE" -f "$COMPOSE_NPM" ${ca[@]+"${ca[@]}"} "$@" ;;
  cloudflared) docker compose -f "$COMPOSE" -f "$COMPOSE_CLOUDFLARED" ${ca[@]+"${ca[@]}"} "$@" ;;
  *)       docker compose -f "$COMPOSE" ${ca[@]+"${ca[@]}"} "$@" ;;
  esac
}

# A mesma lista de -f, como texto, para as mensagens que ensinam o comando ao
# dono. Se a mensagem omitisse o override numa instalação com proxy externo, o
# próprio dono derrubaria o site seguindo a instrução do kit.
dc_files() {
  # Mesma condição do dc() (#829): a mensagem que ensina o comando tem de
  # carregar o overlay da CA quando o kit mesmo o usaria — sem isso o dono
  # refaz o `up -d` sem a CA e o app volta a sem-verificação.
  local sufixo=""
  if ca_do_supabase_ok && [ -f docker-compose.supabase-ca.yml ]; then
    sufixo=" -f docker-compose.supabase-ca.yml"
  fi
  if rede_do_supabase_ok && [ -f docker-compose.supabase-rede.yml ]; then
    sufixo="${sufixo} -f docker-compose.supabase-rede.yml"
  fi
  if trabalhadores_ligados; then sufixo="${sufixo} -f $COMPOSE_TRABALHADORES"; fi
  if [ "${SINGLE_SERVER:-0}" = "1" ]; then
    # #2099: mesma junção de dc() — a lista de -f tem de bater com o que dc()
    # realmente roda, ou a mensagem ensinaria o dono a omitir o overlay do
    # proxy e o próprio dono derrubaria o site seguindo a instrução do kit.
    case "${REVERSE_PROXY:-caddy}" in
    traefik) printf -- '-f %s -f %s -f %s%s' "$COMPOSE" docker-compose.single-server.yml "$COMPOSE_TRAEFIK" "$sufixo" ;;
    npm)     printf -- '-f %s -f %s -f %s%s' "$COMPOSE" docker-compose.single-server.yml "$COMPOSE_NPM" "$sufixo" ;;
    *)       printf -- '-f %s -f %s%s' "$COMPOSE" docker-compose.single-server.yml "$sufixo" ;;
    esac
    return
  fi
  case "${REVERSE_PROXY:-caddy}" in
  traefik) printf -- '-f %s -f %s%s' "$COMPOSE" "$COMPOSE_TRAEFIK" "$sufixo" ;;
  npm)     printf -- '-f %s -f %s%s' "$COMPOSE" "$COMPOSE_NPM" "$sufixo" ;;
  cloudflared) printf -- '-f %s -f %s%s' "$COMPOSE" "$COMPOSE_CLOUDFLARED" "$sufixo" ;;
  *)       printf -- '-f %s%s' "$COMPOSE" "$sufixo" ;;
  esac
}

# ── Trabalhadores de IA (peça opcional) ───────────────────────────────────────
#
# Ligada por UMA chave no .env, TRABALHADORES_PROGRAMAS (claude,codex), que só o
# trabalhadores.sh escreve. Vazia ou ausente, o overlay nem entra na lista de -f,
# e o Docker não sabe que a peça existe. Os serviços têm `profiles`, então o
# `up -d` do CRM nunca os sobe nem espera por eles: quem os sobe são as funções
# daqui, e nenhuma falha delas pode derrubar ou desfazer uma atualização.
COMPOSE_TRABALHADORES="docker-compose.trabalhadores.yml"

programas_dos_trabalhadores() {  # nome fora da lista vale como desligado
  local p lista="${TRABALHADORES_PROGRAMAS:-}"
  for p in claude codex; do
    case ",${lista// /}," in *",$p,"*) printf '%s ' "$p" ;; esac
  done
}

trabalhadores_ligados() {
  [ -n "$(programas_dos_trabalhadores)" ] && [ -f "$COMPOSE_TRABALHADORES" ]
}

dc_trabalhadores() {  # dc_trabalhadores <prazo em segundos> <argumentos do compose...>
  local prazo="$1"; shift
  # shellcheck disable=SC2046
  com_prazo "$prazo" docker compose $(dc_files) --profile trabalhadores-claude --profile trabalhadores-codex \
    --profile trabalhadores-baixar "$@"
}

servicos_dos_trabalhadores() {  # sem argumento, os dos programas ligados
  local p
  [ $# -gt 0 ] || set -- $(programas_dos_trabalhadores)
  for p in "$@"; do printf 'porteiro-%s trabalhador-%s porteiro-%s-chave trabalhador-%s-chave ' "$p" "$p" "$p" "$p"; done
}

parar_trabalhadores() {
  trabalhadores_ligados || return 0
  # shellcheck disable=SC2046
  dc_trabalhadores 90 stop $(servicos_dos_trabalhadores) >/dev/null 2>&1
}

remover_trabalhadores() {  # a conta conectada fica no volume
  trabalhadores_ligados || return 0
  # Os dois, e não só os ligados: um que foi desligado antes não pode sobrar.
  # shellcheck disable=SC2046
  dc_trabalhadores 90 rm -sf $(servicos_dos_trabalhadores claude codex) >/dev/null 2>&1
}

subir_trabalhadores() {  # só com o que já está no disco: não baixa nem constrói
  if ! trabalhadores_ligados || acesso_pendente; then return 0; fi
  # shellcheck disable=SC2046
  dc_trabalhadores 180 up -d --pull never --no-build $(servicos_dos_trabalhadores) >/dev/null 2>&1
}

# O que a pessoa faz quando a imagem deles não desce. Também serve ao Contribuidor, que usa a mesma.
QUANDO_TENTAR="Tente de novo daqui a pouco."
orientar_download_da_imagem() {  # orientar_download_da_imagem <imagem:versão> <política>
  local ref="$1" versao="${1##*:}" estado
  case "$ref" in "$IMG_TRABALHADORES":*) ;; *) return 0 ;; esac
  QUANDO_TENTAR="Veja acima o que fazer."
  estado="$(ghcr_status "${IMG_TRABALHADORES##*/}" "$versao")"
  # Pacote privado não ganha nem o passe de leitura, e a sonda acima devolve 000, igual a sem rede.
  [ "$estado" != 000 ] || estado="$(curl -s -o /dev/null --max-time 6 -w '%{http_code}' \
    "https://${IMG_NS%%/*}/token?scope=repository:${IMG_TRABALHADORES#*/}:pull&service=${IMG_NS%%/*}" 2>/dev/null)" || estado=000
  case "$estado" in
    401|403)
      c_ylw "  O registro recusou o download: a imagem dos trabalhadores de IA ainda não foi aberta ao público."
      c_ylw "  O defeito não é deste servidor, e só quem publica o CRM resolve. Avise em:"
      c_ylw "    https://github.com/${IMG_NS#*/}/DeskcommCRM/issues"
      if [ "$2" != always ]; then
        c_ylw "  Se não quiser esperar, monte a imagem aqui (uns 200 MB) e rode de novo o que você tentou:"
        c_ylw "    cd $PWD && docker build -t $ref -f docker/trabalhadores/Dockerfile ."
      fi ;;
    404)
      c_ylw "  A versão $versao ainda não tem a imagem dos trabalhadores de IA. Ela sai alguns minutos depois de cada versão."
      c_ylw "  Espere meia hora e rode de novo. Se continuar, atualize o CRM: bash hostgator-setup-kit/update.sh" ;;
    200)
      c_ylw "  A imagem está publicada, e o download parou no meio. Rode de novo em alguns minutos." ;;
    *)
      c_ylw "  Este servidor não conseguiu falar com ${IMG_NS%%/*}, de onde vem a imagem dos trabalhadores de IA."
      c_ylw "  Confira a internet e o firewall do servidor e rode de novo." ;;
  esac
}

baixar_trabalhadores() {  # a imagem nossa e os programas de terceiros, da origem oficial
  local p ids=""
  trabalhadores_ligados || return 0
  for p in $(programas_dos_trabalhadores); do
    case "$p" in claude) ids="$ids claude_code" ;; *) ids="$ids $p" ;; esac
  done
  if [ "${TRABALHADORES_PULL_POLICY:-always}" != "never" ]; then
    # Versão com número não muda: a que já está no disco serve, e o registro nem é consultado.
    dc_trabalhadores 900 pull -q --policy "$([ "${TRABALHADORES_PULL_POLICY:-always}" = missing ] && echo missing || echo always)" \
      trabalhadores-baixar || { orientar_download_da_imagem "${TRABALHADORES_IMAGE:-${IMG_TRABALHADORES}:stable}" "${TRABALHADORES_PULL_POLICY:-always}"; return 1; }
  fi
  # shellcheck disable=SC2086
  dc_trabalhadores 3600 run --rm -T trabalhadores-baixar $ids
}

# Chamada no fim da atualização, com o CRM já provado de pé. Devolve 1 para quem
# chama AVISAR, nunca para desfazer.
atualizar_trabalhadores() {
  TRABALHADORES_CONFERIDOS=1
  trabalhadores_ligados || return 0
  baixar_trabalhadores && subir_trabalhadores
}

avisar_trabalhadores_parados() {
  c_ylw "⚠ Os trabalhadores de IA ficaram parados. O CRM funciona sem eles. Com o CRM no ar, ligue de novo:"
  c_ylw "    bash hostgator-setup-kit/trabalhadores.sh ligar"
}

# A volta deles no gatilho de saída. Quem vem de uma versão que não os conhece é atualizado
# pelo update.sh DELA, que só relê este arquivo e nunca chama `atualizar_trabalhadores`: a
# imagem da versão nova ainda não desceu, e é aqui que ela desce.
devolver_trabalhadores() {  # devolver_trabalhadores <código de saída da execução>
  if [ -n "${TRABALHADORES_CONFERIDOS:-}" ]; then
    subir_trabalhadores || true  # o update.sh já tentou, e já avisou se não deu
  elif [ "$1" = 0 ] && [ "${UPDATE_STATUS:-}" = "concluído" ]; then
    atualizar_trabalhadores || avisar_trabalhadores_parados
  else
    subir_trabalhadores || avisar_trabalhadores_parados
  fi
}

# ── A CA do Supabase, declarada UMA vez (#829) ────────────────────────────────
#
# O pooler da nuvem apresenta uma cadeia que a trust store padrão não conhece
# (SELF_SIGNED_CERT_IN_CHAIN quando o cliente exige verificação). Fornecer a CA
# oficial resolve — mas até aqui não existia caminho declarado: o runtime
# (app/worker/scheduler) e os clientes Postgres EFÊMEROS do kit
# (`docker run postgres:17-alpine psql`) moram em lugares diferentes e cada um
# precisava do arquivo por conta própria, com override de Compose só para o
# app/worker justamente não cobrindo os temporários.
#
# Daqui em diante é UMA chave no .env, lida pelos três consumidores:
#
#   SUPABASE_SSL_ROOT_CERT=/root/certs/prod-ca-2021.crt
#
# Caminho desta MÁQUINA (host), não do contêiner — o kit monta o arquivo
# somente-leitura no caminho fixo abaixo e traduz para cada cliente:
#   • psql/pg_dump efêmeros → -v ...:ro + PGSSLROOTCERT (libpq);
#   • app/worker/scheduler  → overlay docker-compose.supabase-ca.yml
#     (volume :ro + NODE_EXTRA_CA_CERTS), que dc() só acrescenta com a CA pronta;
#   • quem lê .env direto (node, cliente Node fora do compose) → a própria
#     chave, documentada em .env.example.
# A verificação NUNCA é desligada. No Node (NODE_EXTRA_CA_CERTS) a CA soma à
# trust store. Na libpq, o PGSSLROOTCERT apontando para um arquivo que existe
# faz `sslmode=require` se comportar como verify-ca (comportamento documentado
# da libpq): com a CA declarada, uma URL com require passa a verificar a cadeia
# nos psql do kit — e uma CA errada faz esses psql falharem fechado.
# Chave ausente = o kit faz o que sempre fez (o healthcheck só informa).
#
# O download oficial (a mesma CA da issue):
#   curl -fsSL -o /root/certs/prod-ca-2021.crt \
#     https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt
CA_NO_CONTAINER="/etc/deskcomm/ca/supabase-ca.crt"

# stdout: o caminho ABSOLUTO do arquivo (o docker recusa bind relativo).
# stderr: o que falta, sempre com o nome da variável — é a frase que o
# diagnóstico mostra quando há falha de certificado, no lugar do
# `SELF_SIGNED_CERT_IN_CHAIN` cru que a issue reportou.
# Quem só quer saber se está pronta: ca_do_supabase_ok.
ca_do_supabase() {
  local p="${SUPABASE_SSL_ROOT_CERT:-}"
  if [ -z "$p" ]; then
    printf '%s' "SUPABASE_SSL_ROOT_CERT não está declarada no .env — sem ela o kit não recebe a CA do Supabase. Declare SUPABASE_SSL_ROOT_CERT=/caminho/do/prod-ca-2021.crt (baixe com: curl -fsSL -o /root/certs/prod-ca-2021.crt https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt)" >&2
    return 1
  fi
  case "$p" in /*) ;; *) p="$PWD/$p" ;; esac
  if [ ! -f "$p" ] || [ ! -r "$p" ]; then
    printf '%s' "SUPABASE_SSL_ROOT_CERT aponta para '$p', e este arquivo não existe (ou não é legível). Corrija o caminho no .env — a CA fica FORA do checkout, e o kit só monta arquivo que existe." >&2
    return 1
  fi
  printf '%s' "$p"
}

# Silenciosa, para as decisões de montagem (dc/pg_container): sem CA pronta o
# overlay de runtime NÃO entra — um bind para arquivo inexistente faria o
# compose criar um DIRETÓRIO no lugar da CA e subir o app sem ela.
ca_do_supabase_ok() { ca_do_supabase >/dev/null 2>&1; }

# SUPABASE_DOCKER_NETWORK: nome da rede docker de um Supabase self-hosted que roda
# no mesmo host (ex.: supabase_default). Só vale se a rede existir — uma rede
# `external` ausente derruba o `up` inteiro.
rede_do_supabase_ok() {
  [ -n "${SUPABASE_DOCKER_NETWORK:-}" ] && docker network inspect "$SUPABASE_DOCKER_NETWORK" >/dev/null 2>&1
}

# A chave declarada com a rede ausente deixa o overlay de fora sem um pio, e o
# `supabase-db` volta a não resolver no próximo `up -d`. Uma linha no log da
# atualização (que a tela mostra) aponta a causa antes do rollback.
aviso_rede_do_supabase() {
  if [ -n "${SUPABASE_DOCKER_NETWORK:-}" ] && ! rede_do_supabase_ok; then
    c_ylw "⚠ SUPABASE_DOCKER_NETWORK=$SUPABASE_DOCKER_NETWORK está no .env, mas essa rede não existe neste servidor (docker network ls). Sigo SEM ligar o CRM à rede do Supabase; se o banco é o supabase-db, o worker não vai achá-lo. Corrija o nome no .env ou suba o Supabase antes de atualizar."
  fi
}

# psql/pg_dump efêmeros. No modo single-server o Postgres só é alcançável pela
# bridge privada (supabase-db), nunca por porta pública.
#
# Com a CA declarada, todo contêiner efêmero nasce com o arquivo montado
# somente-leitura e PGSSLROOTCERT apontando para ele: é o que faz uma connection
# string com `sslmode=verify-full` (ou um teste `PGSSLMODE=verify-full`)
# validar cadeia dentro do contêiner. Idempotente por construção — cada chamada
# monta de novo o MESMO caminho fixo, sem acumular flag nenhuma.
pg_container() {
  local -a rede=() ca=()
  local caminho=""
  # Sem PSQL_DOCKER_NETWORK, a rede do Supabase do mesmo host serve também ao
  # psql/pg_dump do kit (backup, baseline): quem declarou uma não declara duas.
  if [ -n "${PSQL_DOCKER_NETWORK:-}" ]; then rede=(--network "$PSQL_DOCKER_NETWORK")
  elif rede_do_supabase_ok; then rede=(--network "$SUPABASE_DOCKER_NETWORK"); fi
  # `local caminho` na linha de cima, não em `local caminho="$(...)"`: com a
  # atribuição junto, o status do comando substituído some dentro do `local` e
  # este `if` aceitaria uma CA quebrada como se estivesse pronta.
  if caminho="$(ca_do_supabase 2>/dev/null)"; then
    ca=(-v "$caminho:$CA_NO_CONTAINER:ro" -e "PGSSLROOTCERT=$CA_NO_CONTAINER")
  fi
  docker run --rm ${rede[@]+"${rede[@]}"} ${ca[@]+"${ca[@]}"} "$@"
}

# ── MODO SINGLE-SERVER: o Supabase que o kit instala e opera ─────────────────
#
# Só vale com SINGLE_SERVER=1 (install-single-server.sh). Nada aqui roda numa
# instalação comum: todo call site pergunta pelo modo antes.
#
# A versão do Supabase self-hosted é UMA, e mora aqui: o instalador a instala e
# o update.sh leva quem já instalou até ela (atualizar_supabase_single_server).
# Sem `readonly`: o update.sh relê este arquivo depois do checkout.
# Esta ref foi conferida em ARM64: todas as 11 imagens do compose oficial têm
# manifesto linux/arm64. Antes de atualizar a ref, confira as imagens novamente
# com `preflight_supabase_da_ref <ref nova> linux/arm64` (e linux/amd64), de
# _supabase-images.sh: a troca da ref reprova tests/shell/single-server-installer.test.sh,
# que a fixa, e é ali que esta conferência é cobrada — não na promoção de
# `stable`, onde uma falha de rede ou do upstream seguraria a release de todos.
SUPABASE_REF="self-hosted/v0.8.1"

dir_do_supabase() { printf '%s/.runtime/supabase' "${PROJECT_DIR:-$PWD}"; }

# O compose oficial declara `name: supabase` e `container_name` fixos
# (supabase-db, supabase-envoy…). Dois Supabase na mesma VPS — o nosso e outro
# qualquer, ou o de uma segunda árvore do CRM — brigariam pelos mesmos nomes. O
# projeto leva o nome do projeto do CRM (o override tira os container_name), e
# a identidade continua sendo a árvore: ver recusar_supabase_de_outra_arvore.
projeto_do_supabase() { printf '%s-supabase' "$(nome_do_projeto_atual)"; }

# `docker compose` do Supabase, com o ambiente LIMPO. O load_env exporta o .env
# inteiro do CRM, e variável de ambiente vence o .env do projeto na
# interpolação: sem o `env -i`, o SMTP_HOST/SMTP_PORT do CRM entrariam no lugar
# dos do Supabase. O nome do projeto vai explícito pelo mesmo motivo.
dc_supabase() {
  (cd "$(dir_do_supabase)" && env -i PATH="$PATH" HOME="${HOME:-/root}" \
    ${DOCKER_HOST:+DOCKER_HOST="$DOCKER_HOST"} \
    ${DOCKER_CONTEXT:+DOCKER_CONTEXT="$DOCKER_CONTEXT"} \
    ${DOCKER_CONFIG:+DOCKER_CONFIG="$DOCKER_CONFIG"} \
    COMPOSE_PROJECT_NAME="$(projeto_do_supabase)" docker compose "$@")
}

# Invariante 8 (docs/doctrine/packaging.md) para o projeto do Supabase: o
# mesmo guarda do CRM, perguntando pelos contêineres do Supabase e pela pasta
# que os criou.
recusar_supabase_de_outra_arvore() {  # recusar_supabase_de_outra_arvore [como reportar]
  local projeto dir
  projeto="$(projeto_do_supabase)"; dir="$(dir_do_supabase)"
  COMPOSE_PROJECT_NAME="$projeto" PROJECT_DIR="$dir" COMPOSE=docker-compose.yml \
    recusar_projeto_de_outra_arvore "$@"
}

# Valor para o .env do Supabase, que só o dotenv do Compose lê: aspas duplas
# com `\`, `"` e `$` escapados (o Compose os desfaz; medido no install.sh, envq).
valor_compose() { printf '"%s"' "$(printf '%s' "${1-}" | sed 's/[\\"$]/\\&/g')"; }

# ── O GoTrue manda e-mail pelo SMTP do CRM ───────────────────────────────────
#
# O compose oficial aponta o GoTrue para `supabase-mail`, que não existe em
# produção: "esqueci a senha" e a confirmação de cadastro não chegariam. O SMTP
# do CRM (#1176) é a fonte, na MESMA precedência de lib/email/config.ts: a
# linha da tela /admin/email, se existe; senão o .env. Sem SMTP, a Resend do
# CRM (resend_da_instalacao), que é o que o app usa nesse caso. Sai 1 (e não
# toca em nada) quando o CRM não tem nenhum dos dois — quem chama avisa o dono.
sincronizar_smtp_do_gotrue() {
  local env_sb sep=$'\x1f' linha="" host porta usuario senha remetente nome
  env_sb="$(dir_do_supabase)/.env"
  [ -f "$env_sb" ] || return 1
  linha="$(psql_run -tA -F "$sep" -c "select coalesce(smtp_host,''), smtp_port,
      coalesce(smtp_username,''),
      coalesce(case when smtp_password_encrypted is null then '' else public.fn_decrypt_oauth(smtp_password_encrypted) end,''),
      coalesce(from_email,''), coalesce(from_name,'')
    from public.platform_smtp_settings where id = 1" 2>/dev/null)" || linha=""
  if [ -n "$linha" ]; then
    IFS="$sep" read -r host porta usuario senha remetente nome <<<"$linha"
  else
    host="${SMTP_HOST:-}"; porta="${SMTP_PORT:-587}"; usuario="${SMTP_USERNAME:-}"
    senha="${SMTP_PASSWORD:-}"; remetente="${SMTP_FROM_EMAIL:-}"; nome="${SMTP_FROM_NAME:-}"
  fi
  if [ -z "$host" ] || [ -z "$remetente" ]; then
    # Sem SMTP o app envia pela Resend (lib/email/roteador.ts) — e o GoTrue também pode.
    linha="$(resend_da_instalacao)" || return 1
    IFS="$sep" read -r senha remetente <<<"$linha"
    host=smtp.resend.com; porta=465; usuario=resend
  fi
  set_env_var "$env_sb" SMTP_HOST "$(valor_compose "$host")"
  set_env_var "$env_sb" SMTP_PORT "${porta:-587}"
  set_env_var "$env_sb" SMTP_USER "$(valor_compose "$usuario")"
  set_env_var "$env_sb" SMTP_PASS "$(valor_compose "$senha")"
  set_env_var "$env_sb" SMTP_ADMIN_EMAIL "$(valor_compose "$remetente")"
  set_env_var "$env_sb" SMTP_SENDER_NAME "$(valor_compose "${nome:-${APP_NAME:-DeskcommCRM}}")"
}

# A Resend também fala SMTP (smtp.resend.com:465, usuário `resend`, senha = a
# chave). Sem isto, a instalação com e-mail SÓ pela Resend deixava o GoTrue no
# `supabase-mail` de mentira, e o cadastro por convite morria em 500 "Error
# sending confirmation email" (medido numa VPS v1.85.0).
#
# Mesma precedência de valorDaInstalacao (lib/instalacao/config.ts), chave a
# chave: a linha de `platform_config` manda, inclusive vazia; sem linha, o
# .env; banco que não respondeu, o .env. O segredo da tela é AES-256-GCM com a
# AI_CRED_AES_KEY, que mora no app e não no banco: quem abre o envelope é o Node
# do contêiner do app, e a chave de cifra nunca sai dele. Envelope que não abre
# vale vazio, como no app. Imprime "chave<US>remetente"; sai 1 sem os dois.
resend_da_instalacao() {
  local sep=$'\x1f' linhas chave eh valor ct iv tag
  local api="${RESEND_API_KEY:-}" de="${RESEND_FROM_EMAIL:-}"
  linhas="$(psql_run -tA -F "$sep" -c "select chave, eh_segredo, coalesce(valor,''),
      coalesce(encode(ciphertext,'hex'),''), coalesce(encode(iv,'hex'),''), coalesce(encode(tag,'hex'),'')
    from public.platform_config where chave in ('RESEND_API_KEY','RESEND_FROM_EMAIL')" 2>/dev/null)" || linhas=""
  while IFS="$sep" read -r chave eh valor ct iv tag; do
    if [ "$eh" = t ]; then
      valor="$(printf '%s %s %s' "$ct" "$iv" "$tag" | (cd "${PROJECT_DIR:-$PWD}" && dc exec -T app node -e \
        "const [c,i,t]=require('fs').readFileSync(0,'utf8').trim().split(' ').map(h=>Buffer.from(h,'hex'));const d=require('crypto').createDecipheriv('aes-256-gcm',Buffer.from(process.env.AI_CRED_AES_KEY||'','base64'),i);d.setAuthTag(t);process.stdout.write(Buffer.concat([d.update(c),d.final()]).toString('utf8'))") 2>/dev/null)" || valor=""
    fi
    case "$chave" in
      RESEND_API_KEY) api="$valor" ;;
      RESEND_FROM_EMAIL) de="$valor" ;;
    esac
  done <<<"$linhas"
  api="$(printf '%s' "$api" | tr -d '[:space:]')"; de="$(printf '%s' "$de" | tr -d '[:space:]')"
  [ -n "$api" ] && [ -n "$de" ] || return 1
  printf '%s%s%s' "$api" "$sep" "$de"
}

# ── `so_convite` fecha o caminho DIRETO do GoTrue (#1653) ────────────────────
#
# O CRM já recusava cadastro sem convite na tela, na server action e na volta do
# Google, mas o GoTrue continuava aceitando `POST /auth/v1/signup` — com a anon
# key que vai para o navegador. A instalação que escolheu "só convite" acumulava
# conta que ninguém autorizou, e o dono não tinha porta para fechar.
#
# A única trava que fecha esse caminho é o `disable_signup` do próprio GoTrue, e
# ele NÃO tem API de configuração no self-hosted: medido no fonte
# supabase/auth v2.196.0, as rotas `/admin` são audit, users, generate_link, sso
# e oauth — nenhuma de config. Então o valor mora no `.env` do Supabase, na
# chave OFICIAL `DISABLE_SIGNUP`: o compose do Supabase no ref pinado já a
# mapeia (`GOTRUE_DISABLE_SIGNUP: ${DISABLE_SIGNUP}`) e o `.env.example` dele a
# traz como `false`. Uma variável nossa ao lado seria sombra: o override passaria
# a ignorar a oficial, e quem fechou o cadastro pela receita do Supabase seria
# reaberto em silêncio.
#
# Quem manda é o modo que o APP enxerga, na mesma precedência de
# lib/auth/politica-de-cadastro.ts: a linha de `platform_settings` (a tela de
# `/admin/cadastro`); sem linha, o piso `SIGNUP_MODE` do `.env` do CRM; valor
# irreconhecível no piso vale `aberto`. `so_convite` → true, os outros → false.
# Usar `aberto` quando falta a linha deixaria justamente a instalação que
# declarou `SIGNUP_MODE=so_convite` com o CRM fechado e o GoTrue aberto.
#
# Idempotente, e quem chama só reinicia o `auth` quando o arquivo MUDOU. Devolve
# 1 (sem tocar em nada) quando o valor já é o do modo, quando o banco não
# respondeu ou quando a coluna ainda não existe (instalação anterior à 0253):
# reabrir ou fechar o cadastro de uma instalação por causa de um soluço do
# banco seria o mesmo defeito que o memo pegajoso de `modoDeCadastro()` existe
# para evitar. "Banco falhou" e "sem linha" são respostas diferentes: a primeira
# não mexe, a segunda cai no piso.
sincronizar_signup_mode_do_gotrue() {
  local env_sb modo alvo atual
  env_sb="$(dir_do_supabase)/.env"
  [ -f "$env_sb" ] || return 1
  modo="$(psql_run -tA -c "select signup_mode from public.platform_settings where id = 1" 2>/dev/null)" || return 1
  modo="$(printf '%s' "$modo" | tr -d '[:space:]')"
  if [ -z "$modo" ]; then
    modo="$(sed -n 's/^SIGNUP_MODE=//p' "${PROJECT_DIR:-$PWD}/.env" 2>/dev/null | tail -n 1 | tr -d "\"' \t\r")"
    case "$modo" in aberto|com_aprovacao|so_convite) ;; *) modo=aberto ;; esac
  fi
  case "$modo" in
    so_convite) alvo=true ;;
    aberto|com_aprovacao) alvo=false ;;
    *) return 1 ;;
  esac
  atual="$(sed -n 's/^DISABLE_SIGNUP=//p' "$env_sb" | tail -n 1 | tr -d "\"' \t\r")"
  [ "$atual" = "$alvo" ] && return 1
  set_env_var "$env_sb" DISABLE_SIGNUP "$alvo"
  if [ "$alvo" = true ]; then
    c_ylw "Cadastro direto no Supabase: FECHADO (a instalação está em 'só convite'; convites seguem funcionando)."
  else
    c_ylw "Cadastro direto no Supabase: ABERTO (acompanha o modo '$modo' da instalação)."
  fi
  return 0
}

# ── O GoTrue conta as tentativas de senha e de segundo fator ────────────────
#
# Liga os dois ganchos do `supabase-single-server.override.yml` quando a função
# (migration 9791) está no banco e o papel do GoTrue pode executá-la, e desliga
# quando não está: gancho sem função é 500 em todo login. Por isso a chamada vem
# sempre DEPOIS do baseline ou do restore. Banco que não respondeu não muda nada.
# Só reinicia o auth quando o valor mudou; se o reinício falhar, o valor volta e
# a próxima chamada tenta de novo.
SONDA_DO_LIMITE_DE_TENTATIVAS="select to_regclass('public.auth_tentativas') is not null
  and has_schema_privilege('supabase_auth_admin', 'public', 'usage')
  and coalesce(has_function_privilege('supabase_auth_admin',
    to_regprocedure('public.fn_limite_de_tentativas_do_auth(jsonb)')::oid, 'execute'), false)"
sincronizar_limite_de_tentativas_do_gotrue() {
  local env_sb alvo atual
  [ "${SINGLE_SERVER:-0}" = "1" ] || return 0
  env_sb="$(dir_do_supabase)/.env"
  [ -f "$env_sb" ] || return 0
  alvo="$(psql_run -tA -c "$SONDA_DO_LIMITE_DE_TENTATIVAS" 2>/dev/null)" || return 0
  case "$alvo" in t) alvo=true ;; f) alvo=false ;; *) return 0 ;; esac
  atual="$(valor_do_env "$env_sb" LIMITE_DE_TENTATIVAS_NO_AUTH)"
  [ "${atual:-false}" = "$alvo" ] && return 0
  set_env_var "$env_sb" LIMITE_DE_TENTATIVAS_NO_AUTH "$alvo"
  if ! dc_supabase up -d --no-deps auth >/dev/null 2>&1; then
    set_env_var "$env_sb" LIMITE_DE_TENTATIVAS_NO_AUTH "${atual:-false}"
    c_ylw "$(t "⚠ Não consegui reiniciar o auth do Supabase com o limite de tentativas de login.")"
  fi
  return 0
}

# ── E-mails de acesso: o GoTrue busca o MOLDE no app (#2109) ────────────────
#
# O molde padrão do GoTrue linka para `/auth/v1/verify`, e o clique em "esqueci
# a senha" termina em `/login?error=link_invalido` (diagnóstico na #2109). As
# rotas `/email-templates/recovery` e `/email-templates/confirmation` do app
# emitem o link com `token_hash`, que `app/auth/confirm` sabe fechar.
#
# O compose oficial do Supabase não mapeia estas chaves para o serviço `auth`
# (só `GOTRUE_SMTP_*` e `GOTRUE_MAILER_URLPATHS_*`), então elas valem DUAS
# vezes: no .env do Supabase, que o compose interpola, e no
# `supabase-single-server.override.yml`, que as entrega ao contêiner.
#
# Chamada pelo install-single-server.sh e por atualizar_supabase_single_server,
# os dois com BASE_INTERNA_DO_APP (#2587): no single-server o auth está na rede
# privada `deskcomm_private`, onde o app atende pelo nome do serviço. Pelo
# domínio público a busca sai pelo IP da própria VPS, e atrás de um Traefik
# externo esse retorno (hairpin) não existe: o GoTrue dá timeout e o e-mail de
# recuperação não sai.
#
# A guarda aceita https:// e EXATAMENTE a base interna — nunca outro http. Um
# molde apontado para `localhost` seria pior que o padrão: dentro do contêiner
# do auth, localhost é o próprio auth.
#
# Valor já presente — no .env do Supabase ou no ambiente — manda: nada
# sobrescreve um molde que o operador apontou. A exceção é o padrão ANTIGO do
# kit, `SITE_URL` + caminho, que o próprio kit gravou antes do #2587: esse é
# reescrito para a base nova, e é assim que quem já instalou recebe o conserto.
BASE_INTERNA_DO_APP="http://app:3000"

# ── O IDIOMA do assunto dos e-mails de acesso (#4302) ──────────────────────
#
# O CORPO do molde já sai no idioma da instalação: quem o serve é o app
# (`/email-templates/...`), que lê `APP_LOCALE`. O ASSUNTO, não: o GoTrue o lê
# de `GOTRUE_MAILER_SUBJECTS_*`, e quem grava essa chave é este kit. Enquanto
# ela era português fixo, uma instalação em espanhol recebia « Confirma tu
# correo » no corpo e « Confirme seu e-mail » na caixa de entrada — meio e-mail
# traduzido, que é o defeito relatado na issue. O mesmo valia para o inglês
# (#6284): `idioma_da_instalacao` e o `case` do assunto não conheciam `en` e
# tudo o que não era `es` caía em português.
idioma_da_instalacao() {  # idioma_da_instalacao [.env do app]
  local env_app="${1:-${PROJECT_DIR:-$PWD}/.env}" valor
  valor="$(valor_do_env "$env_app" APP_LOCALE)"
  case "$valor" in
    es|es-*) printf 'es' ;;
    2)       printf 'es' ;;
    en|en-*) printf 'en' ;;
    3)       printf 'en' ;;
    fr|fr-*) printf 'fr' ;;
    4)       printf 'fr' ;;
    uk|uk-*) printf 'uk' ;;
    5)       printf 'uk' ;;
    *)       printf 'pt-BR' ;;
  esac
}

# A frase LITERAL de cada idioma — nunca um molde com variável. Chave que falta
# no dicionário cai no português em silêncio, e é assim que o espanhol vira
# português; por isso cada idioma tem a sua linha, e o texto é o mesmo título
# do molde no dicionário da interface (`lib/i18n/dicionario.ts`), cobrado por
# `tests/unit/email-do-sistema-segue-o-idioma.test.ts`.
assunto_do_email_de_acesso() {  # assunto_do_email_de_acesso <confirmation|recovery> <idioma> [marca]
  local modelo="$1" idioma="$2" marca="${3:-}" frase
  case "$modelo:$idioma" in
    confirmation:es) frase="Confirma tu correo" ;;
    confirmation:en) frase="Confirm your email" ;;
    confirmation:fr) frase="Confirmez votre e-mail" ;;
    confirmation:uk) frase="Підтвердьте e-mail" ;;
    confirmation:*)  frase="Confirme seu e-mail" ;;
    recovery:es)     frase="Restablecer tu contraseña" ;;
    recovery:en)     frase="Reset your password" ;;
    recovery:fr)     frase="Réinitialiser votre mot de passe" ;;
    recovery:uk)     frase="Скинути пароль" ;;
    recovery:*)      frase="Redefinir sua senha" ;;
    *) return 1 ;;
  esac
  if [ -n "${marca//[[:space:]]/}" ]; then
    printf '%s — %s' "$frase" "$marca"
  else
    printf '%s' "$frase"
  fi
}

gravar_modelos_do_gotrue() {  # gravar_modelos_do_gotrue <.env do Supabase> <https://DOMINIO | BASE_INTERNA_DO_APP> [.env do app]
  local env_sb="$1" base="${2:-}" env_app="${3:-${PROJECT_DIR:-$PWD}/.env}" site chave caminho valor atual idioma modelo semente semente_pt
  [ -f "$env_sb" ] || return 0
  case "$base" in https://?*|"$BASE_INTERNA_DO_APP") base="${base%/}" ;; *) return 0 ;; esac
  site="$(valor_do_env "$env_sb" SITE_URL)"; site="${site%/}"
  for chave in GOTRUE_MAILER_TEMPLATES_CONFIRMATION GOTRUE_MAILER_TEMPLATES_RECOVERY; do
    case "$chave" in
      *CONFIRMATION) caminho=/email-templates/confirmation ;;
      *) caminho=/email-templates/recovery ;;
    esac
    atual="$(valor_do_env "$env_sb" "$chave")"
    if [ -n "$atual" ]; then
      case "$site" in https://?*) ;; *) continue ;; esac
      [ "$atual" = "${site}${caminho}" ] || continue
    fi
    valor="${!chave:-}"
    [ -n "$valor" ] || valor="${base}${caminho}"
    set_env_var "$env_sb" "$chave" "$valor"
  done
  # O ASSUNTO dos dois e-mails. O GoTrue não o tira do molde: lê de uma
  # configuração própria (`GOTRUE_MAILER_SUBJECTS_*`), e sem ela manda o padrão
  # dele, em inglês — « Confirm Your Signup », « Reset Your Password » — por cima
  # do corpo em português. Na nuvem quem grava é o marca-emails.sh
  # (`mailer_subjects_*`); no single-server, ninguém gravava.
  #
  # SEM a marca, de propósito: o `APP_NAME` do .env do app ainda não existe
  # quando o instalador passa por aqui, e é só a semente — a marca de um
  # revendedor mora no banco (`platform_branding`). Um assunto com o nome do
  # produto vazaria nos e-mails dele. O texto é o título do molde
  # (`lib/email/templates/acesso-gotrue.ts`). Valor já presente manda, como no
  # molde: o assunto que o operador escreveu fica.
  #
  # O IDIOMA segue o `.env` do app (#4302): corpo em espanhol com assunto em
  # português é o meio-e-mail que a issue descreve. A única exceção ao "valor
  # presente manda" é a semente que este próprio kit gravou em português antes
  # deste conserto: numa instalação hoje em outro idioma ela é reescrita,
  # e o que o operador digitou (qualquer outro texto) continua intocado.
  idioma="$(idioma_da_instalacao "$env_app")"
  for chave in GOTRUE_MAILER_SUBJECTS_CONFIRMATION GOTRUE_MAILER_SUBJECTS_RECOVERY; do
    case "$chave" in
      *CONFIRMATION) modelo=confirmation ;;
      *)             modelo=recovery ;;
    esac
    semente="$(assunto_do_email_de_acesso "$modelo" "$idioma")"
    semente_pt="$(assunto_do_email_de_acesso "$modelo" pt-BR)"
    atual="$(valor_do_env "$env_sb" "$chave")"
    if [ -n "$atual" ]; then
      if [ "$idioma" != "pt-BR" ] && [ "$atual" = "$semente_pt" ]; then
        set_env_var "$env_sb" "$chave" "$semente"
      fi
      continue
    fi
    valor="${!chave:-}"
    [ -n "$valor" ] || valor="$semente"
    set_env_var "$env_sb" "$chave" "$valor"
  done
  return 0
}

# ── O aviso do Site URL, UMA vez, no update.sh sem token ────────────────────
# Por topologia, na mesma ordem do marca-emails.sh. O texto da nuvem (painel do
# Supabase + `export SUPABASE_ACCESS_TOKEN=sbp_...`) saía em TODA instalação —
# e mandava quem tem o Supabase na própria VPS a outra conta, atrás de uma chave
# que ali não serve.
#  - single-server: nada a dizer. O Site URL é do kit: o install-single-server.sh
#    grava SITE_URL e ADDITIONAL_REDIRECT_URLS com o domínio desde o nascimento.
#  - Supabase próprio (URL que não é *.supabase.co): o padrão de um Supabase
#    novo também é localhost:3000, mas a conferência é no .env DELE.
#  - nuvem, e URL vazia (topologia desconhecida): o texto de sempre.
# Mora aqui, e não no update.sh, porque o update.sh relê este arquivo depois do
# checkout: daqui em diante, um texto corrigido chega na própria atualização que
# o traz. (A atualização que traz ESTA função ainda roda o update.sh anterior,
# com o texto antigo embutido — o bash segue lendo o arquivo que abriu. No
# single-server ele não chega a sair: atualizar_supabase_single_server grava o
# marcador antes. No Supabase próprio sai uma última vez.)
aviso_do_site_url() {  # aviso_do_site_url <URL do app>
  local dom="${1%/}"
  [ "${SINGLE_SERVER:-0}" = "1" ] && return 0
  printf '\n'
  c_ylw "  ─── CONFIRA UMA COISA, UMA VEZ SÓ ─────────────────────"
  case "${NEXT_PUBLIC_SUPABASE_URL:-}" in
    https://*.supabase.co*|"")
      cat <<AVISO

  Os e-mails de acesso (esqueci minha senha, confirmação de cadastro,
  aceite de convite) levam para o endereço que estiver em Authentication
  → URL Configuration, no painel do Supabase. Instalações feitas antes de
  o instalador perguntar o token do Supabase ficaram com o padrão de
  projeto novo, \`http://localhost:3000\`, que só existe na máquina de
  quem desenvolve — e aí ninguém consegue redefinir a própria senha.

  Vale conferir. Se já estiver com os valores abaixo, não há nada a fazer:

       Site URL:       ${dom}
       Redirect URLs:  ${dom}/auth/confirm

  Este aviso não se repete — para o instalador cuidar disso sozinho, rode
  o update com \`export SUPABASE_ACCESS_TOKEN=sbp_...\` no ambiente.
AVISO
      ;;
    *)
      cat <<AVISO

  Os e-mails de acesso (esqueci minha senha, confirmação de cadastro,
  aceite de convite) levam para o endereço que o seu Supabase tem em
  SITE_URL. O padrão de um Supabase novo é \`http://localhost:3000\`, que só
  existe na máquina de quem desenvolve — e aí ninguém consegue redefinir a
  própria senha.

  Vale conferir no .env do seu Supabase. Se já estiver assim, não há nada a
  fazer; se mudar, recrie o contêiner auth dele (docker compose up -d auth,
  na pasta do Supabase — um restart não relê o .env):

       SITE_URL=${dom}
       ADDITIONAL_REDIRECT_URLS=${dom}/auth/confirm

  Este aviso não se repete.
AVISO
      ;;
  esac
}

# ── O pedido da estrela, UMA vez por instalação ─────────────────────────────
# Quem instala por `curl | bash` ou `git clone` nunca passa pela página do
# repositório, onde fica o botão. Sai no fim do install.sh e, para quem instalou
# antes de o pedido existir, na primeira atualização limpa feita pelo terminal;
# o marcador nasce junto com o texto, e daí em diante nenhum dos dois repete.
# O link vai para docs/obrigado.md, e não para a raiz: o caminho dela aparece
# com contagem de únicos no tráfego do repositório, e é o único número público
# de quantas pessoas chegaram ao fim de uma instalação.
MARCA_ESTRELA_NOME=".deskcomm-estrela-pedida"
pedido_de_estrela() {  # pedido_de_estrela <instalacao|atualizacao>
  local marca="${PROJECT_DIR:-$PWD}/$MARCA_ESTRELA_NOME"
  local url="https://github.com/melgarafael/DeskcommCRM/blob/main/docs/obrigado.md"
  [ -e "$marca" ] && return 0
  if [ "${1:-}" = atualizacao ]; then
    cat <<ESTRELA

  ⭐ Tudo no ar. Se o DeskcommCRM está te servindo, deixe uma estrela no
     GitHub (entre na sua conta e clique em Star, no topo da página):
     ${url}
     Este aviso aparece só uma vez.
ESTRELA
  else
    cat <<ESTRELA

$(c_grn "  ─── $(t "Uma ajuda de 10 segundos") ────────────────────────────")

  $(t "O DeskcommCRM é gratuito e aberto. Quando o CRM abrir aí, deixe uma")
  $(t "estrela no GitHub: abra o link abaixo, entre na sua conta (criar é")
  $(t "grátis) e clique em ☆ Star, no topo da página.")
  $(t "A estrela faz o projeto aparecer para mais gente. Não muda nada na")
  $(t "sua instalação e não custa nada.")

       ${url}
ESTRELA
  fi
  : > "$marca" 2>/dev/null || true
}

# ── O update.sh leva o Supabase até a versão pinada ──────────────────────────
#
# O `update.sh` oficial do Supabase faz o merge de três vias dos arquivos dele
# contra a versão de partida (.supabase-version), nunca toca em dado nem no
# .env (só acrescenta chave nova). Falhar aqui NÃO derruba a atualização do
# CRM: o Supabase segue na versão de antes e a próxima rodada tenta de novo.
atualizar_supabase_single_server() {
  local dir atual
  # O aviso do Site URL não tem o que dizer aqui: o Site URL é do kit (ver
  # aviso_do_site_url). O marcador nasce no corpo desta função, e não só no
  # update.sh, pelo motivo do #1653 lá embaixo: o update.sh ANTIGO, com o texto
  # da nuvem embutido, chama esta função antes de decidir o aviso pelo marcador.
  : > "${PROJECT_DIR:-$PWD}/.deskcomm-site-url-avisado" 2>/dev/null || true
  dir="$(dir_do_supabase)"
  [ -f "$dir/.env" ] || { c_red "⛔ $(t "Modo single-server sem {1}/.env — rode install-single-server.sh." "$dir")"; return 1; }
  cp "$KIT_DIR/supabase-single-server.override.yml" "$dir/docker-compose.deskcomm.yml" || return 1
  # O terceiro arquivo (Traefik em bridge) só existe em quem instalou com ele.
  if [ -f "$dir/docker-compose.deskcomm-traefik.yml" ]; then
    cp "$KIT_DIR/supabase-single-server.traefik.yml" "$dir/docker-compose.deskcomm-traefik.yml" || return 1
  fi
  set_env_var "$dir/.env" COMPOSE_PROJECT_NAME "$(projeto_do_supabase)"
  atual="$(sed -n 's/^ref=//p' "$dir/.supabase-version" 2>/dev/null | tail -1)"
  if [ "$atual" != "$SUPABASE_REF" ]; then
    step "$(t "Atualizando o Supabase desta VPS ({1} → {2})" "${atual:-$(t "desconhecida")}" "$SUPABASE_REF")"
    if ! (cd "$dir" && env -i PATH="$PATH" HOME="${HOME:-/root}" sh update.sh --to "$SUPABASE_REF" --yes); then
      c_ylw "$(t "⚠ O Supabase não foi atualizado; segue na versão {1}. A próxima atualização tenta de novo." "${atual:-$(t "anterior")}")"
    fi
  fi
  # #2109 — no corpo desta função, e não numa linha do update.sh, pelo mesmo
  # motivo do #1653 logo abaixo. Antes do `up -d --wait`: o compose recria o
  # auth com o ambiente novo, sem reinício à parte.
  gravar_modelos_do_gotrue "$dir/.env" "$BASE_INTERNA_DO_APP" "${PROJECT_DIR:-$PWD}/.env"
  if acesso_pendente || api_parada; then
    # A API do banco fica de fora até o acesso conferir. ponytail: as três peças
    # voltam depois com `docker start`, na imagem que já tinham; se a versão do
    # Supabase mudou aqui, é a próxima atualização que as recria.
    local servicos
    servicos="$(dc_supabase config --services | grep -vxE 'rest|studio|realtime')" || return 1
    # shellcheck disable=SC2086
    dc_supabase up -d --no-deps --wait $servicos || return 1
  else
    dc_supabase up -d --wait || return 1
  fi
  # #1653 — a sincronização do modo de cadastro mora AQUI, no corpo desta
  # função, e não numa linha do update.sh. Na atualização que traz este
  # conserto, quem executa é o update.sh ANTIGO: o bash segue lendo o arquivo
  # que abriu, e uma linha nova no texto do update.sh nunca roda (medido: o
  # `git checkout` troca o inode e o script antigo vai até o fim). O que o
  # update.sh antigo faz depois do checkout é reler este `_common.sh` e chamar
  # esta função — em toda versão com single-server (desde a v1.42.0) —, então
  # é o corpo NOVO dela que roda já na primeira atualização. Falha aqui é
  # aviso, não saída 1: o CRM segue atualizável.
  if sincronizar_signup_mode_do_gotrue; then
    dc_supabase up -d --no-deps auth >/dev/null 2>&1 || c_ylw "⚠ Não consegui reiniciar o auth do Supabase com o modo de cadastro (#1653)."
  fi
  # Pelo mesmo motivo, o SMTP do GoTrue também é sincronizado aqui: a chamada do
  # update.sh roda com o kit ANTIGO, que não conhece a Resend como SMTP. O auth
  # só reinicia quando um VALOR do .env do Supabase mudou (ordenado: o
  # set_env_var move a chave regravada para o fim, e ordem não é mudança).
  local antes
  antes="$(sort "$dir/.env" | cksum)"
  if sincronizar_smtp_do_gotrue && [ "$(sort "$dir/.env" | cksum)" != "$antes" ]; then
    dc_supabase up -d --no-deps auth >/dev/null 2>&1 || c_ylw "⚠ Não consegui reiniciar o auth do Supabase com o SMTP do CRM."
  fi
  return 0
}

# Nome FÍSICO do volume que guarda as sessões do WAHA. `docker compose config
# --volumes` devolve o nome LÓGICO (`waha-data`); passá-lo direto a `docker run
# -v` cria/abre outro volume global com esse nome e produz um backup vazio que
# parece válido. Perguntar ao contêiner pela montagem real mantém o prefixo do
# projeto Compose (ex.: `deskcommcrm_waha-data`).
#
# A montagem também diz de QUE ESPÉCIE ela é, e `.Name` só responde por uma: num
# bind de pasta do host (`- /srv/waha:/app/.sessions`) ele vem VAZIO, e ficar só
# com ele devolve exatamente o volume fantasma que esta função existe para não
# usar. Volume nomeado → `.Name`; bind → `.Source`.
#
# Sem contêiner não há montagem para ler, e o nome sai de
# nome_do_projeto_atual, o mesmo que o compose usa: respeita COMPOSE_PROJECT_NAME
# e mantém o `-` de uma pasta como `deskcomm-crm`.
volume_waha_data() {
  local container campos tipo nome origem
  container="$(dc ps -a -q waha 2>/dev/null || true)"
  campos=""
  if [ -n "$container" ]; then
    campos="$(docker inspect "$container" \
      --format '{{range .Mounts}}{{if eq .Destination "/app/.sessions"}}{{.Type}}|{{.Name}}|{{.Source}}{{end}}{{end}}' \
      2>/dev/null || true)"
  fi
  tipo="${campos%%|*}"
  nome="${campos#*|}"; nome="${nome%%|*}"
  origem="${campos##*|*|}"
  case "$tipo" in
    volume) if [ -n "$nome" ]; then printf '%s' "$nome"; return 0; fi ;;
    bind)   if [ -n "$origem" ]; then printf '%s' "$origem"; return 0; fi ;;
  esac
  printf '%s' "$(nome_do_projeto_atual)_waha-data"
}

# Read and validate the entire gzip stream and its tar structure in one pass.
# As in the restore preflight, drain padding after tar reaches its end marker
# so gunzip checks the CRC without reporting a SIGPIPE on a valid archive.
listar_snapshot() {  # listar_snapshot <arquivo.tgz>
  gunzip -c "$1" 2>/dev/null | (
    rc_tar=0
    tar tf - 2>/dev/null || rc_tar=$?
    cat >/dev/null || exit 1
    exit "$rc_tar"
  )
}

# A valid empty volume contains only the root directory. Distinguish it from
# a corrupt archive whose listing still includes one or more session names.
tar_tem_sessao() {  # tar_tem_sessao <arquivo.tgz> → 0 nonempty, 1 empty, 2 invalid
  local itens
  itens="$(listar_snapshot "$1" | awk '$0 !~ /^\.\/?$/ { n++ } END { print n+0 }')" || return 2
  [ "$itens" -gt 0 ]
}

# ── QUEM FALA COM O BANCO E PODE SER PARADO ──────────────────────────────────
#
# O `update.sh` aplica o `baseline.sql`, que APAGA e RECRIA cada regra de
# isolamento — é o único jeito portável, porque o Postgres não tem
# `create or replace policy`. Com tráfego vivo isso vira disputa de trava, e
# quando o CRIAR trava o APAGAR já valeu: a regra some, o banco passa a negar a
# leitura em silêncio, e a tela fica VAZIA sem um erro sequer.
#
# Medido numa instalação real, no mesmo dia e com o mesmo arquivo:
#   tudo de pé ................................ 113 travamentos
#   CRM parado ................................  60 travamentos
#   CRM + rest + realtime + studio parados ....   0 travamentos
#
# ⚠️ O realtime NÃO se chama `supabase-realtime`. Na instalação real o nome é
# `realtime-dev.supabase-realtime`, e um padrão ancorado em `^supabase-` deixa
# de pé justamente quem mais reage a mudança de estrutura. O ponto é escapado
# porque em expressão regular ele casaria com qualquer caractere.
#
# ⚠️ O banco e o auth ficam DE PÉ de propósito: é no banco que o DDL roda, e
# derrubar o auth deslogaria quem está na tela sem necessidade.
#
# ⚠️ Nada de varredura larga. Uma VPS hospeda outros sistemas (medido numa real:
# um CRM imobiliário e dois WordPress). A lista é explícita, e é só a nossa.
#
# Vazio quando o Supabase é HOSPEDADO — lá não há o que parar, e é por isso que
# a conferência das regras, que não depende de parar nada, é a peça portável.
supabase_local_containers() {
  # No single-server os nomes são os do projeto (sem container_name fixo): as
  # mesmas três peças, achadas pelo projeto e pelo serviço — nunca as de outro
  # Supabase que more na VPS.
  if [ "${SINGLE_SERVER:-0}" = "1" ]; then
    docker ps --filter "label=com.docker.compose.project=$(projeto_do_supabase)" \
      --format '{{.Names}} {{.Label "com.docker.compose.service"}}' 2>/dev/null \
      | awk '$2 == "rest" || $2 == "studio" || $2 == "realtime" { print $1 }' || true
    return 0
  fi
  docker ps --format '{{.Names}}' 2>/dev/null | grep -E \
    '^(supabase-rest|supabase-studio|realtime-dev\.supabase-realtime)$' || true
}

# ── O CICLO: PAUSAR ANTES DO BANCO, VOLTAR DEPOIS DE CONFERIR ────────────────
#
# Estas duas vivem aqui, e não dentro do `update.sh`, por um motivo prático: é
# aqui que dá para carregá-las num teste e provar o ciclo com um `docker` dublê,
# sem parar nada de verdade. O `update.sh` fica com o que é dele — a ordem dos
# passos e o `trap`.
#
# `PARADOS` guarda o que esta rodada derrubou, para saber o que levantar.
# `REGRAS_FALTANDO` é preenchida pela conferência e decide se o CRM volta.
PARADOS="${PARADOS:-}"
REGRAS_FALTANDO="${REGRAS_FALTANDO:-}"

# ── A IMAGEM DAQUELA VERSÃO EXISTE MESMO? ────────────────────────────────────
#
# MEDIDO em 2026-09-13, e quem viu foi o dono da instalação: a tela ofereceu a
# "Nova versão · 1.17.16" enquanto a imagem dela ainda estava sendo construída.
# O agente decidia olhando SÓ a etiqueta no Git, e nunca perguntava se havia o
# que baixar. Entre publicar a etiqueta e a imagem ficar pronta passam-se uns
# seis minutos.
#
# Antes da pausa dos serviços isso era um susto: a atualização avisava "a versão
# ainda está publicando, rode de novo em alguns minutos" e o sistema seguia no
# ar com a versão antiga, porque nada tinha sido parado. Agora o app é PARADO
# antes do banco e a volta usa o endereço da imagem NOVA — gravado antes de
# tentar baixá-la. Sem imagem, ele não volta. O susto virou queda.
#
# ⚠️ SÓ A IMAGEM DO APP, de propósito. Worker, scheduler e voice-agent têm
# `build:` ao lado do `image:` e o Compose os constrói sozinho em QUALQUER falha
# de pull (medido); o `app` não tem (#1060), então quando falta a imagem dele o
# `up -d` FALHA e quem responde é a guarda do update.sh — com o registro
# respondendo ela constrói aqui (mais lento, mesmo resultado), sem resposta do
# registro ela recusa. O que não dá para construir é a decisão de OFERECER a
# atualização, e é isso que este veredito pergunta. As duas mensagens do
# update.sh sobre pull que falhou continuam diferentes de propósito: a saída é
# a mesma quando o registro responde, mas o diagnóstico — versão ainda
# publicando × peça faltando — não é.
#
# Ecoa: publicada | ausente | indisponivel
veredito_da_imagem_do_app() {  # veredito_da_imagem_do_app <versão alvo> <versão instalada>
  local alvo="${1:-}" instalada="${2:-}"
  [ -n "$alvo" ] || { printf 'indisponivel'; return 0; }
  if docker buildx imagetools inspect "${IMG_APP}:${alvo}" >/dev/null 2>&1; then
    printf 'publicada'; return 0
  fi
  # ⛔ A SONDA DE CONTROLE, e é ela que impede o conserto de virar defeito pior.
  #
  # Sem ela, uma VPS sem saída para o registro pararia de oferecer atualização
  # PARA SEMPRE, em silêncio — e ninguém liga o silêncio de uma tela a um
  # problema de rede. A versão INSTALADA é a sonda certa porque ela existe com
  # certeza: está rodando aqui. Se nem ela responde, o que está fora é o
  # registro, não a imagem.
  #
  # Instalação fora de release não tem versão instalada para sondar. Sem sonda
  # não dá para separar as duas causas, e a resposta certa é a que não tira nada
  # de ninguém: segue anunciando, como sempre foi.
  [ -n "$instalada" ] || { printf 'indisponivel'; return 0; }
  if docker buildx imagetools inspect "${IMG_APP}:${instalada}" >/dev/null 2>&1; then
    printf 'ausente'
  else
    printf 'indisponivel'
  fi
}

# ── O cadeado de quem mexe no banco: `.update.lock` ─────────────────────────
#
# Um só para o `agent.sh`, o `update.sh` e o `restore.sh`. Por que ele existe, por
# que é tomado antes de tudo e por que ninguém o solta à mão: cabeçalho do
# `update.sh`.
# Preserva o valor: o update.sh relê este arquivo depois do checkout, já com o
# cadeado na mão.
TRAVA_PROPRIA="${TRAVA_PROPRIA:-}"
# O descritor já aberto aponta para o NOSSO `.update.lock`? `exec 8>&N` falha
# quando o fd está fechado, e é assim que "herdado" se distingue de "não
# existe". O `readlink` cobre o caso de quem chama o update.sh de dentro de um
# processo que já segura o cadeado sem declarar o fd (o `agent.sh` declara).
trava_herdada() {  # imprime o número do fd herdado; 1 quando não há
  local fd="${DESKCOMM_UPDATE_LOCK_FD:-9}" alvo aponta
  ( exec 8>&"$fd" ) 2>/dev/null || return 1
  if [ -n "${DESKCOMM_UPDATE_LOCK_FD:-}" ]; then printf '%s' "$fd"; return 0; fi
  alvo="$(readlink -f "$PROJECT_DIR/.update.lock" 2>/dev/null || printf '%s' "$PROJECT_DIR/.update.lock")"
  aponta="$(readlink -f "/proc/self/fd/$fd" 2>/dev/null || true)"
  [ -n "$aponta" ] && [ "$aponta" = "$alvo" ] || return 1
  printf '%s' "$fd"
}
tomar_trava_de_atualizacao() {  # 1 = outro processo está com ele; quem chama decide como sair
  local fd="" alvo="$PROJECT_DIR/.update.lock"
  if ! command -v flock >/dev/null 2>&1; then
    # Host sem util-linux (o kit não instala pacote nenhum): seguir como antes é
    # melhor que inventar uma recusa que o operador não consegue resolver — e o
    # `agent.sh` já sai sem o flock, então a corrida do painel não existe por
    # esse caminho.
    c_ylw "⚠ O comando 'flock' não existe neste servidor: sigo SEM o cadeado que impede duas atualizações ao mesmo tempo. Não clique em \"Atualizar agora\" no painel enquanto esta estiver rodando."
    return 0
  fi
  if fd="$(trava_herdada)"; then
    # Trava herdada do agent.sh: o cadeado já é desta execução. `flock -n` aqui
    # só CONFIRMA — falhar significa que o fd herdado não é dono de nada e
    # outro processo é, o que é a mesma corrida que a trava própria barra.
    flock -n "$fd" || return 1
    DESKCOMM_UPDATE_LOCK_FD="$fd"; export DESKCOMM_UPDATE_LOCK_FD
    return 0
  fi
  # `||` explícito: quem chama testa o retorno, e aí o `set -e` não vale aqui dentro.
  exec 9>"$alvo" || die "Não consegui abrir o cadeado $alvo (disco cheio ou sem permissão?): nada foi alterado."
  # `-n` e não bloqueante: quem não pegou SAI. Ficar na fila faria a segunda
  # atualização rodar logo depois da primeira, aplicando um baseline que já não
  # precisa e reiniciando o app de novo, sem ninguém ter pedido.
  if ! flock -n 9; then
    exec 9>&-
    return 1
  fi
  TRAVA_PROPRIA=1
  DESKCOMM_UPDATE_LOCK_FD=9; export DESKCOMM_UPDATE_LOCK_FD
}

# ── O ACESSO AINDA NÃO CONFERIDO DEIXA MARCA ─────────────────────────────────
#
# O restore.sh grava este arquivo antes de carregar o dump e o apaga quando as
# regras de acesso do banco conferem. Enquanto ele existe, nada do kit religa o
# app, o worker, o scheduler nem a API do banco; quem conclui é o próprio
# restore.sh ou um `update.sh --force`. Precisa ser arquivo, e não variável:
# quem termina o serviço é outra execução, e é aqui que ela descobre o que
# religar (`docker ps` não lista o que está parado).
#
# Ela vale enquanto existir, qualquer que seja a conexão do .env: quem a tira é
# a conferência, feita no banco que o .env aponta, e é esse o banco que o CRM usa.
# Só a API é de UM banco, e por isso só volta quando ELE é o conferido. Se o CRM
# segue em outro banco, a marca da API (mesmo formato, sufixo -api) guarda as peças
# que ficaram desligadas até a conferência fechar no banco delas.
#
#   linha 1 → o endereço do banco (servidor, porta e base), sem conta nem senha;
#   linha 2 → a identidade que o próprio Postgres informa;
#   linha 3 → os serviços do CRM que estavam no ar;
#   demais  → os contêineres da API do banco que foram parados.
arquivo_do_acesso_pendente() { printf '%s/.deskcomm-acesso-pendente' "${PROJECT_DIR:-$PWD}"; }
acesso_pendente() { [ -f "$(arquivo_do_acesso_pendente)" ]; }
endereco_do_banco() { url_do_schema | sed -E 's#^[^:/]+://(.*@)?##; s#[?].*$##'; }
# A conta, o endereço e a porta mudam (pooler, conexão direta) e o banco é o mesmo.
identidade_do_banco() {
  pg_container postgres:17-alpine psql "$(url_do_schema)" -tA -c "/*id-do-banco*/
    select system_identifier || '/' || current_database() from pg_control_system()" </dev/null 2>/dev/null || true
}
# ponytail: uma marca de API por servidor, que é quantas o kit sobe.
arquivo_da_api_parada() { printf '%s-api' "$(arquivo_do_acesso_pendente)"; }
api_parada() { [ -f "$(arquivo_da_api_parada)" ]; }
marca_deste_banco() {  # marca_deste_banco <marca> — é do banco que o .env aponta agora?
  local id
  [ "$(sed -n 1p "$1")" = "$(endereco_do_banco)" ] && return 0
  id="$(sed -n 2p "$1")"
  [ -n "$id" ] && [ "$id" = "$(identidade_do_banco)" ]
}
# As peças da API que as marcas guardam, só se são do banco que o .env aponta agora.
# De outro banco, elas seguem desligadas: lá a conferência não fechou.
pecas_do_acesso_pendente() {
  local marca
  for marca in "$(arquivo_do_acesso_pendente)" "$(arquivo_da_api_parada)"; do
    if [ -f "$marca" ] && marca_deste_banco "$marca"; then tail -n +4 "$marca"; fi
  done
}
# A marca vai sair ou dar lugar a outra: as peças dela que são de outro banco ficam
# na marca da API, para seguirem desligadas.
guardar_api_de_outro_banco() {
  local marca; marca="$(arquivo_do_acesso_pendente)"
  if [ -f "$marca" ] && [ -n "$(tail -n +4 "$marca")" ] && ! marca_deste_banco "$marca"; then
    cp -f "$marca" "$(arquivo_da_api_parada)"
  fi
}
# Troca o arquivo de uma vez: uma escrita que falha não estraga a marca anterior.
marcar_acesso_pendente() {  # marcar_acesso_pendente <serviços do CRM que estavam no ar>
  local marca; marca="$(arquivo_do_acesso_pendente)"
  guardar_api_de_outro_banco || return 1
  # shellcheck disable=SC2086
  if printf '%s\n' "$(endereco_do_banco)" "$(identidade_do_banco)" "$1" $PARADOS > "$marca.novo" \
     && mv -f "$marca.novo" "$marca"; then return 0; fi
  rm -f "$marca.novo"
  return 1
}
# Só para quem acabou de fechar a conferência no banco que o .env aponta.
acesso_concluido() {
  local api; api="$(arquivo_da_api_parada)"
  if [ -f "$api" ] && marca_deste_banco "$api"; then rm -f "$api" || return 1; fi
  guardar_api_de_outro_banco || return 1
  rm -f "$(arquivo_do_acesso_pendente)"
}

# O que fazer com o sistema desligado por uma restauração sem conferência. `dados`
# (os dados entraram) ou `meio` (a carga parou); sem saber qual, mostra os dois.
avisar_sistema_desligado() {  # avisar_sistema_desligado [dados|meio]
  local versao
  versao="$(git -C "${PROJECT_DIR:-$PWD}" describe --tags --exact-match HEAD 2>/dev/null || printf '<a versão instalada, ex.: v1.2.3>')"
  c_red "⛔ O SISTEMA ESTÁ DESLIGADO DE PROPÓSITO: o app, o worker, o scheduler e a API do banco ficam parados"
  c_red "   até as regras de acesso do banco conferirem. Não ligue nada à mão."
  [ -z "${NUVEM:-}" ] || c_red "   No painel do Supabase, mantenha a Data API desligada até aparecer \"✓ banco atualizado\"."
  if [ "${1:-}" != meio ]; then
    [ -n "${1:-}" ] || c_ylw "  Se o restore.sh disse que os dados já estão no banco:"
    c_ylw "  Os dados já estão no banco: não rode o restore.sh de novo."
    c_ylw "  1. Confira se o banco está no ar e se a conexão do .env é a do dono dele."
    c_ylw "  2. Rode:  bash hostgator-setup-kit/update.sh --to $versao --force"
    c_ylw "     Ele reaplica as regras de acesso, confere e liga o sistema sozinho."
    c_ylw "  3. Se o erro voltar, guarde o arquivo .deskcomm-banco.log desta pasta e peça ajuda."
  fi
  if [ "${1:-}" != dados ]; then
    [ -n "${1:-}" ] || c_ylw "  Se o restore.sh disse que parou no meio:"
    c_ylw "  A restauração parou no meio, e este banco está incompleto. Para seguir, escolha um:"
    c_ylw "  - Tentar de novo: prepare um banco vazio e rode o restore.sh nele. Ele liga o sistema ao terminar."
    c_ylw "  - Desistir: aponte o .env para o banco que você usava e rode"
    c_ylw "      bash hostgator-setup-kit/update.sh --to $versao --force"
  fi
}
# Para os instaladores, antes de qualquer efeito: eles sobem o app e a API.
recusar_instalacao_com_acesso_pendente() {
  if acesso_pendente; then
    avisar_sistema_desligado
    die "Instalação interrompida: nada foi alterado."
  fi
}

# Quem do CRM está no ar, pelos rótulos que o compose grava em cada contêiner.
crm_no_ar() {
  docker ps --filter "label=com.docker.compose.project=$(nome_do_projeto_atual)" \
    --format '{{.Label "com.docker.compose.service"}}' 2>/dev/null \
    | grep -xE 'app|worker|scheduler' | sort -u || true
}

pausar_o_que_fala_com_o_banco() {
  PARADOS="$(supabase_local_containers)"
  API_DE_OUTRO_BANCO=""
  if acesso_pendente || api_parada; then
    PARADOS="$(printf '%s\n' "$PARADOS" "$(pecas_do_acesso_pendente)" | sed '/^$/d' | sort -u)"
  fi
  if acesso_pendente; then
    API_DE_OUTRO_BANCO="$(tail -n +4 "$(arquivo_do_acesso_pendente)" | grep -vxF -- "${PARADOS:--}" | tr '\n' ' ' || true)"
  fi
  c_ylw "$(t "Pausando o sistema para mexer no banco com segurança.")"
  dc stop app worker scheduler >/dev/null 2>&1 || true
  if [ -n "$PARADOS" ]; then
    # shellcheck disable=SC2086
    docker stop $PARADOS >/dev/null 2>&1 || true
  fi
}

avisar_api_de_outro_banco() {
  [ -n "${API_DE_OUTRO_BANCO:-}" ] || return 0
  c_ylw "⚠ A API do banco em que a restauração não terminou segue desligada: $API_DE_OUTRO_BANCO"
  c_ylw "  Não a ligue à mão. Para voltar a usar aquele banco, aponte o .env para ele, conclua a restauração e rode"
  c_ylw "  o update.sh com --force: ele confere as regras de acesso e a liga."
  API_DE_OUTRO_BANCO=""
}

# ── O BANCO RELIGA ASSIM QUE O BANCO TERMINA ─────────────────────────────────
#
# MEDIDO na instalacao real em 2026-09-13: as pecas pararam as 03:10:18 e o
# script so terminou as 03:13:09. QUASE TRES MINUTOS sem o Supabase — e nao
# por falha: por desenho. A pausa acontecia na etapa do banco e a volta so no
# gatilho de saida, depois de baixar imagem, recriar conteiner e esperar o
# healthcheck do app.
#
# Esses tres minutos existiam mesmo quando tudo dava certo, e ninguem os tinha
# medido porque o alvo era outro. Religar aqui e o caminho; o gatilho de saida
# continua existindo, mas como rede de seguranca.
#
# IDEMPOTENTE de proposito: o gatilho vai chamar de novo, e uma segunda
# chamada que reclamasse faria TODA atualizacao bem-sucedida terminar com um
# alarme falso.
religar_o_supabase() {
  if acesso_pendente; then return 0; fi
  if api_parada; then
    local da_api sem_ela
    da_api="$(tail -n +4 "$(arquivo_da_api_parada)")"
    sem_ela="$(printf '%s\n' "${PARADOS:-}" | grep -vxF -- "$da_api" || true)"
    [ "$sem_ela" = "${PARADOS:-}" ] || API_DE_OUTRO_BANCO="$(printf '%s' "$da_api" | tr '\n' ' ')"
    PARADOS="$sem_ela"
  fi
  avisar_api_de_outro_banco
  if [ -n "${PARADOS:-}" ]; then
    # ── A VOLTA DEIXA DE SER MUDA ────────────────────────────────────────────
    #
    # MEDIDO em 2026-09-13, numa atualização real: a pausa funcionou, a
    # conferência rodou com tudo parado (92 de 92) e as três peças do Supabase
    # NÃO VOLTARAM. Ficaram paradas até alguém perceber — e a atualização já
    # tinha dito "concluída com sucesso".
    #
    # A causa daquela falha NÃO FOI DETERMINADA, e isso fica escrito como está:
    # a cadeia inteira, reproduzida na mesma VPS com dublês, funciona; e a
    # evidência se perdeu ao subir as peças, que era o certo a fazer com o
    # sistema fora do ar. O que não pode se repetir é o SILÊNCIO — a versão
    # anterior desta linha era `docker start ... >/dev/null 2>&1 || true`, que
    # não deixa rastro nenhum quando falha.
    local ainda_fora="" c
    # shellcheck disable=SC2086
    docker start $PARADOS >/dev/null 2>&1 || true
    for c in $PARADOS; do
      docker ps --format '{{.Names}}' 2>/dev/null | grep -qxF "$c" || ainda_fora="${ainda_fora}${ainda_fora:+ }${c}"
    done
    if [ -n "$ainda_fora" ]; then
      # Uma segunda tentativa antes de gritar: subir contêiner logo depois de
      # uma enxurrada de operações do Docker às vezes precisa de um instante.
      # shellcheck disable=SC2086
      docker start $ainda_fora >/dev/null 2>&1 || true
      sleep 3
      local resta="" d
      for d in $ainda_fora; do
        docker ps --format '{{.Names}}' 2>/dev/null | grep -qxF "$d" || resta="${resta}${resta:+ }${d}"
      done
      ainda_fora="$resta"
    fi
    if [ -n "$ainda_fora" ]; then
      c_red "$(t "⛔ PEÇAS DO BANCO NÃO VOLTARAM depois da atualização:")"
      for c in $ainda_fora; do c_red "   • $c"; done
      c_red "$(t "   Enquanto elas estiverem paradas, o CRM não consegue ler nem gravar.")"
      c_ylw "$(t "   Para subir à mão:  docker start {1}" "$ainda_fora")"
    fi
    PARADOS=""
    # Aqui, e não numa linha do update.sh, pelo motivo do #1653: a atualização
    # que traz isto é executada pelo update.sh anterior, que relê este arquivo e
    # chama esta função logo depois do baseline.
    sincronizar_limite_de_tentativas_do_gotrue
  fi
}

restaurar_servicos() {
  # O código de SAÍDA da execução que está terminando, capturado antes de
  # qualquer coisa: é ele que o diagnóstico (#1955) relata como desfecho. Este
  # é o gatilho `trap restaurar_servicos EXIT INT TERM HUP` do update.sh — e é
  # também por ele que TODO run termina com diagnóstico persistido.
  local rc_da_execucao=$?
  religar_o_supabase
  # O rollback dos pins ANTES de qualquer subida (#1955, critério 4). É esta
  # linha que faz o `dc up -d` lá embaixo trazer a versão de ANTES: sem ela, o
  # ambiente e o `.env` seguem apontando para a imagem que falhou, e a "volta"
  # deixa os serviços em `Created`/`Exited`. No-op quando a atualização não
  # passou da troca de versão (ou quando terminou bem e o rollback foi
  # desarmado) — e também é no-op em qualquer outro script do kit, que não
  # arma nada.
  restaurar_versao_anterior
  if acesso_pendente; then
    c_red "   O sistema segue DESLIGADO de propósito, inclusive a API do banco: as regras de acesso do banco ainda não foram conferidas."
    c_ylw "   Resolva o que está acima e repita o update.sh com --force: ele confere e liga tudo sozinho."
    # Desligado de propósito não é queda: o agente do host não pode "voltar" por isso.
    vigia_encerrar
    diagnostico_de_atualizacao "$rc_da_execucao"
    return 0
  fi
  # ⛔ O CRM NÃO VOLTA AO AR COM REGRA DE ISOLAMENTO FALTANDO.
  #
  # Um CRM fora do ar é um problema visível que alguém resolve em minutos. Um
  # CRM no ar sem regra de isolamento mostra tela VAZIA para todo mundo, sem um
  # erro sequer, e é indistinguível de "não há nada aqui" — foi exatamente isso
  # que custou um dia inteiro nesta instalação, com o funil vazio e a
  # atualização dizendo "concluída com sucesso".
  if [ -n "${REGRAS_FALTANDO:-}" ]; then
    c_red "$(t "   O CRM segue PARADO de propósito. Resolva as regras antes de subir.")"
    # ⚠️ O aviso de manutenção NÃO desce aqui, de propósito. Com regra faltando o
    # CRM não volta, e a página é a única coisa que explica isso a quem tentar
    # abrir o sistema — melhor que um erro de conexão sem autor.
    diagnostico_de_atualizacao "$rc_da_execucao"
    return 0
  fi
  # O aviso desce ANTES de o CRM subir, e não depois. Com o Caddy do próprio kit
  # a página atende pelo apelido `app` na rede interna; com os dois de pé ao
  # mesmo tempo o Docker faria rodízio, e metade das pessoas veria "estamos
  # atualizando" com o CRM já no ar. A janela que isso abre dura o `docker rm`, e
  # nela aparece o mesmo erro que aparecia o tempo todo antes desta página.
  #
  # `declare -F` porque quem carrega o aviso é só o update.sh: install.sh e
  # agent.sh também sourceiam este arquivo e não têm o que derrubar.
  declare -F manutencao_desce >/dev/null 2>&1 && manutencao_desce
  dc up -d app worker scheduler >/dev/null 2>&1 || true
  devolver_trabalhadores "$rc_da_execucao"
  # Por ÚLTIMO: assim o diagnóstico mostra o estado DEPOIS da volta, que é o
  # que interessa a quem for ler o arquivo depois (#1955, critério 5).
  diagnostico_de_atualizacao "$rc_da_execucao"
}

# ── A revisão que um build feito AQUI pode carimbar (#5196) ──────────────────
# O commit do disco, e só quando a árvore É exatamente ele. Os Dockerfiles do
# worker, do scheduler e da voz copiam a pasta inteira (`COPY . .`): um remendo
# feito à mão, ou um arquivo novo deixado aqui, entra na imagem e não está no
# commit — carimbar a revisão oficial nessa imagem a faria passar por
# verificada na tela de versão. Árvore suja sai VAZIA, e a imagem segue "não
# verificada", como antes do #5196. Git que não responde (sem `.git`, dono
# diferente) também sai vazio: carimbar um palpite seria pior que não carimbar.
# As marcas do próprio kit (`.update-de-onde-vim`, `.update.lock`, os `.log`)
# moram no `.gitignore`, que o `git status` respeita.
revisao_da_arvore_limpa() {  # revisao_da_arvore_limpa <pasta> → sha ou nada
  local sujo
  sujo="$(git -C "$1" status --porcelain --untracked-files=normal 2>/dev/null)" || return 0
  [ -z "$sujo" ] || return 0
  git -C "$1" rev-parse HEAD 2>/dev/null || true
}

# ── Imagem pronta que não serve para esta VPS: constrói a versão aqui ────────
# Uma VPS cuja arquitetura não é a das imagens publicadas (Oracle Ampere, por
# exemplo) recebe "no matching manifest for linux/arm64/v8" ao puxá-las. O
# `up -d` seguinte morre junto: o `app` não tem `build:` ao lado do `image:` no
# compose de produção, de propósito (#1060) — é a falta da imagem dele que faz
# o `up -d` falhar e leva quem chamou até esta função. Worker, scheduler e voz,
# que têm `build:`, o Compose reconstrói sozinho (medido, em qualquer falha de
# pull) — e é construção barata; o pesado é este. Esta função NÃO decide se
# pode construir: ela constrói. Quem decide é `build_local_permitido` (o portão
# da #1955, mais abaixo), e os DOIS scripts do kit o consultam antes de chamar
# esta função — o update.sh devolvendo a versão anterior, o install.sh parando
# com a mensagem da instalação (#2631: ele a chamava direto, sem o portão).
# O desfecho visível antes era o pior possível — a atualização não acontecia, o
# script terminava como se tivesse dado certo e o dono só descobria pelo CRM
# velho. Pelo botão "Atualizar" do site, nem isso: o agente roda sozinho no
# cron e não há ninguém lendo a tela.
#
# A saída já existe no repo e é o docker-compose.build.yml: `pull_policy: never`
# nas três imagens e o build saindo do MESMO commit que o `git checkout` deixou
# no disco. A imagem construída aqui é a versão alvo, não sobra de build antigo
# — e o `up` por este overlay também não volta ao registro para reclamar.
#
# O gatilho é o CÓDIGO DE SAÍDA de quem falhou, nunca o texto do erro:
# arquitetura da VPS, tag que ainda está publicando, pacote que nasceu privado
# no registro e registro fora do ar caem todos no mesmo caminho, sem depender de
# casar em inglês uma frase que o Docker escreve como quer.
construir_aqui_e_subir() {  # construir_aqui_e_subir [versão alvo] → 0 se subiu
  local versao="${1:-}"
  # A imagem construída aqui responde /api/v1/health com a versão de verdade —
  # o código no disco É a versão alvo. Sem isto ela responderia "local".
  [ -n "$versao" ] && export APP_VERSION="$versao"
  # O aviso vem ANTES da construção, e não depois: são 15 a 25 minutos de tela
  # parada, e sem ele o dono conclui que travou e mata o script no meio.
  c_ylw "$(t "⚠ As imagens prontas desta versão não servem para esta VPS.")"
  c_ylw "$(t "  O motivo mais comum é a arquitetura dela ser diferente da das imagens")"
  c_ylw "$(t "  publicadas: o registro responde que não tem manifest para a arquitetura")"
  c_ylw "$(t "  daqui. Não é problema da sua VPS nem do seu acesso.")"
  c_ylw "$(t "  Vou construir as três imagens aqui, do código desta versão.")"
  c_ylw "$(t "  Leva de 15 a 25 minutos e a tela fica sem novidade nesse tempo —")"
  c_ylw "$(t "  não é travamento, pode deixar rodando.")"
  if ! dc -f "$COMPOSE_BUILD" build; then
    c_red "$(t "✖ A construção das imagens aqui falhou (o erro está logo acima).")"
    return 1
  fi
  if ! dc -f "$COMPOSE_BUILD" up -d; then
    c_red "$(t "✖ As imagens foram construídas, mas os serviços não subiram.")"
    return 1
  fi
  return 0
}

# ── O que fazer quando o REGISTRO DE IMAGENS não responde (#1955) ───────────
#
# MEDIDO numa instalação real da HostGator, reproduzido duas vezes: durante um
# update pela tela o resolver do Docker saturou (`[resolver] more than 1024
# concurrent queries`, `dial udp 8.8.4.4:53: i/o timeout`), o `pull` e o
# `up -d` morreram, e o script caiu no fallback de CONSTRUÇÃO LOCAL — que
# gastou a memória inteira da VPS no `next-build` (OOM) e deixou app, worker,
# scheduler e proxy em `Created`/`Exited`. 502 para todo mundo até alguém
# reiniciar o Docker à mão.
#
# Três peças fecham a classe inteira, e elas são as que faltavam:
#
#   1. `preflight_atualizacao` — pergunta ao registro ANTES de parar qualquer
#      coisa. Falhou? `refuse` (RC 3): a versão atual segue no ar intocada.
#   2. `build_local_permitido` — construção local deixa de ser o que acontece
#      SOZINHO quando o registro não responde. Continua sendo o caminho de
#      quem quer de propósito (DESKCOMM_BUILD_LOCAL=1) e de quem tem registro
#      respondendo (a recuperação de arquitetura, #1060/#1143).
#   3. `restaurar_versao_anterior` + `diagnostico_de_atualizacao` — o rollback
#      dos pins de versão e o laço que garante diagnóstico no fim de TODO run.
#
# O prazo é a outra metade: sem ele o `docker ps` também trava (foi o que
# prendeu o healthcheck no passo "▶ Containers") e nenhum destes sinais chega
# a existir — o script simplesmente nunca termina.
# ── O prazo de um comando (#1955, #5055) ────────────────────────────────────
#
# `timeout` é do coreutils e está em todo Linux onde o kit roda; sem ele o
# comportamento continua o antigo, não nasce um erro novo. O `busybox` também
# tem um `timeout`, mas sem `-k` — sondado UMA vez, na carga, para o kit não
# trocar um travamento por "todo comando falha na hora" numa VPS mínima.
#
# O prazo da sonda é 5 s, não 10 ms (sugestão da revisão do #5161): o `true`
# sai na hora, então o prazo só existe para não deixar a sonda pendurada; com
# 10 ms, uma VPS sobrecarregada podia matar o `true` antes do exec e desligar
# o `-k` em silêncio, justo na máquina em que ele importa.
if timeout -k 1 5 true >/dev/null 2>&1; then
  COM_PRAZO_MATA=1
else
  COM_PRAZO_MATA=
fi
# O grupo próprio do com_prazo depende de `setsid -w` (util-linux); sem ele (ou
# com o `setsid` do busybox, que não tem `-w`) todo comando falharia na hora —
# então cai no caminho de antes, `timeout` em primeiro plano.
if command -v setsid >/dev/null 2>&1 && setsid -w true >/dev/null 2>&1; then
  COM_PRAZO_GRUPO=1
else
  COM_PRAZO_GRUPO=
fi

com_prazo() {  # com_prazo <segundos> <comando...>
  local prazo="$1"; shift
  # `</dev/null` (#5055) — quem roda sob prazo NÃO lê o terminal.
  #
  # O passo "Saúde interna do app" do healthcheck chega aqui pelo
  # `app_health_probe 30`, que é
  # `com_prazo 30 docker compose … exec -T app node -e …`, e o
  # `docker compose exec -T` ENCAMINHA o stdin. O `timeout` põe o filho num
  # grupo de processos fora do primeiro plano: ler o terminal de lá PARA o
  # processo (SIGTTIN), e o TERM do prazo fica pendente num processo parado —
  # o `timeout` espera por ele para sempre. Foi assim que o passo ficou parado
  # em produção (v1.117.0) com `/api/v1/health` respondendo 200 `healthy` no
  # mesmo instante. Nenhum chamador alimenta stdin (são `docker ps`, `info`,
  # `buildx imagetools inspect`, `compose ps`): fechar o stdin não muda o que
  # eles fazem e tira a leitura do terminal do caminho.
  #
  # `-k 5` (mesma issue) — estourado o prazo, o TERM pode ser ignorado, e o
  # `$(…)` do healthcheck espera TODO processo que ainda tem o pipe aberto. O
  # KILL 5s depois fecha essa porta em vez de deixar o passo pendurado.
  #
  # SEM `--foreground`, de propósito, e medido aqui (um comando que deixa um
  # filho segurando o stdout): 1014 ms sem ele contra 20016 ms com ele,
  # porque `--foreground` deixa de matar o grupo do filho. Como o stdin já
  # está fechado, o motivo de existir dele (deixar o comando ler o tty) não
  # se aplica, e é o grupo morto que libera a substituição de comando.
  #
  # Só que matar o grupo é coisa do GNU `timeout`. O do Ubuntu 26.04 é o
  # uutils coreutils (0.10.0), que mata SÓ o filho direto — e `docker compose`
  # é o CLI `docker` com o plugin como processo FILHO: morto o `docker`, o
  # plugin segue com o pipe aberto. Medido com um `docker` que ignora o TERM e
  # deixa um neto no stdout, `$(timeout -k 1 1 docker ps)`: 8 s no uutils
  # contra 2 s no GNU 8.32. Por isso o grupo é NOSSO: `setsid` abre um grupo
  # novo cujo id é o `$!` (o filho de `&` não lidera grupo, então o `setsid`
  # não bifurca; o `-w` só importa se bifurcar, num shell com job control, e
  # aí garante que o `wait` espera o comando), e, terminado o `timeout`, o que
  # sobrou do grupo morre — com qualquer `timeout`, com ou sem `-k`, e sem
  # deixar órfão. O código de saída segue o do `timeout` (124/137, ou o do
  # próprio comando).
  if ! command -v timeout >/dev/null 2>&1; then
    "$@" </dev/null
    return
  fi
  local pid rc=0 k=()
  [ -n "$COM_PRAZO_MATA" ] && k=(-k 5)
  if [ -z "$COM_PRAZO_GRUPO" ]; then
    timeout "${k[@]}" "$prazo" "$@" </dev/null
    return
  fi
  setsid -w timeout "${k[@]}" "$prazo" "$@" </dev/null &
  pid=$!
  wait "$pid" || rc=$?
  kill -KILL -- "-$pid" 2>/dev/null || true
  return "$rc"
}

# As QUATRO imagens da release estão prontas no registro?
#
# O agente da tela anunciava "nova versão" olhando SÓ a etiqueta no Git e SÓ a
# imagem do app: um run de publicação que morresse no meio deixava a release
# anunciada com o worker (ou o scheduler, ou a voz) inexistente — e era o
# `up -d` de quem clicava em "Atualizar" que descobria.
#
# Ecoa: prontas | incompleta | indisponivel
#   prontas       → as quatro existem;
#   incompleta    → ALGUMA falta e o registro respondeu = publicação incompleta;
#   indisponivel  → NENHUMA respondeu = o registro/DNS está fora (ou a tag nem
#                   existe, o que para o chamador dá no mesmo: não se sabe).
# Preenchida por veredito_das_imagens_da_release: quais imagens não responderam e
# por quê (`nome:ausente` ou `nome:indeterminado`). Existe para o agent.sh poder
# REGISTRAR o motivo de esconder uma release — antes disto, o silêncio da tela não
# deixava rastro nenhum e o diagnóstico morria em "não apareceu".
IMAGENS_SEM_RESPOSTA=""

veredito_das_imagens_da_release() {  # veredito_das_imagens_da_release <versão alvo> [versão instalada]
  local versao="${1:-}" instalada="${2:-}" img total=0 achadas=0 ausentes=0 com_controle=0
  # ponytail: o controle pela tag instalada só vale para quem PASSA o 2º
  # argumento (o agent.sh passa sempre, mesmo vazio). O preflight do update.sh e
  # o portão do build (build_local_permitido) chamam com UM argumento e leem
  # `incompleta` como "o registro respondeu": para eles fica a regra de antes
  # (alguma achada = incompleta; nenhuma = indisponivel). Sem isto, 3 de 4
  # imagens publicadas viravam `indisponivel`, o preflight culpava a rede e o
  # portão recusava o build local de recuperação (#1060/#1143).
  [ "$#" -ge 2 ] && com_controle=1
  IMAGENS_SEM_RESPOSTA=""
  versao="${versao#v}"
  instalada="${instalada#v}"
  [ -n "$versao" ] || { printf 'indisponivel'; return 0; }
  for img in "$IMG_APP" "$IMG_WORKER" "$IMG_SCHEDULER" "$IMG_VOICE_AGENT"; do
    total=$((total + 1))
    if com_prazo 20 docker buildx imagetools inspect "${img}:${versao}" >/dev/null 2>&1; then
      achadas=$((achadas + 1))
      continue
    fi
    [ "$com_controle" -eq 1 ] || continue
    # ⛔ A SONDA DE CONTROLE, pelo mesmo motivo da sonda do app.
    #
    # `com_prazo 20` transforma timeout e 429 do registro em "esta imagem não
    # existe" — e a diferença entre as duas coisas é o que decide se a release é
    # escondida. A tag INSTALADA é a sonda certa porque ela existe com certeza:
    # está rodando aqui. Se nem ela responde, o que está fora é o registro, não
    # a imagem; e aí esconder a atualização seria ligar o silêncio da tela a um
    # problema de rede que ninguém vê.
    if [ -n "$instalada" ] && com_prazo 20 docker buildx imagetools inspect "${img}:${instalada}" >/dev/null 2>&1; then
      ausentes=$((ausentes + 1))
      IMAGENS_SEM_RESPOSTA="${IMAGENS_SEM_RESPOSTA} ${img##*/}:ausente"
    else
      IMAGENS_SEM_RESPOSTA="${IMAGENS_SEM_RESPOSTA} ${img##*/}:indeterminado"
    fi
  done
  if [ "$achadas" -eq "$total" ]; then
    printf 'prontas'
  elif [ "$com_controle" -eq 0 ] && [ "$achadas" -gt 0 ]; then
    printf 'incompleta'
  elif [ "$ausentes" -gt 0 ]; then
    # Há pelo menos uma imagem provadamente ausente: a release não está pronta.
    # Isso cala o botão — e é o único caso que deve calar.
    printf 'incompleta'
  else
    # Nenhuma ausência provada: só falha de sonda. Anunciar, como sempre foi.
    printf 'indisponivel'
  fi
}

# Qual nome de pacote ESTA máquina usa para o plugin buildx (#2754)?
#
# Medido numa VPS Ubuntu com Docker do repositório do próprio Ubuntu: mandar
# instalar `docker-buildx-plugin` devolve "E: Não é possível encontrar o
# pacote", porque o Ubuntu publica o plugin como `docker-buildx` — o nome
# `docker-buildx-plugin` é do repositório oficial do Docker
# (download.docker.com), que nem precisa estar habilitado aqui. Um preflight
# que só AVISA virava remediação inútil: o dono rodava o comando errado,
# levava o erro do apt e voltava pra tela sem saber o que fazer.
#
# O nome sai do cache LOCAL do apt (`apt-cache show` não usa rede, só o índice
# já em disco): é exatamente o que o `apt-get install` desta VPS encontra.
# Sem apt, ou com os dois nomes fora do cache, devolve os DOIS nomes com a
# origem de cada um — nunca uma ordem que não se possa executar.
#
# A ORDEM importa: `docker-buildx-plugin` é testado PRIMEIRO. Se o repositório
# do Docker está no índice, o engine quase sempre é `docker-ce` — e, com o
# universe ligado, o `docker-buildx` do Ubuntu também aparece, mas ele depende
# de `docker.io`, que conflita com `docker-ce`: o apt recusa a instalação.
# Medido numa VPS Ubuntu 22.04 com docker-ce 29.8.2 (os dois nomes no índice).
pacote_do_buildx() {  # → nome do pacote (ou os dois nomes, com a origem)
  if command -v apt-cache >/dev/null 2>&1; then
    if apt-cache show docker-buildx-plugin >/dev/null 2>&1; then
      printf 'docker-buildx-plugin'
      return 0
    fi
    if apt-cache show docker-buildx >/dev/null 2>&1; then
      printf 'docker-buildx'
      return 0
    fi
  fi
  printf 'docker-buildx (Ubuntu/Debian) ou docker-buildx-plugin (repositório oficial do Docker)'
}

# O plugin buildx está instalado? → rc=0 quando sim; quando falta, imprime o
# motivo (com o pacote DESTA VPS) e devolve 1.
#
# É a decisão ÚNICA dos dois pré-voos. Sem ela, `docker buildx imagetools
# inspect` falha do mesmo jeito que um registro fora do ar, e a recusa sai como
# "registro inacessível" — o dono vai caçar rede/DNS de uma VPS cuja rede está
# boa (#2648, #2754). O pré-voo geral já fazia esta pergunta; o do ARM64 roda
# ANTES dele em ARM64 e ia direto à sonda de manifesto (#5821).
motivo_sem_buildx() {  # <versão alvo> → vazio = plugin instalado; texto = motivo
  local versao="${1:-}"
  com_prazo 20 docker buildx version >/dev/null 2>&1 && return 0
  printf '%s' "o plugin buildx do Docker não está instalado nesta VPS, e é com ele que confiro se a versão $versao está publicada. Instale o pacote $(pacote_do_buildx)."
  return 1
}

# O preflight: dá para atualizar sem derrubar o que está no ar?
# → 0 = pode seguir; 1 = NÃO pode, com o motivo na stdout.
#
# Este é o critério 3 da issue: preflight falho mantém a versão ATUAL no ar.
# Por isso ele roda antes do backup, antes do `git checkout` e antes de
# qualquer `docker stop` — o `refuse` devolve RC 3, que o agent.sh lê como
# "esta atualização nunca começou" e não tenta desfazer nada.
preflight_atualizacao() {  # preflight_atualizacao <versão alvo>
  local versao="${1:-}" veredito motivo
  versao="${versao#v}"
  if ! com_prazo 30 docker info >/dev/null 2>&1; then
    printf '%s' "o Docker não respondeu em 30s (daemon parado ou travado — veja 'systemctl status docker' e 'journalctl -u docker -n 100')."
    return 1
  fi
  # ── Alteração local que a troca de versão RECUSARIA ────────────────────────
  # O `git checkout` do passo "Baixando o código novo" recusa passar por cima de
  # alteração local, e a atualização morre LÁ — depois do backup. Medido numa VPS
  # real em 15/10/2026: o clique na tela passou por este preflight, fez o backup
  # inteiro (banco, sessões do WhatsApp, 403 MB de anexos) e só então parou em
  # "Your local changes to the following files would be overwritten by
  # checkout", sem dizer o que fazer com o arquivo. A pergunta deste passo é
  # "dá para atualizar sem derrubar o que está no ar?", e com a árvore assim não.
  #
  # A régua é o PRÓPRIO git: `read-tree -n -m -u HEAD <tag>` é a mesma fusão de
  # duas árvores que o checkout faz, e o `-n` não escreve nada. A régua anterior
  # (#2932: `diff --name-only` cruzado com `diff HEAD <tag>`) se dizia exata e
  # não era — o doc 144 mediu as três divergências. Medido de novo em 15/10/2026,
  # git 2.34.1 (VPS) e 2.50.1, read-tree e checkout lado a lado, mesmo veredito
  # nos onze casos:
  #   - arquivo APAGADO na VPS (sem `git rm`) que a versão nova troca: passa;
  #     com `git rm` (apagado no índice): recusa — e o checkout também;
  #   - alteração no índice IGUAL ao arquivo da versão nova: passa;
  #   - arquivo FORA do git que a versão nova traz: recusa, mesmo com conteúdo
  #     idêntico (a régua anterior não via, e o checkout parava depois do backup);
  #     se o arquivo está no .gitignore, passa (o checkout o sobrescreve);
  #   - alterado e idêntico nas duas versões: passa.
  # O `update-index --refresh` vem antes porque o checkout o faz: sem ele, um
  # arquivo que só teve a data mudada é acusado ("not uptodate") e o checkout
  # passaria.
  #
  # O read-tree para no PRIMEIRO arquivo, e o dono precisa da lista inteira para
  # não descobrir um por rodada. A decisão sai da rodada na árvore real; para
  # NOMEAR o resto, a régua roda de novo numa CÓPIA que só tem os arquivos em
  # que as duas versões diferem (um arquivo igual nas duas nunca trava a troca)
  # e um índice cópia. A cada recusa, o arquivo nomeado entra na lista e sai da
  # conta (some da cópia; no índice cópia vale o da versão nova), até passar.
  # Tirar o arquivo só do índice não basta: medido, arquivo alterado que a
  # versão nova APAGA continua recusado (vira "untracked") e o laço não anda.
  # Nada disso toca a instalação: índice e árvore reais ficam como estavam.
  local raiz_git tag_alvo idx copia saida arq p modo sha alterados fora rodadas
  raiz_git="$(git rev-parse --show-toplevel 2>/dev/null || true)"
  tag_alvo="v$versao"
  if [ -n "$raiz_git" ] && git -C "$raiz_git" rev-parse -q --verify "refs/tags/$tag_alvo" >/dev/null 2>&1; then
    idx=""; copia=""
    if ! idx="$(mktemp 2>/dev/null)" || ! copia="$(mktemp -d 2>/dev/null)" \
       || ! (cd "$raiz_git" && cp "$(git rev-parse --git-path index)" "$idx") 2>/dev/null; then
      rm -rf "$idx" "$copia"
      printf '%s' "não consegui copiar o índice do git de $raiz_git para um arquivo temporário (disco cheio em /tmp?), e sem ele não sei se a troca para a versão $versao passaria por cima de alteração local."
      return 1
    fi
    alterados=""; fora=""; rodadas=0
    GIT_INDEX_FILE="$idx" git -C "$raiz_git" update-index -q --refresh >/dev/null 2>&1 || true
    if ! saida="$(GIT_INDEX_FILE="$idx" LC_ALL=C git -C "$raiz_git" read-tree -n -m -u HEAD "$tag_alvo" 2>&1)"; then
      # Decidido: o checkout recusaria. Daqui em diante é só para nomear.
      while IFS= read -r -d '' p; do
        if [ -e "$raiz_git/$p" ] || [ -L "$raiz_git/$p" ]; then
          mkdir -p "$copia/$(dirname "$p")" && cp -RP "$raiz_git/$p" "$copia/$p"
        fi
      done < <(git -C "$raiz_git" diff -z --name-only --no-renames HEAD "$tag_alvo" 2>/dev/null)
      (cd "$raiz_git" && cp "$(git rev-parse --git-path index)" "$idx") 2>/dev/null
      GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$copia" git -C "$raiz_git" update-index -q --refresh >/dev/null 2>&1 || true
      while :; do
        # "error: Entry 'x' not uptodate…", "…Untracked working tree file 'x'…"
        arq="$(printf '%s\n' "$saida" | sed -n "s/^error: [^']*'\\(.*\\)'[^']*\$/\\1/p" | head -1)"
        if [ -z "$arq" ]; then
          alterados="$alterados (o git disse: $(printf '%s' "$saida" | head -1))"
          break
        fi
        if [ "$rodadas" -ge 50 ]; then
          # ponytail: 50 rodadas; além disso a lista sai cortada — o veredito segue sendo recusa
          alterados="$alterados …"
          break
        fi
        case "$saida" in
          *ntracked*) fora="$fora $arq" ;;
          *) alterados="$alterados $arq" ;;
        esac
        rm -rf "$copia/$arq"
        modo=""; sha=""
        read -r modo _ sha _ <<<"$(git -C "$raiz_git" ls-tree "$tag_alvo" -- "$arq" 2>/dev/null)" || true
        if [ -n "$sha" ]; then
          GIT_INDEX_FILE="$idx" git -C "$raiz_git" update-index --add --cacheinfo "$modo,$sha,$arq" >/dev/null 2>&1 || break
        else
          GIT_INDEX_FILE="$idx" git -C "$raiz_git" update-index --force-remove -- "$arq" >/dev/null 2>&1 || break
        fi
        rodadas=$((rodadas + 1))
        saida="$(GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$copia" LC_ALL=C git -C "$raiz_git" read-tree -n -m -u HEAD "$tag_alvo" 2>&1)" && break
      done
    fi
    rm -rf "$idx" "$copia"
    if [ -n "$alterados$fora" ]; then
      saida="a troca para a versão $versao recusaria passar por cima de alterações locais em $raiz_git, e a atualização pararia DEPOIS do backup."
      [ -z "$alterados" ] || saida="$saida Arquivo(s) alterado(s) aqui que a versão nova troca:$alterados. Guarde o que é seu (cd $raiz_git && git diff HEAD > minhas-mudancas.patch, ou git stash) ou desfaça (git checkout HEAD -- <arquivo>)."
      [ -z "$fora" ] || saida="$saida Arquivo(s) fora do git que a versão nova traz:$fora. Mova-os para fora de $raiz_git ou apague-os."
      printf '%s' "$saida"  # o "rode de novo" já vem na moldura do update.sh
      return 1
    fi
  fi
  # Quem pediu construção local de propósito não depende do registro: é a
  # saída de escape que o próprio portão do build ensina, e recusá-la aqui a
  # anularia justamente com o registro fora.
  build_local_pedido && return 0
  # Sem o plugin buildx a sonda abaixo falha nas quatro imagens, e o motivo
  # sairia como "registro fora (DNS/rede)" — diagnóstico errado, e o dono iria
  # mexer na rede de uma VPS cuja rede está boa. A pergunta e a mensagem moram
  # em `motivo_sem_buildx`, que o pré-voo do ARM64 também usa (#5821).
  if ! motivo="$(motivo_sem_buildx "$versao")"; then
    printf '%s' "$motivo"
    return 1
  fi
  veredito="$(veredito_das_imagens_da_release "$versao")"
  case "$veredito" in
    prontas) return 0 ;;
    incompleta)
      printf '%s' "a versão $versao está INCOMPLETA no registro: uma ou mais das quatro imagens (app, worker, scheduler, voz) ainda não existe — o run de publicação não terminou."
      return 1 ;;
    *)
      printf '%s' "não consegui falar com o registro de imagens (DNS/rede) para a versão $versao."
      return 1 ;;
  esac
}

# A construção local continua sendo o caminho de quem TEM registro respondendo
# (é a recuperação de arquitetura, #1060/#1143 — ela não pode sumir) e de quem
# pede de propósito. O que ela deixou de ser é AUTOMÁTICA quando quem falhou é
# o registro: foi exatamente isso que transformou um apagão de DNS em OOM no
# `next-build` e a instalação em 502 (#1955, critério 2).
#
# → 0 = pode construir aqui.
build_local_pedido() {  # → 0 quando quem opera pediu construção local de propósito
  case "${DESKCOMM_BUILD_LOCAL:-}" in 1|sim|s|yes) return 0 ;; esac
  return 1
}

build_local_permitido() {  # build_local_permitido <versão alvo>
  build_local_pedido && return 0
  case "${DESKCOMM_BUILD_LOCAL:-}" in
    0|nao|não|no) return 1 ;;  # quem opera proibiu de propósito
  esac
  [ "$(veredito_das_imagens_da_release "${1:-}")" != "indisponivel" ]
}

# ── O `up -d` falhou com a imagem do app JÁ no disco: construir não conserta ─
#
# MEDIDO numa VPS x86_64 atualizando da 1.122.0 para a 1.136.0 (05/12/2026): as
# imagens publicadas desceram inteiras, mas o Caddy recriado não conseguiu a
# porta 443 (`failed to bind host port 0.0.0.0:443/tcp: address already in
# use` — um `tailscale serve` a ocupava na interface da tailnet). O `up -d`
# saiu com erro, o update.sh leu isso como "as imagens não servem para esta
# VPS", anunciou um problema de ARQUITETURA e passou 15 minutos construindo as
# três imagens na VPS. O app quebrou no `pnpm build`, o worker e o scheduler
# ficaram rodando imagens feitas ali, e o CRM seguiu fora do ar porque a porta
# continuava ocupada — nenhuma construção libera porta.
#
# A construção local só existe para quando a imagem do app NÃO chegou ao disco
# (arquitetura sem manifest, tag ainda publicando, pacote privado: #1060/#1143).
# Com ela presente, a causa da falha é outra — porta ocupada, dependência que
# não ficou saudável, volume — e o caminho é parar e dizer qual. O gatilho
# continua sendo o código de saída do `up -d`; o que se acrescenta é perguntar
# ao DISCO, nunca ao texto do erro, se faltou imagem.
#
# → 0 = a imagem do app desta versão está no disco (não construa).
imagem_do_app_no_disco() {
  [ -n "${APP_IMAGE:-}" ] || return 1
  docker image inspect "$APP_IMAGE" >/dev/null 2>&1
}

# Explica a falha de subida que NÃO é de imagem. A porta é a única causa que o
# texto do Docker identifica com segurança (as duas formas que ele usa), e é a
# que mais engana: o contêiner fica `Created`, o `docker ps` não mostra nada
# rodando, e quem segura a porta é um processo de FORA do Docker. Por isso a
# saída diz qual processo a ocupa (`ss -ltnp`), em vez de mandar procurar.
explicar_falha_da_subida() {  # explicar_falha_da_subida <arquivo com a saída do up -d>
  local saida="${1:-}" porta=""
  if [ -f "$saida" ] && grep -qE 'address already in use|port is already allocated' "$saida"; then
    porta="$(grep -oE '(:|0\.0\.0\.0:|\]:)[0-9]{2,5}(/tcp| failed| )' "$saida" | grep -oE '[0-9]{2,5}' | head -1 || true)"
  fi
  c_red "$(t "✖ A atualização não terminou: as imagens desta versão chegaram, mas um serviço não subiu.")"
  c_ylw "$(t "  Não é problema de imagem nem de arquitetura — construir aqui não resolveria.")"
  if [ -n "$porta" ]; then
    c_ylw "$(t "  A porta {1} já está ocupada por outro programa deste servidor:" "$porta")"
    ss -ltnp 2>/dev/null | awk -v p=":$porta" '$4 ~ p"$"' | grep -v docker-proxy | sed 's/^/    /' || true
    c_ylw "$(t "  Libere a porta {1} (ou mude o outro programa para outra porta) e rode a atualização de novo." "$porta")"
  else
    c_ylw "$(t "  O motivo está logo acima, na saída do Docker.")"
  fi
  c_ylw "$(t "  A versão anterior volta sozinha no fim desta saída.")"
}

# ── As imagens da versão nova descem COM O CRM NO AR (#5580) ────────────────
#
# MEDIDO em duas VPS atualizando para a v1.132.0: ~3 min de CRM fora do ar, e o
# tempo era quase todo do download. O `update.sh` parava app, worker e scheduler
# para mexer no banco e só DEPOIS baixava as imagens — nada no download precisa
# deles parados. Baixar antes da pausa deixa a parada do tamanho do banco mais o
# `up -d`, que sobe imagens já no disco.
#
# O download roda num SUBSHELL, com as imagens da versão alvo só no ambiente
# dele, e NÃO grava o `.env`. É isso que preserva a volta: o snapshot dos pins
# (`armar_rollback_de_versao`) tem de ler o `.env` da versão anterior, e o
# gatilho de saída (`restaurar_servicos`) sobe com o ambiente do processo — um
# `export` aqui fora faria a "volta" de uma falha no banco subir a versão nova.
# Quem grava os pins continua sendo `gravar_imagens`, no mesmo lugar de antes.
#
# As quatro imagens nossas vão com `always`, e não com o `missing` que o `.env`
# vai receber: isto é `pull`, não `up`. O `always` aqui só pergunta ao registro
# (o Docker reaproveita as camadas que já tem), e é o que faz chegar uma imagem
# republicada sob a mesma tag — o caso "o código já está na versão, mas o app
# roda uma imagem antiga". Também impede que um `*_PULL_POLICY=never` herdado
# do `.env` faça o `pull` pular o app (#5116). O WAHA segue a mesma troca que
# `gravar_imagens` fará (ARM64, pin antigo do kit): se as duas divergirem, o
# custo é só o `up -d` baixar a peça que faltou, com o CRM já parado.
#
# Imagem LOCAL de serviço de terceiros (ex.: `WAHA_IMAGE=waha-local:…`, feita
# na própria VPS, sem registro) não derruba mais o pull: o serviço `waha` tem
# `pull_policy: missing` no compose, e o Compose pula a imagem que já está no
# disco (medido no Compose v5.5.1: "Skipped Image is already present locally",
# rc 0). `--ignore-pull-failures` NÃO serve — sai 0 mesmo quando a imagem do
# APP falha, e esconderia justamente o caso que a decisão abaixo precisa ver.
#
# Mas `missing` para TODA imagem do WAHA congelaria quem segue uma tag MÓVEL
# (`devlikeapro/waha` sem tag, que o install.sh gravou entre 02/07 e 13/08/2026,
# `:latest`, `waha-plus`): antes, o `dc pull` do passo 5 baixava de novo; com
# `missing`, a imagem presente é pulada para sempre. Por isso o pull decide a
# política pela mutabilidade da tag (packaging.md, invariante 5) — só aqui, no
# subshell: o `up -d` segue com o `missing` do compose e não amarra a subida do
# CRM ao Docker Hub. Um `WAHA_PULL_POLICY` escrito no `.env` pelo operador vence.
#
# → 0 = todas baixadas; 1 = a do app veio, falta outra peça (worker, scheduler
# e voz têm `build:` e o Compose os constrói no `up -d`); 2 = a do app NÃO veio
# — quem chamou consulta o portão `build_local_permitido` ANTES de parar o CRM.
# Tag fixa (número de versão ou digest) → `missing`; tag móvel (sem tag,
# `latest`, `noweb`…) → `always`. Imagem feita na própria VPS (está no disco e
# nunca veio de registro: sem RepoDigests) → `missing`, senão o pull a procura
# num registro onde ela não existe (#5580).
politica_de_pull_do_waha() {  # politica_de_pull_do_waha <imagem> → missing|always
  local img="${1:-}" tag
  case "$img" in *@sha256:*) printf missing; return 0 ;; esac
  tag="${img##*/}"
  case "$tag" in *:*) tag="${tag##*:}" ;; *) tag="" ;; esac
  case "$tag" in *[0-9].[0-9]*) printf missing; return 0 ;; esac
  if [ "$(docker image inspect --format '{{len .RepoDigests}}' "$img" 2>/dev/null)" = 0 ]; then
    printf missing; return 0
  fi
  printf always
}

baixar_imagens_da_versao() {  # baixar_imagens_da_versao <envfile> <versão alvo>
  local envfile="${1:-.env}" versao="${2:-}"
  versao="${versao#v}"
  (
    export APP_IMAGE="${IMG_APP}:${versao}" APP_PULL_POLICY=always
    export WORKER_IMAGE="${IMG_WORKER}:${versao}" WORKER_PULL_POLICY=always
    export SCHEDULER_IMAGE="${IMG_SCHEDULER}:${versao}" SCHEDULER_PULL_POLICY=always
    export VOICE_AGENT_IMAGE="${IMG_VOICE_AGENT}:${versao}" VOICE_AGENT_PULL_POLICY=always
    waha_atual="$(sed -n 's/^WAHA_IMAGE=//p' "$envfile" 2>/dev/null | tail -1 | tr -d "\"'")"
    if waha_amd64_conhecido_em_arm "$(uname -m 2>/dev/null || true)" "$waha_atual" \
       || waha_pin_antigo_do_kit "$waha_atual"; then
      WAHA_IMAGE="$(imagem_waha_padrao_para_host)"; export WAHA_IMAGE
    fi
    reavaliar_waha_padrao_no_ambiente "$envfile"
    if [ -z "${WAHA_PULL_POLICY:-}" ]; then
      WAHA_PULL_POLICY="$(politica_de_pull_do_waha "${WAHA_IMAGE:-$(imagem_waha_padrao_para_host)}")"
      export WAHA_PULL_POLICY
    fi
    dc pull && exit 0
    # ── A RETENTATIVA (#5196) ───────────────────────────────────────────────
    # MEDIDO: o preflight confirmou as imagens no GHCR e o pull caiu no meio com
    # `read: connection reset by peer` — queda TRANSITÓRIA da CDN. Uma segunda
    # tentativa custa só as camadas que faltam. UMA vez, não um laço: contra
    # registro fora do ar, laço vira atualização que nunca termina.
    c_ylw "$(t "⚠ O download das imagens da versão {1} falhou na primeira tentativa." "$versao")"
    c_ylw "$(t "  Queda passageira de rede é comum: vou tentar UMA vez mais (o CRM segue no ar).")"
    if dc pull; then
      c_grn "$(t "✓ O download passou na segunda tentativa — nada será construído aqui por causa dele.")"
      exit 0
    fi
    # Os dois diagnósticos contam coisas distintas: "o app veio e falta outra
    # peça" × "o app não veio", que aponta para a versão ainda publicando (ou o
    # pacote privado) — e só o segundo pede a decisão do portão.
    if dc pull app >/dev/null 2>&1; then
      c_ylw "$(t "⚠ Não consegui baixar todas as imagens da versão {1} (nem na segunda tentativa)." "$versao")"
      c_ylw "$(t "  A do app veio; o que faltar é construído aqui (mais lento, mesmo resultado).")"
      c_ylw "$(t "  A construção leva a versão e a revisão junto (#5196): não é imagem anônima.")"
      exit 1
    fi
    c_ylw "$(t "⚠ Não consegui baixar a imagem do APP na versão {1} (nem na segunda tentativa)." "$versao")"
    c_ylw "$(t "  Causas comuns: a versão ainda está publicando, ou o pacote está privado no GHCR.")"
    exit 2
  )
}

# Por que o portão recusou? Ecoa UM motivo, pronto para a mensagem da recusa.
#
# O veredito que o portão lê é 'indisponivel', e ele JUNTA causas com
# diagnósticos OPOSTOS (#2648): sem o plugin buildx a inspeção falha nas
# quatro imagens; registro fora, tag ainda sem imagens publicadas e sonda
# estourada no `com_prazo 20` falham do mesmo jeito no mesmo código de saída.
# O update.sh já separava isso no preflight (`preflight_atualizacao`); o
# install.sh citava "o registro de imagens não respondeu" para tudo, e o dono
# de uma VPS cuja rede está boa ia mexer na rede à toa enquanto o que faltava
# era o plugin buildx.
#
# A ordem espelha o portão: primeiro a proibição explícita (que dispensa
# sondar), depois o buildx (sem ele a sonda forçaria o veredito errado), e só
# então o registro. O que NÃO se separa de fora — registro fora × tag sem
# imagens × prazo estourado — é o MESMO código de saída, e o kit nunca
# adivinha pelo TEXTO do erro: o motivo nomeia os três em vez de escolher um.
motivo_da_recusa_do_build_local() {  # motivo_da_recusa_do_build_local <versão alvo>
  local versao="${1:-}"
  versao="${versao#v}"
  case "${DESKCOMM_BUILD_LOCAL:-}" in
    0|nao|não|no)
      printf '%s' "$(t "a construção local foi desligada por você mesmo nesta execução (DESKCOMM_BUILD_LOCAL={1}), e o portão obedece — tire a variável ou troque o valor por 1 para construir de propósito." "${DESKCOMM_BUILD_LOCAL}")"
      return 0 ;;
  esac
  # Sem buildx a inspeção falha nas QUATRO imagens e o veredito sai
  # 'indisponivel' — o mesmo de registro fora. Conferir o plugin ANTES de
  # atribuir a falha ao registro é o que o preflight do update.sh já fazia.
  # O nome do pacote sai de `pacote_do_buildx` (#2754), o mesmo do preflight:
  # `docker-buildx-plugin` não existe no apt do Ubuntu, onde o nome é `docker-buildx`.
  if ! com_prazo 20 docker buildx version >/dev/null 2>&1; then
    printf '%s' "$(t "o plugin buildx do Docker não está instalado nesta VPS, e é com ele que confiro se a versão {1} está publicada — sem ele a sonda falha nas quatro imagens e o veredito sai como 'registro fora', o diagnóstico errado para uma VPS cuja rede está boa. Instale o pacote {2} e rode este install.sh de novo." "$versao" "$(pacote_do_buildx)")"
    return 0
  fi
  printf '%s' "$(t "o registro de imagens não respondeu para a versão {1} (DNS/rede, ou a tag ainda sem nenhuma imagem publicada — de fora os dois se parecem, e o kit não adivinha pelo texto do erro). Sem resposta do registro a construção aqui gastaria a memória desta VPS à toa, que é o defeito da #1955. Rode este install.sh de novo em alguns minutos." "$versao")"
}

# Os serviços que deveriam estar de pé depois do `up -d` (#1955, critério 6).
# Ecoa, um por linha, os que NÃO estão rodando. Vazio = "não sei".
#
# "Não sei" NUNCA vira rollback: derrubar uma instalação que está de pé por
# causa de um `ps` que falhou seria o defeito de antes, só que invertido. Só
# se devolve a versão anterior quando há UM SERVIÇO POSITIVAMENTE fora do ar.
servicos_fora_do_ar() {
  local esperados="app worker scheduler" saida svc estado conhecidos=0 rodando=" " fora=""
  # Com proxy externo (traefik/npm) não há Caddy. Com cloudflared, quem faz as
  # vezes do proxy é o próprio contêiner do túnel: ele tem de estar de pé, senão
  # o site fica mudo mesmo com app/worker/scheduler saudáveis.
  case "${REVERSE_PROXY:-caddy}" in
  traefik|npm) ;;
  cloudflared) esperados="$esperados cloudflared" ;;
  *)           esperados="$esperados caddy" ;;
  esac
  # shellcheck disable=SC2046
  # Com prazo pelo mesmo motivo do healthcheck: um `ps` preso no resolver
  # saturado prenderia aqui o fim da atualização. Estourou = "não sei".
  saida="$(com_prazo 30 docker compose $(dc_files) ps -a --format '{{.Service}} {{.State}}' 2>/dev/null)" || return 0
  [ -n "$saida" ] || return 0
  while read -r svc estado; do
    [ -n "${svc:-}" ] || continue
    # CONHECER o estado e estar RODANDO são perguntas diferentes: `exited` e
    # `created` provam que o `ps` respondeu (então a lista vale), mas são
    # justamente o serviço fora do ar que esta conferência existe para pegar.
    case "$estado" in
      running|Up*)
        conhecidos=$((conhecidos + 1))
        rodando="${rodando}${svc} " ;;
      exited|created|paused|restarting|dead|removing|Exit*)
        conhecidos=$((conhecidos + 1)) ;;
    esac
  done <<EOF
$saida
EOF
  [ "$conhecidos" -gt 0 ] || return 0
  for svc in $esperados; do
    case "$rodando" in *" $svc "*) ;; *) fora="${fora}${fora:+ }${svc}" ;; esac
  done
  printf '%s' "$fora"
}

# ── O proxy só é recriado com uma configuração que o Caddy aceitou (#2724) ──
#
# `caddy-sites/` é do operador. Um arquivo errado ali, um domínio dele que uma
# versão nossa passou a usar, ou uma imagem nova do Caddy que recusa o que a
# antiga aceitava: nos três casos o Caddy RECRIADO não sobe, e o CRM sai do ar
# junto. O Caddy que já está rodando não sente nada, porque leu a configuração
# ao subir. Então a atualização confere ANTES de recriar, num contêiner
# descartável com a imagem já puxada, o Caddyfile desta versão e a pasta do
# operador. Recusou: o proxy antigo fica no ar e a saída diz o motivo.
#
# Falha fechada de propósito: se a conferência nem roda, o proxy também não é
# recriado. Trocar um proxy que funciona por um que ninguém conferiu é a troca
# que esta guarda existe para recusar. O `</dev/null` impede o `run` de comer
# o stdin de quem roda o update.sh por pipe. O motivo fica em PROXY_RECUSA
# (vazio = aprovado).
conferir_config_do_proxy() {
  local saida
  if saida="$(dc run --rm --no-deps -T caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile </dev/null 2>&1)"; then
    PROXY_RECUSA=""
    return 0
  fi
  PROXY_RECUSA="${saida:-(a conferência do Caddy não devolveu mensagem)}"
  return 1
}

# O `up -d` do parque. Com a configuração do proxy recusada, sobe todo serviço
# menos o caddy: um `up -d` sem nome recria o Caddy quando a imagem dele muda,
# e é justamente esse o caso em que a imagem nova recusa o arquivo do operador.
# A lista vem do `config --services`, que só lista serviço de profile ativo
# (nomear à mão ligaria profile desligado).
#
# Falha com a imagem do app JÁ no disco não é de imagem: aqui mesmo a função
# explica a causa e ENCERRA a atualização (`exit 1`; a volta para a versão
# anterior é do `trap` do update.sh), em vez de devolver 1 ao portão do build.
# Mora AQUI, e não numa linha do update.sh, pelo motivo do #1653: na
# atualização que traz o conserto quem executa é o update.sh ANTIGO, que relê
# este arquivo e chama `if ! subir_o_parque` (toda versão desde a v1.85.0).
# Quem pediu a construção DE PROPÓSITO (DESKCOMM_BUILD_LOCAL=1) continua tendo
# o que pediu; a guarda vale para a decisão que o script toma sozinho.
subir_o_parque() {
  local servicos="" saida rc=0
  if [ -n "${PROXY_RECUSA:-}" ]; then
    servicos="$(dc config --services | grep -vx caddy)" || return 1
  fi
  saida="$(mktemp)"
  # shellcheck disable=SC2086  # um nome de serviço por palavra (vazio = todos)
  dc up -d $servicos 2>&1 | tee "$saida" || rc="${PIPESTATUS[0]}"
  if [ "$rc" -ne 0 ] && ! build_local_pedido && imagem_do_app_no_disco; then
    explicar_falha_da_subida "$saida"
    rm -f "$saida"
    exit 1
  fi
  rm -f "$saida"
  return "$rc"
}

# Recria o Caddy, que lê o Caddyfile por bind mount de arquivo e por isso não
# vê a versão nova sem ser recriado (ver o comentário no update.sh) — só se a
# conferência aprovou.
recriar_o_proxy() {
  if [ -n "${PROXY_RECUSA:-}" ]; then
    c_ylw "⚠ O proxy NÃO foi recriado: a configuração nova não passou na conferência do Caddy."
    c_ylw "  O proxy anterior segue no ar e o CRM continua respondendo. A causa mais comum"
    c_ylw "  é um arquivo seu em caddy-sites/. O que o Caddy disse:"
    printf '%s\n' "$PROXY_RECUSA" | tail -n 6 | sed 's/^/    /'
    c_ylw "  Depois de corrigir, confira: docker compose $(dc_files) run --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile"
    c_ylw "  e só com a conferência limpa aplique: docker compose $(dc_files) up -d --force-recreate caddy"
    return 1
  fi
  dc up -d --force-recreate --no-deps caddy >/dev/null 2>&1 \
    && c_grn "✓ proxy recarregado com a configuração desta versão" \
    || c_ylw "⚠ não consegui recriar o proxy — rode: docker compose $(dc_files) up -d --force-recreate caddy"
}

# ── O rollback dos pins de versão (#1955, critério 4) ───────────────────────
#
# `gravar_imagens` troca os DEZ pins de versão do `.env` com o CRM já parado
# (as imagens desceram antes, sem tocar o `.env` — #5580), e o `update.sh`
# exporta as quatro imagens por cima. Daí em
# diante, TODO `docker compose up -d` usa o endereço da versão NOVA — inclusive
# o da volta, o do gatilho de saída e o do `up -d` manual que o dono roda
# depois. Se a nova imagem não existe (registro fora, publicação incompleta),
# a "volta" deixa os serviços em `Created`: era o desfecho da issue.
#
# O snapshot é a cópia fiel dos pins ANTES da troca; a restauração reescreve o
# arquivo E reexporta as variáveis, porque o compose prefere o ambiente ao
# `.env` — restaurar só o arquivo seria rollback no papel, com o ambiente ainda
# apontando para a versão que falhou.
CHAVES_DE_VERSAO="APP_IMAGE APP_PULL_POLICY WORKER_IMAGE WORKER_PULL_POLICY SCHEDULER_IMAGE SCHEDULER_PULL_POLICY VOICE_AGENT_IMAGE VOICE_AGENT_PULL_POLICY TRABALHADORES_IMAGE TRABALHADORES_PULL_POLICY"
SNAPSHOT_DE_VERSAO=".deskcomm-env-antes-do-update"

armar_rollback_de_versao() {  # armar_rollback_de_versao <envfile>
  local envfile="${1:-}" snap tmp
  [ -f "$envfile" ] || return 0
  # `${envfile%/*}` não corta nada num caminho sem barra (`.env` relativo, que
  # é como o update.sh chama), e o snapshot caeria DENTRO de um arquivo.
  case "$envfile" in
    */*) snap="${envfile%/*}/${SNAPSHOT_DE_VERSAO}" ;;
    *)   snap="./${SNAPSHOT_DE_VERSAO}" ;;
  esac
  tmp="${snap}.tmp.$$"
  # Só as chaves que EXISTEM agora: uma chave ausente é omissão de uma
  # instalação antiga, e a restauração tem de voltar a deixá-la ausente.
  grep -E "^($(printf '%s' "$CHAVES_DE_VERSAO" | tr ' ' '|'))=" "$envfile" > "$tmp" 2>/dev/null || true
  mv "$tmp" "$snap" 2>/dev/null || return 0
  ROLLBACK_ENV_SNAPSHOT="$snap"
  ROLLBACK_ENV_ARQUIVO="$envfile"
  return 0
}

# Desarma sem apagar o arquivo: ele é a prova do estado anterior, e a próxima
# execução o sobrescreve. Chamado no único ponto em que a atualização PROVOU
# ter terminado (app saudável e serviços de pé).
desarmar_rollback_de_versao() {
  ROLLBACK_ENV_SNAPSHOT=""
  return 0
}

restaurar_versao_anterior() {  # → 0 sempre (rollback que falha não mata a volta)
  [ -n "${ROLLBACK_ENV_SNAPSHOT:-}" ] || return 0
  [ -f "${ROLLBACK_ENV_SNAPSHOT:-}" ] || { ROLLBACK_ENV_SNAPSHOT=""; return 0; }
  local envfile="${ROLLBACK_ENV_ARQUIVO:-}" tmp k v re
  [ -n "$envfile" ] && [ -f "$envfile" ] || return 0
  re="^($(printf '%s' "$CHAVES_DE_VERSAO" | tr ' ' '|'))="
  tmp="${envfile}.rollback.$$"
  grep -vE "$re" "$envfile" > "$tmp" 2>/dev/null || true
  cat "$ROLLBACK_ENV_SNAPSHOT" >> "$tmp" 2>/dev/null || true
  # O modo do `.env` (600) sobrevive ao `mv`: trocar de inode sem herdá-lo
  # deixaria os segredos legíveis por outro usuário da VPS.
  chmod --reference="$envfile" "$tmp" 2>/dev/null || chmod 600 "$tmp" 2>/dev/null || true
  mv "$tmp" "$envfile" 2>/dev/null || return 0
  # E as variáveis EXPORTADAS voltam junto — sem isto o rollback é só papel.
  for k in $CHAVES_DE_VERSAO; do
    v="$(sed -n "s/^${k}=//p" "$envfile" 2>/dev/null | tail -1)"
    if [ -n "$v" ]; then
      export "$k=$v" 2>/dev/null || true
    else
      unset "$k" 2>/dev/null || true
    fi
  done
  ROLLBACK_ENV_SNAPSHOT=""
  UPDATE_ROLLBACK="pins restaurados para a versão anterior"
  return 0
}

# ── A vigília do app DEPOIS de uma atualização (#2757) ─────────────────────
#
# O buraco que isto fecha: o `update.sh` devolve os SERVIÇOS em qualquer
# saída (o `trap restaurar_servicos`) e o `agent.sh` devolve a IMAGEM quando o
# run termina com erro — mas os dois dependem de alguém CONSTATAR a falha
# enquanto ela acontece. Quando o app cai DEPOIS disso, quem mais precisa de
# saída é justamente o dono com o painel em 502: o botão de voltar não responde
# porque está dentro do app que parou.
#
# O agente é a única peça que roda fora do app (cron de 5 min), então é ele
# que fica de vigília. Duas marcas em disco, estado da VPS, ao lado do
# `.update.log` de sempre:
#
#   .update-vigia            duas linhas: epoch UTC + a versão de onde se saiu;
#   .update-vigia-falhas     quantos healthchecks seguidos falharam.
#
# O que a vigília NÃO faz: decidir sozinha. Ela só existe enquanto a última
# transição foi uma atualização (a marca nasce lá) e dentro da janela daqui
# embaixo — uma queda dias depois não é mais "logo após a atualização", e
# voltar a versão por conta própria nesse caso deixaria o dono sem saber por
# que o sistema voltou atrás sozinho.
VIGIA_ARQUIVO=".update-vigia"
VIGIA_FALHAS_ARQUIVO=".update-vigia-falhas"
# De qual versão a última atualização PARA FRENTE saiu. É o único alvo de volta
# que o agente aceita do app: o alvo de um pedido de volta chega pela rota, e o
# host não recua para onde a rota mandar. Voltar para outra versão anterior
# continua possível, mas só pelo terminal (update.sh --to <versão> --force).
ORIGEM_DA_ATUALIZACAO_ARQUIVO=".update-de-onde-vim"
# Janela de 2 horas = 24 ciclos de cron. Folgada de propósito: uma atualização
# que derruba o app costuma derrubar na largada (primeiros requests, cron que
# roda pela primeira vez na versão nova), e o rollback só devolve versão — o
# banco continua no schema novo, que a versão anterior atende.
VIGIA_JANELA_SEGUNDOS=$((2 * 60 * 60))
# N — quantos healthchecks SEGUIDOS precisam falhar antes da volta.
#
# Escolhido com os números do próprio kit, não no chute:
#
#   * 1 não basta: o cron roda de 5 em 5 minutos e o app REINICIA durante
#     qualquer atualização (~30–90 s). Uma sonda perdida no reinício é o caso
#     normal, não defeito — e rollback sobre atualização que deu certo é um
#     estorno sem motivo.
#   * 2 é a primeira falha que sobrevive a um intervalo inteiro de cron: ~10
#     minutos de app fora do ar, medidos de ponta a ponta, e ainda dentro do
#     que a própria issue chamou de "em até um ciclo do agente".
#   * 3+ custaria +5 min de apagão real a cada degrau, e nada compra: a
#     atualização acabou de provar o app saudável (o `wait_app_healthy` do
#     update.sh), então falha que atravessa duas sondas 5 min separadas é a
#     release, não um solavanco do Docker.
VIGIA_FALHAS_SEGUIDAS=2

# A marca que autoriza a volta automática. Chamada pelo `update.sh` depois do
# backup e do checkout da versão nova — logo antes de mexer no que está no ar.
# Uma atualização que para antes disso não trocou nada no ar: não há o que desfazer.
#
# Só arma com nome de VERSÃO PUBLICADA: instalação fora de release não tem tag
# para onde voltar, e `update.sh --to <sha>` tentaria puxar uma imagem com o
# SHA no lugar da versão — o caminho que termina em "não consegui puxar".
vigia_armar() {  # vigia_armar <versão que estava no ar antes desta atualização>
  local de="${1:-}" arq tmp
  [[ "$de" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+ ]] || return 0
  arq="${PROJECT_DIR:?}/${VIGIA_ARQUIVO}"
  tmp="${arq}.tmp.$$"
  printf '%s\n%s\n' "$(date -u +%s)" "$de" > "$tmp" 2>/dev/null || return 0
  mv "$tmp" "$arq" 2>/dev/null || return 0
  # Marca nova zera a contagem: as falhas da atualização ANTERIOR não podem
  # entrar na conta desta.
  vigia_zerar
  return 0
}

# A marca lida. Ecoa a versão para a qual ainda dá para voltar, ou VAZIO.
#
# Marca velha (fora da janela) é APAGADA aqui, e não só ignorada: uma marca
# que sobrevivesse viraria rollback de madrugada sobre uma queda que ninguém
# relaciona com a atualização de semanas atrás. Quem define a validade é esta
# função, para todo chamador valer a MESMA janela.
vigia_ler() {  # ecoa <versão> | vazio
  local arq="${PROJECT_DIR:?}/${VIGIA_ARQUIVO}" epoch de agora
  [ -f "$arq" ] || return 0
  epoch="$(sed -n '1p' "$arq" 2>/dev/null || true)"
  de="$(sed -n '2p' "$arq" 2>/dev/null || true)"
  case "$epoch" in ''|*[!0-9]*) vigia_encerrar; return 0 ;; esac
  [ -n "$de" ] || { vigia_encerrar; return 0; }
  agora="$(date -u +%s)"
  if [ $((agora - epoch)) -gt "$VIGIA_JANELA_SEGUNDOS" ]; then
    vigia_encerrar
    return 0
  fi
  printf '%s' "$de"
}

# Uma falha a mais. Ecoa o total de falhas SEGUIDAS registrado até agora.
# `|| true` em tudo: isto roda no caminho de um app fora do ar, em que o disco
# cheio é justamente uma das causas — a vigência não pode morrer por não
# conseguir anotar que o app morreu.
vigia_falhou() {  # ecoa <contador>
  local arq="${PROJECT_DIR:?}/${VIGIA_FALHAS_ARQUIVO}" n
  n="$(cat "$arq" 2>/dev/null || true)"
  case "$n" in ''|*[!0-9]*) n=0 ;; esac
  n=$((n + 1))
  printf '%s\n' "$n" > "$arq" 2>/dev/null || true
  printf '%s' "$n"
}

# O app respondeu: a contagem recomeça. A marca continua de pé — a janela de
# validade é quem encerra a vigília, não um healthcheck bom isolado.
vigia_zerar() {
  rm -f "${PROJECT_DIR:?}/${VIGIA_FALHAS_ARQUIVO}" 2>/dev/null || true
  return 0
}

# Fim da vigília (marca + contador), por qualquer motivo.
vigia_encerrar() {
  rm -f "${PROJECT_DIR:?}/${VIGIA_ARQUIVO}" "${PROJECT_DIR:?}/${VIGIA_FALHAS_ARQUIVO}" 2>/dev/null || true
  return 0
}

# O app está no ar no caminho que o DONO usa?
#
# É a mesma rota que o `healthcheck.sh` mostra ( `/api/v1/health`), batida
# pelo endereço público — e o caminho público entra de propósito: o defeito
# que a volta automática existe para encerrar é o 502 que o dono vê no
# navegador, e ele é do app OU do proxy na frente dele; os dois são "o sistema
# está fora". `--max-time` fecha o outro buraco medido (#1955): um `docker`
# travado no resolver segurava o diagnóstico para sempre, e um agente preso
# não vigia nada.
#
# ─── Quem decide é o CORPO, não o código HTTP (#2757) ────────────────────────
# A rota responde **503** sempre que um dos serviços que ela vigia está `down`
# (WAHA, Redis, Supabase) — é o diagnóstico dela, não sinal de que o site caiu.
# Com `curl -f` esse 503 contava como falha, e uma queda do WhatsApp de ~10
# minutos depois de uma atualização que deu certo fazia o sistema voltar de
# versão: backup, migration e ~2 min fora do ar para consertar nada. Pior: a
# mensagem que o mantenedor mediu é que `curl -f` também reprova qualquer
# 5xx/4xx — e o 503 do PROXY (Traefik sem rota) e o 404 `page not found` dele
# têm significados opostos ao 503 da rota com o mesmo código.
#
# Então: **no ar** = a resposta veio do próprio sistema, o que se reconhece
# pela forma que só ele produz — o JSON `{"data":{"status":"healthy|degraded|
# unhealthy","version":...}}`. Vale para qualquer código HTTP (200, 503).
# **Fora** = conexão recusada, tempo esgotado, ou resposta que não tem esse
# JSON: 502/504 do proxy, `404 page not found` do Traefik, 503 do proxy.
# Sem `jq`, que pode não existir na VPS: são duas buscas de texto ancoradas na
# chave, e `status` só casa com o vocabulário da rota (`ok`/`down` dos checks
# não casam) — um HTML de proxy não tem nenhuma das duas.
app_esta_no_ar() {
  local url="${NEXT_PUBLIC_APP_URL:-}" corpo
  [ -n "$url" ] || return 1
  # Sem `-f` de propósito: ele converteria o 503 da própria rota em falha, que
  # é exatamente o defeito acima. O `--max-time` segue sendo o prazo.
  corpo="$(curl -sS --max-time 20 "${url%/}/api/v1/health" 2>/dev/null)" || return 1
  printf '%s' "$corpo" \
    | grep -Eq '"status"[[:space:]]*:[[:space:]]*"(healthy|degraded|unhealthy)"' || return 1
  printf '%s' "$corpo" | grep -Eq '"version"[[:space:]]*:'
}

# ── O diagnóstico que TODO run deixa para trás (#1955, critério 5) ──────────
#
# Escrito por um gatilho no TOPO do update.sh (cobre os caminhos que morrem
# antes do banco) e por `restaurar_servicos` daí para baixo — os dois escrevem
# no MESMO arquivo. Sem ele, a única evidência de um update que morreu era a
# cauda do log que o agente guarda, e o apagão de resolver descrito na issue
# não deixava rastro nenhum de POR QUÊ.
#
# Silencioso de propósito: sai no arquivo, nunca na stdout (um "✓" a mais na
# tela de quem está operando é ruído, e ruído ensina a ignorar a saída).
# Tudo com `|| true` — este código roda dentro de gatilho de saída, onde
# falhar é pior do que não dizer.
diagnostico_de_atualizacao() {
  local rc="${1:-$?}" arq="${DIAGNOSTICO_ARQUIVO:-}" status
  [ -n "$arq" ] || return 0
  status="${UPDATE_STATUS:-em andamento}"
  if [ "$rc" -ne 0 ] && [ "$status" = "em andamento" ]; then
    status="FALHA (a execução saiu pelo caminho de erro)"
  elif [ "$rc" -eq 0 ] && [ "$status" = "em andamento" ]; then
    status="concluído"
  fi
  {
    printf '══ diagnóstico da atualização do DeskcommCRM ══\n'
    printf 'quando:     %s\n' "$(date -u '+%Y-%m-%d %H:%M:%S UTC' 2>/dev/null || date)"
    printf 'diretório:  %s\n' "${PROJECT_DIR:-$PWD}"
    printf 'status:     %s\n' "$status"
    printf 'código:     %s\n' "$rc"
    printf 'etapa:      %s\n' "${UPDATE_ETAPA:-desconhecida}"
    printf 'alvo:       %s\n' "${TARGET_TAG:-—}"
    printf 'instalada:  %s\n' "${CURRENT_TAG:-—}"
    printf 'rollback:   %s\n' "${UPDATE_ROLLBACK:-não precisou (a atualização não passou da troca de versão)}"
    printf 'containers:\n'
    # shellcheck disable=SC2046
    # Com prazo: este bloco roda no gatilho de SAÍDA, inclusive quando o
    # preflight recusou porque o Docker não respondeu — sem prazo, o `ps`
    # travaria ali e a atualização nunca terminaria.
    com_prazo 30 docker compose $(dc_files) ps -a 2>/dev/null || printf '  (o Docker não respondeu em 30s)\n'
    printf '\n'
  } >> "$arq" 2>/dev/null || true
  return 0
}

# ── A rede externa por onde o proxy de fora alcança o app ────────────────────
# O nome que o docker compose dá ao projeto quando ninguém passa -p: basename do
# diretório, minúsculo, só [a-z0-9_-] — E com os `_`/`-` do INÍCIO aparados
# (NormalizeProjectName faz TrimLeft). Sem essa aparada, uma pasta como
# `/root/_deskcomm` faz o kit calcular `_deskcomm` enquanto os contêineres
# carregam `deskcomm`: a instalação deixa de se reconhecer e passa a se tratar
# como intrusa. Medido contra o docker compose v2.38.2 em `_deskcomm`,
# `-deskcomm`, `_-_crm` e `_123` — todos divergiam.
nome_do_projeto_compose() {  # nome_do_projeto_compose <diretório>
  local n
  n="$(basename "$1" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-')"
  printf '%s' "${n#"${n%%[!_-]*}"}"
}

nome_do_projeto_atual() {
  printf '%s' "${COMPOSE_PROJECT_NAME:-$(nome_do_projeto_compose "${PROJECT_DIR:-$PWD}")}"
}

# ── Quem é o DONO deste projeto Docker ───────────────────────────────────────
#
# Duas cópias do repo na mesma VPS — o clone de produção e um de teste ao lado —
# recebem o MESMO nome de projeto compose: o docker o deriva do basename do
# diretório, e `/root/DeskcommCRM` e `/root/apagar6/DeskcommCRM` dão os dois
# `deskcommcrm`. Os contêineres são UM conjunto só; os `.env` são dois. Cada
# `up -d` recria o parque com as credenciais da SUA árvore, e a outra fica
# falando com um transporte que não a reconhece mais.
#
# Não é hipótese. Numa VPS real o clone de teste recriou o contêiner do WhatsApp
# com a chave dele às 13:30; o app foi recriado da árvore de produção às 14:47,
# com outra chave; e por TRÊS DIAS toda chamada ao WAHA respondeu 401 — nenhum
# número conectava, nenhuma mensagem entrava, e o painel só dizia "não foi
# possível verificar a conexão".
#
# O `flock` do agent.sh não protege disso: ele é por DIRETÓRIO, então as duas
# árvores pegam locks diferentes enquanto disputam os mesmos contêineres. A
# trava tem de ser pelo que elas de fato compartilham — o projeto Docker.
#
# O sinal é o próprio Docker: todo contêiner criado pelo compose carrega o label
# `com.docker.compose.project.working_dir` com a árvore que o criou.
donos_do_projeto_em_execucao() {  # → um diretório por linha, sem repetir
  docker ps -a \
    --filter "label=com.docker.compose.project=$(nome_do_projeto_atual)" \
    --format '{{.Label "com.docker.compose.project.working_dir"}}' 2>/dev/null \
    | grep -v '^$' | sort -u
}

# Imprime as árvores ALHEIAS que ainda são instalações VIVAS; sai 0 quando existe
# ao menos uma. Sem contêiner no ar não há dono, e uma instalação nova assume
# legitimamente — por isso o silêncio aqui é "pode seguir", não "não sei".
#
# "Viva" é o filtro que impede este guarda de nascer vermelho em quem não fez
# nada de errado: quem MOVEU a instalação de pasta deixa contêineres apontando
# para um caminho que não existe mais. Esse não é um rival disputando o parque —
# é o endereço antigo desta mesma instalação, e recusar ali travaria as
# atualizações para sempre, num log que ninguém lê. Só conta como rival a árvore
# que ainda está no disco COM um compose: aquela de onde um segundo cron
# realmente consegue rodar `up -d`.
projeto_pertence_a_outra_arvore() {
  local dir vivas=""
  while IFS= read -r dir; do
    [ -n "$dir" ] || continue
    [ "$dir" != "${PROJECT_DIR:-$PWD}" ] || continue
    [ -f "$dir/$COMPOSE" ] || continue
    vivas="${vivas}${vivas:+$'\n'}${dir}"
  done <<EOF
$(donos_do_projeto_em_execucao)
EOF
  [ -n "$vivas" ] || return 1
  printf '%s' "$vivas"
}

# O guarda que o agent.sh e o update.sh chamam antes de tocar em contêiner.
#
# Falha FECHADA na ação (não mexe em parque alheio) e ABERTA na informação: diz
# qual árvore é a dona e como assumir de propósito. Parar calado deixaria o dono
# da VPS achando que o agente atualiza, quando ele desiste a cada 5 minutos.
#
# `DESKCOMM_ASSUMIR_PROJETO=1` é a saída para o caso legítimo — a instalação
# mudou de pasta e os contêineres ainda apontam para a antiga. É explícita de
# propósito: assumir por engano é justamente o defeito que esta função existe
# para impedir.
recusar_projeto_de_outra_arvore() {  # recusar_projeto_de_outra_arvore <como reportar>
  local alheias reportar="${1:-}"
  alheias="$(projeto_pertence_a_outra_arvore)" || return 0
  [ "${DESKCOMM_ASSUMIR_PROJETO:-}" != "1" ] || return 0

  local recado
  recado="os contêineres do projeto '$(nome_do_projeto_atual)' foram criados por outra cópia do repo ($(printf '%s' "$alheias" | tr '\n' ' ')) — esta aqui é $(printf '%s' "${PROJECT_DIR:-$PWD}"). Duas cópias com o mesmo nome de projeto disputam os MESMOS contêineres e cada uma os recria com o .env dela, o que derruba as conexões de WhatsApp e quebra as credenciais. Deixe apenas UMA no cron (crontab -e) ou, se esta é mesmo a instalação boa, rode com DESKCOMM_ASSUMIR_PROJETO=1"
  if [ -n "$reportar" ] && command -v "$reportar" >/dev/null 2>&1; then
    "$reportar" "$recado"
  else
    printf '%s\n' "$recado" >&2
  fi
  return 1
}

# A bridge que ESTE projeto reserva para o proxy externo. Um `basename` cru
# diverge numa pasta com maiúscula, ponto ou underscore inicial — e aí o kit
# cria uma rede e o compose procura outra.
rede_reservada_do_proxy() { printf '%s_proxy' "$(nome_do_projeto_atual)"; }

# O compose declara TRAEFIK_NETWORK como rede EXTERNA, e rede externa que não
# existe é recusada ANTES de o compose criar qualquer coisa — medido com o
# compose v2.38.2: `up -d` morre em "network X declared as external, but could
# not be found", sem dizer de onde saiu o nome. Descobrir isso aqui, com o nome na
# mão, é dezenas de minutos de diferença para quem está instalando. Valor escrito
# à mão no .env passa pelo mesmo crivo: erra tão fácil quanto a detecção.
#
# A rede que o instalador reserva para si é o caso em que não existir é NORMAL —
# instalação nova, ou alguém que rodou `docker network prune`. Aí a resposta é
# criar, não morrer: o nome é nosso e sabemos a forma dele.
# Ecoa: ok | criar | inexistente | driver_errado
veredito_rede_do_proxy() {  # veredito_rede_do_proxy <driver encontrado> <rede> <bridge do projeto> [attachable]
  local drv="${1:-}" rede="${2:-}" nossa="${3:-}"
  if [ -z "$drv" ]; then
    [ -n "$nossa" ] && [ "$rede" = "$nossa" ] && { printf 'criar'; return 0; }
    printf 'inexistente'; return 0
  fi
  [ "$drv" = bridge ] && { printf 'ok'; return 0; }
  # $4 = "true" quando a rede é uma overlay attachable (Swarm). Contêiner de
  # compose comum entra numa dessas, então ela serve tão bem quanto uma bridge.
  # Sem o attachable a recusa continua: ali o `up` morreria em
  # "could not attach to network".
  [ "$drv" = overlay ] && [ "${4:-}" = true ] && { printf 'ok'; return 0; }
  printf 'driver_errado'
}

# Aplica o veredito acima: confere no Docker, cria a nossa quando falta, morre
# explicando quando é de outro. Mora aqui — e não no install.sh — porque o
# `dc up -d` do update.sh corre exatamente o mesmo risco: a bridge é um artefato
# como qualquer outro e some num `docker network prune`, ou no `down -v` que o
# próprio kit ensina como caminho de recomeço. Sem esta checagem a atualização
# morre com a mesma mensagem opaca do compose, e pior: o agent.sh roda o
# update.sh sozinho a cada 5 minutos, então ninguém está olhando a tela.
# Define TRAEFIK_NETWORK quando ela vem vazia — de propósito, é o mesmo default
# que o instalador grava no .env.
garantir_rede_do_proxy() {
  # NPM nunca é criado por nós: a rede é sempre do stack do Proxy Manager (ou de
  # quem hospeda), então não há "nossa" bridge para oferecer — só checar e, se
  # sumiu (prune, down -v), morrer explicando em vez do opaco erro do compose.
  if [ "${REVERSE_PROXY:-caddy}" = "npm" ]; then
    local rede
    rede="${PROXY_NETWORK_NAME:-proxy_network}"
    docker network inspect "$rede" >/dev/null 2>&1 && return 0
    die "$(t "A rede Docker '{1}' (a do Nginx Proxy Manager) não existe.
Rode 'docker network ls', identifique a rede do seu NPM (Settings > a que o
contêiner dele já está conectado) e ponha PROXY_NETWORK_NAME=<nome> no .env
antes de tentar de novo." "$rede")"
  fi
  # cloudflared cai fora aqui de propósito: ele NÃO usa rede externa — sobe na
  # rede interna do próprio compose e fala com o app por ela. Não há bridge a
  # conferir nem a criar.
  [ "${REVERSE_PROXY:-caddy}" = "traefik" ] || return 0
  local nossa drv erro
  nossa="$(rede_reservada_do_proxy)"
  TRAEFIK_NETWORK="${TRAEFIK_NETWORK:-traefik}"
  drv="$(docker network inspect -f '{{.Driver}}' "$TRAEFIK_NETWORK" 2>/dev/null || true)"
  local att
  att="$(docker network inspect -f '{{.Attachable}}' "$TRAEFIK_NETWORK" 2>/dev/null || true)"
  case "$(veredito_rede_do_proxy "$drv" "$TRAEFIK_NETWORK" "$nossa" "$att")" in
  ok) : ;;
  criar)
    # O motivo vai junto porque aqui NÃO se sabe qual é: o comando está certo, e
    # quem recusou foi o Docker (falta de faixa de IP livre numa VPS com muitas
    # stacks é um caso conhecido). Sem repassar a resposta dele, a mensagem
    # mandaria repetir à mão o comando que acabou de falhar.
    if ! erro="$(docker network create "$TRAEFIK_NETWORK" 2>&1 >/dev/null)"; then
      die "$(t "Não consegui criar a rede Docker '{1}'. O Docker respondeu:
  {2}" "$TRAEFIK_NETWORK" "$erro")"
    fi
    c_dim "$(t '  (rede '"'"'{1}'"'"' criada — é por ela que o Traefik alcança o CRM)' "$TRAEFIK_NETWORK")"
    ;;
  inexistente)
    die "$(t "A rede Docker '{1}' não existe.
Rode 'docker network ls', identifique a rede do seu Traefik e ponha
TRAEFIK_NETWORK=<nome> no .env antes de tentar de novo." "$TRAEFIK_NETWORK")"
    ;;
  driver_errado)
    # Mandar quem está em modo host "procurar a rede do seu Traefik" é mandar
    # procurar o que não existe: em modo host ele não está em rede nenhuma do
    # Docker. Para esse caso a saída é apagar a linha e deixar o kit decidir —
    # ele cria a bridge do projeto sozinho.
    die "$(t "A rede '{1}' tem driver '{2}', e o app precisa
de uma bridge para o Traefik alcançar o contêiner. Se o seu Traefik roda em modo
host (é o caso quando 'docker ps' não mostra porta publicada nele), APAGUE a linha
TRAEFIK_NETWORK do .env: o kit cria e usa a rede '{3}'.
Senão, rode 'docker network ls' e ponha a bridge certa em TRAEFIK_NETWORK no .env.
Se for uma overlay do Swarm, ela precisa ter sido criada com --attachable —
sem isso um contêiner de compose comum não consegue entrar nela." "$TRAEFIK_NETWORK" "$drv" "$nossa")"
    ;;
  esac
}

# Cor só quando há terminal de verdade — mesma regra do install.sh (se mexer
# numa, mexa na outra). Aqui isso vale dobrado: o update.sh, que herda estas
# funções, é rodado pelo agent.sh com a saída redirecionada para arquivo
# (`> "$LOG"`) a cada 5 minutos, para sempre, em toda instalação. Era daí que
# vinha o escape ANSI que o esc() do agent.sh precisa varrer byte a byte antes
# de mandar o log no heartbeat; não emitir na origem é a correção de causa.
if   [ -n "${NO_COLOR:-}" ];    then COLOR=0
elif [ -n "${FORCE_COLOR:-}" ]; then COLOR=1
elif [ -t 1 ];                  then COLOR=1
else                                 COLOR=0
fi
paint() { local code="$1"; shift; if [ "$COLOR" = 1 ]; then printf '\033[%sm%s\033[0m\n' "$code" "$*"; else printf '%s\n' "$*"; fi; }
c_red() { paint 31 "$*"; }
c_grn() { paint 32 "$*"; }
c_ylw() { paint 33 "$*"; }
c_dim() { paint 2  "$*"; }
die()   { c_red "✖ $*"; exit 1; }
step()  { printf '\n'; paint 1 "▶ $*"; UPDATE_ETAPA="$*"; }

# Gêmea da de install.sh (se mexer numa, mexa na outra) — ver o comentário lá
# para o defeito que ela fecha. Coberta por test-validators.sh.
resposta_sim() {
  local r
  r="$(printf '%s' "${1:-}" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
  case "$r" in s|sim|si|sí|sÍ|y|yes|т|Т|так|Так|ТАК) return 0;; *) return 1;; esac
}

# Saúde do app pela rota que ele responde de verdade, não pela porta. A porta
# 3000 aceita conexão assim que o Node sobe — ANTES de o app saber se alcança
# banco, Redis e WhatsApp. Era exatamente a diferença entre o install.sh, que
# testava a porta e imprimia "Instalação concluída!" mesmo sem resposta, e o
# update.sh, que só declara sucesso com "status":"ok". Um critério, um lugar.
# Devolve DUAS linhas: o status GERAL na primeira, o corpo inteiro na segunda.
#
# A separação existe porque procurar '"status":"ok"' no JSON cru é errado, e
# erra em silêncio: `ok` é o vocabulário dos CHECKS individuais
# (ok|degraded|down), enquanto o status geral usa outro (healthy|degraded|
# unhealthy). Medido contra o app real: um `grep '"status":"ok"'` casa com o
# `checks.redis`, então um app com o BANCO FORA — status geral "unhealthy" —
# passava como saudável, desde que qualquer outro check estivesse de pé. Quem
# decide é o app, no Node que já está sendo invocado; o shell não repete a
# regra dele.
# app_health_probe [prazo_s] — `0`/ausente = sem prazo, como sempre foi.
#
# O prazo existe porque `docker exec` trava pelo mesmo motivo do `docker ps`
# (#1955: resolver do Docker saturado) e era o segundo ponto em que o
# healthcheck ficava sem resposta. `timeout` só executa BINÁRIOS e `dc()` é
# função de shell, então o caminho COM prazo sai como
# `docker compose $(dc_files) exec` — o idioma que o resto deste arquivo já usa
# (:1407, :1744) e que carrega o mesmo conjunto de overlays, coberto pelo
# test-validators.sh. Quem não pede prazo continua passando por `dc()`.
app_health_probe() {
  local prazo="${1:-0}" sonda
  sonda="fetch('http://127.0.0.1:3000/api/v1/health').then(r=>r.json()).then(j=>{console.log((j&&j.data&&j.data.status)||'sem_status');console.log(JSON.stringify(j))}).catch(()=>process.exit(1))"
  if [ "$prazo" = "0" ]; then
    dc exec -T app node -e "$sonda" 2>/dev/null || echo ''
  else
    com_prazo "$prazo" docker compose $(dc_files) exec -T app node -e "$sonda" 2>/dev/null || echo ''
  fi
}

# relatar_saude_do_app <saída de app_health_probe> — imprime o veredito e devolve
# 0 SÓ quando o status GERAL é `healthy`. Qualquer outra coisa reprova.
#
# É o irmão rigoroso do wait_app_healthy, e a diferença é de propósito: lá
# `degraded` passa porque, durante a instalação, ele costuma dizer "serviço
# OPCIONAL ainda não configurado" e recusar reprovaria um CRM de pé. Aqui quem
# lê é o dono — e um cron: "saudável" é uma AFIRMAÇÃO, e `degraded` quer dizer
# que alguma coisa do produto não está funcionando (WhatsApp fora, por
# exemplo). Dizer "✓ app saudável" nesses estados era o defeito do #4087: o
# healthcheck procurava o `ok` dos CHECKS no JSON cru e aprovava um app com o
# BANCO FORA, porque `checks.redis.status` também é `ok`.
#
# Falha FECHADA: corpo vazio, JSON inválido (HTML de proxy, por exemplo) ou
# status fora do vocabulário (`sem_status`) reprovam. Um healthcheck que aprova
# o que não entendeu é pior do que um que grita.
relatar_saude_do_app() {
  local saida="${1:-}" status corpo
  # Sem pipe para `head`/`tail`: com `set -o pipefail`, o SIGPIPE do printf num
  # corpo grande derrubaria o script (mesma família do pipe que matou o
  # supabase-provision.sh). Expansão de parâmetro não abre processo nenhum.
  case "$saida" in
    *$'\n'*) status="${saida%%$'\n'*}"; corpo="${saida#*$'\n'}" ;;
    *)       status="$saida";            corpo='' ;;
  esac
  status="${status%$'\r'}"
  case "$status" in
    healthy)
      c_grn "✓ app saudável (status geral: healthy)"
      return 0 ;;
    degraded)
      c_ylw "⚠ app DEGRADADO (status geral: degraded) — algum subsistema não está funcionando;"
      c_ylw "  o JSON acima diz qual. Isto NÃO é 'saudável'."
      return 1 ;;
    unhealthy)
      c_red "⛔ app NÃO está saudável (status geral: unhealthy) — algum subsistema está fora;"
      c_red "  o JSON acima diz qual. Logs: docker compose logs --tail=50 app worker"
      return 1 ;;
    *)
      c_red "⛔ não deu para saber a saúde do app (status geral: ${status:-vazio})."
      if [ -n "$corpo" ]; then
        c_dim "  resposta: ${corpo:0:200}"
      fi
      return 1 ;;
  esac
}

# wait_app_healthy [tentativas] [intervalo_s] — 0 quando o app se declara
# `healthy` ou `degraded`, 1 caso contrário. `degraded` entra de propósito:
# significa que algum serviço OPCIONAL ainda não foi configurado (o check
# devolve degraded/not_configured), e recusar a instalação por isso reprovaria
# um CRM que está de pé e atendendo. `unhealthy` é outra história — quer dizer
# check DOWN, e aí o app não serve. Ecoa o corpo lido, para quem chama poder
# mostrar o motivo em vez de só dizer que não deu.
wait_app_healthy() {
  local tentativas="${1:-20}" intervalo="${2:-3}" saida='' status='' corpo='' i=0
  while [ "$i" -lt "$tentativas" ]; do
    # A stalled Docker exec must leave room for the next attempt. Use the
    # same per-probe deadline as the standalone healthcheck.
    saida="$(app_health_probe 30)"
    status="$(printf '%s\n' "$saida" | head -1 | tr -d '\r')"
    corpo="$(printf '%s\n' "$saida" | tail -n +2)"
    case "$status" in
      healthy|degraded) printf '%s' "$corpo"; return 0;;
    esac
    i=$((i+1))
    [ "$i" -lt "$tentativas" ] && sleep "$intervalo"
  done
  printf '%s' "$corpo"
  return 1
}

# ── #2945: a rota PÚBLICA do Supabase no proxy do operador ──────────────────
#
# A pergunta: com `REVERSE_PROXY=traefik`, as etiquetas do proxy da hospedagem
# (#2099) entregam `/auth/v1/*` ao Envoy do Supabase — e não ao app?
#
# Até o #2933 quem respondia isso era, SEM QUERER, o `v_sb_key()` do install.sh:
# a fase 2 batia em `${NEXT_PUBLIC_SUPABASE_URL}/auth/v1/settings`, a URL
# PÚBLICA, e o 404 do app (Traefik sem as etiquetas) virava "chave inválida". O
# #2933 corrigiu a pergunta da chave para o gateway INTERNO
# (`SUPABASE_INTERNAL_URL`) — certo atrás de Cloudflare laranja, que é o padrão
# do kit — e com isso a instalação perdeu a ÚNICA prova de que a rota pública
# existe: sem as etiquetas, ela termina verde e o erro só aparece no primeiro
# login. Esta sonda é a prova de volta, agora explícita e no FIM da instalação,
# quando o app já está no ar e o domínio já responde.
#
# A distinção que faz a prova valer: 200 é o GoTrue respondendo (a rota
# chegou); a ASSINATURA do app é a etiqueta que não pegou. E ela tem DUAS
# formas, que querem dizer a mesma coisa — o Traefik entregou `/auth/v1/*` ao
# CRM: o 404 do app, e o 3xx que aponta para `/login`. O segundo é o que
# aparece numa instalação REAL atrás do Traefik da hospedagem, medido pelo
# mantenedor: `curl -s -o /dev/null -w '%{http_code} %{redirect_url}'
# https://DOMINIO/rest/v2/organizations` devolve `307 https://DOMINIO/login?...`
# — quem recebeu o pedido foi o app, e é ele que manda para a tela de login.
# Como a sonda NÃO segue redirecionamento, é esse 307 cru que ela vê no
# cenário do #2099: lido como "código desconhecido", ele custava as 10
# tentativas (30 s) e parava a instalação pela mensagem genérica, em vez da
# mensagem certa. Um 3xx que NÃO vai para `/login` não é assinatura nenhuma: é
# falha transitória, como as outras.
#
# Só a assinatura para a instalação, e ela para já na PRIMEIRA resposta — não
# se repete tentativa contra quem já respondeu. As demais falhas (000, 5xx, o
# 521 do Cloudflare laranja) ganham novas tentativas, porque o certificado de
# um domínio recém-apontado leva um ou dois minutos para sair — e, esgotadas,
# devolvem 2: o chamador AVISA e SEGUE, que uma instalação certa não pode cair
# por um `curl` que não provou nada (medido atrás do Coolify).
#
# Só o modo traefik a usa: no Caddy o `Caddyfile.single-server` já roteia as
# seis prefixos do Supabase (o autor do #2945 registrou que ali não é urgente).
#
# Devolve: 0 provado (2xx do GoTrue); 1 PARA a instalação (a assinatura do app,
# ou faltou URL/chave para sondar); 2 NÃO PROVEI (quem chama avisa e segue) —
# a mesma convenção de três respostas do `is_already_in_head` (0 sim, 1 não,
# 2 não sei). Quem chama mostra o diagnóstico devolvido aqui com `die` (1) ou
# com `c_ylw` (2).
#
# O `curl` é o mesmo das outras provas HTTP do kit (a chave vai no cabeçalho
# `apikey` do próprio curl, então aparece no argv dele; tudo bem, porque a anon
# key é pública por desenho).
sondar_rota_publica_do_supabase() {  # <URL pública> <anon key> [tentativas] [intervalo_s]
  local base="${1:-}" anon="${2:-}" tentativas="${3:-10}" intervalo="${4:-3}"
  if [ -z "$base" ] || [ -z "$anon" ]; then
    printf '%s' "$(t "Não sei sondar a rota pública do Supabase sem a URL do domínio e a anon key. Confira NEXT_PUBLIC_SUPABASE_URL e NEXT_PUBLIC_SUPABASE_ANON_KEY no .env.")"
    return 1
  fi
  local rota="${base%/}/auth/v1/settings" resposta='' code='' destino='' i=0 assinatura=0
  while [ "$i" -lt "$tentativas" ]; do
    # `%{redirect_url}` junto do código: sem seguir o redirecionamento, o 3xx do
    # app só se distingue de outro qualquer pelo DESTINO — e é o destino
    # `/login` que diz "quem respondeu foi o CRM". O `|| resposta='000'` é o
    # 000 de sempre (curl que não falou com ninguém), com o nome que o resto do
    # kit usa para esse caso.
    resposta="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -m 20 -H "apikey: $anon" "$rota" 2>/dev/null)" || resposta='000'
    code="${resposta%% *}"
    destino="${resposta#* }"
    case "$code" in
      2*) return 0 ;;
      404) assinatura=1 ;;
      3*) case "$destino" in
            */login | */login\?*) assinatura=1 ;;
          esac ;;
    esac
    [ "$assinatura" = 1 ] && break
    i=$((i+1))
    [ "$i" -lt "$tentativas" ] && sleep "$intervalo"
  done
  if [ "$assinatura" = 1 ]; then
    # O que a mensagem mostra no {2}: o código, e — no 3xx — o caminho do
    # destino sem a query, que muda a cada chamada e não ajuda ninguém.
    local devolveu="$code"
    case "$code" in
      3*) devolveu="$code para ${destino%%\?*}" ;;
    esac
    printf '%s' "$(t "A rota pública do Supabase não pegou no Traefik: {1} devolveu {2}, e quem respondeu foi o CRM, não o GoTrue do Supabase. As etiquetas de /auth/v1/* não chegaram ao Envoy (issue #2099) — sem elas a instalação termina verde e o login só falha no primeiro acesso. Confira REVERSE_PROXY=traefik no .env e as etiquetas de hostgator-setup-kit/supabase-single-server.override.yml, e rode a instalação de novo." "$rota" "$devolveu")"
    return 1
  fi
  printf '%s' "$(t "Não consegui provar a rota pública do Supabase: {1} devolveu {2}, e o esperado era 200 do GoTrue. A instalação segue, porque isso costuma ser o domínio ainda sem certificado/DNS. Se o login falhar, pode ser a rota do Supabase no Traefik que não pegou (issue #2099): confira REVERSE_PROXY=traefik no .env, o cadeado de {3} e as etiquetas de hostgator-setup-kit/supabase-single-server.override.yml." "$rota" "$code" "$base")"
  return 2
}

# Código de saída de quem RECUSOU antes de tocar em qualquer coisa — distinto
# de "falhei no meio" (1). O agent.sh usa isso para não desfazer uma
# atualização que nunca começou: reiniciar o container e reescrever o .env
# "voltando" de uma mudança que não houve é estrago inventado do nada.
REFUSED_RC=3
refuse() { c_red "✖ $*"; exit "$REFUSED_RC"; }

# Instalar <ref> seria voltar no tempo? 0 = sim (já está contido no HEAD),
# 1 = não, 2 = NÃO SEI. "Não sei" nunca vira "pode".
#
# O install.sh clona com `--depth 1`, e num repositório raso o
# `merge-base --is-ancestor` responde 1 (não-ancestral) para QUALQUER coisa
# fora do único commit baixado — inclusive para uma tag velha que, na história
# real, está muito atrás. Ou seja: a resposta que libera é exatamente a que o
# raso dá de graça, e `git fetch --tags` não desfaz o raso (conferido: depois
# do fetch, is-shallow-repository continua true). Por isso completamos a
# história ANTES de perguntar, e, se não der, devolvemos 2 — o chamador
# recusa. Falhar fechado é o certo num script que roda como root na máquina de
# quem não sabe consertar.
is_already_in_head() {
  local ref="$1"
  if [ "$(git rev-parse --is-shallow-repository 2>/dev/null || echo unknown)" = "true" ]; then
    git fetch --unshallow --tags --quiet origin 2>/dev/null || true
  fi
  case "$(git rev-parse --is-shallow-repository 2>/dev/null || echo unknown)" in
    false) : ;;
    *) return 2 ;;   # ainda raso, ou nem é repositório git: não dá pra saber
  esac
  git merge-base --is-ancestor "$ref" HEAD 2>/dev/null && return 0
  return 1
}

# Carrega o .env lendo cada linha como DADO, sem `source`.
#
# O `. ./.env` interpretava o arquivo como script, e aí qualquer valor de texto
# livre virava código: `APP_NAME=Loja do João` fazia o shell tentar executar
# `do`; uma senha com `#` era truncada no que parecia comentário; uma com `$`
# era expandida e chegava corrompida. Como TODO script do kit passa por aqui,
# um nome de empresa com espaço — ou seja, quase todos — derrubava reset-mfa,
# reset-password, backup, restore e healthcheck. Justamente as ferramentas de
# emergência, que só são usadas quando já deu problema.
#
# Aceita valores com ou sem aspas: instalações antigas (sem aspas) passam a
# funcionar sem precisar reescrever o .env.
load_env() {
  local file="${1:-.env}" line key val
  [ -f "$file" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|'#'*) continue;; esac
    case "$line" in *=*) ;; *) continue;; esac
    key="${line%%=*}"; val="${line#*=}"
    case "$key" in ''|*[!A-Za-z0-9_]*) continue;; esac
    case "$val" in
      \"*\")
        val="${val:1:${#val}-2}"
        # Tirar as aspas não desfaz o escape que o envq pôs lá dentro. Sem estas
        # quatro trocas, `Loja P$ss` volta da releitura como `Loja P\$ss` — o
        # valor chega adulterado e o erro só aparece longe daqui (medido).
        #
        # O sentinela \001 existe pela ORDEM: um `\\` desfeito para `\` de cara
        # seria reprocessado pelas trocas seguintes, e `\\$` (barra literal
        # seguida de cifrão) viraria `$`. Guardando o par escapado num byte que
        # não ocorre em .env, as trocas de `\"`, `\$` e crase não o enxergam, e
        # ele só volta a ser barra no fim.
        val="${val//\\\\/$'\001'}"
        val="${val//\\\"/\"}"
        val="${val//\\\$/\$}"
        val="${val//\\\`/\`}"
        val="${val//$'\001'/\\}"
        ;;
      \'*\')
        # RETROCOMPATIBILIDADE — não remova. Até 2026-08 o envq gravava com
        # aspas simples, e atualizar NÃO reescreve o .env: o update.sh só troca
        # APP_IMAGE e APP_PULL_POLICY (:159 e :165, via set_env_var) e deixa as
        # outras chaves exatamente como o install antigo as escreveu. Quem
        # apagar este ramo devolve senha e connection string de toda instalação
        # velha com quatro caracteres a mais, já na primeira atualização.
        val="${val:1:${#val}-2}"
        # O envq daquela época escrevia a aspa simples do CONTEÚDO como '\''
        # (fecha o literal, escapa a aspa, reabre). Tirar as aspas de fora não
        # desfaz isso: sem esta troca, uma senha com aspa volta da releitura com
        # quatro caracteres a mais, e o erro só aparece longe daqui (o psql
        # recusa a conexão, o login não bate) sem nada apontando para o .env.
        # Achado pelo teste de round-trip.
        val="${val//"'\\''"/"'"}"
        ;;
    esac
    printf -v "$key" '%s' "$val"
    export "${key?}"
  done < "$file"
}

# Vai pro diretório do projeto (onde está o compose) e carrega o .env.
enter_project() {
  if [ -f "$COMPOSE" ]; then :;
  elif [ -f "deskcommcrm/$COMPOSE" ]; then cd deskcommcrm;
  else die "$(t "Não achei {1}. Rode a partir da pasta do projeto." "$COMPOSE")"; fi
  [ -f .env ] || die "$(t "Falta o .env (rode install.sh primeiro).")"
  load_env .env
  if [ -z "${WAHA_IMAGE:-}" ]; then
    WAHA_IMAGE="$(imagem_waha_padrao_para_host)"
    # A marca de que este valor é o padrão DESTE kit, e não uma escolha: é por
    # ela que `reavaliar_waha_padrao_no_ambiente` o troca depois do checkout.
    WAHA_IMAGE_PADRAO_DO_KIT="$WAHA_IMAGE"
    export WAHA_IMAGE WAHA_IMAGE_PADRAO_DO_KIT
  fi
  PROJECT_DIR="$(pwd)"
}

# ── As DUAS conexões: a do app e a do schema ─────────────────────────────────
# `SUPABASE_DB_URL` tinha dois papéis numa string só: ela vai para o `.env` dos
# contêineres (o app fala com o banco por ela) E era a mesma que rodava
# `create extension`, o `baseline.sql` e a promoção do dono.
#
# Na nuvem isso não dói — a string do pooler já vem privilegiada. Num Supabase
# PRÓPRIO dói na primeira instalação: o baseline exige o dono do banco, o app
# quer a role menor (é o que `docs/deploy-selfhost/README.md` §2 recomenda), e a
# única saída era editar o `.env` na mão entre uma etapa e outra (issue #192).
#
# Daqui em diante: quem mexe no schema (e quem faz backup/restore, que precisam
# ler tudo) passa por esta função; o `.env` continua recebendo só a do app.
# `SUPABASE_DB_ADMIN_URL` ausente OU vazia cai na de sempre — quem já instalou
# não muda de comportamento.
#
# É FUNÇÃO, e não uma atribuição no topo deste arquivo, porque o `_common.sh` é
# *sourced* ANTES do `load_env` nos dois scripts (install.sh e update.sh), e ele
# abre com `set -euo pipefail`: uma linha `X="${SUPABASE_DB_ADMIN_URL:-$SUPABASE_DB_URL}"`
# aqui morre em "variável não associada" e leva o kit inteiro junto (medido: a
# suíte de shell inteira foi a EXIT=1 com 0 casos executados). E com guarda
# (`${SUPABASE_DB_URL:-}`) seria pior: o valor CONGELA vazio e todo sítio de DDL
# passa a rodar `psql ""`. A resolução tem de acontecer na hora do uso.
#
# `:?` e não `:-`: sem NENHUMA das duas, o certo é parar com uma frase que diz o
# que fazer, não seguir para um `psql ""` que erra longe da causa. O limite é
# honesto — isto roda em substituição de comando, e um subshell não derruba o
# pai; o que a mensagem garante é que a causa apareça na tela antes do erro de
# conexão que os chamadores já tratam.
url_do_schema() {
  printf '%s' "${SUPABASE_DB_ADMIN_URL:-${SUPABASE_DB_URL:?sem connection string de banco no .env — rode o install.sh}}"
}

# ── A conexão de RESTORE é a MESMA da ATUALIZAÇÃO: a conta do dono (#2381) ──
#
# O backup sai SEM dono (`pg_dump --no-owner --no-privileges`, backup.sh) e a
# atualização reaplica o baseline por `url_do_schema` — no single-server, a
# string de `SUPABASE_DB_URL`, que é a role `postgres`. Restaurar por OUTRA
# conta deixava os objetos com outro dono: esta função montava, no
# single-server, um `postgresql://supabase_admin:...` com a senha do `.env` do
# Supabase, e — como o dump volta sem dono — as tabelas e funções de `public`
# passavam a pertencer a quem restaurou. A atualização seguinte então não
# conseguia reaplicar o banco: medição do mantenedor em 22/10
# (`supabase/postgres` 17.6.1.136, dump do backup.sh, `restore.sh` deste PR e o
# baseline reaplicado como `postgres`), restaurando por `supabase_admin` deram
# 2.714 erros `must be owner` (todos em objetos admin_*); pela conta `postgres`,
# 0.
#
# Por isso o restore usa a MESMA conta da atualização — `url_do_schema`, o dono
# correto —, e os objetos voltam com o dono que a atualização espera.
# `SUPABASE_DB_ADMIN_URL`, se declarada, já vence nos dois (o `url_do_schema` a
# prefere a `SUPABASE_DB_URL`): quem a declarou não muda de comportamento.
#
# A função continua existindo — em vez de `url_do_schema` direto no restore.sh —
# para que a razão de a conta do restore ter de ser a mesma da atualização fique
# num só lugar, ao lado de quem a usa.
url_do_restore() {
  url_do_schema
}

# psql efêmero via container (não exige psql no host). Usa a conexão de schema:
# os chamadores mexem em `auth.mfa_factors` e `private.app_secrets`, fora do
# alcance de uma role de app com grants só em `public`.
psql_run() { pg_container -i postgres:17-alpine psql "$(url_do_schema)" -v ON_ERROR_STOP=1 "$@"; }

# ── O teste TLS do kit (#829) ────────────────────────────────────────────────
#
# A issue quer duas metades, e esta é a segunda: com a CA declarada o teste
# PASSA com verificação LIGADA; sem ela, o diagnóstico diz qual variável falta.
#
# `sslmode` no query string vence o ambiente (libpq), então dá para exigir
# `verify-full` reescrevendo a string SÓ no teste — a conexão normal do kit
# segue a string original, inalterada. `sslrootcert` precisa do caminho DENTRO
# do contêiner, que é o fixo do pg_container (CA_NO_CONTAINER).
url_tls_verificada() {  # url_tls_verificada <connection string> → string com verificação total
  local url="${1:?url_tls_verificada sem connection string}"
  case "$url" in
    *sslmode=*) url="$(printf '%s' "$url" | sed 's/sslmode=[A-Za-z0-9_-]*/sslmode=verify-full/g')" ;;
    *) case "$url" in *\?*) url="${url}&sslmode=verify-full" ;; *) url="${url}?sslmode=verify-full" ;; esac ;;
  esac
  case "$url" in
    *sslrootcert=*) url="$(printf '%s' "$url" | sed "s|sslrootcert=[^&]*|sslrootcert=${CA_NO_CONTAINER}|g")" ;;
    *) url="${url}&sslrootcert=${CA_NO_CONTAINER}" ;;
  esac
  printf '%s' "$url"
}

# Roda um `select 1` com verificação TOTAL de cadeia e hostname. Vazio no
# sucesso; ao falhar, explica — e quando a causa é a CA ausente, a frase vem
# com o nome da variável (ca_do_supabase), nunca só o erro cru do libpq.
tls_do_banco() {
  local caminho=""
  if [ -z "${SUPABASE_DB_ADMIN_URL:-}${SUPABASE_DB_URL:-}" ]; then
    printf '%s' "Sem SUPABASE_DB_URL no .env não há connection string para testar — rode o install.sh."
    return 1
  fi
  if ! caminho="$(ca_do_supabase 2>&1)"; then
    printf '%s' "$caminho"
    return 1
  fi
  pg_container postgres:17-alpine psql "$(url_tls_verificada "$(url_do_schema)")" -tAc 'select 1' >/dev/null
}

# ── Re-aplicar o baseline num banco que JÁ existe ────────────────────────────
# Chamado pelo `update.sh` e pelo `install.sh` re-executado. Sem `ON_ERROR_STOP`,
# de propósito: com a flag, o primeiro "já existe" de um clone antigo pararia o
# arquivo, e o apêndice com as migrations novas nunca chegaria.
#
# O preço é que o psql segue depois de QUALQUER erro, inclusive dos que não vêm
# do arquivo. Medido numa VPS real, na v1.27.3: com o app atendendo, dois
# comandos perderam um `deadlock detected`, e um deles era o `create policy` logo
# depois do `drop policy` da mesma policy — `ai_knowledge_sources` ficou sem a
# policy de leitura até alguém refazer o bloco à mão. O aviso saiu na tela, no
# meio das três linhas de ruído das atualizações daquela VPS (v1.27.2 e v1.27.3).
#
# O arquivo é idempotente (o job `invariants` o re-aplica com ON_ERROR_STOP=1),
# então a cura de uma disputa é aplicá-lo de novo, inteiro. O veredito é o da
# ÚLTIMA passada: o comando que perdeu na primeira rodou outra vez na seguinte,
# e é o estado dela que fica no banco. Só re-aplica por erro de disputa ou de
# conexão — a que cai no meio e a que nem chega a abrir. Erro de permissão ou de
# dado se repetiria igual, só mais tarde. Medido contra um Postgres 17 real:
# deadlock (psql sai 0), `pg_terminate_backend`, restart do servidor e
# "too many clients" (psql sai 2) — todos curados na 2ª passada.
#
# O limite da cura, e por que cada nova passada imprime o que não aplicou: um
# comando que COPIA dado guardado por uma checagem de catálogo, e que perde a
# disputa enquanto o comando seguinte (o que destrói a origem) passa, não tem o
# que copiar na passada seguinte — ela sai limpa e o dado não veio. O ✓ depois
# de uma disputa nunca é mudo: cada nova passada lista na tela as linhas que não
# aplicaram (as de disputa primeiro, até 10, dizendo quantas ficaram de fora) e,
# quando quem chama passa um log, a saída inteira de cada passada vai para ele.
#
# Nada de `| grep -q` nem `| head` aqui: com `pipefail`, o leitor que sai cedo
# mata o `printf` com SIGPIPE quando a saída passa do buffer do pipe (os milhares
# de "must be owner" de uma role sem dono passam), e o pipeline inteiro vira
# falha — medido: a disputa deixava de ser reconhecida. `grep` sem `-q`, `sed`
# e `awk` leem até o fim; o `grep -q` que sobra lê de here-string, e se ela
# falhar a função devolve 1 (aviso), nunca 0.
#
#   reaplicar_baseline <baseline.sql> [log]
#     0 → a última passada não teve erro fora dos benignos
#     1 → teve; as linhas ficam em BASELINE_INESPERADO
#   BASELINE_PASSADAS diz quantas passadas foram feitas.
#   O log, quando dado, recebe a saída de TODAS as passadas, cada uma com cabeçalho.
#   BASELINE_TENTATIVAS (padrão 3) e BASELINE_ESPERA_S (padrão 10, vezes o número
#   da passada) existem para a suíte de shell não esperar de verdade.
BASELINE_ERROS_BENIGNOS='already exists|multiple primary keys|multiple default values|is already a member|already a partition'
BASELINE_ERROS_DE_DISPUTA='deadlock detected|could not serialize access|lock timeout|could not obtain lock|terminating connection|server closed the connection|connection to server was lost|SSL connection has been closed unexpectedly|SSL SYSCALL error|remaining connection slots|too many clients|max client(s| connections) reached|the database system is (starting up|shutting down|in recovery mode|not yet accepting connections)|Temporary failure in name resolution|Connection refused|Connection timed out|timeout expired|Network (is )?unreachable'
# listar_erros_do_banco <linhas> <máximo> [recuo]: as de disputa ou conexão primeiro
# — são as que explicam uma nova passada, e numa lista de milhares de "must be
# owner" ficariam fora do corte —, depois o resto, dizendo quantas ficaram de fora.
listar_erros_do_banco() {
  local linhas="$1" maximo="$2" recuo="${3:-}" total
  total="$(printf '%s\n' "$linhas" | grep -c . || true)"
  # `awk` com -v, e não `sed "s/^/$recuo/"`: assim o recuo e o máximo entram como
  # DADO. Uma barra no recuo quebraria o programa do sed, e `maximo=0` viraria o
  # endereço inválido `1,0` — os dois derrubariam o script sob set -e.
  { printf '%s\n' "$linhas" | grep -iE "$BASELINE_ERROS_DE_DISPUTA" || true
    printf '%s\n' "$linhas" | grep -viE "$BASELINE_ERROS_DE_DISPUTA" || true
  } | awk -v r="$recuo" -v n="$maximo" 'NF && ++i <= n { print r $0 }'
  [ "${total:-0}" -le "$maximo" ] || printf '%s(e mais %s linhas)\n' "$recuo" "$((total - maximo))"
}

reaplicar_baseline() {
  local arquivo="$1" log="${2:-}" tentativas="${BASELINE_TENTATIVAS:-3}" espera="${BASELINE_ESPERA_S:-10}"
  local raw rc causa
  BASELINE_PASSADAS=1
  [ -z "$log" ] || : > "$log"
  while :; do
    rc=0
    raw="$(pg_container -i -v "$arquivo:/b.sql:ro" postgres:17-alpine \
          psql "$(url_do_schema)" -q -f /b.sql 2>&1)" || rc=$?
    [ -z "$log" ] || printf '── passada %s de %s (saída %s) ──\n%s\n' "$BASELINE_PASSADAS" "$tentativas" "$rc" "$raw" >> "$log"
    BASELINE_INESPERADO="$(printf '%s\n' "$raw" | grep -iE 'ERROR|FATAL' | grep -viE "$BASELINE_ERROS_BENIGNOS" || true)"
    # Sem ON_ERROR_STOP o psql sai 0 mesmo com erro de SQL: saída diferente de
    # zero é o psql (ou o docker) que NÃO chegou ao fim do arquivo. Sem isto, uma
    # conexão que cai no meio sem imprimir a palavra ERROR terminaria em
    # "✓ banco atualizado" com metade do arquivo aplicada. A causa citada é a
    # última linha que não é continuação indentada — a última de todas costuma ser
    # a dica "Is the server running…", e não o motivo.
    if [ "$rc" -ne 0 ]; then
      causa="$(printf '%s\n' "$raw" | awk 'NF && !/^[[:space:]]/ { l = $0 } END { print l }')"
      BASELINE_INESPERADO="$(printf '%s\n' "$BASELINE_INESPERADO" \
        "a aplicação não chegou ao fim do arquivo (o psql saiu com código $rc): $causa" | sed '/^$/d')"
    fi
    if [ -z "$BASELINE_INESPERADO" ]; then
      # Fechou: em qual passada, e quantas retentativas custou até aqui.
      registrar_rodada_do_banco "$([ "$BASELINE_PASSADAS" -gt 1 ] && printf 1 || printf 0)" \
        "$((BASELINE_PASSADAS - 1))" "$BASELINE_PASSADAS"
      return 0
    fi
    if [ "$BASELINE_PASSADAS" -ge "$tentativas" ]; then
      # Esgotou as passadas SEM fechar o banco. Não se registra nada: as frases
      # da tela são todas escritas como "…até a atualização do banco fechar", e
      # esta rodada não fechou — gravar aqui faria a tela afirmar um fechamento
      # que não houve, na rodada em que ela mais precisa calar. (Antes, este
      # ponto gravava os MESMOS três números do sucesso, e os dois desfechos
      # ficavam indistinguíveis no registro.) O desfecho da rodada vive no log
      # do kit e no `status` do run.
      return 1
    fi
    if ! grep -qiE "$BASELINE_ERROS_DE_DISPUTA" <<<"$BASELINE_INESPERADO"; then
      # Erro que retentativa não cura — e a rodada NÃO fechou. O `0 0 1` que
      # este ponto gravava era literal, não medido: se a passada 1 teve disputa
      # de lock e a passada 2 morreu num erro fatal, ele afirmava "primeira
      # passada, sem disputa" em cima de duas coisas que ninguém mediu. Silêncio.
      return 1
    fi
    c_ylw "$(t "• parte do banco não aplicou (disputa com o app no ar ou conexão instável) — aplicando de novo, é seguro (passada {1} de {2}). O que não aplicou:" "$((BASELINE_PASSADAS + 1))" "$tentativas")"
    listar_erros_do_banco "$BASELINE_INESPERADO" 10 "    "
    sleep "$((espera * BASELINE_PASSADAS))"
    BASELINE_PASSADAS=$((BASELINE_PASSADAS + 1))
  done
}

# ── As regras de acesso do banco conferem com o que o baseline declara? ──────
#
# Usada pelo restore.sh e pelo update.sh depois de `reaplicar_baseline`, pela
# mesma conta. A régua é a de tests/invariants/hardening-definer-varredura.test.ts.
# Fica de fora só a função que pertence a uma extensão E a outro dono: quem a
# declara é a extensão, e esta conta não tem como alterá-la.
#
#   0 → conferem
#   1 → não conferem, ou a conferência não rodou; as linhas ficam em BASELINE_INESPERADO
# O stderr vai para a tela, fora da lista: aviso do servidor não é acusação.
conferir_regras_de_acesso() {
  local abertas vez=1
  BASELINE_INESPERADO=""
  until abertas="$(pg_container postgres:17-alpine psql "$(url_do_schema)" -tA -c "/*conf-acesso*/
      select p.oid::regprocedure
        from pg_proc p join pg_roles r on r.rolname = 'anon'
       where p.pronamespace = 'public'::regnamespace and p.prosecdef
         and has_function_privilege(r.oid, p.oid, 'execute')
         and (pg_has_role(p.proowner, 'usage') or not exists (
               select 1 from pg_depend d
                where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'))
       order by 1" </dev/null)"; do
    if [ "$vez" -ge "${BASELINE_TENTATIVAS:-3}" ]; then
      BASELINE_INESPERADO="a conferência das regras de acesso do banco não rodou (veja o motivo acima)"
      return 1
    fi
    sleep "$((${BASELINE_ESPERA_S:-10} * vez))"
    vez=$((vez + 1))
  done
  [ -n "$abertas" ] || return 0
  BASELINE_INESPERADO="$(printf '%s\n' "$abertas" | sed 's/^/acesso diferente do que o baseline declara: /')"
  return 1
}

# ---------------------------------------------------------------------------
# O que a rodada do banco conta de si mesma.
#
# Achado do PR #997: o baseline reaplicado sobrevive a uma disputa com o sistema
# no ar — o kit tenta de novo e fecha. Até aqui essa parte da história morria no
# log do servidor: quem clicou via "terminou" sem saber que a base estava
# ocupada, nem quanto custou. Estas duas funções passam a rodada ADIANTE, por um
# arquivo simples, porque o kit e o reporte do agente são passos separados.
# ---------------------------------------------------------------------------
# O caminho pode vir do processo que chamou (agent.sh exporta antes de rodar o
# update.sh): o kit e o reporte são processos diferentes, e os dois precisam
# apontar para o MESMO arquivo — é ele que carrega a história da rodada.
RODADA_DO_BANCO_ARQUIVO="${RODADA_DO_BANCO_ARQUIVO:-${TMPDIR:-/tmp}/deskcomm-rodada-do-banco.$$}"

registrar_rodada_do_banco() {
  # $1 disputa (1|0), $2 retentativas, $3 passada em que fechou.
  printf 'disputa=%s\nretentativas=%s\npassada=%s\n' "$1" "$2" "$3" \
    >"$RODADA_DO_BANCO_ARQUIVO" 2>/dev/null || true
}

ler_rodada_do_banco() {
  # Sem medição, silêncio: nada é impresso e o campo chega ausente — a tela
  # ignora. Número impossível (negativo, fracionado, passada 0) também é
  # silêncio, nunca uma afirmação torta.
  [ -s "$RODADA_DO_BANCO_ARQUIVO" ] || return 0
  local disputa retentativas passada
  disputa="$(sed -n 's/^disputa=//p' "$RODADA_DO_BANCO_ARQUIVO" | tail -1)"
  retentativas="$(sed -n 's/^retentativas=//p' "$RODADA_DO_BANCO_ARQUIVO" | tail -1)"
  passada="$(sed -n 's/^passada=//p' "$RODADA_DO_BANCO_ARQUIVO" | tail -1)"
  case "$disputa" in 0|1) ;; *) return 0 ;; esac
  case "$retentativas" in ''|*[!0-9]*) return 0 ;; esac
  case "$passada" in ''|*[!0-9]*) return 0 ;; esac
  [ "$passada" -ge 1 ] || return 0
  # As três chaves saem PLANAS e com os nomes da rota (`disputa_de_banco`,
  # `retentativas_do_banco`, `passada_do_banco`), prontas para entrarem no corpo
  # do `run_result`: é o contrato de `app/api/v1/system/agent/route.ts`. O
  # arquivo desta função fala a língua do kit; a fronteira fala a da API — e
  # era aqui que as duas se confundiam, com o `z.object` da rota descartando em
  # SILÊNCIO o objeto aninhado e gravando as três colunas nulas em toda rodada.
  printf '"disputa_de_banco":%s,"retentativas_do_banco":%s,"passada_do_banco":%s\n' \
    "$([ "$disputa" = "1" ] && printf true || printf false)" "$retentativas" "$passada"
}

# ── Módulo opcional SUSPENSO: o motivo, e o dono da tabela (#5537) ───────────
#
# O baseline termina com `fn_conferir_modulos_instalados()` (migration 0340), que
# levanta ERROR quando algum módulo ficou `suspenso`: é o que impede a suspensão
# SILENCIOSA — numa versão anterior a ela, o módulo `financeiro` ficou suspenso e
# a atualização terminou como "concluída", sem ninguém ver.
#
# A mensagem dela, porém, NÃO carrega o motivo, e isso é de propósito: se o texto
# original entrasse ali, um `already exists` casaria com `BASELINE_ERROS_BENIGNOS`
# e a linha seria ENGOLIDA pelo filtro do kit — exatamente o silêncio que a
# conferência existe para impedir. O motivo fica em
# `modulos_instalados.motivo_suspensao`.
#
# O preço é que o operador recebia "modulo suspenso na atualizacao: financeiro —
# o motivo esta em modulos_instalados.motivo_suspensao" e, logo abaixo, "guarde a
# mensagem e peça ajuda" — sem causa. Medido no relato do #5537: o motivo era
# `must be owner of table contact_identities`, e o que decide o que fazer é QUEM
# é o dono dessa tabela em relação à conta que roda o schema.
#
# Por isso a leitura vai por FORA do arquivo, num SELECT separado: a mensagem do
# baseline continua sem o motivo (é o que a mantém fora da lista de benignos) e o
# motivo chega à tela do mesmo jeito. Nada aqui altera dono de objeto — só lê
# catálogo. `alter table … owner to` em tabela de cliente é DDL irreversível e não
# é decisão do kit; quem alinha a posse é `fn_normalizar_posse_do_public()`, no
# próprio schema.
#
# A tabela citada no motivo é extraída por `substring()` e o dono vem de `pg_class`
# no MESMO SELECT: sem ida e volta, e sem montar SQL com texto vindo do banco.
MODULOS_SUSPENSOS_SQL="with suspensos as (
  select m.modulo,
         replace(replace(coalesce(m.motivo_suspensao, ''), '|', '/'), E'\n', ' ') as motivo,
         substring(m.motivo_suspensao from 'must be owner of (?:table|relation) \"?([^\"[:space:]]+)') as tabela
    from public.modulos_instalados m
   where m.estado = 'suspenso'
)
select s.modulo || '|' || s.motivo || '|' || coalesce(s.tabela, '') || '|' ||
       coalesce((select pg_get_userbyid(k.relowner)
                   from pg_class k
                  where k.relnamespace = 'public'::regnamespace
                    and k.relname = s.tabela
                  limit 1), '') || '|' || current_user
  from suspensos s
 order by s.modulo"

#   relatar_modulos_suspensos [versão]  →  0: nenhum suspenso (ou não deu para ler)
#                                          1: há suspenso, e a causa está na tela
relatar_modulos_suspensos() {
  local versao="${1:-}" linhas rc=0 modulo motivo tabela dono papel achou=0 posse=0
  # Leitura que não deu para fazer (banco fora do ar, instalação anterior à 0340,
  # sem privilégio) NÃO vira aviso e NÃO derruba o passo: o erro que interessa já
  # está na tela, vindo do baseline, e um diagnóstico que falha não pode inventar
  # causa nem sujar a saída de quem está no meio de uma atualização.
  linhas="$(psql_run -tA -F'|' -c "$MODULOS_SUSPENSOS_SQL" 2>/dev/null)" || rc=$?
  [ "$rc" -eq 0 ] || return 0
  while IFS='|' read -r modulo motivo tabela dono papel; do
    [ -n "$modulo" ] || continue
    achou=1
    c_ylw "⚠ módulo opcional SUSPENSO: $modulo — ${motivo:-a provisionadora falhou sem mensagem registrada}"
    [ -z "$dono" ] || c_ylw "    a tabela $tabela é de $dono; a conexão que aplica o schema é $papel"
    # O motivo é o sqlerrm de QUALQUER exceção da provisionadora (`when others`). O
    # conselho de posse só vale quando ela falhou por posse E outra conta é a dona —
    # com o mesmo papel dos dois lados, trocar a ADMIN_URL não muda nada.
    case "$motivo" in
      *"must be owner"*) [ -z "$dono" ] || [ "$dono" = "$papel" ] || posse=1 ;;
    esac
  done <<<"$linhas"
  [ "$achou" -eq 1 ] || return 0
  if [ "$posse" -eq 0 ]; then
    c_ylw "  O CRM segue no ar; o que está desligado é o módulo. O motivo acima veio da provisionadora: guarde a mensagem e peça ajuda."
    return 1
  fi
  c_ylw "  O CRM segue no ar; o que está desligado é o módulo. Isto é dono de OBJETO, não erro de código:"
  c_ylw "  a provisionadora faz drop/create policy, e policy pertence ao dono da tabela."
  c_ylw "  Num Supabase próprio, declare SUPABASE_DB_ADMIN_URL no .env com a conta dona do banco e repita:"
  if [ -n "$versao" ]; then
    c_ylw "    bash hostgator-setup-kit/update.sh --to $versao --force"
  else
    c_ylw "    bash hostgator-setup-kit/update.sh --force"
  fi
  return 1
}

# ── As três imagens que NÓS publicamos ───────────────────────────────────────
# O namespace é constante e literal de propósito: ele está gravado no .env de
# toda instalação viva, e derivá-lo de variável faria o kit antigo (que já está
# no disco do cliente) e o novo montarem strings diferentes.
#
# Esta linha é a ÚNICA fonte do namespace para tudo que executa — os testes do
# kit a leem em vez de repetir a string. Quem a confere é
# `tests/unit/namespace-das-imagens.test.ts`, que assere este valor e cobra que
# `docker-compose.prod.yml`, `.env.hostgator.example` e a matriz de
# `publish-image.yml` digam o mesmo. Se você é um fork, é lá que está a lista do
# que trocar junto — e, desde 18/09/2026, o CI do SEU fork não cobra este valor:
# a asserção só vale quando o dono do runner é o dono deste repositório.
IMG_NS="ghcr.io/melgarafael"
IMG_APP="${IMG_NS}/deskcommcrm"
IMG_WORKER="${IMG_NS}/deskcomm-worker"
IMG_SCHEDULER="${IMG_NS}/deskcomm-scheduler"
# Telefonia por SIP (#677): só roda com `telefonia` em COMPOSE_PROFILES, mas é
# imagem NOSSA e segue a mesma versão das outras três (gravar_imagens).
IMG_VOICE_AGENT="${IMG_NS}/deskcomm-voice-agent"
# Trabalhadores de IA: OPCIONAL. Segue a versão das outras, mas fica fora de
# `trio_publicado` e do pré-voo — a falta dela não pode segurar a atualização de
# quem não a usa.
IMG_TRABALHADORES="${IMG_NS}/deskcomm-trabalhadores"

# A última versão publicada (ex.: "1.2.1"), ou vazio se não deu para saber.
#
# Consulta o REMOTO, não o clone: o install.sh clona com `--depth 1`, que não
# traz tag nenhuma, então `git tag -l` local devolveria vazio e a instalação
# nasceria em `latest` sem ninguém perceber — que é justamente o defeito que
# esta função existe para consertar.
#
# Falha ABERTA de propósito: sem rede, sem git ou sem tag no remoto ela devolve
# vazio e quem chama cai no canal móvel, como era antes. Travar a instalação de
# alguém porque não deu para resolver um número de versão seria trocar um
# problema de previsibilidade por um de disponibilidade.
ultima_versao_publicada() {
  local url="${1:-https://github.com/melgarafael/DeskcommCRM.git}" ref
  command -v git >/dev/null 2>&1 || return 0
  # `grep -v -- -` descarta PRERELEASE (v1.11.0-rc1, v1.1.1-jmpo.1 — esta última
  # existe de verdade neste repo). O `--sort=-v:refname` do git põe o prerelease
  # ACIMA do release final quando `versionsort.suffix` não está configurado, e
  # uma instalação nova nasceria num release candidate sem ninguém pedir.
  ref="$(git ls-remote --tags --refs --sort=-v:refname "$url" 'v*' 2>/dev/null \
        | awk '{print $2}' | grep -v -- '-' | head -1)" || return 0
  [ -n "$ref" ] || return 0
  printf '%s' "${ref#refs/tags/v}"
}

# Código HTTP do manifest de uma referência nossa no GHCR, anonimamente.
#   200 = existe e é pública | 404 = não existe | 403 = pacote PRIVADO | 000 = sem rede
#
# 403 é o caso que mais engana: pacote recém-criado no GHCR nasce privado, e
# repositório público não muda isso. Enquanto ninguém trocar a visibilidade na
# mão, o `docker compose pull` de toda VPS é negado — e como `pull` de serviço
# com `image:` falha a operação inteira, a instalação morre no passo de subir.
#
# ⚠️ O DONO E O REGISTRO SAEM DO `IMG_NS`, NUNCA DE UM LITERAL. Achado por
# @galeonel no PR #605: as duas URLs abaixo tinham `melgarafael` cravado. Num
# fork que troca o `IMG_NS`, isso faz o pré-voo conferir os pacotes do UPSTREAM
# enquanto `gravar_imagens` escreve no `.env` do cliente as referências do FORK
# — a sonda mede um caminho e o usuário usa outro, que é a falha-em-verde do
# passe 5 da triagem.
#
# E o literal escapava da catraca por acidente: `namespace-das-imagens.test.ts`
# procura a string contígua `ghcr.io/melgarafael`, e a URL do token a parte em
# `ghcr.io/token?scope=repository:melgarafael/`.
ghcr_status() {
  local img="$1" tag="$2" tok registry owner
  registry="${IMG_NS%%/*}"
  owner="${IMG_NS#*/}"
  tok="$(curl -fsS --max-time 6 \
          "https://${registry}/token?scope=repository:${owner}/${img}:pull&service=${registry}" 2>/dev/null \
        | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')" || true
  if [ -z "$tok" ]; then printf '000'; return 0; fi
  curl -s -o /dev/null --max-time 6 -w '%{http_code}' \
    -H "Authorization: Bearer $tok" \
    -H 'Accept: application/vnd.oci.image.index.v1+json,application/vnd.docker.distribution.manifest.list.v2+json,application/vnd.docker.distribution.manifest.v2+json' \
    "https://${registry}/v2/${owner}/${img}/manifests/${tag}" 2>/dev/null || printf '000'
}

# As TRÊS imagens existem e são públicas nesta referência?
#
# Perguntar pelas três juntas, e não só pela do app, é o ponto: `deskcomm-worker`
# e `deskcomm-scheduler` nasceram depois das releases que já existem, então
# `deskcomm-worker:1.2.1` nunca vai existir — a v1.2.1 é passado. Pinar as três
# numa versão sem conferir gravaria no .env do cliente duas referências
# impossíveis, e o kit as construiria na VPS **em silêncio**, do topo da main:
# app de uma release + worker/scheduler de outro código. Exatamente a mistura de
# versões que a doutrina existe para proibir, no caminho de primeira impressão.
# O nome ficou de quando eram três; hoje são quatro, e a lista acompanha a
# matriz de publish-image.yml — quem cobra é
# tests/unit/listas-de-imagens-seguem-matriz.test.ts. Renomear a função
# quebraria o leitor daquele teste sem ganhar nada: o que importa é a lista.
trio_publicado() {
  local tag="$1" i
  for i in deskcommcrm deskcomm-worker deskcomm-scheduler deskcomm-voice-agent; do
    [ "$(ghcr_status "$i" "$tag")" = "200" ] || return 1
  done
  return 0
}

# Instalação nova usa uma única versão numérica nas quatro imagens próprias e
# confere a imagem WAHA efetiva, inclusive quando foi escolhida pelo operador.
# Só consulta registry; não escreve .env, banco, Docker ou configuração.
preflight_instalacao() { # <X.Y.Z> <linux/platform> <WAHA_IMAGE efetiva>
  local versao="${1:-}" plataforma="${2:-}" waha="${3:-}"
  if ! [[ "$versao" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    printf 'A instalação ARM64 exige versão numérica publicada (X.Y.Z): %s\n' "$versao" >&2
    return 1
  fi
  [ -n "$waha" ] || { printf 'WAHA_IMAGE vazia\n' >&2; return 1; }
  preflight_imagens_crm "$versao" "$plataforma" || return 1
  if ! manifesto_tem_plataforma "$waha" "$plataforma"; then
    printf 'WAHA_IMAGE %s não oferece %s; escolha uma imagem compatível, sem perder sessões/volumes.\n' "$waha" "$plataforma" >&2
    return 1
  fi
}

# Confere uma atualização real sem mudar o .env. No ARM64 legado, os defaults
# AMD64 conhecidos — e, em qualquer arquitetura, o pin antigo do kit — serão
# migrados por gravar_imagens DEPOIS do backup; a sonda usa o destino futuro
# para não rejeitar falsamente a instalação.
# WAHA customizada/Plus nunca é substituída nem na sonda nem no update.
preflight_plataforma_atualizacao() { # <vX.Y.Z> <linux/platform>; usa WAHA_IMAGE carregada
  local tag="${1:-}" plataforma="${2:-}" versao waha motivo
  if ! [[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    printf 'Atualização exige tag numérica publicada (vX.Y.Z): %s\n' "$tag" >&2
    return 1
  fi
  versao="${tag#v}"
  # Antes de perguntar ao registro: a sonda de manifesto precisa do plugin
  # buildx, e sem ele TODA imagem falha. Culpar o registro aqui manda o dono
  # caçar rede/DNS de uma VPS cuja rede está boa (é o defeito da #5821, no
  # caminho que roda ANTES do preflight geral — que já fazia esta pergunta).
  if ! motivo="$(motivo_sem_buildx "$versao")"; then
    printf '%s\n' "$motivo" >&2
    return 1
  fi
  waha="${WAHA_IMAGE:-$(imagem_waha_padrao_para_host)}"
  if [ "$plataforma" = linux/arm64 ] && waha_amd64_conhecido_em_arm arm64 "$waha"; then
    waha="$(imagem_waha_padrao_para_arquitetura arm64)"
  elif waha_pin_antigo_do_kit "$waha"; then
    waha="$(imagem_waha_padrao_para_arquitetura "${plataforma#linux/}")"
  fi
  preflight_imagens_crm "$versao" "$plataforma" || return 1
  if ! manifesto_tem_plataforma "$waha" "$plataforma"; then
    printf 'WAHA_IMAGE %s não oferece %s; não alterei a escolha do operador.\n' "$waha" "$plataforma" >&2
    return 1
  fi
}

# O .env está com pin PELA METADE? (app fixado numa versão, worker/scheduler não)
#
# Este é o estado que a transição produz e que nada denuncia. Medido em ensaio e
# depois na produção: quem executa a primeira atualização é o `update.sh` que já
# estava no disco — o antigo —, e ele só sabe gravar `APP_IMAGE`. O worker cai no
# default do compose (`:stable`, um canal MÓVEL) e o script termina dizendo
# "Atualização concluída — app no ar e saudável", sem uma palavra sobre isso.
#
# Por que importa: na release seguinte o `stable` se move, e um `up -d` qualquer
# — com `pull_policy: always`, que é o default de tag móvel — levaria o worker
# sozinho para a versão nova enquanto o app permanece na antiga. Mistura de
# versões que acontece sem ninguém pedir, e é o que o invariante 3 proíbe.
#
# Ecoa os serviços sem pin, separados por espaço. Vazio = está tudo certo.
valor_do_env() {  # valor_do_env <arquivo> <chave>   (sem aspas ao redor)
  # O `|| true` não é decorativo: o `_common.sh` roda sob `set -euo pipefail`, e
  # um `grep` que não casa sai 1 — o que, sem isto, mataria a função inteira
  # justamente no caso que interessa (a chave AUSENTE). Custou dois casos verdes
  # de mentira num teste antes de aparecer.
  { grep -E "^$2=" "$1" 2>/dev/null || true; } | head -1 | cut -d= -f2- | sed "s/^['\"]//; s/['\"]\$//"
}

tag_da_imagem() {  # tag_da_imagem <referência>  → a tag, ou vazio se não houver
  local ref="${1##*/}"
  case "$ref" in *:*) printf '%s' "${ref##*:}" ;; *) printf '' ;; esac
}

pin_incompleto() {  # pin_incompleto [caminho do .env]
  local envfile="${1:-.env}" app_ref app_tag faltando="" par chave svc img tag
  [ -f "$envfile" ] || return 0

  # Sem APP_IMAGE pinado não há "metade" nenhuma — é outra situação (instalação
  # que nunca rodou update, ou que escolheu um canal de propósito).
  app_ref="$(valor_do_env "$envfile" APP_IMAGE)"
  [ -n "$app_ref" ] || return 0
  app_tag="$(tag_da_imagem "$app_ref")"
  case "$app_tag" in latest|main|stable|"") return 0 ;; esac

  for par in "WORKER_IMAGE:worker" "SCHEDULER_IMAGE:scheduler"; do
    chave="${par%%:*}"; svc="${par##*:}"
    img="$(valor_do_env "$envfile" "$chave")"
    if [ -z "$img" ]; then
      faltando="$faltando $svc"                    # ausente: segue o default do compose
    else
      tag="$(tag_da_imagem "$img")"
      case "$tag" in latest|main|stable|"") faltando="$faltando $svc" ;; esac
    fi
  done
  printf '%s' "${faltando# }"
}

# Completa o pin AUSENTE no .env, com a versão que a imagem EM EXECUÇÃO declara.
#
# A regra que torna isto seguro: **só preenche lacuna, nunca sobrescreve valor
# explícito.** Chave ausente é omissão do `update.sh` antigo; chave presente é
# decisão de quem opera — inclusive a decisão de seguir um canal móvel de
# propósito. Um cron que corrigisse escolha alheia seria pior que o defeito.
#
# E a versão gravada é a que o contêiner JÁ está rodando (label
# `org.opencontainers.image.version` da imagem em uso), não a do app. A diferença
# importa: se o worker estiver numa versão diferente do app, gravar a do app
# MUDARIA o que roda no próximo `up -d` — possivelmente um downgrade. Gravando o
# que já está lá, a operação é congelamento puro: nada muda de comportamento
# agora, e o próximo `update.sh` alinha as três.
#
# Ecoa os serviços corrigidos, separados por espaço. Vazio = nada a fazer.
completar_pin_ausente() {  # completar_pin_ausente [envfile]
  local envfile="${1:-.env}" par chave svc repo img ver corrigidos=""
  [ -f "$envfile" ] || return 0
  # Esta guarda vale para execução não-root e não custa nada. NÃO é ela que
  # protege o caso real: o cron roda como root, e root ignora `chmod`. Quem
  # protege é a atomicidade do `set_env_var` (escreve num `.tmp` e faz `mv`) —
  # medido com `chattr +i`, que barra até root: a escrita falha, a função sai 0
  # e o `.env` original chega intacto do outro lado, com as customizações.
  [ -w "$envfile" ] || return 0

  for par in "WORKER_IMAGE:worker:deskcomm-worker" "SCHEDULER_IMAGE:scheduler:deskcomm-scheduler"; do
    chave="${par%%:*}"; svc="$(printf '%s' "$par" | cut -d: -f2)"; repo="${par##*:}"

    # LACUNA apenas. Valor explícito (mesmo em canal móvel) é intocável.
    if { grep -qE "^${chave}=" "$envfile" 2>/dev/null; }; then continue; fi

    img="$(docker inspect "$(nome_do_projeto_atual)-${svc}-1" --format '{{.Config.Image}}' 2>/dev/null)" || img=""
    [ -n "$img" ] || continue
    ver="$(docker image inspect "$img" --format '{{index .Config.Labels "org.opencontainers.image.version"}}' 2>/dev/null)" || ver=""
    # `<no value>` = imagem sem o label (build local). Canal não é versão.
    case "$ver" in ""|"<no value>"|latest|main|stable) continue ;; esac

    set_env_var "$envfile" "$chave" "${IMG_NS}/${repo}:${ver}"
    set_env_var "$envfile" "${chave%_IMAGE}_PULL_POLICY" missing
    corrigidos="$corrigidos $svc"
  done
  printf '%s' "${corrigidos# }"
}

# ── O pull_policy que VALE é o do .env que acabou de ser gravado (#5116) ────
#
# O Compose dá precedência à variável do AMBIENTE sobre a do `.env`
# (docker-compose.prod.yml, `pull_policy: ${APP_PULL_POLICY:-missing}`), e o
# `load_env` exporta o `.env` INTEIRO para o ambiente do processo no começo de
# todo script do kit. As duas coisas juntas produzem o defeito medido numa VPS
# real: o `.env` tinha `APP_PULL_POLICY=never` de uma correção de emergência
# (imagem construída na VPS, como o runbook prevê), o `gravar_imagens` regravou
# o `.env` com `missing` — e o ambiente do processo continuou com `never`, que é
# quem o Compose lê. O `dc pull` registrou `Image ...:1.122.0 Skipped` só no app
# (worker e scheduler foram baixados), o `up -d` falhou com "No such image", e o
# script concluiu que as imagens da release "não servem para esta VPS" — foi
# construir aqui e morreu no OOM do `pnpm build`.
#
# Reexportar com o valor que ACABOU de ser escrito fecha o buraco na origem:
# quem decide o pull passa a ser o `.env` DESTA versão, não o export da
# anterior. Lido do ARQUIVO, e não da variável `$politica` de quem chamou,
# porque o arquivo é a fonte que o Compose usaria sem ambiente — a releitura é o
# que garante que as duas fontes concordem (inclusive no dia em que a política
# deixar de ser uma só para as quatro imagens).
#
# NÃO é "sempre puxa": o `never` do operador continua valendo em toda execução
# que não grava imagem nenhuma — as saídas de "nada a atualizar", por exemplo.
# Esta função só roda de dentro do `gravar_imagens`, que só é chamado quando há
# versão nova para instalar (ou quando alguém pediu --force).
reexportar_pull_policies() {  # reexportar_pull_policies <envfile>
  local envfile="$1" chave valor
  [ -f "$envfile" ] || return 0
  for chave in APP_PULL_POLICY WORKER_PULL_POLICY SCHEDULER_PULL_POLICY VOICE_AGENT_PULL_POLICY TRABALHADORES_PULL_POLICY; do
    valor="$(sed -n "s/^${chave}=//p" "$envfile" 2>/dev/null | tail -1 | tr -d "\"'")"
    [ -n "$valor" ] || continue
    printf -v "$chave" '%s' "$valor"
    export "$chave"
  done
}

# Escreve no .env as três imagens da MESMA versão + o pull_policy que combina
# com a mutabilidade da tag.
#
# As três juntas porque elas sobem juntas: app numa versão e worker em `latest`
# é a matriz de compatibilidade que ninguém testou. E o pull_policy não é
# detalhe — foi medido que, com `always` e o registry sem responder para aquela
# referência, o `up -d` FALHA e o contêiner não sobe, mesmo com a imagem já no
# disco. Numa tag imutável isso não protege de nada e só amarra a subida do CRM
# do cliente à disponibilidade do GHCR.
#
#   gravar_imagens .env 1.2.1   → pinado,  pull_policy=missing
#   gravar_imagens .env latest  → canal,   pull_policy=always
gravar_imagens() {
  local envfile="$1" versao="$2" politica
  case "$versao" in
    latest|main|stable) politica="always" ;;
    *)                  politica="missing" ;;
  esac
  set_env_var "$envfile" APP_IMAGE             "${IMG_APP}:${versao}"
  set_env_var "$envfile" APP_PULL_POLICY       "$politica"
  set_env_var "$envfile" WORKER_IMAGE          "${IMG_WORKER}:${versao}"
  set_env_var "$envfile" WORKER_PULL_POLICY    "$politica"
  set_env_var "$envfile" SCHEDULER_IMAGE       "${IMG_SCHEDULER}:${versao}"
  set_env_var "$envfile" SCHEDULER_PULL_POLICY "$politica"
  # A quarta imagem só é puxada com o profile `telefonia` ligado — compose não
  # puxa serviço de profile inativo. Gravá-la sempre é o que garante que, no
  # dia em que o dono ligar a telefonia, ela suba na MESMA versão do resto, e
  # não no `stable` móvel do default do compose.
  set_env_var "$envfile" VOICE_AGENT_IMAGE       "${IMG_VOICE_AGENT}:${versao}"
  set_env_var "$envfile" VOICE_AGENT_PULL_POLICY "$politica"
  # Exportada aqui porque o ambiente vence o `.env`, e o update.sh só exporta as quatro de cima.
  TRABALHADORES_IMAGE="${IMG_TRABALHADORES}:${versao}"
  export TRABALHADORES_IMAGE
  set_env_var "$envfile" TRABALHADORES_IMAGE       "$TRABALHADORES_IMAGE"
  set_env_var "$envfile" TRABALHADORES_PULL_POLICY "$politica"
  # Os `*_PULL_POLICY` também, e AQUI dentro pela mesma razão do WAHA (abaixo):
  # o `.env` acabou de mudar, mas o ambiente do processo ainda tem o valor do
  # `load_env` — e é o ambiente que o Compose lê. Sem esta releitura, um
  # `APP_PULL_POLICY=never` da execução anterior faz o `dc pull` pular o app
  # justamente na atualização que troca a imagem dele (#5116).
  reexportar_pull_policies "$envfile"
  # O WAHA de quem já roda em ARM — e o pin antigo do kit, em qualquer
  # arquitetura — mora AQUI, e não numa linha do update.sh: é esta função que o
  # update.sh ANTIGO chama depois de reler o kit, então é assim que a troca
  # chega já na atualização que a traz. O export vale porque o compose prefere
  # a variável do ambiente (que o enter_project exportou com o valor velho) à
  # do .env.
  local waha_atual
  waha_atual="$(sed -n 's/^WAHA_IMAGE=//p' "$envfile" 2>/dev/null | tail -1 | tr -d "\"'")"
  if waha_amd64_conhecido_em_arm "$(uname -m 2>/dev/null || true)" "$waha_atual"; then
    WAHA_IMAGE="$(imagem_waha_padrao_para_host)"
    export WAHA_IMAGE
    set_env_var "$envfile" WAHA_IMAGE "$WAHA_IMAGE"
    c_ylw "$(t "  (WAHA trocado para a variante oficial ARM64: {1})" "$WAHA_IMAGE")"
  elif waha_pin_antigo_do_kit "$waha_atual"; then
    WAHA_IMAGE="$(imagem_waha_padrao_para_host)"
    export WAHA_IMAGE
    set_env_var "$envfile" WAHA_IMAGE "$WAHA_IMAGE"
    c_ylw "$(t "  (WAHA atualizado para {1}: a versão anterior tem defeito conhecido no WhatsApp)" "$WAHA_IMAGE")"
  fi
  # Sem `WAHA_IMAGE` no `.env`, o padrão exportado pelo kit da origem dá lugar
  # ao desta versão, no ambiente do `up -d` (#5975).
  reavaliar_waha_padrao_no_ambiente "$envfile"
  # O par dos avisos com o app fechado mora aqui pelo MESMO motivo do WAHA
  # acima: é a função que o update.sh antigo chama depois de reler o kit, então
  # o par chega já na primeira atualização. E chega antes do `up -d`.
  completar_par_vapid "$envfile"
  # A conversão do consentimento de telemetria (#4936) mora aqui pelo mesmo
  # motivo: a chamada no corpo do update.sh só existe a partir da versão que a
  # traz, e quem atualiza roda o corpo ANTIGO. Sem esta linha, quem aceitou
  # perderia a telemetria na atualização que traz a mudança.
  migrar_consentimento_de_telemetria "$envfile"
}

# ── Os segredos da chamada de voz, no .env de quem já tinha instalado ────────
#
# A doutrina de packaging é literal: "bump de versão não pode exigir que o
# operador edite `.env`, compose ou qualquer arquivo à mão". A chamada de voz
# (spec 18) trouxe três chaves novas, e o serviço NÃO SOBE sem duas delas.
#
# Quem instalou antes desta versão não as tem. Sem esta função, o dia em que ele
# quisesse ligar a voz começaria por inventar dois segredos num editor de texto
# dentro de uma VPS — que é exatamente o passo que a doutrina proíbe.
#
# LACUNA APENAS, como `completar_pin_ausente`: chave já presente (mesmo vazia
# por escolha de quem operou) é intocável. Preencher só o que falta é a
# diferença entre curar e sobrescrever.
#
# ⚠️ ISTO NÃO LIGA A FEATURE. As chaves geradas ficam paradas até alguém pôr
# `voz` em COMPOSE_PROFILES: sem o profile, o compose nem cria o contêiner.
# Gerar credencial para um serviço desligado não é risco — é o que faz o
# desligado poder virar ligado sem passo manual.
completar_segredos_da_voz() {  # completar_segredos_da_voz [envfile]
  local envfile="${1:-.env}" criados="" chave
  [ -f "$envfile" ] || return 0
  # Somente-leitura (montagem read-only, permissão errada): não é erro daqui.
  [ -w "$envfile" ] || return 0

  for chave in WACALLS_ADMIN_USER WACALLS_ADMIN_PASSWORD WACALLS_API_TOKEN; do
    # `^CHAVE=` casa inclusive a linha com valor vazio — que é presença, não
    # lacuna. Só a AUSÊNCIA da linha é preenchida.
    grep -qE "^${chave}=" "$envfile" && continue
    if [ "$chave" = "WACALLS_ADMIN_USER" ]; then
      set_env_var "$envfile" "$chave" "deskcomm"
    else
      set_env_var "$envfile" "$chave" "$(openssl rand -hex 32)"
    fi
    criados="$criados $chave"
  done

  printf '%s' "${criados# }"
}

# ── O par VAPID: avisos com o app fechado (Web Push) ────────────────────────
#
# Nasce sozinho na instalação e na atualização, UMA vez, e nunca é trocado
# (ADR-0006, D6): trocar o par desliga os avisos de todo aparelho já inscrito, e
# cada atendente teria de religá-los à mão. Operador não edita `.env` para ter
# push (docs/doctrine/packaging.md).
#
# A lacuna aqui é VALOR VAZIO, não só linha ausente — diferente de
# `completar_segredos_da_voz`: o install grava `VAPID_*=""` em toda instalação,
# então vazio é o padrão, não a escolha de alguém. Vazio é medido com a régua do
# `trim()` do app (lib/notifications/vapid.ts): espaço e CR de um `.env` editado
# no Windows contam como vazio, senão a tela pede para atualizar e a atualização
# não faz nada.

_b64url() { base64 | tr -d '\n=' | tr '/+' '_-'; }

# Par P-256 só com openssl + coreutils (xxd não é garantido num Ubuntu mínimo).
# Imprime "publica privada" em base64url sem padding. A chave fica só em memória.
# Formato inesperado = falha, nunca lixo gravado.
gerar_par_vapid() {
  local pem hex pub priv
  pem="$(openssl ecparam -name prime256v1 -genkey -noout 2>/dev/null)" || return 1
  hex="$(printf '%s\n' "$pem" | openssl ec -outform DER 2>/dev/null | od -An -v -tx1 | tr -d ' \n')" || return 1
  # SEC1 DER de P-256, 121 bytes:
  #   30 77 02 01 01 04 20 <privada:32> a0 0a <oid> a1 44 03 42 00 04 <X:32> <Y:32>
  [ "${#hex}" -eq 242 ] && [ "${hex:0:14}" = 30770201010420 ] && [ "${hex:112:2}" = 04 ] || return 1
  pub="$(printf '%s\n' "$pem" | openssl ec -outform DER 2>/dev/null | tail -c 65 | _b64url)" || return 1
  priv="$(printf '%s\n' "$pem" | openssl ec -outform DER 2>/dev/null | head -c 39 | tail -c 32 | _b64url)" || return 1
  [ "${#pub}" -eq 87 ] && [ "${#priv}" -eq 43 ] || return 1
  printf '%s %s\n' "$pub" "$priv"
}

# marcar_consentimento_de_telemetria <arquivo> — a marca de "a conversão do
# consentimento já passou por aqui". Só é criada quando a decisão ficou tomada:
# nas saídas em que não dá para escrever, ela não nasce, e a próxima atualização
# tenta de novo. Falhar ao criá-la não derruba nada (devolve 0).
marcar_consentimento_de_telemetria() {
  ( umask 077; printf '%s\n' "# Gerado pelo kit (#4948): a conversão do consentimento de telemetria já rodou nesta instalação. Não apague." > "$1" ) 2>/dev/null || true
}

# migrar_consentimento_de_telemetria [envfile] — usada pelo update.sh (#4936).
#
# Antes desta versão, `SENTRY_DSN` VAZIO significava "aceito o Sentry do
# projeto": era o que o install.sh gravava quando a pessoa respondia "sim".
# Agora vazio significa DESLIGADO e o aceite é o token `comunidade`
# (lib/sentry/dsn.ts). Sem esta conversão, quem já havia aceitado perderia a
# telemetria em silêncio depois de atualizar — e o remédio seria editar o `.env`
# à mão, que a doutrina de empacotamento proíbe exigir.
#
# Converte SÓ a chave DECLARADA e VAZIA. Três casos ficam intocados:
#   - chave ausente: quem nunca decidiu; ausência já é "desligado", e gravá-la
#     seria consentir por alguém;
#   - `off`/`false`/`0`: escolha escrita de quem não quer telemetria;
#   - um DSN literal: quem aponta para o próprio Sentry.
# Sempre devolve 0: telemetria não derruba atualização. Deixa
# TELEMETRIA_CONVERTIDA=1 quando converter (o `up -d` de lá já recria o app com
# o `.env` novo, então não há nada a reiniciar por conta disto).
migrar_consentimento_de_telemetria() {
  local envfile="${1:-.env}" declarado tmp marca
  TELEMETRIA_CONVERTIDA=""
  [ -f "$envfile" ] || return 0
  # UMA VEZ por instalação (#4948). Depois desta versão, vazio é "desligado": quem
  # esvazia a chave de propósito, ou o `install.sh --yes` com SENTRY_DSN vazio no
  # ambiente, não pode ser religado pela atualização seguinte. A marca fica num
  # arquivo ao lado (o nome casa com `.env*`, como o `.env.cron-drain`, e o
  # `.gitignore` já o deixa de fora), para não mexer no `.env` de quem nunca
  # decidiu. O install.sh novo a cria: instalação nova nunca é convertida.
  marca="$(dirname -- "$envfile")/.env.consentimento-de-telemetria"
  [ -e "$marca" ] && return 0
  # `export ` e recuo no começo da linha: o Compose lê as duas formas, então
  # elas também contam como a chave declarada (mesma régua do `completar_par_vapid`).
  declarado="$(sed -nE 's/^[[:space:]]*(export[[:space:]]+)?SENTRY_DSN=//p' "$envfile" 2>/dev/null | tail -1 | tr -d "\"' \t\r")"
  if [ -n "$declarado" ]; then
    marcar_consentimento_de_telemetria "$marca"
    return 0
  fi
  if ! grep -qE '^[[:space:]]*(export[[:space:]]+)?SENTRY_DSN=' "$envfile" 2>/dev/null; then
    marcar_consentimento_de_telemetria "$marca"
    return 0
  fi
  if [ ! -w "$envfile" ]; then
    # Montagem somente-leitura ou permissão errada: quem opera precisa saber que
    # a conversão NÃO aconteceu, senão a telemetria some sem explicação.
    c_ylw "$(t "  ⚠ Não converti o consentimento de telemetria: não consigo escrever no .env. Confira a permissão do arquivo e rode a atualização de novo.")"
    return 0
  fi

  # Escrita atômica, como no `set_env_var`: o tmp nasce 600 e o `mv` troca o
  # arquivo de uma vez, para uma queda no meio não deixar `.env` pela metade.
  tmp="${envfile}.tmp.$$"
  if ! ( umask 077
         { { grep -vE '^[[:space:]]*(export[[:space:]]+)?SENTRY_DSN=' "$envfile" || true; } \
           && printf 'SENTRY_DSN=%s\n' "comunidade"; } > "$tmp" ) \
     || ! chmod 600 "$tmp" || ! mv "$tmp" "$envfile"; then
    rm -f "$tmp"
    c_ylw "$(t "  ⚠ Não converti o consentimento de telemetria no .env; a telemetria segue como estava. Para converter à mão: SENTRY_DSN=comunidade.")"
    return 0
  fi
  # O ambiente também: o `load_env` já exportou o vazio, e é dele que o Compose
  # lê o que interpola.
  SENTRY_DSN="comunidade"; export SENTRY_DSN
  TELEMETRIA_CONVERTIDA=1
  marcar_consentimento_de_telemetria "$marca"
  c_grn "$(t "✓ consentimento de telemetria preservado: o .env passou de SENTRY_DSN vazio para SENTRY_DSN=comunidade (vazio agora significa desligado; vale no próximo reinício do app)")"
}

# completar_par_vapid [envfile] — usada pelo install.sh (depois de escrever o
# .env) e pela atualização (antes da decisão de versão e dentro de
# `gravar_imagens`). Quando cria o par, deixa PAR_VAPID_CRIADO=1. Sempre devolve 0: o
# push é opcional, e nem a instalação nem a atualização morrem por causa dele.
completar_par_vapid() {
  local envfile="${1:-.env}" pub priv par tmp
  [ -f "$envfile" ] || return 0
  # `export ` e recuo no começo da linha: o Compose lê as duas formas, então
  # elas também são o par (senão o kit gravaria um segundo, e o Compose fica
  # com o último — a troca que a D6 proíbe).
  pub="$(sed -nE 's/^[[:space:]]*(export[[:space:]]+)?VAPID_PUBLIC_KEY=//p' "$envfile" 2>/dev/null | tail -1 | tr -d "\"' \t\r")"
  priv="$(sed -nE 's/^[[:space:]]*(export[[:space:]]+)?VAPID_PRIVATE_KEY=//p' "$envfile" 2>/dev/null | tail -1 | tr -d "\"' \t\r")"

  [ -n "$pub" ] && [ -n "$priv" ] && return 0
  if [ -n "$pub$priv" ]; then
    # Meia chave: gerar a outra quebraria o par, e trocar a que existe é a
    # troca que a D6 proíbe. Quem decide é quem opera.
    c_ylw "$(t "  ⚠ Só uma das duas chaves dos avisos com o app fechado (VAPID_PUBLIC_KEY e VAPID_PRIVATE_KEY) está no .env. Não gerei a outra, para não quebrar o par.")"
    c_ylw "$(t "    Para o kit gerar um par novo, apague as duas linhas e rode: bash hostgator-setup-kit/update.sh")"
    return 0
  fi
  if [ ! -w "$envfile" ]; then
    # Montagem somente-leitura ou permissão errada: não é erro daqui, mas a tela
    # manda atualizar, e a atualização calada não diria por que nada mudou.
    c_ylw "$(t "  ⚠ Não criei as chaves dos avisos com o app fechado: não consigo escrever no .env. Confira a permissão do arquivo e rode a atualização de novo.")"
    return 0
  fi

  if ! par="$(gerar_par_vapid)"; then
    # Falha fechado na ação (nada gravado) e aberto na informação (o aviso).
    c_ylw "$(t "  ⚠ Não consegui gerar as chaves dos avisos com o app fechado; o resto segue normal. Para tentar de novo: bash hostgator-setup-kit/update.sh")"
    return 0
  fi
  pub="${par% *}"; priv="${par#* }"

  # As duas chaves numa escrita só: dois `set_env_var` seguidos deixariam meia
  # chave se o processo morresse entre eles — e a regra acima se recusaria, para
  # sempre, a curar o que o próprio kit estragou.
  tmp="${envfile}.tmp.$$"
  # `umask 077`: a cópia leva todos os segredos do .env e não pode passar um
  # instante legível por outros usuários antes do chmod.
  if ! ( umask 077
         { { grep -vE '^[[:space:]]*(export[[:space:]]+)?VAPID_(PUBLIC|PRIVATE)_KEY=' "$envfile" || true; } \
           && printf 'VAPID_PUBLIC_KEY=%s\nVAPID_PRIVATE_KEY=%s\n' "$pub" "$priv"; } > "$tmp" ) \
     || ! chmod 600 "$tmp" || ! mv "$tmp" "$envfile"; then
    rm -f "$tmp"
    c_ylw "$(t "  ⚠ Não consegui gerar as chaves dos avisos com o app fechado; o resto segue normal. Para tentar de novo: bash hostgator-setup-kit/update.sh")"
    return 0
  fi
  # O ambiente também: o `load_env` exportou o vazio, e é dele que o compose lê
  # o que interpola.
  VAPID_PUBLIC_KEY="$pub"; VAPID_PRIVATE_KEY="$priv"
  export VAPID_PUBLIC_KEY VAPID_PRIVATE_KEY
  # Para quem chamou saber que precisa subir o app de novo (o retorno é sempre 0).
  PAR_VAPID_CRIADO=1
  c_grn "$(t "✓ chaves dos avisos com o app fechado criadas (uma vez só: não troque, trocar desliga os avisos de todo aparelho já inscrito)")"
}

# Grava (ou reescreve) uma chave no .env — sem duplicar linha se ela já existe.
#   set_env_var .env APP_IMAGE ghcr.io/…:1.1.0
#
# É o que faz uma escolha SOBREVIVER ao processo que a fez. `export APP_IMAGE=…`
# vale só enquanto o script roda: o docker-compose.prod.yml lê a imagem do .env,
# então um `docker compose up -d` rodado à mão pelo dono semanas depois (comando
# documentado no README) voltaria pro APP_IMAGE gravado no install (":latest") e
# DESFARIA a atualização — app do topo da main sobre o banco da versão
# instalada, exatamente o modo de falha pelo qual o Watchtower foi descartado.
set_env_var() {
  local envfile="$1" key="$2" value="$3" tmp
  [ -f "$envfile" ] || return 0
  tmp="${envfile}.tmp.$$"
  # "|| true": com pipefail, grep -v que filtra TODAS as linhas (arquivo de uma
  # linha só) sai 1 e derrubaria o script por set -e antes do append.
  { grep -vE "^${key}=" "$envfile" || true; } > "$tmp"
  printf '%s=%s\n' "$key" "$value" >> "$tmp"
  chmod 600 "$tmp"   # o .env tem segredos: o tmp nasce com o mesmo rigor
  mv "$tmp" "$envfile"
}

# Resolve o UUID de um usuário pelo e-mail (admin API do Supabase).
#
# ── O `filter` do GoTrue é BUSCA POR SUBSTRING, não expressão ────────────────
# Esta função pedia `?filter=email.eq.<email>` — sintaxe do PostgREST, que o
# GoTrue não fala. Ele trata a string inteira como termo de busca, nenhum e-mail
# contém "email.eq.", e a resposta é SEMPRE vazia. Medido em 2026-08-31 contra o
# projeto de produção, com um e-mail que existe:
#
#   GET /auth/v1/admin/users?filter=email.eq.<existente>  → 200 {"users":[]}
#   GET /auth/v1/admin/users?filter=<existente>           → 200 {"users":[<ele>]}
#
# Consequência: `reset-password.sh` morria com "Usuário '<email>' não
# encontrado" para TODO e-mail — o único caminho de recuperação de senha de uma
# instalação sem SMTP, que é o estado normal de um self-host, e o mesmo comando
# que o CLAUDE.md do kit manda usar quando a pessoa se tranca fora.
#
# ── Por que o casamento tem de ser EXATO aqui ────────────────────────────────
# Justamente por ser substring, `ana@empresa.com` casa também
# `mariana@empresa.com`. Um `head -1` cego devolveria o UUID da outra pessoa
# numa função cujo único consumidor TROCA SENHA. O padrão abaixo ancora no
# prefixo do objeto de usuário (id→aud→role→email, nessa ordem), que nenhum
# objeto aninhado de `identities` tem — e exige o e-mail inteiro, com os pontos
# escapados (em BRE `.` casa qualquer caractere, e sem escapar
# `elias.gervanno@x` casaria `eliasXgervanno@x`).
#
# Falha FECHADA: se o GoTrue mudar a ordem dos campos, o padrão não casa e a
# função devolve vazio — quem chama morre com "não encontrado", que é ruim mas
# recuperável. Devolver o UUID errado, não.
#
# ── Por que o `|| return 0` do fim não é enfeite ────────────────────────────
# `_common.sh` roda sob `set -euo pipefail`, e o consumidor resolve o UUID numa
# ATRIBUIÇÃO: `uid="$(owner_id_by_email "$EMAIL")"`. O status da atribuição é o
# da substituição, então uma função que devolve não-zero mata o script ALI — na
# linha de cima do `[ -n "$uid" ] || die "$(t "Usuário não encontrado.")"`, que nunca
# chega a rodar. E o `grep` devolve 1 justamente quando não casa ninguém, que é
# o caso em que a mensagem existe para falar.
#
# Medido em 2026-09-03 contra o GoTrue local v2.188.1, e-mail inexistente, as
# duas linhas reais do reset-password.sh: rc=1 e NENHUMA saída — o operador que
# erra uma letra no endereço não vê aviso nenhum, só o prompt de volta. "Não
# encontrado" era uma mensagem inalcançável. O `|| return 0` põe a decisão onde
# ela pertence: a função devolve VAZIO, e quem chama decide o que dizer.
owner_id_by_email() {
  local email="$1" resp esc
  resp="$(curl -fsS "${NEXT_PUBLIC_SUPABASE_URL}/auth/v1/admin/users?filter=${email}" \
    -H "apikey: ${SUPABASE_SERVICE_ROLE_KEY}" \
    -H "Authorization: Bearer ${SUPABASE_SERVICE_ROLE_KEY}" 2>/dev/null)" || return 0
  esc="$(printf '%s' "$email" | sed 's/[.[\*^$]/\\&/g')"
  printf '%s' "$resp" \
    | grep -o "\"id\":\"[0-9a-f-]\{36\}\",\"aud\":\"[^\"]*\",\"role\":\"[^\"]*\",\"email\":\"${esc}\"" \
    | head -1 | sed 's/^"id":"//;s/".*//' || return 0
}

# ── Troca do e-mail de LOGIN: o caminho e o corpo (issue #5073) ──────────────
# O e-mail de login mora em `auth.users` (GoTrue) e é o identificador da conta.
# Numa instalação single-server o instalador cria o dono como `admin@<domínio>`,
# que quase nunca é uma caixa de verdade: "esqueci minha senha" e os avisos por
# e-mail não chegam a ninguém. `change-email.sh` conserta isso pela admin API,
# no molde do `reset-password.sh`.
#
# Estas duas peças são PURAS (montam string, não tocam a rede) para que a prova
# do payload rode sem VPS nem GoTrue: `test-validators.sh` confere as duas, e o
# PR da #5073 mediu o corpo REAL com um servidor HTTP de mentira.
#
# `email_confirm: true` não é enfeite: sem ele o GoTrue manda a confirmação
# para o endereço NOVO e a troca fica PENDENTE até alguém clicar no link — numa
# instalação sem SMTP (o estado de um primeiro deploy) esse e-mail nunca sai, e
# o dono termina com um login que não existe em lugar nenhum. É o mesmo
# `email_confirm: true` com que o instalador cria o dono (install.sh).
#
# O `%/` come a barra final do NEXT_PUBLIC_SUPABASE_URL (quem edita o .env à mão
# deixa uma) para não nascer `//auth/v1`, que o proxy pode tratar como outro
# caminho.
url_admin_user() { printf '%s/auth/v1/admin/users/%s' "${NEXT_PUBLIC_SUPABASE_URL%/}" "${1:?uid}"; }

# O corpo é montado com `printf` e não com `jq`: o consumidor já validou o
# endereço antes (só [A-Za-z0-9._%+-]@[A-Za-z0-9.-]), então não há aspa nem
# barra invertida para escapar — e o kit não fica dependendo do `jq` num script
# de emergência.
#
# A guarda devolve 1 (e não chama `die`): isto roda em substituição de comando,
# e um `exit 1` ali mataria só o subshell — o `curl` seguiria com o corpo vazio.
# Quem chama trata o status na atribuição: `corpo="$(…)" || die`.
corpo_troca_de_email() {
  case "${1:-}" in
    *\"*|*\\*|"")
      printf 'endereço impróprio para o corpo JSON: %s\n' "${1:-<vazio>}" >&2
      return 1
      ;;
  esac
  printf '{"email":"%s","email_confirm":true}' "$1"
}

# Ativa (idempotente) o cron que dispara o drain de eventos a cada minuto. SEM
# isso, nenhuma automação/webhook roda num self-host: neste kit os workers são
# lidos por cron, não por trigger→HTTP nem fila gerenciada (doutrina do
# projeto: trigger Postgres nunca faz HTTP). Chamada por install.sh e
# update.sh — re-rodar não duplica a linha do crontab.
# ── Cron: uma instalação nunca mexe na linha de outra ────────────────────────
# O filtro era `crontab -l | grep -v 'event-log-drain' | crontab -`: casava com
# a linha de QUALQUER instalação do host. Instalar uma segunda instância na
# mesma VPS apagava as duas linhas da primeira — o drain de eventos e o agente
# de atualização — em silêncio, e o dono só descobriria pelo que parou de
# acontecer. Confirmado numa VPS com produção rodando: as linhas dela seriam
# levadas por uma instalação nova em outra pasta.
#
# Agora cada linha carrega um marcador com o diretório da instalação, e o
# filtro remove só as que são dela.
# O marcador identifica a instalação E O PAPEL da linha. O papel não é enfeite:
# com um marcador só por instalação, a segunda função a rodar apagava a linha da
# primeira (o filtro remove tudo que casa com o marcador, e as duas linhas
# casavam). Medido na VPS: depois de instalar, sobrava só o agente e o CRM ficava
# SEM o drain de eventos — a automação inteira parada, em silêncio.
cron_tag() { printf '# deskcomm:%s:%s' "${PROJECT_DIR:-$PWD}" "${1:?papel da linha (drain|agent)}"; }

# Puro (testável sem tocar no crontab real): lê o crontab atual em stdin e
# imprime o novo. Tira as linhas DESTA instalação — pelo marcador, e também
# pela `assinatura` para as linhas legadas, escritas antes de o marcador
# existir, que sem isso ficariam duplicadas a cada re-execução.
cron_merge() {  # cron_merge <marcador> <assinatura_legada> <linha_nova>
  local marcador="$1" legado="$2" nova="$3"
  { grep -vF -e "$marcador" | grep -vF -e "$legado"; } || true
  printf '%s\n' "$nova"
}

# ── O segredo do cron mora num ARQUIVO, nunca na linha do crontab ────────────
# O `cron` do Ubuntu registra no syslog a linha de comando inteira de cada
# execução. Com `-H "Authorization: Bearer <segredo>"` escrito na linha, o
# segredo que libera as rotas de cron (e a de atualização do agente) ia para o
# log a cada minuto — medido numa VPS de produção em 2026-09-17: 24.827 linhas
# no journal, legíveis por qualquer coisa que leia o log do sistema e copiadas
# para cada relatório que alguém tira dele.
#
# Agora a linha aponta para `.env.cron-drain` (`curl -H @arquivo`, curl ≥ 7.55),
# que nasce com 600 e é regravado a cada install/update a partir do `.env`:
# trocar o segredo no `.env` e rodar o update basta para o cron acompanhar. O
# nome casa com `.env*` de propósito — `.gitignore` e `.dockerignore` já o
# deixam de fora.
gravar_cabecalho_do_cron() {  # gravar_cabecalho_do_cron <arquivo> <segredo>
  local arquivo="$1" segredo="$2" tmp
  # `mktemp` cria com 600 desde o primeiro byte: um `printf > arquivo` seguido
  # de `chmod` deixaria o segredo legível por um instante, e o `mv` troca de uma vez.
  tmp="$(mktemp "${arquivo}.XXXXXX")" || return 1
  if ! printf 'Authorization: Bearer %s\n' "$segredo" > "$tmp"; then rm -f "$tmp"; return 1; fi
  chmod 600 "$tmp" && mv -f "$tmp" "$arquivo"
}

setup_event_log_drain_cron() {
  # A troca da senha que vazou vive AQUI, e não no corpo do update.sh, porque
  # esta é a função que o corpo de QUALQUER update.sh já publicado chama depois
  # de reler este arquivo (bloco 7): o corpo que roda na atualização é o da
  # versão antiga, e só as funções são as novas. Fora do update.sh (install.sh
  # nasce marcado; o agent.sh chama a troca por conta própria) não se troca.
  if [ "$(basename "$0")" = update.sh ] && [ -z "${DESKCOMM_AGENT_REPORT:-}" ]; then
    trocar_segredo_do_cron_vazado || true
  fi
  command -v crontab >/dev/null 2>&1 || { c_ylw "$(t "⚠ 'crontab' não encontrado — instale o pacote 'cron' e rode de novo pra ativar as automações.")"; return 0; }

  local secret="${INTERNAL_CRON_SECRET:-}"
  [ -n "$secret" ] || secret="${INTERNAL_SECRET:-}"
  [ -n "$secret" ] || { c_ylw "$(t "⚠ falta INTERNAL_SECRET/INTERNAL_CRON_SECRET — não ativei o cron das automações.")"; return 0; }
  [ -n "${NEXT_PUBLIC_APP_URL:-}" ] || { c_ylw "$(t "⚠ falta NEXT_PUBLIC_APP_URL — não ativei o cron das automações.")"; return 0; }

  local url_drain="${NEXT_PUBLIC_APP_URL}/api/v1/cron/event-log-drain"
  local marcador; marcador="$(cron_tag drain)"

  # "primeira vez" é sobre ESTA instalação, não sobre o host: com o teste antigo
  # ('existe alguma linha de event-log-drain?'), uma instalação nova numa VPS
  # que já roda outra se achava veterana e pulava a higienização de eventos.
  local first_time=1
  if crontab -l 2>/dev/null | grep -qF -e "$url_drain"; then first_time=0; fi

  local cabecalho="${PROJECT_DIR:-$PWD}/.env.cron-drain"
  gravar_cabecalho_do_cron "$cabecalho" "$secret" \
    || { c_ylw "$(t "⚠ não consegui gravar {1} — não ativei o cron das automações." "$cabecalho")"; return 0; }

  # A linha legada (com o Bearer escrito nela) sai pela assinatura da URL.
  # ⚠️ Numa instalação existente isso só acontece a partir do update SEGUINTE ao
  # que traz este conserto: o `update.sh` faz `source` deste arquivo ANTES do
  # `git checkout` da tag, então no update que o traz quem roda aqui ainda é a
  # versão anterior desta função.
  # ── A LINHA DO HOST É VIGIA, NÃO O SEGUNDO DRENO (#2235) ──────────────────
  #
  # Até aqui esta linha era `* * * * * curl … event-log-drain`, e o `scheduler`
  # do compose faz a MESMA chamada no mesmo minuto. Numa instalação do kit os
  # dois rodavam juntos: a issue #2235 mediu ~62% das chamadas `service_role` ao
  # PostgREST na `event_log`, com o sistema parado e ninguém usando o produto.
  #
  # A redundância tem valor (scheduler caído não pode parar automação, webhook
  # nem derivação de mídia), então ela não é removida — é rebaixada: de 15 em 15
  # minutos, e o script só dispara o dreno quando o contêiner `scheduler` desta
  # instalação NÃO está rodando. Instalação saudável: ~4 chamadas/hora em vez de
  # 60; scheduler fora do ar: o dreno continua chegando, com atraso de até 15
  # min (o produto já vive com 1 min de cadência e handlers idempotentes).
  #
  # O nome do projeto compose entra como argumento porque o filtro do `docker ps`
  # é por rótulo: sem ele, duas instalações na mesma VPS (caso previsto em
  # `cron_tag`) fariam o scheduler de uma calar o vigia da outra.
  local vigia="${PROJECT_DIR:-$PWD}/hostgator-setup-kit/drain-watchdog.sh"
  local projeto; projeto="$(nome_do_projeto_atual)"
  local cron_line="*/15 * * * * \"${vigia}\" \"${url_drain}\" \"${cabecalho}\" \"${projeto}\" ${marcador}"
  # ⚠️ `|| true` OBRIGATÓRIO, e não é defensividade: `crontab -l` sai com status
  # 1 (sem stdout, só um aviso no stderr) quando o usuário NUNCA teve crontab —
  # o caso NORMAL de uma VPS recém-provisionada, que é o caso normal de quem
  # instala este produto. Sob `set -o pipefail` (linha 3 deste arquivo, e
  # `install.sh:12`) esse 1 vaza pelo pipe mesmo com os estágios seguintes
  # bem-sucedidos — `false | true` também sai 1 —, e o `set -e` mata o
  # instalador AQUI, no bloco 11, DEPOIS de a linha do cron já ter sido gravada.
  # O dono vê o script morrer sem mensagem, numa instalação que na verdade
  # funcionou.
  #
  # ACHADO DUAS VEZES, POR DUAS PESSOAS QUE NÃO SE FALARAM, NO MESMO DIA:
  # @luiscgc91 (PR #683) e @rafaelbatistazz (issue #715 + PR #726), os dois
  # instalando numa VPS limpa. Os dois escreveram EXATAMENTE a mesma linha. Isso
  # não é redundância — é a medida de quanto o defeito doía, e a razão de este
  # comentário ser longo: ele existe para a terceira pessoa não precisar
  # descobrir de novo.
  #
  # A issue #715 descreve o sintoma como quem o viveu: o instalador para logo
  # depois de "✓ chave de cifra ativa no banco", cai na tela "A instalação
  # parou", e os contêineres estão SAUDÁVEIS. Rodar de novo passa — porque aí o
  # crontab já não está vazio, o que faz o defeito parecer fantasma.
  #
  # Reproduzido com um dublê de `crontab` que sai 1 no `-l`: sem o `|| true`, a
  # linha seguinte a este bloco nunca é alcançada. Vigiado por DOIS testes, de
  # propósito: `tests/shell/cron-sem-crontab-previo.test.sh` mede cada função
  # isolada, e o bloco `cron numa VPS sem crontab nenhum` de
  # `hostgator-setup-kit/test-validators.sh` (de @rafaelbatistazz) roda AS DUAS
  # no mesmo processo — como o `install.sh` faz — e confere que as duas linhas
  # foram gravadas.
  #
  # Stdin vazio para o `cron_merge` é exatamente o que "sem crontab prévio" deve
  # produzir — o comportamento não muda, só o status.
  ( { crontab -l 2>/dev/null || true; } | cron_merge "$marcador" "$url_drain" "$cron_line" ) | crontab -
  c_grn "$(t "✓ automações ativas (vigia do event-log-drain; quem drena é o contêiner scheduler)")"

  if [ "$first_time" = 1 ]; then
    # 1ª ativação do cron (inclusive numa instalação já existente que nunca
    # teve o drain rodando): pode haver eventos 'pending' antigos acumulados.
    # Se o 1º drain os processasse, dispararia efeitos colaterais atrasados
    # (ex.: webhook de dias/semanas atrás) — surpresa indesejada pro dono do
    # CRM. Marcamos como 'done' só os realmente velhos (>7 dias); os recentes
    # continuam 'pending' e processam normalmente no próximo drain.
    step "$(t "Higienizando eventos pendentes antigos (1ª ativação do cron)")"
    psql_run -c "update event_log set status='done', updated_at=now() where status='pending' and created_at < now() - interval '7 days';" \
      >/dev/null 2>&1 \
      && c_grn "$(t "✓ eventos pendentes com mais de 7 dias marcados como concluídos")" \
      || c_ylw "$(t "⚠ não consegui higienizar eventos antigos — confira manualmente a tabela event_log se necessário.")"
  fi
}

# ── A senha que o log do sistema já guardou (#1054): trocar UMA vez ─────────
# Parar de escrever o segredo na linha do crontab (acima) estanca o vazamento
# daqui para frente; não desfaz o que já foi gravado. Em toda instalação que
# rodou a linha antiga, o segredo das rotinas está em `/var/log/syslog`, nos
# arquivos rotacionados e no journal — e continua abrindo as rotas de cron e a
# de atualização (`lib/auth/cron-auth.ts`, `app/api/v1/system/agent/route.ts`)
# para quem ler esse log. Esta função troca o segredo sozinha, uma vez na vida
# da instalação, sem pedir edição de `.env` a ninguém (doutrina de packaging).
#
# QUAL segredo: o mesmo que `setup_event_log_drain_cron` punha na linha —
# `INTERNAL_CRON_SECRET`, ou `INTERNAL_SECRET` quando o primeiro está vazio. O
# outro nunca foi para o log e fica como está.
#
# QUEM LÊ, e por isso a ordem gerar → `.env` → recriar → arquivo do cron:
#   - o `app` (rotas de cron, /system/agent, /system/relogio/tick, /health) lê
#     os dois pelo `env_file: .env`, no boot do contêiner;
#   - o `scheduler` lê só `INTERNAL_SECRET`, por interpolação no compose;
#   - o `.env.cron-drain` (a linha do drain) e o `agent.sh` (a cada 5 min, do
#     `.env`, no início de cada execução).
# O `dc up -d` recria só o que mudou de configuração; o arquivo do cron é
# regravado logo depois. No intervalo, uma batida de minuto do drain pode
# levar 401 — a seguinte já vai com a senha nova.
#
# QUEM NÃO PODE TROCAR: o `update.sh` dirigido pelo botão da tela. Quem o
# dirige é o `agent.sh` que já estava rodando, com a senha VELHA numa variável;
# trocada no meio, o `run_result` dele leva 401 e a tela nunca sabe como a
# atualização terminou. Nesse caso a troca fica para a próxima execução do
# `agent.sh` (≤5 min), que é lido do disco a cada vez e já é o novo.
#
# Uma vez só: a marca em disco é o que impede gerar senha nova a cada update.
# A instalação nova nasce marcada (`marcar_segredo_do_cron_como_novo`, no
# install.sh): a senha dela nunca foi para linha nenhuma.
#
# Devolve 0 quando trocou OU quando não havia nada a trocar (e só no primeiro
# caso deixa SEGREDO_DO_CRON_TROCADO=1); 1 quando tentou e não conseguiu —
# nesse caso o `.env` volta ao que era e a marca NÃO é gravada, para a próxima
# execução tentar de novo.
MARCA_SEGREDO_DO_CRON_NOME=".deskcomm-segredo-do-cron-trocado"

marcar_segredo_do_cron_como_novo() {
  # Só marca se ESTE host nunca teve a linha antiga: reinstalar por cima de uma
  # instalação que vazou não pode pular a troca.
  if { crontab -l 2>/dev/null || true; } | grep -qF 'Authorization: Bearer'; then return 0; fi
  : > "${PROJECT_DIR:-$PWD}/${MARCA_SEGREDO_DO_CRON_NOME}" 2>/dev/null || true
}

trocar_segredo_do_cron_vazado() {
  SEGREDO_DO_CRON_TROCADO=""
  local dir="${PROJECT_DIR:-$PWD}"
  local marca="${dir}/${MARCA_SEGREDO_DO_CRON_NOME}" envfile="${dir}/.env"
  [ -e "$marca" ] && return 0
  # A troca reinicia o app; com o sistema desligado de propósito, fica para depois.
  if acesso_pendente; then return 0; fi

  local chave=""
  if [ -n "${INTERNAL_CRON_SECRET:-}" ]; then chave=INTERNAL_CRON_SECRET
  elif [ -n "${INTERNAL_SECRET:-}" ]; then chave=INTERNAL_SECRET
  fi
  # Sem segredo, ou sem nunca ter tido a linha do drain neste host: nada foi
  # para o log, e trocar seria reiniciar o app à toa.
  if [ -z "$chave" ] \
     || ! { crontab -l 2>/dev/null || true; } | grep -qF '/api/v1/cron/event-log-drain'; then
    : > "$marca" 2>/dev/null || true
    return 0
  fi

  # Mesmo cadeado do agent.sh: nunca trocar com uma atualização pelo botão em
  # andamento (quem a dirige ainda fala com a senha velha), nem duas vezes ao
  # mesmo tempo (update.sh no terminal e agent.sh no cron).
  local tem_cadeado=""
  # O update.sh de terminal já segura o `.update.lock` (#5052): um `flock -n`
  # num descritor novo falharia contra o próprio processo e a troca sairia calada.
  if [ -n "${TRAVA_PROPRIA:-}" ]; then :
  elif command -v flock >/dev/null 2>&1; then
    exec 8>"${dir}/.update.lock"
    flock -n 8 || { exec 8>&-; return 0; }
    tem_cadeado=1
  fi
  if [ -e "$marca" ]; then [ -n "$tem_cadeado" ] && exec 8>&-; return 0; fi

  local velho="${!chave}" novo=""
  novo="$(openssl rand -hex 32 2>/dev/null)" || novo=""
  if [ -z "$novo" ]; then
    [ -n "$tem_cadeado" ] && exec 8>&-
    c_ylw "$(t "⚠ não consegui gerar a senha nova das rotinas — tento de novo na próxima atualização.")"
    return 1
  fi

  step "$(t "Trocando a senha interna das rotinas (a antiga ficou no log do sistema)")"
  set_env_var "$envfile" "$chave" "$novo"
  export "${chave}=${novo}"
  if ! dc up -d >/dev/null 2>&1; then
    set_env_var "$envfile" "$chave" "$velho"
    export "${chave}=${velho}"
    dc up -d >/dev/null 2>&1 || true
    [ -n "$tem_cadeado" ] && exec 8>&-
    c_ylw "$(t "⚠ não consegui reiniciar o app com a senha nova — mantive a antiga e tento de novo na próxima atualização.")"
    return 1
  fi
  wait_app_healthy 20 3 >/dev/null \
    || c_ylw "$(t "⚠ o app ainda não respondeu depois da troca — a senha nova já está no .env e segue valendo.")"
  gravar_cabecalho_do_cron "${dir}/.env.cron-drain" "$novo" || true
  : > "$marca" 2>/dev/null || true
  [ -n "$tem_cadeado" ] && exec 8>&-
  SEGREDO_DO_CRON_TROCADO=1

  c_grn "$(t "✓ senha interna das rotinas trocada — a que ficou gravada no log do sistema não abre mais nada")"
  c_ylw "$(t "  Recomendado (não obrigatório): apagar os logs antigos, onde a senha velha aparece.")"
  c_ylw "$(t "  Numa VPS Ubuntu/Debian, como root:")"
  c_ylw "    sudo truncate -s 0 /var/log/syslog && sudo rm -f /var/log/syslog.*"
  c_ylw "    sudo journalctl --rotate && sudo journalctl --vacuum-time=1s"
  return 0
}

# ── Janela de manutenção da atualização: configurável (#4334) ────────────────
#
# O pedido da #4334: quem opera em horário comercial não quer a instalação ~5
# minutos em manutenção no meio do expediente (clique 09:01, início 09:05, fim
# 09:10). O primeiro desenho deste PR abria a janela mudando o HORÁRIO DA LINHA
# do cron do agente — e o mantenedor recusou com a medição na mão: no `agent.sh`
# a MESMA rodada manda o heartbeat ao painel e vigia a volta depois de uma
# atualização (seção 3, #2757). Fora da janela, as duas paravam junto.
#
# A janela daqui segura SÓ a execução do pedido de atualização, dentro do
# `agent.sh` (seção 4). O cron do agente continua `*/5 * * * *` — `install.sh` e
# `update.sh` gravam a linha de sempre, e `setup_update_agent_cron` nem lê esta
# variável —, então o batimento e a vigília seguem rodando o dia inteiro.
#
# Sintaxe: os CINCO campos do cron (minuto hora dia mês dia-da-semana), os
# mesmos que quem já mexe em crontab conhece. A janela é de HORÁRIO, então os
# três últimos têm de ser `*`: o cron da VPS casa dia-do-mês E dia-da-semana com
# OU (regra do vixie-cron), e reproduzir essa regra aqui seria uma segunda
# semântica com o mesmo nome — o tipo de divergência que só aparece de madrugada
# na VPS de quem configurou. Recusar é mais honesto que adivinhar.
#
# Ausente ou vazia = sem janela = o comportamento de hoje, byte a byte: executa
# assim que o app pede. Valor inválido = aviso em voz alta (no
# `.update-agent.log`) e janela ABERTA, que é o de hoje: um erro de digitação
# não pode deixar a instalação sem atualização para sempre, e o aviso diz
# exatamente o que corrigir.
#
# O relógio da janela é o de parede do fuso `SYSTEM_UPDATE_WINDOW_TZ` (IANA),
# `America/Sao_Paulo` quando ausente — nunca o fuso do sistema, que numa VPS
# nova costuma ser UTC e deslocaria a janela em 3 horas sem ninguém ver. Quem
# confere: `TZ=America/Sao_Paulo date`. Fuso desconhecido pelo `date` vira UTC
# (é o `date`, não esta função, quem decide), então escreva o nome IANA exato.
SYSTEM_UPDATE_WINDOW_PADRAO=''
SYSTEM_UPDATE_WINDOW_TZ_PADRAO='America/Sao_Paulo'

# O `date` no fuso da janela, numa chamada só (o formato vem de quem chama).
_date_da_janela() { TZ="${SYSTEM_UPDATE_WINDOW_TZ:-$SYSTEM_UPDATE_WINDOW_TZ_PADRAO}" date "$@"; }

# _item_cron <item> <min> <max> — analisa UM item de campo cron (`*`, `7`,
# `2-5`, e o `/passo` opcional em qualquer um dos três) e deixa o resultado em
# _CRON_INI/_CRON_FIM/_CRON_PASSO. Devolve 1 se o item não servir.
_item_cron() {
  local item="${1-}" min="$2" max="$3" passo="" n
  case "$item" in
    */) return 1 ;;
    */*) passo="${item#*/}"; item="${item%%/*}" ;;
  esac
  case "$item" in
    '*') _CRON_INI="$min"; _CRON_FIM="$max" ;;
    *-*) _CRON_INI="${item%%-*}"; _CRON_FIM="${item#*-}" ;;
    *)   _CRON_INI="$item";     _CRON_FIM="$item" ;;
  esac
  _CRON_PASSO="${passo:-1}"
  # Numérico E não vazio nos três: `case` com `[!0-9]` sozinho deixa passar o
  # vazio (nenhum caractere viola a classe), e a aritmética seguinte viraria
  # erro de sintaxe do bash — dentro do `agent.sh`, isso é o `set -e` matando a
  # rodada inteira, não uma recusa.
  for n in "$_CRON_INI" "$_CRON_FIM" "$_CRON_PASSO"; do
    [ -n "$n" ] || return 1
    case "$n" in *[!0123456789]*) return 1 ;; esac
  done
  # `10#` porque zero à esquerda é octal para a aritmética do bash: `08` sem
  # isto é "valor inválido" e a janela aberta às 8h nunca casaria.
  _CRON_INI=$((10#$_CRON_INI)); _CRON_FIM=$((10#$_CRON_FIM)); _CRON_PASSO=$((10#$_CRON_PASSO))
  [ "$_CRON_PASSO" -ge 1 ] || return 1
  [ "$_CRON_INI" -ge "$min" ] && [ "$_CRON_FIM" -le "$max" ] || return 1
  [ "$_CRON_INI" -le "$_CRON_FIM" ] || return 1
  return 0
}

# _campo_cron_valido <campo> <min> <max> — o campo inteiro (lista separada por
# vírgula) serve? É a régua de CONFIGURAÇÃO, e ela é mais dura que a de
# casamento de propósito: campo malformado que passasse daqui nunca casaria, a
# janela nunca abriria, e a instalação ficaria sem atualização para sempre, em
# silêncio — o pior desfecho desta feature.
_campo_cron_valido() {
  local campo="${1-}" min="$2" max="$3" item
  local -a itens=()
  # Bash read drops the empty item after a trailing comma.
  case "$campo" in ''|*,) return 1 ;; esac
  IFS=',' read -r -a itens <<<"$campo" || return 1
  [ "${#itens[@]}" -ge 1 ] || return 1
  for item in "${itens[@]}"; do
    _item_cron "$item" "$min" "$max" || return 1
  done
  return 0
}

# _campo_cron_casa <campo> <valor> <min> <max> — o valor está coberto pelo campo?
_campo_cron_casa() {
  local campo="${1-}" valor="$2" min="$3" max="$4" item i
  local -a itens=()
  [ -n "$campo" ] || return 1
  IFS=',' read -r -a itens <<<"$campo" || return 1
  for item in "${itens[@]}"; do
    _item_cron "$item" "$min" "$max" || return 1
    i="$_CRON_INI"
    while [ "$i" -le "$_CRON_FIM" ]; do
      [ "$i" -eq "$valor" ] && return 0
      i=$((i + _CRON_PASSO))
    done
  done
  return 1
}

# Puro (sem `date`, sem aviso, sem tocar em disco): imprime a janela
# normalizada — cinco campos com UM espaço entre eles — e devolve 0; devolve 1
# SEM IMPRIMIR NADA quando o valor não serve. O silêncio é o contrato: quem
# chama usa o comportamento de hoje, nunca o valor recusado.
janela_normalizada() {  # janela_normalizada <valor>
  local valor="${1-}" campo saida=""
  local -a campos=()

  # Quebra de linha (e CR, o que sobra de um `.env` editado no Windows) FORA
  # antes de tudo: o valor não vira mais linha de crontab, então não há injeção
  # a temer — mas um `\n` no meio de um campo só produziria uma recusa ilegível,
  # e é mais barato recusar pelo motivo óbvio.
  case "$valor" in
    '' | *$'\n'* | *$'\r'*) return 1 ;;
  esac

  # Separa por branco e exige CINCO campos. `read -a` colapsa espaço/tab
  # repetidos, e o normalizado sai com UM espaço entre campos.
  IFS=$' \t' read -r -a campos <<<"$valor" || true
  [ "${#campos[@]}" -eq 5 ] || return 1

  # Alfabeto do cron e SÓ ele: dígitos, `*`, `,`, `-` e `/`. Qualquer outro
  # caractere (`;`, crase, `$`, aspas) recusa o valor inteiro — este campo vem
  # de um arquivo que qualquer um edita, e não é lugar de expressão de shell.
  for campo in "${campos[@]}"; do
    case "$campo" in
      *[!0123456789*,/-]*) return 1 ;;
    esac
    [ -n "$saida" ] && saida="$saida "
    saida="$saida$campo"
  done

  IFS=' ' read -r -a campos <<<"$saida"
  # Minuto (0-59) e hora (0-23): as duas que a janela usa, validadas por
  # inteiro — é o que impede `25:00` ou `*/0` de virarem janela que nunca abre.
  _campo_cron_valido "${campos[0]}" 0 59 || return 1
  # O agente roda nos minutos múltiplos de 5 (`*/5`). Um campo de minuto que
  # não cobre nenhum deles (`1`, `3-4`) é válido para o cron e é uma janela que
  # NUNCA abre aqui: o pedido esperaria para sempre, em silêncio. Recusar.
  local m multiplo_de_5=""
  for ((m = 0; m < 60; m += 5)); do
    _campo_cron_casa "${campos[0]}" "$m" 0 59 && { multiplo_de_5=1; break; }
  done
  [ -n "$multiplo_de_5" ] || return 1
  _campo_cron_valido "${campos[1]}" 0 23 || return 1
  # Dia, mês e dia-da-semana: só `*`. Está explicado no comentário do bloco.
  for campo in "${campos[@]:2}"; do
    [ "$campo" = '*' ] || return 1
  done

  printf '%s\n' "$saida"
}

# Puro: a janela (já normalizada) cobre o minuto e a hora dados? 0 = dentro.
janela_contem() {  # janela_contem <expressao> <minuto> <hora>
  local expressao="${1-}" minuto="${2-}" hora="${3-}"
  local -a campos=()
  case "$minuto$hora" in '' | *[!0123456789]*) return 1 ;; esac
  IFS=' ' read -r -a campos <<<"$expressao" || return 1
  [ "${#campos[@]}" -eq 5 ] || return 1
  _campo_cron_casa "${campos[0]}" "$((10#$minuto))" 0 59 || return 1
  _campo_cron_casa "${campos[1]}" "$((10#$hora))" 0 23 || return 1
  return 0
}

# A pergunta do `agent.sh` (seção 4): posso executar o pedido AGORA?
#   0 = pode (sem janela, ou dentro dela);
#   1 = fora da janela — anuncia, vigia, NÃO executa;
#   2 = valor recusado — avisa e executa, que é o comportamento de hoje.
# Um único `date`: duas chamadas seguidas podem cair em minutos diferentes (o
# relógio vira entre elas) e a janela seria lida com a hora de um e o minuto do
# outro — justo na virada da janela, que é quando isso importa.
janela_aberta() {  # janela_aberta [valor]
  local bruto="${1-}" normalizada="" hora minuto agora
  [ -n "$bruto" ] || return 0
  janela_normalizada "$bruto" >/dev/null 2>&1 || return 2
  normalizada="$(janela_normalizada "$bruto")" || return 2
  agora="$(_date_da_janela +%H:%M)"
  hora="${agora%%:*}"; minuto="${agora##*:}"
  if janela_contem "$normalizada" "$minuto" "$hora"; then return 0; fi
  return 1
}

# Puro: motivo agregado para o pedido NÃO executar agora (#5562). A janela
# fechada tem precedência; dentro dela, vale o motivo que o app mediu (uso
# recente, atendimento em andamento, dados indisponíveis). Vazio = pode rodar.
motivo_de_espera_atualizacao() {  # motivo_de_espera_atualizacao <janela_rc> <motivo_do_app>
  local janela_rc="${1-}" motivo="${2-}"
  case "$motivo" in '' | null | nenhum) motivo='' ;; esac
  if [ "$janela_rc" = 1 ]; then
    printf 'fora_da_janela\n'
    return 0
  fi
  if [ -n "$motivo" ]; then printf '%s\n' "$motivo"; fi
  return 0
}

# Puro: quantos minutos faltam, a partir de <hora>:<minuto>, para a próxima
# rodada do agente (minuto múltiplo de 5) DENTRO da janela já normalizada.
# Imprime 1..1440; devolve 1 se não houver nenhuma num dia (não acontece com
# janela que passou pela `janela_normalizada`).
# ponytail: minutos de parede, sem horário de verão (o Brasil não tem desde
# 2019); num fuso com DST a hora prevista erra 1h na noite da troca.
janela_minutos_ate_abrir() {  # janela_minutos_ate_abrir <expressao> <minuto> <hora>
  local expressao="${1-}" agora k c
  case "${2-}${3-}" in '' | *[!0123456789]*) return 1 ;; esac
  agora=$((10#$3 * 60 + 10#$2))
  for ((k = 5 - agora % 5; k <= 1440; k += 5)); do
    c=$(((agora + k) % 1440))
    if janela_contem "$expressao" "$((c % 60))" "$((c / 60))"; then
      printf '%s\n' "$k"
      return 0
    fi
  done
  return 1
}

# Quando o pedido que espera vai rodar: o epoch (segundos, UTC) da próxima
# rodada do agente dentro da janela. É o que o `agent.sh` conta ao painel
# (`run_scheduled`), para a tela dizer "agendada para 02h00" e a cerca das
# extensões saber que o pedido segue de pé (#4334). Devolve 1 sem imprimir
# quando o valor não serve.
janela_proxima_abertura() {  # janela_proxima_abertura <valor>
  local normalizada hora minuto segundo epoch k
  normalizada="$(janela_normalizada "${1-}")" || return 1
  read -r hora minuto segundo epoch <<<"$(_date_da_janela '+%H %M %S %s')" || return 1
  k="$(janela_minutos_ate_abrir "$normalizada" "$minuto" "$hora")" || return 1
  printf '%s\n' "$((epoch - 10#$segundo + k * 60))"
}

# Ativa (idempotente) o cron do agente de atualização: a cada 5 minutos ele
# avisa o app da versão instalada e, se alguém clicou em "Atualizar agora" na
# tela, roda o update.sh sozinho — dentro da janela de manutenção, quando o
# `.env` tem `SYSTEM_UPDATE_WINDOW` (a janela é decidida no `agent.sh`, não
# aqui: o passo desta linha não muda nunca; #4334). É o que faz o botão da tela
# existir de verdade — sem cron, a tela mostra "atualização automática
# indisponível" pra sempre. Chamada por install.sh e update.sh (bloco 7) —
# re-rodar não duplica a linha do crontab.
setup_update_agent_cron() {
  command -v crontab >/dev/null 2>&1 || { c_ylw "$(t "⚠ 'crontab' não encontrado — o botão de atualizar pela tela não vai funcionar.")"; return 0; }
  local secret="${INTERNAL_CRON_SECRET:-${INTERNAL_SECRET:-}}"
  [ -n "$secret" ] || { c_ylw "$(t "⚠ falta INTERNAL_SECRET — não ativei o agente de atualização.")"; return 0; }
  [ -n "${NEXT_PUBLIC_APP_URL:-}" ] || { c_ylw "$(t "⚠ falta NEXT_PUBLIC_APP_URL — não ativei o agente de atualização.")"; return 0; }

  # `cd` explícito: o agent.sh chama enter_project(), que acha o projeto pelo
  # DIRETÓRIO CORRENTE. No cron o CWD é o home do dono do crontab — sem o cd,
  # a linha só funciona por acidente (instalação padrão em /root/deskcommcrm) e
  # morre calada a cada 5 minutos em qualquer REPO_DIR customizado ou /opt.
  # A assinatura legada inclui o PROJECT_DIR: é o que distingue a linha desta
  # instalação da linha de uma vizinha, que roda o mesmo agent.sh em outra pasta.
  local legado="cd ${PROJECT_DIR} && bash hostgator-setup-kit/agent.sh"
  local marcador; marcador="$(cron_tag agent)"
  local cron_line="*/5 * * * * ${legado} >/dev/null 2>&1 ${marcador}"
  # Mesmo motivo do drain acima, e é por isso que o conserto é nos DOIS: a
  # primeira instalação passa pelos dois blocos na mesma rodada.
  ( { crontab -l 2>/dev/null || true; } | cron_merge "$marcador" "$legado" "$cron_line" ) | crontab -
  c_grn "$(t "✓ atualização pela tela ativa (agente a cada 5 minutos)")"
}

# Garante a chave de cifra dos segredos (webhooks/Nuvemshop) e a semeia no
# banco (private.app_secrets, migration 0041). Idempotente: reusa a chave do
# .env se existir (trocá-la invalidaria dados já cifrados); gera se ausente e
# appenda ao .env. Chamada por install.sh e update.sh APÓS aplicar o baseline.
ensure_encryption_key() {
  local envfile="${1:-.env}"
  local key="${NUVEMSHOP_OAUTH_ENCRYPTION_KEY:-}"
  if [ -z "$key" ] && [ -f "$envfile" ]; then
    key="$(grep -E '^NUVEMSHOP_OAUTH_ENCRYPTION_KEY=' "$envfile" | head -1 | cut -d= -f2- | tr -d "'\"" || true)"
  fi
  if [ -z "$key" ]; then
    key="$(openssl rand -hex 32)"
    printf '\nNUVEMSHOP_OAUTH_ENCRYPTION_KEY=%s\n' "$key" >> "$envfile"
    c_grn "$(t "✓ chave de cifra dos segredos gerada e gravada no .env")"
  fi
  export NUVEMSHOP_OAUTH_ENCRYPTION_KEY="$key"

  # Semeia no banco — é de lá que as funções de cifra leem (Supabase não
  # permite configurar a chave via parâmetro de banco).
  psql_run -c "insert into private.app_secrets (name, value) values ('nuvemshop_oauth_key', '${key}') on conflict (name) do update set value = excluded.value, updated_at = now();" \
    >/dev/null 2>&1 \
    && c_grn "$(t "✓ chave de cifra ativa no banco (segredos de webhook são guardados cifrados)")" \
    || c_ylw "$(t "⚠ não consegui semear a chave de cifra no banco — segredos de webhook não poderão ser salvos até rodar update.sh de novo.")"

  # ── Chave do CPF (#2522) ───────────────────────────────────────────────────
  # `encrypt_cpf`/`decrypt_cpf` (migration 0597) leem `private.app_secrets`
  # na linha `cpf_key`. SEM esta linha toda gravação de contato COM CPF cai na
  # degradação: o contato é salvo sem CPF e a busca por CPF não acha ninguém —
  # exatamente o problema que o reportante do #2522 descreveu.
  local cpf="${CPF_ENCRYPTION_KEY:-}"
  if [ -z "$cpf" ] && [ -f "$envfile" ]; then
    cpf="$(grep -E '^CPF_ENCRYPTION_KEY=' "$envfile" | head -1 | cut -d= -f2- | tr -d "'\"" || true)"
  fi
  if [ -z "$cpf" ]; then
    cpf="$(openssl rand -base64 32)"
    printf '\nCPF_ENCRYPTION_KEY=%s\n' "$cpf" >> "$envfile"
    c_grn "$(t "✓ chave de cifra do CPF gerada e gravada no .env")"
  fi
  export CPF_ENCRYPTION_KEY="$cpf"

  psql_run -c "insert into private.app_secrets (name, value) values ('cpf_key', '${cpf}') on conflict (name) do update set value = excluded.value, updated_at = now();" \
    >/dev/null 2>&1 \
    && c_grn "$(t "✓ chave de cifra do CPF ativa no banco (contato com CPF é salvo cifrado)")" \
    || c_ylw "$(t "⚠ não consegui semear a chave de cifra do CPF no banco — o contato será salvo sem CPF até rodar update.sh de novo.")"
}

# ── A ÚLTIMA RELEASE ESTÁVEL PUBLICADA ──────────────────────────────────────
#
# ⚠️ TAG EXISTIR NÃO É RELEASE PUBLICADA, e confundir as duas instala código
# que ninguém lançou.
#
# Caso real (2026-09-13): `v1.20.0` existe como tag annotated criada À MÃO no
# repositório oficial — a mensagem da própria tag registra que o CI recusou
# criá-la — enquanto `/releases/latest` continuava devolvendo `v1.19.0`.
# `git tag -l 'v*' --sort=-v:refname | head -1`, que era o que este kit usava,
# responde "v1.20.0" e manda todo clone do mundo instalar um código sem
# release, sem changelog e sem os cinco checks obrigatórios da `main`.
#
# `/releases/latest` é a pergunta certa: a própria API do GitHub define esse
# endpoint como a última release que NÃO é draft e NÃO é prerelease — os dois
# filtros que queremos, aplicados na origem, sem precisar ordenar nada aqui.
#
# O repositório sai do `origin` (e não de uma constante) para que um fork com
# releases próprias funcione sem editar o kit; `DESKCOMM_RELEASES_LATEST_URL`
# troca o endereço inteiro quando é preciso.
#
# Devolve string VAZIA quando não dá para saber (sem rede, API fora, fork sem
# release). Vazio é "não sei" — e quem chama TEM de tratar isso como "não sei",
# nunca como "não há versão nova". Cair de volta para `git tag` aqui seria
# reintroduzir exatamente o defeito que esta função existe para matar.
ultima_release_estavel() {
  local origem slug url tag
  origem="$(git config --get remote.origin.url 2>/dev/null || true)"

  # Endereço explícito primeiro: é o caminho dos testes (um JSON local via
  # `file://`) e de quem opera um fork com releases num lugar próprio.
  url="${DESKCOMM_RELEASES_LATEST_URL:-}"

  if [ -z "$url" ]; then
    case "$origem" in
      https://github.com/*|http://github.com/*|git@github.com:*)
        slug="$(printf '%s' "$origem" \
          | sed -E 's#^git@github\.com:#https://github.com/#; s#\.git$##; s#^https?://[^/]+/##')"
        url="https://api.github.com/repos/${slug}/releases/latest"
        ;;
      *)
        # Origin FORA do GitHub (espelho, caminho local): ali não existe API de
        # release, e a maior tag é a única resposta que existe — o mesmo que o
        # kit fazia antes. Toda instalação real clona do GitHub (install.sh) e
        # nunca cai aqui; quem cai é o repositório descartável dos testes.
        git tag -l 'v*' --sort=-v:refname | head -1
        return 0
        ;;
    esac
  fi

  # `-f` faz o curl falhar em 404 (repo sem release nenhuma) em vez de devolver
  # o corpo de erro, que o sed abaixo interpretaria como ausência de tag_name.
  tag="$(curl -fsSL --max-time 20 -H 'Accept: application/vnd.github+json' "$url" 2>/dev/null \
    | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -1)"

  # Sem jq de propósito: o kit não pode exigir jq numa VPS de cliente. O
  # `tag_name` é o primeiro campo desse formato no JSON de uma release e não
  # contém aspas, então o sed é suficiente — e a validação abaixo recusa
  # qualquer coisa que não tenha cara de versão, em vez de confiar no parse.
  case "$tag" in
    v[0-9]*) printf '%s\n' "$tag" ;;
    *) printf '' ;;
  esac
}


# ── Espaço em disco, retenção de backup e poda de imagens (#4837) ──────────
# Vivem AQUI, e não num arquivo próprio, porque o `_common.sh` é o único do kit
# que todo mundo carrega com `source` DURO — e os fixtures da suíte copiam uma
# lista fixa de arquivos do kit. Um módulo novo teria de entrar nessa lista em
# cada fixture, e esquecer um deles não dá um vermelho que fale de espaço: dá a
# atualização morrendo na linha do `source`, com vinte e tantos casos dizendo
# "a atualização não explicou nada" (o mesmo tropeço já documentado em
# tests/shell/update-guard.test.sh sobre o manutencao.sh).
# ── Espaço em disco ─────────────────────────────────────────────────────────

espaco_livre_kb() {  # espaco_livre_kb <diretório> → KB livres (rc 1 se não mediu)
  local dir="${1:-.}" kb
  # `-P` é POSIX: sem quebrar a linha em nomes longos de sistema de arquivos, que
  # é o que faz o `awk NR==2` ler a linha errada e devolver lixo. `-k` fixa a
  # unidade em KB — a conta daqui é toda em KB, sem parsear "1,2G".
  kb="$(df -Pk -- "$dir" 2>/dev/null | awk 'NR==2 { print $4 }')"
  case "$kb" in ''|*[!0-9]*) return 1 ;; esac
  printf '%s' "$kb"
}

kb_em_gb() {  # kb_em_gb <KB> → "12,3 GB" (texto para o operador)
  awk -v kb="${1:-0}" 'BEGIN { printf "%.1f GB", kb / 1048576 }'
}

tamanho_do_ultimo_backup_kb() {  # tamanho_do_ultimo_backup_kb <dir> → KB
  # O backup desta atualização é do tamanho do último que deu certo; medir o
  # mais recente de cada tipo é a estimativa mais barata e mais fiel que existe.
  local dir="${1:-}" glob f total=0
  [ -n "$dir" ] || { printf '0'; return 0; }
  for glob in 'db-*.sql.gz' 'waha-*.tgz' 'storage-*.tgz'; do
    # SC2086 é proposital: o glob tem de ser expandido pelo shell.
    # shellcheck disable=SC2086
    f="$(ls -1t -- "$dir"/$glob 2>/dev/null | head -n 1)"
    [ -n "$f" ] || continue
    total=$(( total + $(stat -c %s -- "$f" 2>/dev/null || printf 0) / 1024 ))
  done
  printf '%s' "$total"
}

tamanho_das_imagens_em_uso_kb() {  # soma o tamanho das imagens desta instalação
  local img bytes soma=0
  for img in "${APP_IMAGE:-}" "${WORKER_IMAGE:-}" "${SCHEDULER_IMAGE:-}" "${VOICE_AGENT_IMAGE:-}" "${TRABALHADORES_IMAGE:-}"; do
    [ -n "$img" ] || continue
    bytes="$(docker image inspect --format '{{.Size}}' "$img" 2>/dev/null | head -n 1)"
    case "$bytes" in ''|*[!0-9]*) continue ;; esac
    soma=$(( soma + bytes / 1024 ))
  done
  printf '%s' "$soma"
}

espaco_necessario_kb() {  # → KB que a atualização precisa ter livres
  # O piso é o chamado de última hora: quando `docker image inspect` não
  # responde (daemon parado, imagem ainda não baixada), não há o que medir, e
  # 1 GB é o mínimo para um pull não deixar o disco zerado no meio. Com medição,
  # a conta das imagens + backup domina o piso em toda instalação real.
  local piso_mb="${DESKCOMM_ESPACO_MINIMO_MB:-1024}" imagens backups medido
  case "$piso_mb" in ''|*[!0-9]*) piso_mb=1024 ;; esac
  imagens="$(tamanho_das_imagens_em_uso_kb)"
  backups="$(tamanho_do_ultimo_backup_kb "${BACKUP_DIR:-${PROJECT_DIR:-.}/backups}")"
  # O pull grava as camadas novas ANTES de as antigas perderem a referência, e o
  # backup desta atualização ocupa o mesmo que o anterior. Os 20% de folga
  # cobrem a diferença de compressão e o diretório temporário do Docker.
  medido=$(( (${imagens:-0} + ${backups:-0}) * 12 / 10 ))
  if [ "$medido" -gt $(( piso_mb * 1024 )) ]; then
    printf '%s' "$medido"
  else
    printf '%s' $(( piso_mb * 1024 ))
  fi
}

# Preenchidas por `checar_espaco_para_atualizacao` — o chamador formata a
# mensagem com os dois números, em vez de raparsar texto.
ESPACO_LIVRE_KB=""
ESPACO_NECESSARIO_KB=""

checar_espaco_para_atualizacao() {  # 0 = pode seguir; 1 = falta espaço
  local livre necessario
  ESPACO_LIVRE_KB=""; ESPACO_NECESSARIO_KB=""
  if ! livre="$(espaco_livre_kb "${PROJECT_DIR:-.}")"; then
    # Não conseguir medir NÃO é motivo para impedir a atualização: numa VPS com
    # `df` quebrado, recusar trocaria um risco por uma parada garantida — e o
    # pior caso da guarda é justamente virar ela mesma a falha.
    c_ylw "⚠ não consegui medir o espaço livre em disco (df falhou) — sigo sem a checagem de espaço."
    return 0
  fi
  necessario="$(espaco_necessario_kb)"
  ESPACO_LIVRE_KB="$livre"; ESPACO_NECESSARIO_KB="$necessario"
  [ "$livre" -ge "$necessario" ] || return 1
  return 0
}

mensagem_de_espaco_curto() {  # texto pronto para o `refuse` do update.sh
  local piso_mb="${DESKCOMM_ESPACO_MINIMO_MB:-1024}"
  case "$piso_mb" in ''|*[!0-9]*) piso_mb=1024 ;; esac
  cat <<EOF
Atualização NÃO começou — nada foi parado, nada foi baixado, e a versão atual segue no ar.
  Falta espaço em disco: há $(kb_em_gb "$ESPACO_LIVRE_KB") livres e esta atualização precisa de $(kb_em_gb "$ESPACO_NECESSARIO_KB").
  A conta é o maior entre o piso de ${piso_mb} MB (DESKCOMM_ESPACO_MINIMO_MB, no .env) e o tamanho das imagens em uso mais o do último backup, com 20% de folga.
  O que libera espaço sem apagar dado nenhum:
    docker system df                                  # quem está ocupando o disco
    docker image prune -f --filter "until=168h"       # só camadas sem tag, mais velhas que 7 dias
    bash hostgator-setup-kit/backup.sh --podar        # aplica a retenção dos backups agora
  NUNCA use "docker system prune --volumes": os volumes guardam o pareamento do WhatsApp e o banco.
  Aumentar o disco da VPS também resolve — a atualização continua exatamente daqui.
EOF
}

# ── Retenção de backup ──────────────────────────────────────────────────────

podar_backups() {  # podar_backups <diretório> <manter por tipo>
  local dir="${1:-}" manter="${2:-14}" glob total apagados=0 i
  local -a lista
  [ -n "$dir" ] || return 0
  case "$manter" in
    ''|*[!0-9]*) c_ylw "⚠ BACKUP_KEEP inválido ('$manter'): uso 14."; manter=14 ;;
  esac
  # ZERO não é política de retenção: apagaria o backup que a atualização acabou
  # de fazer, que é o único que importa se o banco quebrar agora. O piso é 1.
  [ "$manter" -ge 1 ] || manter=1
  for glob in 'db-*.sql.gz' 'waha-*.tgz' 'storage-*.tgz'; do
    lista=()
    mapfile -t lista < <(ls -1t -- "$dir"/$glob 2>/dev/null || true)
    total=${#lista[@]}
    [ "$total" -gt "$manter" ] || continue
    # `ls -1t` já vem do mais novo para o mais antigo: o que passa do limite é
    # o mais ANTIGO, e é ele que sai primeiro.
    for (( i = manter; i < total; i++ )); do
      if rm -f -- "${lista[$i]}"; then
        apagados=$(( apagados + 1 ))
        c_dim "  apagado: ${lista[$i]##*/}"
      else
        c_ylw "⚠ não consegui apagar ${lista[$i]##*/} — ele segue no disco"
      fi
    done
  done
  if [ "$apagados" -gt 0 ]; then
    c_grn "✓ backups antigos: $apagados apagado(s); mantendo os $manter mais recentes de cada tipo"
  fi
  return 0
}

# ── Poda de imagens ─────────────────────────────────────────────────────────

podar_imagens_nao_usadas() {  # nunca aborta: a atualização já deu certo quando roda
  if [ "${DESKCOMM_PODA_IMAGENS:-1}" != "1" ]; then
    c_dim "  (poda de imagens desligada: DESKCOMM_PODA_IMAGENS=0 no .env)"
    return 0
  fi
  # 1) Camadas soltas. `docker image prune` SEM `-a`: só o que já perdeu a tag.
  #    `until=168h` poupa o que uma atualização em voo acabou de baixar, e
  #    `dangling=true` explícito deixa registrado na saída o que foi alvo.
  #    NUNCA `prune -a`: ele leva embora a imagem da versão anterior, que é
  #    justamente para onde a volta automática precisa ir.
  if ! docker image prune -f --filter "dangling=true" --filter "until=168h" >/dev/null 2>&1; then
    c_ylw "⚠ a poda de camadas soltas não rodou (Docker ocupado?) — a atualização está concluída, siga com ela."
  fi
  podar_versoes_antigas_das_nossas_imagens || true
  return 0
}

podar_versoes_antigas_das_nossas_imagens() {
  # As imagens de terceiros (WAHA, Redis, Caddy, Supabase) NÃO entram: outra
  # pilha Docker na mesma VPS usa as mesmas tags, e o kit não é dono delas.
  local atual="${APP_IMAGE##*:}" anterior="" refs img usadas tag
  if [ -f "${PROJECT_DIR:-.}/.deskcomm-env-antes-do-update" ]; then
    # Lido pelo `load_env` do kit, não por `sed`: o snapshot vem no encoding de
    # `envq` (aspas, escapes), e cortar por `sed` deixava a aspa de fecho dentro
    # do nome da tag — o resultado era a versão da volta ser apagada.
    anterior="$(
      load_env "${PROJECT_DIR:-.}/.deskcomm-env-antes-do-update" >/dev/null 2>&1
      printf '%s' "${APP_IMAGE:-}"
    )"
    anterior="${anterior##*:}"
  fi
  # Contêiner parado também conta: `docker image rm` se recusaria a apagar (e
  # recusar é o certo — não se usa --force aqui de jeito nenhum). A lista evita
  # a tentativa e o aviso inútil no meio da saída da atualização.
  usadas="$(docker ps -a --format '{{.Image}}' 2>/dev/null || true)"
  for refs in "${IMG_APP:-}" "${IMG_WORKER:-}" "${IMG_SCHEDULER:-}" "${IMG_VOICE_AGENT:-}" "${IMG_TRABALHADORES:-}"; do
    [ -n "$refs" ] || continue
    docker image ls --format '{{.Repository}}:{{.Tag}}' "$refs" 2>/dev/null | while IFS= read -r img; do
      [ -n "$img" ] || continue
      tag="${img##*:}"
      # Só tag de versão. As nossas imagens são publicadas e gravadas no .env
      # SEM o `v` (update.sh: VERSAO_ALVO="${TARGET_TAG#v}"); o `v[0-9]*` fica
      # para tag escrita à mão. `stable`, `latest`, `local` e `<none>` são
      # canais móveis ou lixo de build: mexer neles muda o que o compose sobe.
      case "$tag" in
        v[0-9]*|[0-9]*.[0-9]*.[0-9]*) ;;
        *) continue ;;
      esac
      if [ "$tag" = "$atual" ] || [ "$tag" = "$anterior" ]; then continue; fi
      case " $usadas " in *" $img "*) continue ;; esac
      if docker image rm "$img" >/dev/null 2>&1; then
        c_dim "  imagem antiga removida: $img"
      fi
    done
  done
  return 0
}

