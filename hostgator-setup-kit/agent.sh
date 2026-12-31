#!/usr/bin/env bash
# Agente de atualização: roda por cron a cada 5 minutos no HOST.
#
# Ele NÃO recebe comandos do app — recebe um booleano. Anuncia a versão
# instalada, lê na resposta se alguém clicou em "Atualizar agora" na tela e, se
# sim, roda o update.sh da tag publicada. É o que mantém o CRM em container sem
# nenhum acesso ao Docker do host.
source "$(dirname "$0")/_common.sh"
enter_project

SECRET="${INTERNAL_CRON_SECRET:-${INTERNAL_SECRET:-}}"
[ -n "$SECRET" ] || exit 0
[ -n "${NEXT_PUBLIC_APP_URL:-}" ] || exit 0

API="${NEXT_PUBLIC_APP_URL}/api/v1/system/agent"
LOCK="${PROJECT_DIR}/.update.lock"
LOG="${PROJECT_DIR}/.update.log"
# Log PERSISTENTE (append) de falha de comunicação/execução — distinto do
# .update.log acima, que é sobrescrito a cada corrida do update.sh. Um POST que
# falha em silêncio é o pior modo de falha desta feature (o sintoma vira "o
# botão não aparece" e ninguém sabe por quê); tudo que não for 2xx (ou uma
# falha de comando que a gente escolheu não deixar matar o script) cai aqui.
ERRLOG="${PROJECT_DIR}/.update-agent.log"
# Estado mínimo da espera pela janela (#5562): run|motivo|vista_aberta|proxima_epoch|avisado|alvo.
# É o que permite saber que a janela passou sem iniciar e avisar UMA vez por pedido.
ESPERA_ARQ="${PROJECT_DIR}/.update-janela-espera"

# _common.sh liga `set -e -o pipefail`. Com pipefail, QUALQUER substituição de
# comando/pipe cujo status não seja explicitamente neutralizado mata o script
# ali mesmo, sem imprimir nada — pior ainda depois de responder ao app que vai
# executar (run "dispatched"): o agente morre, nunca reporta, e o run fica
# travado pra sempre (o índice único da migration 0090 recusa qualquer novo
# pedido). Regra seguida abaixo: NENHUMA substituição pode derrubar o script —
# ou o comando dentro dela já tem seu próprio "|| true"/"|| echo" (git
# describe/rev-parse), ou a atribuição inteira termina em "|| true" — e valor
# vazio resultante é sempre tratado explicitamente, nunca deixado para o `-e`
# decidir por nós.
log_err() {  # log_err <mensagem> — grava com timestamp, corta pra ~200 linhas
  printf '%s [agent] %s\n' "$(date -u +%FT%TZ)" "$1" >> "$ERRLOG" || true
  { tail -n 200 "$ERRLOG" > "${ERRLOG}.tmp" && mv "${ERRLOG}.tmp" "$ERRLOG"; } 2>/dev/null || true
}

# Antes de qualquer outra coisa: esta cópia do repo manda neste projeto Docker?
#
# Cedo de propósito — antes até de ANUNCIAR a versão. Uma cópia que não é a dona
# anunciaria a versão da árvore dela, e o app ofereceria "Atualizar agora" com
# base num número que não descreve o que está no ar.
recusar_projeto_de_outra_arvore log_err || exit 0

# A senha das rotinas que o log do sistema guardou (#1054) é trocada AQUI quando
# a atualização veio do botão da tela: o `update.sh` dirigido por um agent.sh
# não pode trocá-la (o agente que o dirige fala com a senha velha até o fim).
# Esta execução já é a do kit novo — o cron relê o arquivo a cada 5 minutos — e
# ainda não segura nenhuma atualização. Uma vez só: a marca em disco encerra.
# Depois da troca, `setup_event_log_drain_cron` reescreve a linha do crontab
# (numa instalação que atualizou por um update.sh antigo, ela ainda carrega a
# senha escrita) e o SECRET desta execução passa a ser o novo.
if [ ! -e "${PROJECT_DIR}/${MARCA_SEGREDO_DO_CRON_NOME}" ]; then
  if trocar_segredo_do_cron_vazado >/dev/null 2>&1; then
    if [ -n "${SEGREDO_DO_CRON_TROCADO:-}" ]; then
      setup_event_log_drain_cron >/dev/null 2>&1 || true
      log_err "troquei a senha interna das rotinas (a antiga ficou no log do sistema por versões anteriores do instalador). Recomendado: apagar os logs antigos — sudo truncate -s 0 /var/log/syslog && sudo rm -f /var/log/syslog.* && sudo journalctl --rotate && sudo journalctl --vacuum-time=1s"
    fi
  else
    log_err "não consegui trocar a senha interna das rotinas nesta execução — tento de novo na próxima"
  fi
  SECRET="${INTERNAL_CRON_SECRET:-${INTERNAL_SECRET:-}}"
fi

post() {  # post <json> → corpo da resposta em 2xx; VAZIO em qualquer falha
  # (quem chama, ex. o laço de retry do run_result, usa "saiu vazio" como sinal
  # de falha — por isso o corpo só é impresso no ramo de sucesso).
  local out http_code body
  out="$(curl -sS -X POST "$API" \
    -H "Authorization: Bearer ${SECRET}" \
    -H 'Content-Type: application/json' \
    --max-time 20 -d "$1" \
    -w $'\n%{http_code}' 2>&1)" || true
  http_code="${out##*$'\n'}"
  body="${out%$'\n'*}"
  case "$http_code" in
    2[0-9][0-9])
      printf '%s' "$body"
      ;;
    *)
      log_err "POST ${API} -> ${out}"
      ;;
  esac
}

# ── O run que ESTE host já tentou (Defeito 2 da #1897) ──────────────────────
#
# Quando o app está fora do ar durante as 12 tentativas de 10 s do run_result,
# o run fica `dispatched` do lado do app — e o heartbeat do ciclo seguinte
# (5 min) devolve o MESMO run, que este agente reexecutava para sempre: a mesma
# atualização, indefinidamente, com o update.sh rodando de novo a cada volta.
#
# A marca em disco quebra o laço. O run_id é anotado ANTES de chamar o
# update.sh e, ao lado, o desfecho calculado (status + log_tail já escapado)
# para reenvio. Run com id IGUAL não é reexecutado — só o recado é reenviado;
# run com id DIFERENTE segue o caminho normal e sobrescreve a marca.
#
# O arquivo tem três linhas, no mesmo idioma de escrita atômica da vigília
# (`vigia_armar`, _common.sh): linha 1 o run_id, linha 2 o status, linha 3 o
# corpo JSON do run_result. tmp + mv para que um cron que suba no meio nunca
# leia um arquivo pela metade — e nenhuma das três funções pode derrubar o
# agente: quem escreve aqui está no caminho de um app fora do ar, em que o
# disco cheio é uma das causas possíveis.
RUN_TENTADO_ARQUIVO=".update-run-tentado"

run_tentado_gravar() {  # run_tentado_gravar <run_id> <status> <corpo json>
  local run="${1:-}" status="${2:-failed}" corpo="${3:-}" arq tmp
  [ -n "$run" ] || return 0
  arq="${PROJECT_DIR:?}/${RUN_TENTADO_ARQUIVO}"
  tmp="${arq}.tmp.$$"
  printf '%s\n%s\n%s\n' "$run" "$status" "$corpo" > "$tmp" 2>/dev/null || return 0
  mv "$tmp" "$arq" 2>/dev/null || return 0
  return 0
}

# A marca sai quando o desfecho alcançou o app (ou quando um run novo assume).
run_tentado_apagar() {
  rm -f "${PROJECT_DIR:?}/${RUN_TENTADO_ARQUIVO}" 2>/dev/null || true
  return 0
}

# Ecoa o run_id da marca, ou VAZIO (sem marca / marca ilegível).
run_tentado_id() {
  local arq="${PROJECT_DIR:?}/${RUN_TENTADO_ARQUIVO}" id
  [ -f "$arq" ] || return 0
  id="$(sed -n '1p' "$arq" 2>/dev/null || true)"
  printf '%s' "$id"
  return 0
}

# Ecoa o corpo do run_result guardado, ou VAZIO.
run_tentado_corpo() {
  local arq="${PROJECT_DIR:?}/${RUN_TENTADO_ARQUIVO}"
  [ -f "$arq" ] || return 0
  sed -n '3p' "$arq" 2>/dev/null || true
  return 0
}

# Reenvia o run_result guardado SEM reexecutar a atualização. Laço CURTO de
# propósito: o próximo ciclo do cron (5 min) repete com a marca ainda em disco,
# então insistir aqui os ~2 min do laço original só seguraria o cadeado à toa.
# Devolve 0 quando o app aceitou (corpo na resposta) e 1 quando não.
entregar_run_result_guardado() {  # <corpo json>
  local corpo="${1:-}" out tentativa
  [ -n "$corpo" ] || return 1
  for tentativa in 1 2 3; do
    out="$(post "$corpo")"
    if [ -n "$out" ]; then return 0; fi
    [ "$tentativa" = 3 ] || sleep 10
  done
  return 1
}

# A volta sozinha contada ao painel (#2757).
#
# O agente já fala com o app por esta rota (heartbeat e run_result); este é o
# terceiro recado, e existe porque a volta automática era invisível para quem
# usa a tela: o registro ficava só no `.update-agent.log` da VPS, e quem abria
# o painel via a versão mudar sem explicação. O corpo não leva comando nenhum —
# só o fato (de qual versão para qual, por quê) —, pela mesma regra do resto da
# rota: o que atravessa a fronteira é informação, nunca instrução.
#
# O recado leva o DESFECHO da volta (#3271), num campo próprio (`ok`). Sem ele
# o painel tratava igual a volta que terminou bem e a que falhou: a tela
# afirmava "está no ar agora" nos dois casos e ainda oferecia o botão de voltar
# apontando para a versão que já estava rodando. O motivo continua no `reason`
# (é o texto que quem lê entende), mas quem decide o desfecho é o campo: código
# 0 = a volta terminou; qualquer outro = não terminou.
#
# Falha aqui NÃO derruba nada: a volta já aconteceu, e o pior desfecho de um
# aviso que não passa é o `.update-agent.log` de sempre.
avisar_volta_no_painel() {  # avisar_volta_no_painel <para onde voltou> <versão que não respondeu> <falhas> <rc da volta>
  local para="${1:-}" falhou="${2:-}" falhas="${3:-}" rc="${4:-0}" ok motivo corpo
  [ -n "$para" ] || return 0
  motivo="o site não respondeu em ${falhas:-2} healthchecks seguidos logo depois da atualização"
  if [ "${rc:-0}" = "0" ]; then
    ok="true"
  else
    ok="false"
    motivo="$motivo (a volta terminou com código $rc)"
  fi
  corpo="{\"kind\":\"rollback\",\"returned_to\":\"$(esc "$para")\",\"failed_version\":\"$(esc "$falhou")\",\"ok\":$ok,\"reason\":\"$(esc "$motivo")\"}"
  post "$corpo" >/dev/null 2>&1 || true
  return 0
}

# A janela passou sem o pedido iniciar (#5562): manda o fato ao painel, que
# tenta o aviso no WhatsApp pelo canal configurado no `.env`. Como todo recado
# desta fronteira, só viaja informação (motivo agregado, versão e janela).
avisar_janela_perdida() {  # avisar_janela_perdida <motivo> <alvo> <janela>
  local motivo="${1:-}" alvo="${2:-}" janela="${3:-}" corpo out
  corpo="{\"kind\":\"update_window_missed\",\"run_id\":\"${RUN_ID}\",\"motivo\":\"$(esc "$motivo")\",\"to_version\":\"$(esc "$alvo")\",\"janela\":\"$(esc "$janela")\"}"
  out="$(post "$corpo")"
  [ -n "$out" ]
}

espera_gravar() {  # espera_gravar <run> <motivo> <vista> <proxima> <avisado> <alvo>
  local tmp="${ESPERA_ARQ}.tmp.$$"
  printf '%s|%s|%s|%s|%s|%s\n' "${1:-}" "${2:-}" "${3:-}" "${4:-}" "${5:-}" "${6:-}" > "$tmp" 2>/dev/null || return 0
  mv "$tmp" "$ESPERA_ARQ" 2>/dev/null || rm -f "$tmp" 2>/dev/null || true
}

json_field() {  # json_field <corpo> <campo> — sem jq, que pode não existir no VPS
  printf '%s' "$1" | tr ',' '\n' | grep -o "\"$2\":[^,}]*" | head -1 | cut -d: -f2- | tr -d '" '
}

# Não confunde o booleano JSON true com a string "true" ou outro valor.
json_bool_true() {
  printf '%s' "$1" | LC_ALL=C grep -E "\"$2\"[[:space:]]*:[[:space:]]*true([[:space:]]*[,}]|[[:space:]]*$)" >/dev/null
}

# Escapa texto pra caber dentro de uma string JSON, sem depender de jq:
# 1) remove controle C0 cru (0x00-0x08, 0x0B-0x0C, 0x0E-0x1F) e DEL — cobre
#    inclusive sequências ANSI (ESC=0x1B), que o PRÓPRIO update.sh emite via
#    c_grn/c_ylw/c_red e que por isso aparecem de verdade em log_tail, não só
#    em teoria; \t e \n ficam de fora do -d porque viram placeholder abaixo.
# 2) troca tab/newline reais por bytes-placeholder (0x02/0x01 — já removidos
#    do texto pelo passo 1, então não colidem com conteúdo real).
# 3) escapa barra invertida e aspas do conteúdo ORIGINAL (antes de reintroduzir
#    qualquer barra invertida nova).
# 4) troca os placeholders pelas sequências JSON de verdade (\t, \n) — via
#    tr/sed sobre o STREAM inteiro, nunca por registro (awk 'ORS=...' junta
#    quebras de linha com um separador acrescentado SEMPRE, inclusive depois
#    do último registro — isso inventava um "\n" a mais quando o texto não
#    termina em quebra de linha real, ex.: truncamento no meio de uma linha).
#
# `LC_ALL=C` em CADA estágio: sob locale UTF-8 (o padrão em Debian/Ubuntu,
# inclusive via cron), `tr`/`sed` validam a entrada como texto multibyte e
# ABORTAM com "Illegal byte sequence" ao encontrar um byte inválido — e byte
# inválido é exatamente o que sobra quando `head -c` corta no meio de um
# caractere UTF-8 (achado reproduzindo de propósito: o mesmo bug do item 1a,
# por uma porta que só aparece sob locale UTF-8 — funciona na máquina de quem
# testa em LC_ALL=C e morre na VPS do cliente, que roda UTF-8 por padrão). Com
# `LC_ALL=C`, essas ferramentas tratam a entrada como bytes crus: nunca
# validam multibyte, então nunca têm como abortar por sequência ilegal, em
# nenhum host.
esc() {
  printf '%s' "$1" \
    | LC_ALL=C tr -d '\000-\010\013\014\015\016-\037\177' \
    | LC_ALL=C tr '\t\n' '\002\001' \
    | LC_ALL=C sed 's/\\/\\\\/g; s/"/\\"/g' \
    | LC_ALL=C sed $'s/\002/\\\\t/g; s/\001/\\\\n/g'
}

# ── 1. Que versão está instalada e qual é a última publicada? ────────────────
FETCH_OK=1
git fetch --tags --quiet origin 2>/dev/null || FETCH_OK=0

CURRENT_TAG="$(git describe --tags --exact-match HEAD 2>/dev/null || true)"
CURRENT_SHA="$(git rev-parse --short HEAD 2>/dev/null || echo '?')"
# A AUTORIDADE é a release publicada, NUNCA a maior tag. Ver
# `ultima_release_estavel` em _common.sh para o caso real que obrigou a troca
# (v1.20.0 existia como tag manual, sem release — e a pergunta antiga mandava
# instalá-la). O `git fetch --tags` acima continua necessário: a API decide
# QUAL tag, o git fornece o CONTEÚDO dela (changelog, ancestralidade).
LATEST_TAG="$(ultima_release_estavel)" || true
# "A API não respondeu" é diferente de "não há release". Sem esta distinção o
# app leria o silêncio como boa notícia e diria "você está em dia" a uma
# instalação atrasada — o mesmo defeito que COMPARE_FAILED já evita do outro
# lado.
if [ -n "$LATEST_TAG" ]; then RELEASE_OK=1; else RELEASE_OK=0; fi

# Guardado ANTES de qualquer zeragem abaixo: "vi uma tag" e "não anunciei"
# são coisas diferentes. Sem isto, um fork sem NENHUMA tag `v*` chega ao app
# com a mesma combinação de uma instalação que já contém a última publicada
# (LATEST_TAG zerado, compare_failed=false) — e a tela não tem como saber se
# está à frente de uma release real ou se nunca houve release nenhuma.
if [ -n "$LATEST_TAG" ]; then HAS_KNOWN_RELEASE=true; else HAS_KNOWN_RELEASE=false; fi

if [ -n "$CURRENT_TAG" ]; then
  CURRENT="$CURRENT_TAG"; OFF_RELEASE=false
else
  CURRENT="$CURRENT_SHA";  OFF_RELEASE=true
fi

# The checkout still supplies release notes and update scripts; it does not
# identify containers. An old kit remains compatible, with explicit legacy
# status on the API, until this collector is installed alongside the agent.
RUNTIME_CONFIRMATION=null
RUNTIME_CONFIRMED=false
if [ -f "$(dirname "$0")/_runtime.sh" ]; then
  source "$(dirname "$0")/_runtime.sh"
  collect_runtime_confirmation
  if [ "$RUNTIME_CONFIRMED" = true ]; then
    CURRENT="v$RUNTIME_VERSION"; CURRENT_SHA="$RUNTIME_REVISION"
    CURRENT_TAG="$CURRENT"
    if [ "$RUNTIME_REVISION" = "$RUNTIME_BASE" ]; then OFF_RELEASE=false; else OFF_RELEASE=true; fi
  fi
fi

# Tag que já está CONTIDA no que roda aqui não é atualização — é retrocesso, e
# o update.sh recusa instalar (sem --force). Anunciá-la mesmo assim acenderia
# na tela um botão que o agente é obrigado a recusar depois: o mesmo teste de
# ancestralidade nas duas pontas é o que impede o app de prometer o que o host
# não vai cumprir. Sem tag anunciada, a tela diz que a instalação está à frente
# da versão publicada.
#
# Na dúvida (repositório raso que não deu pra completar), também NÃO anuncia:
# oferecer o botão seria oferecer o que o update.sh vai recusar do outro lado.
#
# Mas "não anunciei" e "não existe versão nova" são coisas DIFERENTES, e o app
# não tem como distinguir uma da outra olhando um campo vazio — ele leria o
# silêncio como boa notícia e diria "você está em dia" a uma instalação
# atrasada. Por isso o "não sei" viaja explícito no heartbeat.
COMPARE_FAILED=false
if [ -n "$LATEST_TAG" ]; then
  if [ "$RUNTIME_CONFIRMED" = true ]; then
    git merge-base --is-ancestor "$LATEST_TAG" "$RUNTIME_REVISION" 2>/dev/null && CONTIDA=0 || CONTIDA=$?
  elif [ "$RUNTIME_CONFIRMATION" != null ]; then
    CONTIDA=2
  else
    is_already_in_head "$LATEST_TAG" && CONTIDA=0 || CONTIDA=$?
  fi
  case "$CONTIDA" in 0|1) ;; *) CONTIDA=2 ;; esac
  [ "$CONTIDA" = 2 ] && COMPARE_FAILED=true
  [ "$CONTIDA" = 1 ] || LATEST_TAG=""   # 0 = retrocesso, 2 = não sei: nos dois, não anuncia
fi
# Sem nenhuma tag conhecida E sem ter conseguido buscar: também não dá para
# afirmar que não há versão nova — nem sabemos se existe alguma publicada.
[ -z "$LATEST_TAG" ] && [ "$FETCH_OK" = 0 ] && COMPARE_FAILED=true
# Idem quando quem não respondeu foi a API de releases: não sabemos se existe
# versão nova, e dizer que não existe seria mentir com cara de boa notícia.
[ -z "$LATEST_TAG" ] && [ "$RELEASE_OK" = 0 ] && COMPARE_FAILED=true

# ── A ETIQUETA PODE SAIR NA FRENTE DA IMAGEM ─────────────────────────────────
#
# MEDIDO em 2026-09-13: a tela ofereceu a "Nova versão · 1.17.16" enquanto a
# imagem dela ainda estava sendo construída — porque este agente decidia olhando
# SÓ a etiqueta no Git. São uns seis minutos entre uma coisa e outra.
#
# Antes da pausa dos serviços, clicar naquela janela era um susto: a atualização
# avisava "a versão ainda está publicando" e o sistema seguia no ar com a versão
# antiga. Agora o app é PARADO antes do banco e a volta usa o endereço da imagem
# NOVA. Sem imagem, ele não volta.
#
# ⚠️ E aqui o silêncio é ESCOLHIDO, ao contrário de todo o resto deste arquivo.
# Este bloco não acende `COMPARE_FAILED`: seria inventar um sinal falso, porque
# a comparação funcionou — o que falta é a imagem, não a resposta. E não há
# campo no batimento para "existe versão nova, mas ainda não dá para instalar".
# Ficar calado por alguns minutos é a escolha certa aqui e só aqui, por três
# razões: o estado é transitório, ele se cura sozinho na passada seguinte (5
# min), e a alternativa é um botão que derruba o sistema.
VEREDITO_IMAGEM=""
if [ -n "$LATEST_TAG" ] && [ "$LATEST_TAG" != "$CURRENT" ]; then
  VEREDITO_IMAGEM="$(veredito_da_imagem_do_app "${LATEST_TAG#v}" "${CURRENT_TAG#v}")" || VEREDITO_IMAGEM=""
  # Só `ausente` cala. `indisponivel` é "não consegui perguntar ao registro", e
  # nesse caso anunciar é o que preserva o comportamento de sempre — uma VPS com
  # saída de rede ruim não pode ficar sem atualização para sempre, em silêncio.
  if [ "$VEREDITO_IMAGEM" = "ausente" ]; then
    # Calar é transitório, mas calar sem rastro não é diagnóstico: a tela diz
    # "em dia" e o log não conta por quê. Uma linha aqui custa nada e responde
    # a pergunta que sempre volta ("por que não apareceu?").
    log_err "não anunciei a ${LATEST_TAG}: a sonda do app diz 'ausente' (a ${CURRENT_TAG} responde) — imagem do app não publicada"
    LATEST_TAG=""
  fi
  # ── E a release tem as QUATRO imagens? (#1955, critério 1) ──────────────
  # O veredito de cima olha SÓ a imagem do app. Um run de publicação que morre
  # no meio deixa a ETIQUETA publicada com o worker (ou o scheduler, ou a voz)
  # inexistente — e quem clica em "Atualizar" descobre no `up -d`, com o CRM
  # parado e o build local queimando a memória da VPS. Uma release sem todas
  # as imagens prontas não é oferecida: o silêncio aqui é transitório (a
  # próxima passada, 5 min, reavalia) e a alternativa é um botão que derruba
  # o sistema.
  # Só `incompleta` cala, pelo MESMO motivo do `ausente`: `indisponivel` é o
  # registro fora do ar, e uma VPS com rede ruim não pode ficar sem
  # atualização para sempre, em silêncio.
  if [ -n "$LATEST_TAG" ]; then
    # A lista sai do MESMO subshell que o veredito: `$(...)` roda num processo
    # filho, e IMAGENS_SEM_RESPOSTA preenchida lá dentro some ao voltar.
    R_IMAGENS="$(veredito_das_imagens_da_release "${LATEST_TAG#v}" "${CURRENT_TAG#v}"; printf '|%s' "${IMAGENS_SEM_RESPOSTA# }")"
    VEREDITO_IMAGENS="${R_IMAGENS%%|*}"
    SEM_RESPOSTA="${R_IMAGENS#*|}"
    if [ "$VEREDITO_IMAGENS" = "incompleta" ]; then
      # Só cai aqui quando alguma imagem está PROVADAMENTE ausente (a tag
      # instalada responde e a nova não). Falha de sonda já não chega como
      # `incompleta` — vira `indisponivel`, que anuncia.
      log_err "não anunciei a ${LATEST_TAG}: release incompleta — ${SEM_RESPOSTA}"
      LATEST_TAG=""
    fi
  fi
fi

CHANGELOG=""
if [ -n "$LATEST_TAG" ] && [ "$LATEST_TAG" != "$CURRENT" ]; then
  # Corta em 30000 bytes CRUS, não 60000: o teto do Zod (CHANGELOG_MAX_BYTES,
  # lib/system/changelog.ts) é 64000 e vale sobre a string JÁ ESCAPADA — cada
  # aspas/barra/tab/quebra de linha dobra de tamanho no esc() acima. Cortar
  # cru em 60000 dava só 6,7% de folga: um changelog técnico (trechos de
  # código, regex) passaria de 64000 escapado sem nunca bater 60000 cru, e o
  # HEARTBEAT INTEIRO morreria com 422 — sem short-circuit, isso morre calado.
  # 30000 cru garante ≤60000 escapado mesmo no pior caso (100% do texto
  # escapando 2x), com folga sobre o teto de 64000.
  # O corte deixou de ser cego. O `awk` para de imprimir AO IMPRIMIR o cabeçalho
  # da versão instalada — e o cabeçalho entra de propósito: é ele que prova ao
  # app que a faixa está completa. Isso encolhe o payload no caso comum (uma ou
  # duas versões de salto) em vez de subir o teto, que mataria o heartbeat
  # inteiro com 422, calado. O `head -c 30000` continua depois, como teto para o
  # salto grande. `index()` e não regex: o rótulo tem `[` e `]`, e escapar isso
  # em awk é onde se erra. Instalação fora de release (CURRENT é um SHA) nunca
  # casa, cai no arquivo inteiro cortado, e o app declara que não alcançou.
  # MANTENHA numa linha física só: `lib/release/cabe-na-tela.ts` lê o teto E o
  # `-v cur=` daqui por regex de linha única e EXPLODE se ela for quebrada. São
  # dois os leitores, com atores diferentes — o teste que cobra o AUTOR DO PR
  # (tests/unit/changelog-cabe-na-tela-da-vps.test.ts) e o que cobra a CASA
  # (pnpm release:acervo-cabe, fora de pull_request) —, mas a régua é uma só:
  # duas cópias do número seriam duas fontes da verdade, e a que envelhece é
  # sempre a cópia.
  CHANGELOG="$(git show "${LATEST_TAG}:CHANGELOG.md" 2>/dev/null | awk -v cur="## [${CURRENT#v}]" 'index($0, cur) == 1 { print; exit } { print }' | head -c 30000 || true)"
  # `head -c` corta em byte fixo, e o CHANGELOG tem emoji/acento multi-byte
  # (UTF-8) — um corte no meio de um caractere quebraria o JSON de um jeito
  # difícil de rastrear. `iconv -c` descarta o byte incompleto do final sem
  # depender do corte cair "certo". Guardado por `command -v`: se faltar no
  # host, pulamos a limpeza (o changelog fica como está, cru) em vez de o
  # changelog inteiro sumir em silêncio por causa de uma dependência ausente.
  if command -v iconv >/dev/null 2>&1; then
    CHANGELOG="$(printf '%s' "$CHANGELOG" | iconv -f UTF-8 -t UTF-8 -c 2>/dev/null || true)"
  fi
fi

# Cinto e suspensório: o "LC_ALL=C" acima já torna esc() incapaz de abortar
# por sequência inválida, mas a morte do agente é grave o bastante (run
# travado pra sempre) pra justificar a redundância explícita do "|| true".
# Pin pela metade: o app fixado numa versão e o worker/scheduler seguindo canal
# móvel. É o estado que a PRIMEIRA atualização de uma instalação legada deixa —
# medido em ensaio e na produção —, e o `update.sh` que o produz é o antigo, que
# não sabe avisar. Este agente é o único que roda DEPOIS dele já com o kit novo
# em disco (cron de 5 min, lido a cada execução), então é por aqui que a
# informação alcança quem parou na primeira e não voltou.
#
# Ele AVISA, não corrige. Gravar no `.env` de uma instalação alheia é mudança de
# comportamento e precisa de decisão de quem opera — não de um cron.
# Preenche a lacuna sozinho, e só a lacuna. O estado dura no máximo um ciclo de
# cron (5 min) em vez de durar até alguém rodar o update de novo — que era o que
# acontecia, porque a tela dizia "concluída" e ninguém volta.
PIN_CORRIGIDO="$(completar_pin_ausente .env)" || PIN_CORRIGIDO=""
[ -n "$PIN_CORRIGIDO" ] && log_err "fixei a versão de $PIN_CORRIGIDO no .env (estava sem versão fixa; usei a que já estava rodando)"

# O que sobra depois de corrigir: valor explícito em canal móvel, que é decisão
# do operador e não se toca. Aqui só se avisa.
PIN_FALTANDO="$(pin_incompleto .env)" || PIN_FALTANDO=""

# ── 2. Uma atualização por vez — e o cadeado cobre o agente INTEIRO (#2757) ─
# O `flock` protegia só o caminho de quem executa o pedido. A vigília do app
# logo abaixo TAMBÉM dispara uma atualização (a volta sozinha), então o
# cadeado passa a valer desde aqui: um segundo cron que suba enquanto este
# segura um update — ou uma volta — não sonda o app no meio da troca nem
# encosta nas marcas da vigília. `flock -n`: quem não pegou sai em silêncio,
# e o próximo ciclo (5 minutos) pega.
exec 9>"$LOCK"
flock -n 9 || exit 0
# #5052 — o `update.sh` chamado daqui é FILHO e herda este descritor, então a
# trava já é dele. Esta variável é o contrato explícito disso: o `update.sh` a
# lê e reaproveita o fd herdado em vez de abrir um novo, que faria o botão
# travar contra o próprio pai (o cadeado é da descrição de arquivo). Não muda
# nada do que se observa daqui: sem o cadeado, o agente segue saindo calado.
export DESKCOMM_UPDATE_LOCK_FD=9

# ── 3. O app caiu logo após uma atualização? (#2757) ───────────────────────
#
# O `update.sh` devolve os serviços em qualquer saída e o bloco lá embaixo
# devolve a IMAGEM quando o run termina com erro — mas os dois dependem de
# alguém ver a falha acontecer. Quando o app cai DEPOIS disso, quem mais
# precisa de saída é o dono com o painel em 502: o botão de voltar mora
# dentro do app que parou.
#
# Esta seção é a resposta, e ela roda ANTES do heartbeat de propósito: com o
# app fora do ar o POST não tem resposta, e o `|| exit 0` logo abaixo encerraria
# o agente — o cenário inteiro desta vigília. A marca que a autoriza nasce no
# `update.sh` (depois do backup e do checkout), e quem a encerra é a própria
# vigília: janela vencida ou volta prestes a ser disparada. Uma sonda boa só
# zera a contagem de falhas — a marca fica até a janela fechar.
DE_VOLTA="$(vigia_ler)" || DE_VOLTA=""
if [ -n "$DE_VOLTA" ]; then
  if app_esta_no_ar; then
    # Respondeu: a contagem recomeça. A marca segue de pé — é a janela de
    # validade (duas horas) que encerra a vigília, não um healthcheck bom.
    vigia_zerar
  else
    FALHAS="$(vigia_falhou)" || FALHAS=0
    log_err "o app não respondeu em $FALHAS de $VIGIA_FALHAS_SEGUIDAS healthchecks seguidos logo após a atualização — se continuar assim, volto para a $DE_VOLTA sozinho"
    if [ "${FALHAS:-0}" -ge "$VIGIA_FALHAS_SEGUIDAS" ]; then
      # A marca sai ANTES de rodar: UMA tentativa por vigília, sempre. Se a
      # volta falhar, o motivo fica no log para alguém ler — repetir sozinha
      # a cada 5 minutos viraria laço de atualização num app que não sobe
      # nem na versão anterior.
      vigia_encerrar
      # A versão que NÃO respondeu, lida ANTES da volta: depois do
      # `update.sh --to`, o código em disco já é o da versão anterior, e o
      # aviso do painel diria que a volta foi para ela mesma.
      VERSAO_QUE_FALHOU="$CURRENT"
      log_err "voltando sozinho para a $DE_VOLTA: o app ficou fora do ar em $FALHAS healthchecks seguidos logo após a atualização"
      set +e
      bash "$(dirname "$0")/update.sh" --to "$DE_VOLTA" --force >>"$LOG" 2>&1
      RC_VOLTA=$?
      set -e
      log_err "volta para a $DE_VOLTA terminou com código $RC_VOLTA — a saída completa está em .update.log"
      # A volta sozinha é a única troca de versão que ninguém pediu pela tela:
      # sem este aviso, quem abre o painel vê a versão mudar sem explicação (o
      # registro ficava só no `.update-agent.log` da VPS). O canal é o mesmo
      # que o agente já usa — ver `avisar_volta_no_painel`.
      avisar_volta_no_painel "$DE_VOLTA" "$VERSAO_QUE_FALHOU" "$FALHAS" "$RC_VOLTA"
      # O fim desta passada: seguir para um pedido de atualização (ou sondar
      # de novo) com o app no meio da troca só mistura as duas histórias. O
      # próximo ciclo volta a contar com tudo.
      exit 0
    fi
  fi
fi

BODY="{\"kind\":\"heartbeat\",\"supports_forced_update\":true,\"current_version\":\"${CURRENT}\",\"current_sha\":\"${CURRENT_SHA}\",\"off_release\":${OFF_RELEASE},\"latest_version\":\"${LATEST_TAG}\",\"compare_failed\":${COMPARE_FAILED},\"has_known_release\":${HAS_KNOWN_RELEASE},\"changelog\":\"$(esc "$CHANGELOG")\",\"runtime_confirmation\":$RUNTIME_CONFIRMATION}" || true

# Só no log do host, de propósito. Mandar isto no heartbeat seria inútil: o
# schema da rota é `z.object` sem `.strict()`, então o Zod DESCARTA chave
# desconhecida em silêncio — o campo viajaria e não chegaria a lugar nenhum,
# que é a definição de controle decorativo. Quando o app aprender o campo, aí
# ele entra no BODY junto.
if [ -n "$PIN_FALTANDO" ]; then
  log_err "a versão de $PIN_FALTANDO está solta (seguindo um canal, não uma versão fixa) — rode 'bash hostgator-setup-kit/update.sh' mais uma vez para fixar"
fi
RESP="$(post "$BODY")"

[ "$(json_field "$RESP" update_requested)" = "true" ] || {
  rm -f "$ESPERA_ARQ" 2>/dev/null || true
  exit 0
}
RUN_ID="$(json_field "$RESP" run_id)" || true
[ -n "$RUN_ID" ] || exit 0

# ── O mesmo run de novo? Então ele JÁ foi tentado por este host. ─────────────
#
# O app devolve o run enquanto ele estiver `dispatched`, e um run cujo
# run_result não chegou (app fora do ar nas 12 tentativas de 10 s) nunca sai
# desse estado: o próximo ciclo de 5 min receberia o MESMO id e reexecutaria a
# atualização — o laço do Defeito 2 da #1897. Com a marca do run tentado em
# disco, o id igual só reenvia o desfecho guardado; NÃO chama o update.sh.
# Id diferente é pedido novo: segue o caminho normal (e sobrescreve a marca
# logo antes de executar). Nada aqui decide por banco nem fecha run: o host
# não fala com o banco, só marca em disco e reporta pelo canal de sempre.
RUN_TENTADO_ID="$(run_tentado_id)" || RUN_TENTADO_ID=""
if [ -n "$RUN_TENTADO_ID" ] && [ "$RUN_TENTADO_ID" = "$RUN_ID" ]; then
  CORPO_GUARDADO="$(run_tentado_corpo)" || CORPO_GUARDADO=""
  if entregar_run_result_guardado "$CORPO_GUARDADO"; then
    run_tentado_apagar
    rm -f "$ESPERA_ARQ" 2>/dev/null || true
    log_err "run ${RUN_ID}: este host já executou a atualização e o desfecho não tinha chegado ao app — reenviei o resultado guardado e NÃO repeti a atualização"
  else
    log_err "run ${RUN_ID}: este host já executou a atualização e o app continua sem responder — NÃO repito a atualização; o recado é tentado de novo no próximo ciclo (5 min)"
  fi
  exit 0
fi

# Revalida também pedidos antigos. Força nunca usa o fallback legado sem
# observação: o helper pode ter sumido depois de o app aceitar o pedido.
FORCA_PEDIDA=""
json_bool_true "$RESP" force_requested && FORCA_PEDIDA=1
if { [ "$RUNTIME_CONFIRMATION" != null ] || [ -n "$FORCA_PEDIDA" ]; } &&
   { [ "$RUNTIME_CONFIRMATION" = null ] || ! runtime_can_install_release; }; then
  post "{\"kind\":\"run_result\",\"run_id\":\"${RUN_ID}\",\"status\":\"failed\",\"log_tail\":\"A execução está incompleta ou personalizada. Concilie e confirme os serviços antes de instalar imagens de uma release pública.\"}" >/dev/null || true
  exit 0
fi

# ── 4. Alguém pediu. Uma atualização por vez. ───────────────────────────────
# (o cadeado já está na mão desde a seção 2 — a vigência também dispara
# atualização, e as duas não podem correr ao mesmo tempo.)
report() { post "{\"kind\":\"run_progress\",\"run_id\":\"${RUN_ID}\",\"step\":\"$1\"}" >/dev/null; }

# ── 4.0 A janela de manutenção (#4334) ──────────────────────────────────────
#
# Esta é a ÚNICA coisa que a janela segura, e ela vem DEPOIS de tudo que precisa
# continuar vivo: o heartbeat já foi (o painel sabe da versão e de que há
# atualização esperando) e a vigília da volta já rodou na seção 3. O desenho
# anterior deste PR abria a janela no HORÁRIO DA LINHA do cron — e aí, fora da
# janela, batimento e vigília paravam junto, que é o que o mantenedor recusou:
# um app que cai às 6h05 depois de uma atualização das 5h55 ficava sem a volta
# automática até a madrugada seguinte.
#
# Fora da janela: anuncia e NÃO executa. O pedido segue de pé (o run continua em
# `dispatched`, a fonte de verdade do "há pedido?"), e o próximo ciclo — 5
# minutos, sempre — reavalia. Nada é perdido, nada precisa ser pedido de novo.
#
# A decisão é da `janela_aberta` (_common.sh): 0 = executa, 1 = fora da janela,
# 2 = valor recusado (avisa e executa, que é o de hoje). `|| JANELA_RC=$?` e não
# `JANELA_RC=$?` numa linha só: com `set -e`, um retorno != 0 mataria a rodada
# antes de qualquer decisão.
#
# Fora da janela, o agente também CONTA ao painel quando o pedido vai rodar
# (`run_scheduled`, a cada ciclo): é o que faz a tela dizer "agendada para
# 02h00" em vez de "perdi contato", e a cerca das extensões continuar de pé
# enquanto o pedido espera (#4334). Se o recado falhar, nada muda aqui — o
# pedido segue esperando a janela e o próximo ciclo conta de novo.
JANELA_RC=0
janela_aberta "${SYSTEM_UPDATE_WINDOW:-}" || JANELA_RC=$?
if [ "$JANELA_RC" -eq 2 ]; then
  log_err "SYSTEM_UPDATE_WINDOW recusado ('${SYSTEM_UPDATE_WINDOW}') — executo como antes da janela, assim que o pedido chegar. Use 5 campos (minuto hora dia mês dia-da-semana) com os três últimos em '*' e o minuto cobrindo algum múltiplo de 5, ex.: '*/5 2-5 * * *'"
fi

# ── 4.0.1 Tempo sem uso (#5562) ─────────────────────────────────────────────
# O app mede atividade e trabalho em andamento e devolve só um código agregado
# no heartbeat (`update_wait_reason`). O host nunca recebe conteúdo de conversa
# nem consulta o banco: combina o código com a janela e, se houver motivo,
# espera como já esperava fora da janela — mesmo estado `dispatched`, mesmo
# ciclo de 5 min, sem cron novo.
MOTIVO_APP="$(json_field "$RESP" update_wait_reason)" || MOTIVO_APP=""
case "$MOTIVO_APP" in null | nenhum) MOTIVO_APP="" ;; esac
MOTIVO_ESPERA="$(motivo_de_espera_atualizacao "$JANELA_RC" "$MOTIVO_APP" 2>/dev/null || true)"
if [ -z "$MOTIVO_ESPERA" ]; then
  if [ "$JANELA_RC" -eq 1 ]; then
    MOTIVO_ESPERA="fora_da_janela"
  elif [ -n "$MOTIVO_APP" ]; then
    MOTIVO_ESPERA="$MOTIVO_APP"
  fi
fi

# Estado da espera anterior, só quando é deste mesmo run.
ANT_RUN=""; ANT_MOTIVO=""; ANT_VISTA=""; ANT_PROXIMA=""; ANT_AVISADO=""; ANT_ALVO=""
if [ -f "$ESPERA_ARQ" ]; then
  IFS='|' read -r ANT_RUN ANT_MOTIVO ANT_VISTA ANT_PROXIMA ANT_AVISADO ANT_ALVO < "$ESPERA_ARQ" || true
  [ "${ANT_RUN:-}" = "$RUN_ID" ] || { ANT_RUN=""; ANT_MOTIVO=""; ANT_VISTA=""; ANT_PROXIMA=""; ANT_AVISADO=""; ANT_ALVO=""; }
fi

if [ -n "$MOTIVO_ESPERA" ]; then
  AGORA_EPOCH="$(date +%s)" || AGORA_EPOCH=0
  AVISADO="${ANT_AVISADO:-0}"
  # Nova ocorrência da janela (estamos dentro dela) zera o aviso já dado: se
  # esta janela também fechar sem iniciar, é outro aviso — um por ocorrência.
  if [ "$JANELA_RC" -ne 1 ]; then AVISADO=0; fi
  PERDEU=0
  if [ -n "$ANT_RUN" ] && [ "$AVISADO" != "1" ] && [ "$JANELA_RC" -eq 1 ]; then
    if [ "${ANT_VISTA:-0}" = "1" ]; then PERDEU=1; fi
    case "${ANT_PROXIMA:-}" in
      '' | *[!0-9]*) : ;;
      *) if [ "$AGORA_EPOCH" -gt "$ANT_PROXIMA" ]; then PERDEU=1; fi ;;
    esac
  fi
  if [ "$PERDEU" = 1 ]; then
    MOTIVO_AVISO="${ANT_MOTIVO:-}"
    case "$MOTIVO_AVISO" in '' | fora_da_janela) MOTIVO_AVISO="janela_perdida_sem_inicio" ;; esac
    ALVO_AVISO="${ANT_ALVO:-}"
    if [ -z "$ALVO_AVISO" ]; then ALVO_AVISO="$(json_field "$RESP" to_version)" || ALVO_AVISO=""; fi
    if avisar_janela_perdida "$MOTIVO_AVISO" "$ALVO_AVISO" "${SYSTEM_UPDATE_WINDOW:-}"; then
      AVISADO=1
      log_err "a janela de manutenção passou sem iniciar a atualização (run ${RUN_ID}, motivo ${MOTIVO_AVISO}) — aviso enviado ao painel"
    else
      log_err "a janela de manutenção passou sem iniciar a atualização (run ${RUN_ID}, motivo ${MOTIVO_AVISO}) — não consegui enviar o aviso agora; tento no próximo ciclo"
    fi
  fi

  if [ "$JANELA_RC" -eq 1 ]; then
    log_err "há pedido de atualização aberto (run ${RUN_ID}) e a janela de manutenção (${SYSTEM_UPDATE_WINDOW}, fuso ${SYSTEM_UPDATE_WINDOW_TZ:-$SYSTEM_UPDATE_WINDOW_TZ_PADRAO}) está fechada — não executo agora; motivo=${MOTIVO_ESPERA}; o pedido fica de pé e o próximo ciclo (5 min) reavalia"
    PROXIMA_ABERTURA="$(janela_proxima_abertura "${SYSTEM_UPDATE_WINDOW}")" || PROXIMA_ABERTURA=""
  else
    log_err "há pedido de atualização aberto (run ${RUN_ID}) e a atividade do CRM impede iniciar agora — motivo=${MOTIVO_ESPERA}; o pedido fica de pé e o próximo ciclo (5 min) reavalia"
    PROXIMA_ABERTURA=$((AGORA_EPOCH + 300))
  fi
  if [ -n "$PROXIMA_ABERTURA" ]; then
    post "{\"kind\":\"run_scheduled\",\"run_id\":\"${RUN_ID}\",\"scheduled_for_epoch\":${PROXIMA_ABERTURA},\"motivo\":\"$(esc "$MOTIVO_ESPERA")\"}" >/dev/null || true
  fi
  VISTA=1
  if [ "$JANELA_RC" -eq 1 ]; then VISTA="${ANT_VISTA:-0}"; fi
  ALVO_ESPERA="$(json_field "$RESP" to_version)" || ALVO_ESPERA=""
  [ -n "$ALVO_ESPERA" ] || ALVO_ESPERA="${ANT_ALVO:-}"
  espera_gravar "$RUN_ID" "$MOTIVO_ESPERA" "$VISTA" "$PROXIMA_ABERTURA" "$AVISADO" "$ALVO_ESPERA"
  exit 0
fi

# Pode executar: o pedido não está mais esperando nada.
rm -f "$ESPERA_ARQ" 2>/dev/null || true

# Guarda a imagem em execução ANTES de puxar a nova: é por onde a gente volta
# se o app novo não subir. `docker compose images -q` pode sair != 0 sempre
# que o daemon soluça, o app não estiver de pé, ou houver problema de
# permissão — coisas normais numa VPS rodando isso a cada 5 minutos, pra
# sempre; sem o "|| true" isso já derrubava o agente ANTES de sequer chamar o
# update.sh (achado só rodando de propósito com o comando falhando).
PREV_IMAGE="$(dc images -q app 2>/dev/null | head -1)" || true
# O worker e o scheduler passaram a ser imagens publicadas e pinadas na mesma
# versão do app (antes eram `build:`-only e nenhum update os alcançava). Isso
# tem um custo aqui: um rollback que voltasse SÓ o app deixaria o parque com
# app na versão antiga e worker/scheduler na nova — mistura de versões que a
# doutrina de packaging existe para impedir. Então os três voltam juntos.
#
# SÓ numa instalação que já passou pelo update.sh novo — isto é, cujo .env já
# tem WORKER_IMAGE/SCHEDULER_IMAGE. Numa instalação LEGADA o `images -q` devolve
# o ID da imagem antiga, e gravá-lo no .env seria pior que não voltar nada: o
# scheduler legado era `alpine:3.20` com o crontab montado por um `command:`
# inline que este compose não tem mais. Pinar aquele ID deixaria o contêiner
# rodando o CMD do alpine puro — ele sai na hora, e `restart: unless-stopped` o
# recoloca em crashloop. Os 16 crons parariam, em silêncio, gravado no .env.
if grep -qE '^WORKER_IMAGE=' .env 2>/dev/null; then
  PREV_WORKER_IMAGE="$(dc images -q worker 2>/dev/null | head -1)" || true
fi
if grep -qE '^SCHEDULER_IMAGE=' .env 2>/dev/null; then
  PREV_SCHEDULER_IMAGE="$(dc images -q scheduler 2>/dev/null | head -1)" || true
fi
PREV_WORKER_IMAGE="${PREV_WORKER_IMAGE:-}"
PREV_SCHEDULER_IMAGE="${PREV_SCHEDULER_IMAGE:-}"
if [ -z "$PREV_IMAGE" ]; then
  # Registrado, não ignorado: sem imagem anterior conhecida, se o update.sh
  # falhar mais adiante NÃO HÁ como voltar — o status vai sair "failed", nunca
  # "failed_rolled_back", e é importante um humano conseguir saber o porquê
  # (docker fora do ar? primeira execução, sem stack de pé ainda? etc.)
  # olhando o log em vez de adivinhar.
  log_err "PREV_IMAGE vazio (docker compose images -q app não devolveu nada) — rollback não será possível se a atualização falhar"
fi

# update.sh roda num processo bash SEPARADO (via `bash arquivo`, não `source`).
# report() chama post(), que por sua vez lê $API/$SECRET/$ERRLOG, e o próprio
# corpo de report() referencia $RUN_ID — nada disso atravessa pro processo
# filho sem export explícito: sem isto, o report() "funciona" (não quebra a
# atualização) mas todo run_progress falha calado (achado rodando de verdade:
# 1ª tentativa deu "post: comando não encontrado"; corrigido isso, a 2ª deu
# 422 "Invalid UUID" — RUN_ID chegava vazio no filho). `declare -f` também
# precisa incluir post, não só report.
export API SECRET ERRLOG RUN_ID
# O alvo vem do RUN, e não da última release: a tela pode ter pedido um
# VOLTAR (#2757) — e aí instalar a última publicada seria reinstalar
# exatamente a versão que acabou de quebrar. Rota anterior a #2757 não manda
# `to_version`; run sem ele cai no de sempre, que é a última release
# publicada (e, sem tag anunciada, o update.sh resolve o alvo sozinho e
# recusa em português o que não for atualização de verdade — o motivo chega
# à tela pelo log_tail, em vez de o run sumir sem explicação).
ALVO="$(json_field "$RESP" to_version)" || ALVO=""
[ -n "$ALVO" ] || ALVO="$LATEST_TAG"
# O alvo vem da rota autenticada, mas o host mantém o vocabulário restrito.
if [ -n "$ALVO" ] && ! [[ "$ALVO" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  log_err "pedido de atualização recusado: alvo não é uma tag de versão publicada"
  post "{\"kind\":\"run_result\",\"run_id\":\"${RUN_ID}\",\"status\":\"failed\",\"log_tail\":\"O alvo do pedido não é uma versão publicada válida. Nenhuma atualização foi executada.\"}" >/dev/null || true
  exit 0
fi
UPDATE_ARGS=()
[ -n "$ALVO" ] && UPDATE_ARGS=(--to "$ALVO")
# A MESMA guarda do update.sh contra "versão ANTERIOR à já instalada"
# (o bloco que recusa sem --force), decidida AQUI, onde o git está: alvo
# contido no que roda aqui é voltar no tempo. Sem esta linha o pedido de volta
# morreria na recusa do próprio update.sh — o run fecharia "failed" mandando
# quem clicou rodar, no terminal, o comando que este agente tinha em mãos.
VOLTA_NO_TEMPO=""
if [ -n "$ALVO" ] && [ "$ALVO" != "$CURRENT_TAG" ]; then
  is_already_in_head "$ALVO" && CONTIDA=0 || CONTIDA=$?
  [ "$CONTIDA" = 0 ] && VOLTA_NO_TEMPO=1
fi
# Volta pedida pelo app só para a versão de onde esta instalação veio. O alvo
# chega pela rota, e quem consegue escrever no canal host-app não pode, com
# isso, mandar o host reinstalar uma versão antiga qualquer (com o baseline e as
# funções dela). A última ida para frente gravou a origem (update.sh); sem ela,
# ou com alvo diferente, o run fecha recusado e o caminho pelo terminal segue
# inteiro para quem tem acesso ao servidor.
if [ -n "$VOLTA_NO_TEMPO" ]; then
  ORIGEM_ARQ="${PROJECT_DIR}/${ORIGEM_DA_ATUALIZACAO_ARQUIVO:-.update-de-onde-vim}"
  ORIGEM=""
  [ -f "$ORIGEM_ARQ" ] && ORIGEM="$(head -n1 "$ORIGEM_ARQ" 2>/dev/null || true)"
  [[ "$ORIGEM" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+$ ]] || ORIGEM=""
  if [ -z "$ORIGEM" ] || [ "${ALVO#v}" != "${ORIGEM#v}" ]; then
    log_err "pedido de volta recusado: ${ALVO} não é a versão de onde esta instalação veio"
    MOTIVO="A volta pela tela só vai para a versão de onde esta instalação veio${ORIGEM:+ ($ORIGEM)}. Para outra versão, rode no servidor: bash hostgator-setup-kit/update.sh --to ${ALVO} --force"
    post "{\"kind\":\"run_result\",\"run_id\":\"${RUN_ID}\",\"status\":\"failed\",\"log_tail\":\"${MOTIVO}\"}" >/dev/null || true
    exit 0
  fi
fi
if [ -n "$VOLTA_NO_TEMPO" ] || [ -n "$FORCA_PEDIDA" ]; then UPDATE_ARGS+=(--force); fi

# Cada execução do agente começa sem medição nenhuma do banco: o arquivo da
# rodada é desta rodada, e resíduo da execução anterior não pode virar história
# desta (a tela conta o que aconteceu AGORA). Quem grava é o reaplicar_baseline,
# no _common.sh.
export RODADA_DO_BANCO_ARQUIVO="${TMPDIR:-/tmp}/deskcomm-rodada-do-banco.$$"
rm -f "$RODADA_DO_BANCO_ARQUIVO" 2>/dev/null || true

# ── Marca o run como TENTADO antes de mexer no que está no ar (#1897) ───────
# A partir daqui o desfecho deste run é deste host. Se o update.sh morrer no
# meio — ou o processo for morto no laço do run_result lá embaixo —, a rodada
# seguinte encontra o MESMO run_id na marca e NÃO reexecuta a atualização: só
# reenvia o desfecho. O corpo provisório é o "failed" honesto para esse caso
# (o agente parou no meio); ele é substituído pelo desfecho real assim que o
# update.sh termina e o status/tail são calculados. Escrita atômica (tmp+mv),
# o mesmo idioma da vigília. Fora da janela de manutenção o script já saiu
# acima: esperar a janela não marca nada.
CORPO_PROVISORIO="{\"kind\":\"run_result\",\"run_id\":\"${RUN_ID}\",\"status\":\"failed\",\"log_tail\":\"A atualização foi iniciada por este host e terminou sem desfecho (o agente parou no meio). Não repito a atualização sozinho: confira o .update.log e o estado dos serviços.\"}"
run_tentado_gravar "$RUN_ID" "failed" "$CORPO_PROVISORIO"

set +e
DESKCOMM_AGENT_REPORT=1 \
DESKCOMM_AGENT_PREV_IMAGE="$PREV_IMAGE" \
DESKCOMM_AGENT_REPORT_CMD="$(declare -f post report log_err); report" \
  bash "$(dirname "$0")/update.sh" "${UPDATE_ARGS[@]+"${UPDATE_ARGS[@]}"}" >"$LOG" 2>&1
RC=$?
set -e

# ── 5. O app voltou? Se não, volta a imagem anterior. ───────────────────────
STATUS="success"
if [ $RC -eq "$REFUSED_RC" ]; then
  # O update.sh recusou ANTES de parar o CRM (alvo anterior ao instalado,
  # impossível ter certeza, ou — desde a #5580 — a imagem do app não desceu com
  # o registro fora, e o código voltou para a versão de antes). O que roda é a
  # versão anterior, intacta. Não há nada a desfazer: reiniciar o
  # container e reescrever o .env aqui seria inventar um estrago — e reportar
  # "voltei para a versão anterior" seria a mentira que esta feature passou uma
  # onda inteira consertando. O motivo em português já está no log.
  STATUS="failed"
elif [ $RC -ne 0 ]; then
  STATUS="failed"
  # Com o acesso ao banco pendente o sistema fica desligado de propósito.
  if [ -n "$PREV_IMAGE" ] && ! acesso_pendente; then
    # Os serviços que temos como voltar. Worker e scheduler entram só se o
    # `images -q` deles respondeu: numa instalação que ainda não tinha as
    # imagens novas, voltar o app sozinho continua sendo o comportamento certo,
    # e é melhor que não voltar nada.
    ROLLBACK_ARGS=(app)
    [ -n "$PREV_WORKER_IMAGE" ] && ROLLBACK_ARGS+=(worker)
    [ -n "$PREV_SCHEDULER_IMAGE" ] && ROLLBACK_ARGS+=(scheduler)

    if APP_IMAGE="$PREV_IMAGE" APP_PULL_POLICY=missing \
       WORKER_IMAGE="${PREV_WORKER_IMAGE:-}" WORKER_PULL_POLICY=missing \
       SCHEDULER_IMAGE="${PREV_SCHEDULER_IMAGE:-}" SCHEDULER_PULL_POLICY=missing \
         dc up -d "${ROLLBACK_ARGS[@]}" >>"$LOG" 2>&1; then
      STATUS="failed_rolled_back"
      # Persiste a volta: o update.sh já gravou as imagens NOVAS (quebradas) no
      # .env antes do `up -d`. Sem reescrever aqui, o próximo `up -d` — o do
      # cliente, semanas depois — traria o app quebrado de volta e desfaria o
      # rollback em silêncio. Os IDs guardados são LOCAIS (não tags do
      # registro), então a política de pull precisa ir junto.
      set_env_var .env APP_IMAGE "$PREV_IMAGE"
      set_env_var .env APP_PULL_POLICY missing
      if [ -n "$PREV_WORKER_IMAGE" ]; then
        set_env_var .env WORKER_IMAGE "$PREV_WORKER_IMAGE"
        set_env_var .env WORKER_PULL_POLICY missing
      fi
      if [ -n "$PREV_SCHEDULER_IMAGE" ]; then
        set_env_var .env SCHEDULER_IMAGE "$PREV_SCHEDULER_IMAGE"
        set_env_var .env SCHEDULER_PULL_POLICY missing
      fi
    fi
  fi
fi

TAIL="$(esc "$(tail -40 "$LOG" || true)")" || true

# O que a rodada do banco contou de si mesma — três campos PLANOS, com os nomes
# que a rota lê (`disputa_de_banco`, `retentativas_do_banco`, `passada_do_banco`).
# Vazio = não medido: os três chegam ausentes e a tela se cala, em vez de afirmar
# zero. O corpo é montado em pedaços porque campo ausente não vira `null` nem
# vírgula solta no fim.
RODADA_DO_BANCO="$(ler_rodada_do_banco 2>/dev/null || true)"
BODY="{\"kind\":\"run_result\",\"run_id\":\"${RUN_ID}\",\"status\":\"${STATUS}\",\"log_tail\":\"${TAIL}\""
[ -z "$RODADA_DO_BANCO" ] || BODY="${BODY},${RODADA_DO_BANCO}"
BODY="${BODY}}"

# O desfecho calculado passa a ser o da marca: é ESTE corpo (status + tail
# encurtado, já escapado) que a rodada seguinte reenvia se o app não responder
# agora. Gravar ANTES do laço, não depois: morrer no meio dele não pode deixar
# a marca com o corpo provisório quando o desfecho real já é conhecido.
run_tentado_gravar "$RUN_ID" "$STATUS" "$BODY"

# O app acabou de reiniciar: insiste por ~2 min antes de desistir.
ENTREGUE=0
for _ in $(seq 1 12); do
  OUT="$(post "$BODY")"
  if [ -n "$OUT" ]; then ENTREGUE=1; break; fi
  sleep 10
done
# Desfecho entregue = assunto encerrado: a marca sai. Se o app não respondeu,
# ela FICA, e o próximo ciclo (5 min) reenvia só o recado — nunca o update.sh.
if [ "$ENTREGUE" = 1 ]; then run_tentado_apagar; fi
