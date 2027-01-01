#!/usr/bin/env bash
# Atualiza o DeskcommCRM na VPS: código novo + banco + app — com BACKUP antes e
# CHECAGEM DE SAÚDE depois. Um comando só, pensado pra quem não é técnico:
#
#   bash hostgator-setup-kit/update.sh
#
# Flags:
#   --force        instala a versão pedida mesmo que ela seja igual ou ANTERIOR
#                  à que já está aqui (é o jeito explícito de voltar no tempo)
#   --skip-backup  pula o backup automático (não recomendado)
#   --to <tag>     instala essa tag em vez da mais recente publicada
# Absoluto e resolvido ANTES do `enter_project`, que faz `cd`: depois dele um
# `dirname "$0"` relativo apontaria para o lugar errado, e o único sintoma seria
# um script do kit "não encontrado" no meio da atualização.
KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
source "$KIT_DIR/_common.sh"
# O aviso que assume a porta enquanto o CRM esta parado. Fica em arquivo
# proprio porque so a ATUALIZACAO para o CRM — install.sh e agent.sh sourceiam
# `_common.sh` e nao tem o que anunciar.
# shellcheck source=manutencao.sh
source "$KIT_DIR/manutencao.sh"
enter_project

# ── Cadeado: uma atualização por vez, inclusive contra o painel (#5052) ─────
# O `.update.lock` existia, mas só o `agent.sh` (o botão "Atualizar agora") o
# tomava: o `update.sh` rodado pelo terminal entrava sem cadeado nenhum, e duas
# atualizações podiam aplicar o `supabase/baseline.sql` no MESMO banco ao mesmo
# tempo — o par de erros do incidente 1.118 → 1.119 (`cannot change name of
# input parameter`), em duas aplicações defasadas em 2,75–3,5 s (medido no
# #5030). O baseline é DDL: uma aplicação pode dropar o que a outra recém-criou,
# e o banco fica sem a regra, sem erro visível na tela.
#
# O cadeado é tomado AQUI, antes de tudo, para a ordem valer de ponta a ponta:
# cadeado → backup → código → banco. Tomá-lo depois do backup (:303) não
# serviria — dois backups concorrentes disputariam a mesma pasta (#4222), e a
# corrida que interessa é a do banco.
#
# 🔴 O caminho do BOTÃO passa por aqui também, e chega com o cadeado na mão: o
# `agent.sh` abre o fd 9, trava e chama este script como FILHO. Tentar `flock -n`
# num descritor NOVO ali faria o botão travar contra o próprio pai (o cadeado é
# da descrição de arquivo aberta, e o pai é o dono) — o update nunca rodaria.
# Por isso a trava HERDADA é detectada e reaproveitada: o filho não re-toma nem
# sai. Só o caminho do terminal toma um cadeado próprio.
#
# O cadeado NÃO é solto em gatilho nenhum: quem o solta é o kernel, quando o
# processo termina. Soltá-lo no `trap ... INT TERM HUP` seria pior que inútil —
# o `restaurar_servicos` não chama `exit`, então depois de um Ctrl-C o script
# SEGUE rodando, já sem o cadeado.
#
# As funções do cadeado moram no `_common.sh`: o `restore.sh` toma o mesmo.
# A recusa é DIDÁTICA de propósito: quem roda o update.sh no terminal precisa
# saber que quem está trabalhando é o painel, e que a saída foi limpa. Sai com 0
# porque nada falhou — a atualização vai acontecer, só não é esta execução (o
# `agent.sh` sai do mesmo jeito quando não pega o cadeado).
recusar_por_trava_ocupada() {
  c_ylw "⚠ Já há uma atualização em andamento pelo painel (ou por outro terminal) — esta execução saiu sem fazer nada."
  c_ylw "  O cadeado é o '$PROJECT_DIR/.update.lock'. Duas atualizações ao mesmo tempo aplicariam o"
  c_ylw "  mesmo supabase/baseline.sql no MESMO banco em paralelo — foi o que produziu o par de erros"
  c_ylw "  'cannot change name of input parameter' do incidente 1.118 → 1.119."
  c_ylw "  Não parei serviço, não baixei código, não toquei no backup nem no banco."
  c_ylw "  Espere a atualização em andamento terminar e rode este comando de novo."
  c_ylw "  Para acompanhar a que está rodando:  tail -f $PROJECT_DIR/.update.log"
  exit 0
}
tomar_trava_de_atualizacao || recusar_por_trava_ocupada

aviso_rede_do_supabase

# ── 0-. O laço do diagnóstico (#1955) ───────────────────────────────────────
# Toda execução termina com um arquivo legível — inclusive as que MORREM antes
# de chegar ao banco (preflight, backup, checkout), que é justamente onde não
# havia rastro nenhum: o que sobrava era a cauda do log que o agente guarda, e
# o apagão de resolver da issue não deixava rastro do POR QUÊ.
#
# O gatilho do passo do banco (`trap restaurar_servicos EXIT INT TERM HUP`)
# SUBSTITUI este — e de lá para baixo quem escreve o mesmo arquivo é
# `restaurar_servicos`, que chama esta mesma função. Os dois caminhos escrevem
# no MESMO arquivo, e o diagnóstico é silencioso: nunca na stdout.
DIAGNOSTICO_ARQUIVO="$PROJECT_DIR/.deskcomm-update-diagnostico.log"
UPDATE_STATUS="em andamento"
UPDATE_ETAPA="início, antes de decidir a versão"
trap diagnostico_de_atualizacao EXIT

FORCE=""; SKIP_BACKUP=""; TARGET_TAG=""
while [ $# -gt 0 ]; do
  case "$1" in
    --force) FORCE=1 ;;
    --skip-backup) SKIP_BACKUP=1 ;;
    --to) shift; TARGET_TAG="$1" ;;
  esac
  shift
done

# ── 0-. Esta cópia do repo é a dona dos contêineres? ─────────────────────────
# Antes do cron e antes do git: uma segunda cópia que atualiza por cima recria o
# parque com o .env DELA. Foi o que deixou o WhatsApp de uma VPS real três dias
# em 401. Ver `recusar_projeto_de_outra_arvore` em _common.sh.
recusar_projeto_de_outra_arvore || die "Atualização interrompida para não quebrar a instalação que está no ar."

# Single-server: o Supabase desta VPS também tem dono. E o e-mail de acesso
# (GoTrue) acompanha o SMTP do CRM AQUI, antes da decisão de versão: é este
# comando que o instalador ensina a rodar depois de configurar /admin/email, e
# "já está na versão mais recente" sairia sem entregar a troca.
if [ "${SINGLE_SERVER:-0}" = "1" ]; then
  recusar_supabase_de_outra_arvore || die "Atualização interrompida para não mexer no Supabase de outra instalação."
  # A porta direta do GoTrue acompanha o `signup_mode` da instalação (#1653).
  # Antes do SMTP de propósito: é o caminho que roda MESMO quando o update não
  # tem nada a atualizar (a saída "você já está na versão mais recente" fica
  # mais abaixo), então quem trocou "só convite" na tela e rodou o update leva
  # o `DISABLE_SIGNUP` no mesmo comando — e é ele que fecha
  # `POST /auth/v1/signup` para quem tem a anon key. Esta chamada roda com o
  # kit ANTERIOR ao checkout; a da versão nova fica dentro de
  # `atualizar_supabase_single_server` (_common.sh), mais abaixo.
  if sincronizar_signup_mode_do_gotrue; then
    dc_supabase up -d --no-deps auth >/dev/null 2>&1 || c_ylw "⚠ Não consegui reiniciar o auth do Supabase com o modo de cadastro (#1653)."
  fi
  sincronizar_limite_de_tentativas_do_gotrue
  if sincronizar_smtp_do_gotrue; then
    dc_supabase up -d --no-deps auth >/dev/null 2>&1 || c_ylw "⚠ Não consegui reiniciar o auth do Supabase com o SMTP do CRM."
  else
    # #2755 — o aviso diz POR QUE rodar de novo: o app não leva o SMTP de
    # /admin/email ao GoTrue, quem leva é a chamada logo acima. Sem o porquê,
    # "rode de novo" parecia ordem sem motivo. Não citamos o painel de
    # Atualização: o botão dele só aparece quando há versão nova.
    c_ylw "⚠ Sem SMTP no CRM: 'esqueci a senha' e a confirmação de cadastro não enviam e-mail. Configure em /admin/email e rode bash hostgator-setup-kit/update.sh de novo (ele roda mesmo sem versão nova) — é ele que leva o SMTP ao serviço de login."
  fi
fi

# ── 0. Liga o agente da tela ANTES de qualquer decisão de versão ─────────────
# Instalar o cron aqui, e não no fim, é o que faz o bootstrap ter fim: os
# caminhos "já está na versão mais recente" e "essa versão é anterior à sua"
# saem do script mais abaixo, e se o cron dependesse deles a atualização pela
# tela nunca ligaria justamente em quem já está em dia. É idempotente.
setup_update_agent_cron

# ── 0+. O par VAPID também em quem não vai atualizar nada ───────────────────
# A tela de Notificações manda rodar a atualização, sem --force. Quem já está na
# última versão sai pela saída "nada a atualizar" logo abaixo, e quem segue a
# `main` sai pela recusa de versão anterior: sem esta chamada, nos dois o par
# nunca nasceria. Só na lacuna, nunca troca um par existente (D6).
#
# Aqui o par só vai para o .env. Quem sobe o app e o worker de novo para lê-lo é
# `subir_para_ler_o_par`, e SÓ nas duas saídas sem atualização: no caminho de
# atualização de verdade o `up -d` lá embaixo já recria os dois, e as recusas de
# uma atualização real (registro fora, árvore suja) prometem não ter parado
# nada — ali o par liga na atualização que vier depois.
PAR_VAPID_CRIADO=""
PAR_LIGADO_AGORA=""
completar_par_vapid .env

# ── 0++. O consentimento de telemetria de quem já disse "sim" (#4936) ───────
# Antes desta versão, o "sim" do install.sh virava `SENTRY_DSN=""` no .env. A
# partir dela, vazio significa DESLIGADO e o aceite é `SENTRY_DSN=comunidade`.
# Converter aqui é o que impede a atualização de apagar, em silêncio, o
# consentimento de quem já havia aceitado — e sem pedir edição manual do .env,
# que a doutrina de empacotamento proíbe (docs/doctrine/packaging.md).
# Fica junto do par VAPID, ANTES das saídas de "nada a atualizar": aquelas saem
# do script sem passar pelo `up -d`, e a conversão precisa ter acontecido.
migrar_consentimento_de_telemetria .env
subir_para_ler_o_par() {
  [ -n "$PAR_VAPID_CRIADO" ] || return 0
  if acesso_pendente; then return 0; fi
  PAR_VAPID_CRIADO=""
  # `never`: recriar para ler o .env, nunca trocar de imagem. Com tag de canal
  # (`always`) o compose baixaria o topo do canal antes de recriar — app novo sem
  # o baseline, logo antes de uma recusa que diz que nada mudou.
  if ( export APP_PULL_POLICY=never WORKER_PULL_POLICY=never; dc up -d --no-deps app worker ) >/dev/null 2>&1; then
    PAR_LIGADO_AGORA=1
    c_grn "$(t "✓ app e worker reiniciados para ligar os avisos com o app fechado")"
  else
    c_ylw "$(t "⚠ Criei as chaves dos avisos com o app fechado, mas não consegui reiniciar o app e o worker. Os avisos ligam quando eles reiniciarem, o que acontece sozinho na próxima atualização.")"
  fi
}

# ── 1. Tem atualização mesmo? ────────────────────────────────────────────────
step "Procurando atualizações"
git fetch --tags --quiet origin 2>/dev/null || c_ylw "⚠ não consegui falar com o GitHub — sigo com o código que já está aqui."
# A AUTORIDADE é a release publicada, NUNCA a maior tag — ver
# `ultima_release_estavel` em _common.sh. Um `TARGET_TAG` passado à mão
# continua valendo (instalar uma versão específica é operação legítima de
# quem sabe o que está fazendo); o que deixou de existir é ESCOLHER sozinho a
# maior tag, que instalaria código sem release publicada.
[ -n "$TARGET_TAG" ] || TARGET_TAG="$(ultima_release_estavel)"
[ -n "$TARGET_TAG" ] || die "Não encontrei nenhuma versão publicada para instalar. (Tag existir não basta: o alvo é a última release estável publicada no GitHub. Se o servidor não conseguiu falar com a API, tente de novo mais tarde; para instalar uma versão específica, passe --to vX.Y.Z.)"
git rev-parse --verify --quiet "${TARGET_TAG}^{commit}" >/dev/null \
  || die "Não conheço a versão $TARGET_TAG aqui. Confira o nome (ex.: v1.1.0) ou tente de novo quando o servidor conseguir falar com o GitHub."
CURRENT_TAG="$(git describe --tags --exact-match HEAD 2>/dev/null || true)"

# O código estar em dia NÃO significa que o app está: quem roda é a imagem.
# Uma atualização interrompida depois do checkout (queda de rede, falta de
# memória no meio do docker pull) deixa o repositório novo e a imagem velha — e
# a partir dali TODO update.sh respondia "já está na versão mais recente",
# prendendo o CRM na versão antiga sem nenhuma saída visível para o dono.
# Também cobre imagem republicada sem commit novo (rebuild de segurança).
# (Veio da `main`; a versão por tag cai exatamente na mesma armadilha, porque a
# comparação de tags também fica satisfeita com a imagem velha no lugar.)
image_desatualizada() {
  # O fallback vem de `IMG_APP` (_common.sh, sourceado no topo deste arquivo) e não de
  # um literal: num fork com namespace próprio, o literal apontava para a
  # imagem do UPSTREAM, e um `.env` sem APP_IMAGE comparava o digest local
  # contra um registry que não é o dele.
  local img="${APP_IMAGE:-${IMG_APP}:latest}" local_d remote_d
  local_d="$(docker image inspect "$img" --format '{{if .RepoDigests}}{{index .RepoDigests 0}}{{end}}' 2>/dev/null | sed 's/.*@//')"
  [ -z "$local_d" ] && return 0                 # nem baixada ainda → atualizar
  remote_d="$(docker buildx imagetools inspect "$img" 2>/dev/null | awk '/^Digest:/{print $2; exit}')"
  [ -z "$remote_d" ] && return 1                # sem como consultar → não forçar
  [ "$local_d" != "$remote_d" ]
}

MESMA_TAG=""
[ "$CURRENT_TAG" = "$TARGET_TAG" ] && MESMA_TAG=1

# Uma restauração que não fechou o acesso ao banco deixa o sistema desligado
# (ver `acesso_pendente`, _common.sh): na mesma versão há, sim, o que fazer.
if [ -n "$MESMA_TAG" ] && acesso_pendente; then FORCE=1; fi

# Depois do checkout quem manda é o kit do alvo, e só o que conhece a marca mantém
# desligado o que ainda não foi conferido. A comparação é pela função, não pelo
# número da versão. `git grep` que falha conta como "não conhece".
if [ -z "$MESMA_TAG" ] && { acesso_pendente || { [ "${SINGLE_SERVER:-0}" = "1" ] && api_parada; }; } \
   && ! git grep -q '^acesso_pendente()' "$TARGET_TAG" -- hostgator-setup-kit/_common.sh 2>/dev/null; then
  if acesso_pendente; then
    avisar_sistema_desligado
  else
    c_ylw "⚠ A API do Supabase desta VPS está desligada: a restauração feita nele não terminou."
    c_ylw "  Para concluir, aponte o .env para esse banco, termine a restauração e rode:"
    c_ylw "    bash hostgator-setup-kit/update.sh --to ${CURRENT_TAG:-<a versão instalada, ex.: v1.2.3>} --force"
  fi
  refuse "Não dá para ir para a versão $TARGET_TAG antes de concluir a restauração: ela não sabe manter desligado o que ainda não foi conferido.
     Conclua primeiro na versão instalada (acima) e depois rode este comando de novo. Não mexi no banco nem na versão do app."
fi

if [ -n "$MESMA_TAG" ] && [ -z "$FORCE" ] && ! image_desatualizada; then
  # ⛔ O AVISO TAMBÉM DESCE AQUI — esta saída é anterior ao `manutencao_desce`
  # do fluxo normal (mais abaixo) e ao `restaurar_servicos` do caminho de erro.
  #
  # MEDIDO numa VPS real: uma atualização morreu logo depois de `manutencao_sobe`
  # (tag nova já no disco, imagem antiga ainda rodando). O aviso ficou de pé com
  # o apelido de rede `app`, e o Caddy passou a entregar ELE — 503 em tudo:
  # site, crons e webhook do WAHA. O app estava saudável o tempo todo.
  #
  # A volta por cima não existia: como o `git checkout` da tag JÁ tinha
  # acontecido, toda execução seguinte caía nesta linha, dizia "nada a
  # atualizar" e saía — sem nunca tocar no aviso. O CRM ficou 6h30 fora do ar
  # e nem o botão da tela voltava, porque o agente do host também levava 503.
  #
  # `manutencao_desce` é `docker rm -f ... || true`: idempotente, custa nada
  # quando não há aviso nenhum de pé, que é o caso comum desta saída.
  if docker ps --format '{{.Names}}' 2>/dev/null | grep -qx "$NOME_DA_MANUTENCAO"; then
    manutencao_desce
    c_ylw "⚠ Havia um aviso de manutenção preso de uma atualização anterior — removido."
    c_ylw "  Enquanto ele estava de pé, o CRM respondia 503 para todo mundo."
    # Aviso preso = a execução anterior morreu no meio (banco e/ou imagem pela
    # metade); "nada a atualizar" sozinho deixaria o app na imagem antiga.
    c_ylw "  A atualização anterior não terminou. Para concluí-la:"
    c_ylw "    bash hostgator-setup-kit/update.sh --to $TARGET_TAG --force"
  fi
  c_grn "✓ Você já está na versão mais recente ($TARGET_TAG). Nada a atualizar."
  subir_para_ler_o_par
  exit 0
fi

# Alvo que JÁ está contido no que roda aqui = andar pra trás, não pra frente.
# Numa instalação que segue a `main`, `git describe --exact-match` é vazio: a
# comparação de tags acima passa batido e, sem esta guarda, o script instalaria
# alegremente uma versão MAIS VELHA que a instalada — desligando o que o dono
# já tem (foi assim que este próprio botão se autodestruiria, voltando pra uma
# imagem que não conhece o agente de atualização). Recusar é o padrão; voltar
# no tempo continua possível, mas só quando alguém pede de propósito.
# Quando o alvo é a MESMA tag já instalada, a guarda não se aplica: não há para
# onde voltar no tempo — só a imagem é que ficou para trás.
if [ -z "$FORCE" ] && [ -z "$MESMA_TAG" ]; then
  is_already_in_head "$TARGET_TAG" && CONTIDA=0 || CONTIDA=$?
  case "$CONTIDA" in
    0) subir_para_ler_o_par
       refuse "A versão $TARGET_TAG é ANTERIOR à que já está instalada neste servidor.
     Instalar ela seria voltar no tempo e desligar coisas que você já tem.
     Não mexi em nada${PAR_LIGADO_AGORA:+ além das chaves dos avisos com o app fechado}: nem no banco, nem na versão do app — está tudo como estava.
     Se você REALMENTE quer voltar para a $TARGET_TAG, rode:
       bash hostgator-setup-kit/update.sh --to $TARGET_TAG --force" ;;
    2) refuse "Não consegui ter CERTEZA de que a versão $TARGET_TAG é mais nova que a instalada
     aqui — a cópia do código neste servidor veio abreviada e eu não consegui completá-la
     (o servidor precisa conseguir falar com o GitHub para isso).
     Prefiro não mexer a arriscar te levar para uma versão anterior sem querer.
     Não mexi em nada. Tente de novo em alguns minutos; se insistir, confira a internet do
     servidor. Para instalar assim mesmo, por sua conta:
       bash hostgator-setup-kit/update.sh --to $TARGET_TAG --force" ;;
  esac
fi

# Aqui já sabemos que há atualização real ou --force. Em ARM64, a release
# inteira (quatro imagens + WAHA efetiva) é conferida no índice OCI antes de
# backup, checkout, banco ou contêiner: recusar aqui não deixa nada pela metade.
# Em AMD64 não há este pré-voo: toda imagem publicada tem amd64, e o preflight
# geral abaixo (#1955) já confere as quatro imagens em toda arquitetura.
# Com DESKCOMM_BUILD_LOCAL o escape da #1955 vale aqui também: quem pediu
# construção local não depende do registro, e recusá-la aqui a anularia
# justamente com o registro fora.
PLATAFORMA_HOST="$(plataforma_oci_do_host "$(uname -m 2>/dev/null || true)" 2>/dev/null || true)"
if [ "$PLATAFORMA_HOST" = linux/arm64 ] && ! build_local_pedido; then
  # O motivo vem da própria sonda, e não de uma frase fixa: falta do plugin
  # buildx, imagem publicada pela metade e registro fora têm causas (e
  # consertos) diferentes. Carimbar "não está completa... confira o registry"
  # nas três mandava caçar rede numa VPS cuja rede está boa (#5821) — e a
  # sonda já sabe dizer qual das três é.
  if ! MOTIVO_PLATAFORMA="$(preflight_plataforma_atualizacao "$TARGET_TAG" "$PLATAFORMA_HOST" 2>&1)"; then
    refuse "Atualização NÃO começou — nada foi parado, nada foi baixado, e a versão atual segue no ar.
  Motivo: $MOTIVO_PLATAFORMA
  Não alterei banco, imagens nem código. Resolva o motivo acima e rode de novo:
    bash hostgator-setup-kit/update.sh"
  fi
fi
if [ -n "$MESMA_TAG" ] && [ -n "$FORCE" ]; then
  # Com --force na mesma tag ninguém conferiu a imagem: quem chega aqui pediu
  # para refazer (é a saída que a própria atualização ensina quando o banco não
  # termina limpo). Dizer "o app está rodando uma imagem antiga" seria inventar.
  if [ -n "$SKIP_BACKUP" ]; then
    c_ylw "Refazendo a versão $TARGET_TAG, como pedido (--force): banco de novo, e confere o app."
  else
    c_ylw "Refazendo a versão $TARGET_TAG, como pedido (--force): backup e banco de novo, e confere o app."
  fi
elif [ -n "$MESMA_TAG" ]; then
  c_ylw "O código já está na $TARGET_TAG, mas o app está rodando uma imagem antiga. Vou atualizar a imagem."
else
  c_ylw "Vou atualizar para a versão $TARGET_TAG com segurança."
fi

# ── 1.4 Espaço em disco: a atualização cabe? (#4837) ────────────────────────
# Antes do preflight porque é local e instantâneo, e antes de QUALQUER escrita
# porque é o último ponto em que recusar ainda é barato. No incidente que
# originou esta guarda, o pull morreu no meio com o disco cheio: o app ficou em
# `Created` e a volta automática falhou seis vezes seguidas — e cada tentativa
# gravava mais um backup de 1,6 GB, apertando ainda mais o mesmo disco.
#
# A conta é conservadora de propósito (imagens em uso + último backup + 20%):
# quem tem espaço de sobra nem percebe; quem está no limite recebe o número, o
# motivo e o que fazer, em vez de um `no space left on device` no meio do pull.
step "Conferindo o espaço em disco"
if ! checar_espaco_para_atualizacao; then
  refuse "$(mensagem_de_espaco_curto)"
fi
c_grn "✓ espaço em disco: $(kb_em_gb "$ESPACO_LIVRE_KB") livres; esta atualização pede $(kb_em_gb "$ESPACO_NECESSARIO_KB")"

# ── 1.5 Preflight: dá para atualizar sem derrubar o que está no ar? (#1955) ──
# MEDIDO numa instalação real, reproduzido 2x: sem esta pergunta o update parava
# os serviços e só descobria a hora que o registro não respondia — aí o fallback
# de construção local consumiu a memória inteira da VPS (OOM no `next-build`) e
# o app ficou 502 até um restart manual do Docker.
#
# ANTES do backup, do checkout e de QUALQUER `docker stop`, de propósito: quando
# o preflight falha, `refuse` devolve RC 3 (o agent.sh lê como "esta atualização
# nunca começou" e não tenta desfazer nada) e a versão ATUAL segue no ar.
step "Conferindo se dá para atualizar (preflight)"
if ! MOTIVO_PREFLIGHT="$(preflight_atualizacao "$TARGET_TAG")"; then
  refuse "Atualização NÃO começou — nada foi parado, nada foi baixado, e a versão atual segue no ar.
  Motivo: $MOTIVO_PREFLIGHT
  Resolva o motivo acima e rode de novo:
    bash hostgator-setup-kit/update.sh"
fi
if build_local_pedido; then
  c_grn "✓ preflight — o Docker respondeu; construção local pedida (DESKCOMM_BUILD_LOCAL), sem depender do registro."
else
  c_grn "✓ preflight — as quatro imagens da $TARGET_TAG estão prontas no registro."
fi

# ── 1.6 Ida ou volta? (#2757) ────────────────────────────────────────────────
# A direção é decidida AQUI, contra o checkout que ainda está no ar — depois
# do `git checkout` o HEAD já é o alvo e a pergunta não teria mais resposta.
# A marca da vigília em si só nasce mais abaixo, depois do backup e da troca
# do código (ver o bloco antes de `vigia_armar`).
VOLTA_NO_TEMPO=""
if [ -z "$MESMA_TAG" ]; then
  # O MESMO critério da recusa lá em cima (e do agente): alvo contido no que
  # roda aqui = versão anterior. `2` (não consegui ter certeza) não é volta
  # comprovada, e aí armar continua sendo o lado seguro.
  is_already_in_head "$TARGET_TAG" && VOLTA_NO_TEMPO=1 || VOLTA_NO_TEMPO=""
fi
if [ -n "$VOLTA_NO_TEMPO" ]; then
  c_ylw "Volta para a $TARGET_TAG — a vigência pós-atualização não re-arma: quem está voltando não vigia."
fi

# ── 2. Backup de segurança ANTES de tocar no banco ───────────────────────────
if [ -z "$SKIP_BACKUP" ]; then
  step "Backup de segurança (antes de mexer no banco)"
  # BACKUP_ESPERA_LOCK: dois caminhos chamam o backup.sh (este e o cron diário),
  # e no mesmo segundo eles disputam a mesma pasta (#4222). Aqui não vale "o
  # outro está fazendo": este backup é a rede de segurança DESTA atualização, e
  # seguir sem ele seria pior que esperar o outro terminar. A trava é do
  # backup.sh; aqui só se diz que ela pode ser esperada.
  if BACKUP_ESPERA_LOCK=300 bash "$KIT_DIR/backup.sh"; then
    c_grn "✓ backup feito. Ele só volta num banco VAZIO, não por cima deste (restore.sh; ver hostgator-setup-kit/README.md)."
  else
    if [ -n "${DESKCOMM_AGENT_REPORT:-}" ] || [ ! -t 0 ]; then
      refuse "O backup preventivo falhou. Atualização automática interrompida para proteger os dados."
    fi
    c_ylw "⚠ o backup falhou. A atualização NÃO apaga dados (só reorganiza os contatos),"
    c_ylw "  mas o ideal é ter backup."
    read -r -p "Deseja continuar MESMO SEM BACKUP? Digite 'CONTINUAR': " conf
    [ "$conf" = "CONTINUAR" ] || die "Atualização cancelada pelo operador para investigar a falha do backup."
  fi
fi
# Avisa o agente do host (se for ele quem está dirigindo) — é o que faz a tela
# de atualização avançar passo a passo enquanto o app ainda está de pé.
[ -n "${DESKCOMM_AGENT_REPORT:-}" ] && eval "${DESKCOMM_AGENT_REPORT_CMD}" backup

# ── 3. Código novo ───────────────────────────────────────────────────────────
step "Baixando o código novo"
# De onde o código sai: o branch, quando há um (instalação que segue a `main`),
# senão o commit. É para cá que o passo 3.5 devolve o disco quando recusa antes
# de parar o CRM (#5580).
CODIGO_ANTES="$(git symbolic-ref --quiet --short HEAD 2>/dev/null || git rev-parse --verify --quiet HEAD 2>/dev/null || true)"
# Recusa (3), não falha (1): nada foi parado nem trocado, a vigília ainda não
# foi armada, e o agente lê 3 como "nada a desfazer" — com 1 ele reiniciaria os
# serviços e o painel diria "voltei" sem ter havido troca (doc de decisão 449).
# Volta para uma versão que não conhece os trabalhadores de IA: eles saem agora, porque
# depois do checkout o kit não tem mais o arquivo que os descreve. A conta conectada e a
# escolha no .env ficam, e eles voltam sozinhos quando a versão os tiver de novo.
if trabalhadores_ligados && ! git cat-file -e "$TARGET_TAG:$COMPOSE_TRABALHADORES" 2>/dev/null; then
  c_ylw "  (a versão $TARGET_TAG não tem os trabalhadores de IA: eles param aqui e voltam quando você atualizar)"
  remover_trabalhadores || true
  # Se a volta não terminar, isto é a última coisa na tela. Mora aqui, e não em _common.sh:
  # depois do checkout as funções são as da versão alvo, e o trabalhadores.sh não está no disco.
  TRABALHADORES_REMOVIDOS=1
  avisar_da_volta_incompleta() {
    if [ -z "$TRABALHADORES_REMOVIDOS" ] || [ "$UPDATE_STATUS" = "concluído" ]; then return 0; fi
    c_ylw "⚠ Os trabalhadores de IA estão parados: a mudança para a $TARGET_TAG não terminou. A conta conectada continua guardada."
    c_ylw "  Eles voltam sozinhos quando você atualizar o CRM de novo:"
    c_ylw "    bash hostgator-setup-kit/update.sh"
  }
  trap 'diagnostico_de_atualizacao; avisar_da_volta_incompleta' EXIT
fi
if ! git checkout --quiet "$TARGET_TAG" 2>&1; then
  TRABALHADORES_REMOVIDOS=""
  subir_trabalhadores || avisar_trabalhadores_parados
  refuse "Não consegui trocar para a versão $TARGET_TAG (parece haver mudanças locais que divergem).
     Rode 'git status' pra ver, ou peça ajuda. NÃO mexi no banco nem nos serviços — a versão atual segue no ar."
fi
# Ida para frente: guarda de onde saiu. É para lá, e só para lá, que o agente
# do host aceita voltar quando o pedido vem do app (ver agent.sh). Volta e
# reinstalação da mesma versão não regravam: a origem continua a da última ida.
if [ -z "$VOLTA_NO_TEMPO" ] && [ -z "$MESMA_TAG" ] && [ -n "$CURRENT_TAG" ]; then
  printf '%s\n' "$CURRENT_TAG" > "$PROJECT_DIR/${ORIGEM_DA_ATUALIZACAO_ARQUIVO:-.update-de-onde-vim}" 2>/dev/null || true
fi

# As funções do kit são carregadas na linha 16, ANTES deste checkout — então,
# sem esta releitura, o resto desta atualização roda com as funções da versão
# ANTIGA, e todo conserto que viva numa função do kit só chega na atualização
# SEGUINTE. Foi medido numa VPS de produção em 17/09/2026: depois de atualizar
# para a versão que conserta a linha do cron (que deixava um segredo escrito no
# crontab, e portanto no syslog), a linha antiga continuava lá — o conserto
# existia no disco e não tinha rodado. Duas passadas para aplicar um conserto é
# o mesmo que exigir passo manual de quem opera a VPS, e a doutrina de
# packaging proíbe.
#
# `_common.sh` só define funções e constantes no topo (`set -euo pipefail`,
# COMPOSE, cores, REFUSED_RC), então reler é idempotente: nada é reexecutado
# com efeito. O que muda é de onde vêm as funções daqui para baixo.
source "$KIT_DIR/_common.sh"
# E o aviso de manutenção pelo MESMO motivo, na mesma linha do raciocínio acima:
# ele também é carregado no topo, também é só definição de função, e o passo que
# o USA (a pausa do banco) vem depois daqui. Sem esta linha o parágrafo acima
# valeria para `_common.sh` e seria falso para o kit — um conserto na página de
# manutenção chegaria uma atualização atrasada, que é exatamente o defeito que a
# releitura existe para fechar.
source "$KIT_DIR/manutencao.sh"

# ── A volta fica de prontidão (#2757) ──────────────────────────────────────
# Daqui para baixo a atualização VAI mexer no que está no ar. Esta marca é o
# que autoriza o agente do host a voltar sozinho, sem ninguém do outro lado,
# se o app não responder mais depois disto — é o caso em que o painel de
# atualização está justamente dentro do app que parou, e nenhum botão salva.
#
# Nasce SÓ aqui, depois do backup e do checkout, e com a `vigia_armar` do kit
# NOVO (relido logo acima). Uma atualização que para antes deste ponto não
# trocou nada no ar e deixa intacta a marca de uma atualização anterior — e o
# backup que falha sem ninguém no teclado sai com o código de recusa (3), que o
# agente lê como "nada a desfazer". E só com a versão que ESTAVA no ar —
# instalação fora de release não tem tag para onde voltar, e aí `vigia_armar`
# fica calada em vez de prometer uma volta impossível.
#
# Quem ENCERRA a vigília é o agente — quando a janela de validade fecha, ou
# logo antes de disparar a volta —, não este script. Uma sonda boa não
# encerra, só zera a contagem de falhas: quem prova que a versão nova ficou de
# pé é a vigência que segue, sob os primeiros requests e o primeiro cron.
#
# EXCETO quando esta execução É a volta: andar pra trás não arma. Sem isto a
# própria volta gravaria uma marca nova (o `vigia_encerrar` do agente corre
# ANTES de chamar este script), e o agente — vendo o app ainda fora do ar,
# porque a queda não era da versão — voltaria de novo daqui a dois ciclos,
# para a release que acabou de ser largada. As duas trocas se alternariam a
# cada ~10 min, com backup e migration de cada vez, até a janela de duas
# horas fechar. Uma ida, uma vigília — quem está saindo não vigia.
if [ -z "$VOLTA_NO_TEMPO" ]; then
  vigia_armar "$CURRENT_TAG"
fi

# Single-server: o Supabase vai para a versão pinada no código novo ANTES do
# banco (o passo 4 pausa peças dele, e um `up` depois as religaria).
if [ "${SINGLE_SERVER:-0}" = "1" ]; then
  # Esta função também sincroniza o modo de cadastro com o GoTrue (#1653). A
  # chamada mora DENTRO dela, e não numa linha aqui, porque é o corpo dela que
  # o update.sh antigo executa na atualização que traz o conserto.
  atualizar_supabase_single_server || die "O Supabase desta VPS não subiu (erro acima). NÃO mexi no banco do CRM."
fi

[ -n "${DESKCOMM_AGENT_REPORT:-}" ] && eval "${DESKCOMM_AGENT_REPORT_CMD}" codigo

# ── 3.5 As imagens novas descem COM O CRM NO AR (#5580) ─────────────────────
# MEDIDO em duas VPS indo para a v1.132.0: ~3 min de CRM fora do ar, quase todo
# de download. O `dc pull` morava no passo 5, DEPOIS da pausa do passo 4 — e
# nada no download precisa de app, worker e scheduler parados. Aqui ele roda com
# o CRM atendendo, e o `up -d` do passo 5 sobe imagens que já estão no disco.
#
# Depois do checkout de propósito: o compose que decide QUAIS imagens descem é
# o da versão alvo (um pin novo do WAHA, por exemplo, só existe nele). E antes
# de `manutencao_sobe`, que tira o CRM de quem abre o navegador.
#
# O `.env` NÃO muda aqui: `baixar_imagens_da_versao` (_common.sh) põe as tags
# novas só no ambiente de um subshell. O snapshot da volta
# (`armar_rollback_de_versao`, no passo 5) continua lendo a versão anterior, e
# o gatilho de saída continua subindo a anterior se o banco falhar.
#
# A DECISÃO de quando a imagem do app não vem também mora aqui, antes de parar
# qualquer coisa: com o registro respondendo, segue (o `up -d` falha e o portão
# constrói aqui, como sempre); sem resposta, recusa com o CRM no ar.
step "Baixando as imagens da versão nova (o CRM segue no ar)"
VERSAO_ALVO="${TARGET_TAG#v}"
DOWNLOAD_ANTECIPADO=0
baixar_imagens_da_versao .env "$VERSAO_ALVO" || DOWNLOAD_ANTECIPADO=$?
case "$DOWNLOAD_ANTECIPADO" in
0) c_grn "✓ imagens da versão ${VERSAO_ALVO} no disco — a parada do CRM fica só para o banco e o reinício" ;;
2)
  if ! build_local_permitido "$VERSAO_ALVO"; then
    # O código volta para onde estava: com o disco na versão nova e a imagem na
    # velha, a próxima execução cairia em "já está na versão mais recente" e não
    # sairia de lá (é a armadilha descrita em `image_desatualizada`). O backup e,
    # no single-server, o Supabase já andaram; o CRM, o banco dele e os pins de
    # versão do `.env`, não.
    if [ -n "$CODIGO_ANTES" ] && git checkout --quiet "$CODIGO_ANTES" 2>/dev/null; then
      CODIGO_VOLTOU="o código voltou para a versão anterior"; DE_NOVO=""
      # As funções em memória são as da versão que não veio, e ela pode não conhecer os trabalhadores.
      source "$KIT_DIR/_common.sh"
      TRABALHADORES_REMOVIDOS=""
      subir_trabalhadores || avisar_trabalhadores_parados
      # Quem já estava na tag (imagem velha, ou --force) só passa da saída de
      # "nada a atualizar" pedindo de novo do mesmo jeito.
      { [ -n "$MESMA_TAG" ] || [ -n "$FORCE" ]; } && DE_NOVO=" --force"
    else
      CODIGO_VOLTOU="o código da $TARGET_TAG ficou no disco"; DE_NOVO=" --force"
    fi
    # A vigília do passo 1.6 sai junto: o que roda é a versão de antes, intacta,
    # e uma marca de pé transformaria a próxima queda qualquer, nas duas horas
    # seguintes, numa "volta" para a mesma versão que está no ar.
    vigia_encerrar
    refuse "Atualização interrompida ANTES de parar o CRM: a imagem do app da $TARGET_TAG não desceu e o registro de imagens não responde.
  O CRM segue no ar na versão anterior; o banco dele e as versões gravadas no .env não foram tocados, e ${CODIGO_VOLTOU}.
  Sem resposta do registro, construir aqui gastaria a memória desta VPS (#1955).
  Rode de novo em alguns minutos:
    bash hostgator-setup-kit/update.sh --to ${TARGET_TAG}${DE_NOVO}
  Para construir as imagens aqui DE PROPÓSITO (mais lento, exige memória):
    DESKCOMM_BUILD_LOCAL=1 bash hostgator-setup-kit/update.sh --to $TARGET_TAG --force"
  fi
  c_ylw "  O registro responde: sigo, e se o reinício não achar a imagem do app, ela é construída aqui (15 a 25 min, com o CRM parado)." ;;
esac

# ── 4. Banco: schema + correções de dados (schema ANTES do app) ──────────────
# O baseline é idempotente e auto-curativo. Re-aplicar numa base que JÁ existe
# gera erros do tipo "já existe" / "multiple primary keys" — isso é ESPERADO e
# inofensivo (são objetos que já estavam lá). Filtramos esse ruído e só
# mostramos problemas de verdade. Erro de disputa com o app no ar (deadlock)
# faz o arquivo ser aplicado de novo: ver `reaplicar_baseline` em _common.sh.
# Re-aplicar o baseline é DDL, então vai por `url_do_schema` (_common.sh) e não
# pela string do app: numa instalação em Supabase próprio, com a role menor no
# `.env` como recomendamos, este passo passava a falhar em silêncio a cada
# atualização — e é o update.sh que entrega migration nova ao clone (issue #192).
# ── NINGUÉM FALA COM O BANCO ENQUANTO ELE MUDA ───────────────────────────────
#
# Medido nesta instalação, no mesmo dia e com o mesmo arquivo:
#   tudo de pé ................................ 113 travamentos
#   CRM parado ................................  60 travamentos
#   CRM + rest + realtime + studio parados ....   0 travamentos
#
# Travamento aqui não é lentidão: quando o `create policy` trava, o `drop` que
# veio antes já valeu. A regra some, o banco nega a leitura em silêncio, e a
# tela fica vazia — indistinguível de "não há nada aqui".
#
# Custa ~16s (medido: parar 10,3s, subir 6,0s) numa atualização cuja mediana
# real é 308s e cuja variação natural entre duas rodadas foi de 785s. Fica
# abaixo do ruído que já existe.
#
# O `trap` é o que impede um erro no meio de deixar a instalação pela metade:
# qualquer saída — sucesso, erro ou interrupção — devolve as peças do Supabase.
# EXIT nao basta: interrupcao (Ctrl+C, cron matando a rodada, reinicio da
# maquina) nao passa por ele em todos os casos — e o desfecho seria a
# instalacao com as pecas do banco paradas, que foi o que se mediu.
trap restaurar_servicos EXIT INT TERM HUP
[ -z "${TRABALHADORES_REMOVIDOS:-}" ] || trap 'restaurar_servicos; avisar_da_volta_incompleta' EXIT

step "Atualizando o banco de dados"
# O que sobrou de errado no banco, para ser repetido no FIM da execução.
# Vazio = o banco terminou limpo (ou não havia baseline para aplicar).
BANCO_INCOMPLETO=""
# As linhas que repetir NÃO cura: as que não são de disputa nem de conexão
# (permissão, dado). Vazio com BANCO_INCOMPLETO cheio = só o banco ocupado.
BANCO_RESTANTE=""
# O baseline entrou inteiro, mas a conferência do acesso reprovou (ou não rodou).
ACESSO_REPROVADO=""
# O que fazer, dito por causa, no passo 4 e de novo no fim. Rodar o update.sh sem
# --force responderia "já está na versão mais recente" e não tocaria no banco.
# O backup não é saída aqui: o restore.sh só restaura num banco vazio (#2120).
orientar_banco_incompleto() {
  if [ -n "${ACESSO_REPROVADO:-}" ]; then
    c_ylw "  As mudanças do banco entraram, mas as regras de acesso dele não conferem com o que o"
    c_ylw "  produto declara. Repita a conferência:"
    c_ylw "    bash hostgator-setup-kit/update.sh --to $TARGET_TAG --force"
    c_ylw "  Se o aviso voltar, guarde esta tela e peça ajuda."
    return 0
  fi
  # As duas metades SOMAM: uma lista pode ter disputa (que repetir cura) e erro de
  # permissão ou de dado (que não). Escolher uma só escondia a ação possível.
  if [ "$BANCO_RESTANTE" != "$BANCO_INCOMPLETO" ]; then
    c_ylw "  Parte não aplicou porque o banco seguiu ocupado ou fora de alcance nas $BASELINE_PASSADAS passadas."
    c_ylw "  Confira se o banco está no ar e repita a atualização, de preferência num horário de pouco"
    c_ylw "  movimento (reaplica o banco; o site pode piscar por alguns segundos):"
    c_ylw "    bash hostgator-setup-kit/update.sh --to $TARGET_TAG --force"
  fi
  case "$BANCO_RESTANTE" in
    "") ;;
    *permission\ denied*|*must\ be\ owner*|*permissão\ negada*)
      c_ylw "  Há erros de PERMISSÃO, e esses repetir não cura: a conexão do .env não é o dono do banco."
      c_ylw "  Num Supabase próprio, declare SUPABASE_DB_ADMIN_URL no .env — é ela que roda o schema — e"
      c_ylw "  repita a atualização:"
      c_ylw "    bash hostgator-setup-kit/update.sh --to $TARGET_TAG --force" ;;
    *"modulo suspenso na atualizacao"*)
      # A linha da conferência NOMEIA o módulo e manda olhar a coluna do motivo; o motivo
      # e o dono da tabela saem de `relatar_modulos_suspensos`, logo acima (#5537). Sem esta
      # ramificação o desfecho era "guarde a mensagem e peça ajuda" — opaco para uma causa
      # que o banco já sabe responder.
      c_ylw "  Há módulo opcional SUSPENSO: o motivo de cada um está listado acima, com o que fazer"
      c_ylw "  quando é caso de dono de tabela." ;;
    *)
      c_ylw "  O resto dos erros acima repetir não cura: guarde a mensagem e peça ajuda." ;;
  esac
  c_ylw "  O backup feito antes desta atualização NÃO volta por cima deste banco (o restore.sh só"
  c_ylw "  restaura num banco vazio). Se precisar voltar o banco ao estado anterior, peça ajuda."
}
if [ -f supabase/baseline.sql ]; then
  # O aviso PRIMEIRO: entre pausar e anunciar, quem estivesse com a tela aberta
  # veria o erro do navegador, que e o desfecho que esta onda existe para tirar.
  manutencao_sobe
  parar_trabalhadores || true
  pausar_o_que_fala_com_o_banco
  # Extensões que o schema exige (idempotente; iguais ao install.sh).
  pg_container postgres:17-alpine psql "$(url_do_schema)" -c \
    "create extension if not exists vector with schema public; create extension if not exists citext with schema public; create extension if not exists pg_trgm with schema public;" \
    >/dev/null 2>&1 || true

  # ── O LOG DO BANCO FICA GUARDADO ──────────────────────────────────────────
  #
  # Ele era descartado: a saída do psql servia só para o filtro de erros e
  # morria com a função. O que o agente guarda em `system_update_runs.log_tail`
  # é a CAUDA da atualização — Docker e reinício —, e o banco acontece antes.
  #
  # Medido em 2026-09-12, numa instalação real: duas regras de isolamento
  # sumiram durante uma atualização, o funil ficou vazio para todo mundo, e não
  # houve como saber por quê — a evidência tinha sido jogada fora. A única coisa
  # que restou foi a hipótese.
  #
  # O segundo argumento de `reaplicar_baseline` já existe para isto e recebe
  # TODAS as passadas, cada uma com cabeçalho — melhor que a saída da última.
  BANCO_OK=1
  reaplicar_baseline "$PROJECT_DIR/supabase/baseline.sql" "$PROJECT_DIR/.deskcomm-banco.log" || BANCO_OK=""
  if [ -n "$BANCO_OK" ] && ! conferir_regras_de_acesso; then BANCO_OK=""; ACESSO_REPROVADO=1; fi
  if [ -n "$BANCO_OK" ]; then
    if [ "$BASELINE_PASSADAS" -gt 1 ]; then
      c_grn "✓ banco atualizado na passada $BASELINE_PASSADAS — as anteriores não aplicaram tudo (banco ocupado ou conexão instável; o que faltou está listado acima)."
    else
      c_grn "✓ banco atualizado (e conversas reorganizadas, se havia bagunça)."
    fi
  else
    BANCO_INCOMPLETO="$BASELINE_INESPERADO"
    # Acesso reprovado não é migration que faltou: o schema entrou, e parar aqui
    # deixaria o app velho sobre ele. A atualização segue, sem o ✓ e com o aviso
    # no fim — a não ser na volta de um backup (`acesso_pendente`, abaixo).
    [ -n "$ACESSO_REPROVADO" ] \
      || BANCO_RESTANTE="$(printf '%s\n' "$BANCO_INCOMPLETO" | grep -viE "$BASELINE_ERROS_DE_DISPUTA" || true)"
    c_ylw "⚠ Apareceram avisos no banco que NÃO são os esperados:"
    # Sem `| head`: com pipefail, o head que fecha cedo mata o printf com SIGPIPE
    # numa lista grande — e o set -e derrubava o script aqui, antes do aviso de
    # PERMISSÃO, que foi escrito justamente para ela.
    listar_erros_do_banco "$BANCO_INCOMPLETO" 20
    c_ylw "  O app pode ainda funcionar."
    # O motivo do módulo suspenso vem do banco, num SELECT separado — a mensagem do
    # baseline não o carrega de propósito, para não casar com a lista de benignos
    # (ver `relatar_modulos_suspensos`, _common.sh). A falha desta leitura é muda.
    relatar_modulos_suspensos "$TARGET_TAG" || true
    orientar_banco_incompleto
  fi
  # ── E AS REGRAS DE ISOLAMENTO SÃO CONFERIDAS ──────────────────────────────
  #
  # ## Por que isto existe
  #
  # O baseline aplica cada regra como APAGAR e depois CRIAR — é o único jeito
  # portável, porque o Postgres não tem `create or replace policy`. E esta
  # atualização roda SEM parar em erro, de propósito, para um clone bagunçado
  # conseguir se curar.
  #
  # As duas coisas juntas têm um desfecho ruim: se o "criar" falha, o "apagar"
  # já valeu. A regra some, a atualização segue e reporta SUCESSO. Com a regra
  # de leitura ausente e a segurança por linha ligada, o Postgres nega tudo —
  # sem erro, sem aviso. A tela mostra uma lista vazia, que é indistinguível de
  # "não há nada aqui".
  #
  # Medido: o dono de uma instalação descobriu horas depois, pelo funil vazio, e
  # não pela atualização que tinha acabado de dizer "concluída com sucesso".
  #
  # ## A régua, e por que não é "toda regra que o arquivo cria"
  #
  # O baseline CRIA e depois APAGA a mesma regra de propósito em vários pontos —
  # é assim que uma regra antiga vira três novas (`conversations_agent_write`
  # virou insert/update/delete). Contar toda criação daria falso positivo em
  # cima de decisão deliberada, e falso positivo derruba a confiança no aviso
  # inteiro. Vale a ÚLTIMA operação de cada regra no arquivo: quem termina
  # criada é esperada; quem termina apagada, não.
  #
  # ── E A COMPARAÇÃO RODA EM ORDEM DE BYTES, SEMPRE ─────────────────────────
  #
  # ⛔ `sort` e `comm` precisam concordar na ordenação. No GNU coreutils os dois
  # seguem o mesmo locale e concordam (medido: Ubuntu 20.04–25.10, Debian 12,
  # AlmaLinux 8/9 dão 0 em C, C.UTF-8, en_US e pt_BR). No Ubuntu 26.04, que troca
  # o coreutils pelo uutils (Rust, 0.8.0), o `sort` ordena pelo locale e o `comm`
  # compara BYTES: sob en_US/pt_BR.UTF-8, `orgs_select` cai entre `org_guardrail_*`
  # e `org_voice_calls_*`, o `comm` perde o passo — "comm: file 2 is not in
  # sorted order" na stderr — e o que devolve depois é lixo.
  #
  # MEDIDO numa instalação real, 2026-09-28: com as 114 regras TODAS no banco, a
  # comparação acusou 2 faltando (`org_voice_calls_admin_write` e
  # `org_voice_calls_select`). O alarme falso faz o script tentar recriar as
  # duas, o banco responde "already exists", a conferência seguinte tropeça no
  # mesmo erro de ordenação — e a atualização PARA, deixando o aviso de
  # manutenção de pé. O CRM passou 8 horas em 503 com o banco íntegro, e a tela
  # mandava o dono procurar regra que nunca faltou.
  #
  # A cura é forçar o locale da comparação para `C`, que é ordem de bytes: aí o
  # `sort` produz exatamente o que o `comm` espera, em qualquer ambiente.
  #
  # ⚠️ `LC_COLLATE=C` NÃO basta, e a diferença custa uma sessão de depuração:
  # o POSIX dá precedência a `LC_ALL` sobre `LC_COLLATE`, então basta alguém
  # exportar `LC_ALL=…UTF-8` — systemd, um `docker exec`, o terminal de quem
  # roda o update à mão — para o pin virar enfeite e o defeito voltar inteiro.
  # MEDIDO, com as 114 regras reais: `LC_ALL=C` devolve 0 em qualquer condição;
  # `LC_COLLATE=C` devolve 0 com `LC_ALL` vazio e 2 com `LC_ALL` preenchido.
  # `LC_ALL=C` vale só para os comandos abaixo — não alcança as mensagens.
  # ── E A REGRA É UM COMANDO, NÃO UMA LINHA ─────────────────────────────────
  #
  # ⛔ O awk lia LINHA A LINHA e só enxergava `create policy X on public.Y`
  # quando nome e tabela estavam na MESMA linha. Isso deixou de valer para
  # metade do arquivo: desde o #1906 boa parte das regras é escrita em DUAS
  # linhas (`create policy X` / `on public.Y`), justamente para o `update.sh`
  # ANTIGO — o que está no disco de quem atualiza e lê este texto — não cobrar
  # regra de módulo não instalado. O efeito colateral medido: das 386 regras do
  # baseline, 49 (12,7%) ficaram INVISÍVEIS à conferência, entre elas
  # `conversations`/`messages`/`conversation_participants` e as 8 do módulo de
  # honorários. Numa instalação COM o módulo e uma dessas regras apagada, a
  # atualização dizia "✓ 337 declaradas, todas no lugar" e seguia — o buraco
  # silencioso que esta conferência existe para fechar.
  #
  # A leitura passa a ser por COMANDO (`RS = ";"`), então a forma do texto não
  # muda o resultado: uma linha ou dez, o comando é o mesmo. Comentário é
  # removido antes de casar (há comentário que cita `create policy`), e vale a
  # ÚLTIMA operação de cada regra, como antes.
  esperadas="$(awk '
    BEGIN { RS = ";" }
    {
      rec = $0
      gsub(/--[^\n]*/, "", rec)
      if (match(rec, /create policy[[:space:]]+"?[a-zA-Z0-9_]+"?[[:space:]]+on[[:space:]]+public\.[a-zA-Z0-9_]+/)) {
        linha = substr(rec, RSTART, RLENGTH); acao = "create"
      } else if (match(rec, /drop policy if exists[[:space:]]+"?[a-zA-Z0-9_]+"?[[:space:]]+on[[:space:]]+public\.[a-zA-Z0-9_]+/)) {
        linha = substr(rec, RSTART, RLENGTH); acao = "drop"
      } else next
      gsub(/.*policy (if exists )?"?/, "", linha)
      gsub(/"?[[:space:]]+on[[:space:]]+public\./, "|", linha)
      estado[linha] = acao
    }
    END { for (k in estado) if (estado[k] == "create") print k }
  ' supabase/baseline.sql | LC_ALL=C sort -u)"

  # ── E SÓ SE COBRE QUEM TEM A RELAÇÃO NO BANCO ──────────────────────────────
  #
  # MEDIDO na issue #1897: as 8 regras de honorários moram DENTRO do corpo de
  # public.fn_honorarios_provisionar() (supabase/baseline.sql:36801, primeira
  # policy em :36896), e essa função só executa quando um administrador chama
  # fn_modulo_instalar('honorarios', …) — criar a função não cria tabela nenhuma,
  # como a própria migration 0480 / ADR-0002 avisa. Num VPS SEM o módulo,
  # honorarios_contratos e honorarios_parcelas não existem: o awk de cima enxerga
  # o `create policy` no TEXTO do arquivo, a recriação responde
  # `relation does not exist`, a segunda conferência acusa as MESMAS 8 e o script
  # sai em 1 com o CRM parado — era a atualização inteira de toda instalação sem
  # o módulo de honorários (a tela mostrava as 8 e mais nada).
  #
  # A régua passa a cobrir só policy cuja RELAÇÃO já existe em `public`. É mais
  # genérico do que caçar `$f$`/`$$` no texto: cobre os próximos módulos da
  # ADR-0002, venham eles por corpo de função, por migration ou por qualquer
  # outra forma de escrever o baseline. E NÃO afrouxa nada: policy de tabela que
  # EXISTE continua sendo cobrada, que é o caso para o qual o aviso existe — a
  # regra que some do banco com a tabela de pé continua derrubando a atualização.
  #
  # ⚠️ Se a consulta vier VAZIA (banco fora do ar, URL trocada), NÃO se filtra.
  # Sem a lista de relações, filtrar derrubaria `esperadas` inteira e o ✓ sairia
  # com "0 declaradas" — o aviso viraria mudo exatamente quando ninguém consegue
  # ler o banco. Vale o comportamento antigo, que é barulhento: tudo é cobrado e
  # a conferência para. Surdo nunca.
  tabelas="$(pg_container -i postgres:17-alpine psql "$(url_do_schema)" -t -A -c \
    "select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
       where n.nspname='public';" 2>/dev/null | LC_ALL=C sort -u)"

  if [ -n "$tabelas" ]; then
    # `esperadas` é `regra|tabela`; o filtro olha só a tabela. A saída do awk
    # segue a ordem do SEGUNDO arquivo (o `esperadas` já ordenado), e o
    # segundo `sort` reforça o MESMO pino de antes (LC_ALL=C): o `comm` logo
    # abaixo lê em `LC_ALL=C` e não perdoa entrada fora de ordem.
    esperadas="$(awk 'NR == FNR { existe[$0] = 1; next }
      { split($0, par, "[|]"); if (existe[par[2]]) print }' \
      <(printf '%s\n' "$tabelas") <(printf '%s\n' "$esperadas") | LC_ALL=C sort -u)"
  fi

  existentes="$(pg_container -i postgres:17-alpine psql "$(url_do_schema)" -t -A -F'|' -c \
    "select p.polname, c.relname from pg_policy p join pg_class c on c.oid=p.polrelid
       join pg_namespace n on n.oid=c.relnamespace where n.nspname='public';" 2>/dev/null | LC_ALL=C sort -u)"

  faltando="$(LC_ALL=C comm -23 <(printf '%s\n' "$esperadas") <(printf '%s\n' "$existentes") || true)"

  if [ -n "$faltando" ]; then
    # ── RECRIAR AS QUE FALTAM, NUNCA REAPLICAR O ARQUIVO ─────────────────────
    #
    # ⚠️ Isto corrige o que este script fazia antes: reaplicar o baseline inteiro
    # e conferir de novo. Aquilo era o que eu tinha feito no servidor, e a
    # medição mostrou que NÃO FECHA — reaplicar não converge. A segunda passada
    # devolveu `conversations_select` e levou embora `conversations_agent_insert`;
    # a terceira trocou o conjunto outra vez. Cada passada sorteia, porque cada
    # passada é a mesma corrida de APAGAR e CRIAR 92 vezes.
    #
    # Recriar só o que falta é um punhado de comandos rápidos, com muito menos
    # superfície para travar. E roda com os serviços ainda PARADOS, que é a
    # única janela sem disputa.
    #
    # E não é uma segunda cópia das 92 declarações: o comando sai do PRÓPRIO
    # `baseline.sql`, recortado dele. Nada aqui sabe o que uma regra diz.
    c_ylw "⚠ Faltaram regras de isolamento. Recriando exatamente as que faltam…"
    faltam_arq="$PROJECT_DIR/.deskcomm-regras-faltando.txt"
    printf '%s\n' "$faltando" > "$faltam_arq"

    # A régua junta o comando INTEIRO — uma regra real ocupa várias linhas, e
    # recortar só a primeira produziria SQL sem predicado e sem `;`, que falha
    # deixando a impressão de que tentou. E vale a ÚLTIMA operação de cada
    # regra: quem o arquivo cria e depois apaga de propósito não é recriada.
    # /!\ O arquivo do que falta entra como PRIMEIRO ARQUIVO do awk, e nao por
    # `-v`. MEDIDO: `awk -v var=valor` processa sequencias de escape no valor,
    # entao um caminho do Windows (C:\Users\...) perde as barras e o awk le um
    # arquivo que nao existe — devolvendo vazio, EM SILENCIO, como se nada
    # faltasse. Numa VPS Linux nao doeria; o teste pegou antes de virar aposta.
    recria="$(awk '
      NR == FNR { sub(/[ \t\r]+$/, "", $0); if ($0 != "") quero[$0] = 1; next }
      /create policy|drop policy if exists/ { buf = ""; coletando = 1 }
      coletando { buf = buf $0 "\n" }
      coletando && /;[ \t]*$/ {
        coletando = 0
        # [[:space:]] e nao um espaco: a regra pode estar partida em duas linhas
        # (`create policy X` / `on public.Y`), como o baseline escreve desde o
        # #1906 — com o espaco literal o `k` nao casava, a regra ficava sem
        # `texto` e a recriacao das que faltam imprimia NADA em silencio.
        if (match(buf, /drop policy if exists[[:space:]]+"?[a-zA-Z0-9_]+"?[[:space:]]+on[[:space:]]+public\.[a-zA-Z0-9_]+/)) { k = substr(buf, RSTART, RLENGTH); acao = "drop" }
        else if (match(buf, /create policy[[:space:]]+"?[a-zA-Z0-9_]+"?[[:space:]]+on[[:space:]]+public\.[a-zA-Z0-9_]+/)) { k = substr(buf, RSTART, RLENGTH); acao = "create" }
        else next
        gsub(/.*policy (if exists )?"?/, "", k); gsub(/"?[[:space:]]+on[[:space:]]+public\./, "|", k)
        estado[k] = acao; if (acao == "create") texto[k] = buf
      }
      END { for (k in quero) if (estado[k] == "create") printf "%s", texto[k] }
    ' "$faltam_arq" supabase/baseline.sql)"

    if [ -n "$recria" ]; then
      printf '%s\n' "$recria" | pg_container -i postgres:17-alpine \
        psql "$(url_do_schema)" >> "$PROJECT_DIR/.deskcomm-banco.log" 2>&1 || true
    fi
    rm -f "$faltam_arq"

    existentes="$(pg_container -i postgres:17-alpine psql "$(url_do_schema)" -t -A -F'|' -c \
      "select p.polname, c.relname from pg_policy p join pg_class c on c.oid=p.polrelid
         join pg_namespace n on n.oid=c.relnamespace where n.nspname='public';" 2>/dev/null | LC_ALL=C sort -u)"
    # Mesma ordenação da primeira conferência, e pelo mesmo motivo: `LC_ALL=C`
    # é o que faz `sort` e `comm` concordarem. Ver o bloco acima.
    faltando="$(LC_ALL=C comm -23 <(printf '%s\n' "$esperadas") <(printf '%s\n' "$existentes") || true)"
  fi

  if [ -n "$faltando" ]; then
    c_red "⛔ REGRAS DE ISOLAMENTO AUSENTES — NÃO use o sistema até resolver."
    c_red "   Sem elas o banco NEGA a leitura em silêncio: telas aparecem VAZIAS,"
    c_red "   sem erro nenhum, e isso é indistinguível de 'não há dados'."
    printf '%s\n' "$faltando" | sed 's/|/ na tabela /; s/^/   • /' | head -20
    c_ylw "   O log do banco está em .deskcomm-banco.log — mande-o para o suporte."
    c_ylw "   O backup NÃO volta por cima deste banco (restore.sh só em banco vazio): peça ajuda."
    # ⛔ E A ATUALIZAÇÃO PARA AQUI.
    #
    # Antes ela seguia: imprimia este bloco vermelho e ia para o passo 5, que
    # sobe o app com a imagem nova. O CRM voltava ao ar sem regra de isolamento,
    # mostrando tela vazia para todo mundo — e o vermelho já tinha rolado para
    # fora da tela. Foi assim que o dono da instalação descobriu pelo funil,
    # horas depois, e não pela atualização.
    #
    # O `trap` (logo acima do passo do banco) devolve as peças do Supabase e
    # deixa o CRM parado de propósito. Um CRM fora do ar é um problema visível
    # que alguém resolve; um CRM no ar sem isolamento, não.
    REGRAS_FALTANDO="$faltando"
    exit 1
  else
    c_grn "✓ regras de isolamento conferidas ($(printf '%s\n' "$esperadas" | grep -c . ) declaradas, todas no lugar)."
    # ── O BANCO RELIGA AQUI, e nao no fim do script ──────────────────────────
    #
    # MEDIDO na instalacao real em 2026-09-13: as pecas pararam as 03:10:18 e o
    # script so terminou as 03:13:09. QUASE TRES MINUTOS sem o Supabase — e nao
    # por falha: por DESENHO. A volta so acontecia no gatilho de saida, depois
    # de baixar imagem, recriar conteiner e esperar o healthcheck do app.
    #
    # Nada disso precisa do Supabase parado. O que precisava era o DDL, e ele
    # acabou na linha de cima — junto com a conferencia das regras, que e o
    # unico motivo de esperar ate aqui em vez de religar antes.
    #
    # Fica no ramo do SUCESSO de proposito: com regra faltando o script sai no
    # `exit 1` acima, e a volta das pecas vira responsabilidade do gatilho de
    # saida — que religa o banco e deixa o CRM parado, como deve.
    # Banco, acesso e isolamento conferidos: é o que uma restauração pendente
    # esperava para o sistema poder voltar.
    if [ -n "$BANCO_OK" ]; then
      if acesso_pendente && [ "${SINGLE_SERVER:-0}" != "1" ] && [ -z "$PARADOS" ]; then
        c_ylw "⚠ Supabase na nuvem: se a Data API está desligada no painel, ligue-a agora; se a conferência de saúde do app falhar abaixo, repita-a com: bash hostgator-setup-kit/healthcheck.sh"
      fi
      acesso_concluido
    fi
    religar_o_supabase
  fi
else
  c_ylw "⚠ supabase/baseline.sql não encontrado — pulei a parte do banco."
fi
# Retentativa não cura estes: a migration NÃO chegou, e seguir daqui trocava o
# app por cima de um banco pela metade com status 0 — o "deu certo" do cron.
# DEPOIS da conferência das regras de isolamento, nunca antes: ela recria as que
# faltam e, se não conseguir, mantém o CRM parado. Sair antes dela deixaria o
# trap subir o app sem regra — tela vazia para todo mundo.
if acesso_pendente; then
  die "As regras de acesso do banco ainda não conferem. A atualização PARA aqui, com o sistema desligado."
fi
[ -z "$BANCO_RESTANTE" ] || die "O banco NÃO terminou limpo e os erros acima repetir não cura: a migration NÃO chegou. A atualização PARA aqui."
[ -n "${DESKCOMM_AGENT_REPORT:-}" ] && eval "${DESKCOMM_AGENT_REPORT_CMD}" banco

# ── 4.5 E-mails de acesso, para quem já estava instalado ────────────────────
# Só COM o token no ambiente, e por isso duas coisas:
#
#  - é assim que um clone ANTIGO recebe os e-mails com a marca dele. O
#    `install.sh` dele nunca chamou este passo (ele não existia), e nenhuma
#    atualização toca em config de auth por conta própria;
#  - sem o token, o script imprimiria o passo manual — útil UMA vez, na
#    instalação, e ruído em toda atualização a partir daí. Atualização que
#    resmunga toda vez ensina a ignorar a saída dela.
#
# E sem o token, UMA vez na vida: quem instalou antes de a entrevista pedir o
# token tem o Site URL do projeto em `localhost:3000` — o link de "esqueci minha
# senha" leva a uma máquina que não existe fora do laptop de quem desenvolve.
# Esse parque não é alcançado por nada: o `install.sh` dele não perguntou o
# token, e o bloco acima só roda com token. Sem esta linha, a população
# REALMENTE quebrada hoje nunca fica sabendo.
#
# Uma vez, e nunca mais — o marcador em disco garante isso, que é o que separa
# um recado de um resmungo mensal. E o texto CONFERE, não acusa: quem já
# configurou à mão está certo, e ler "seus e-mails estão quebrados" numa
# atualização que correu bem seria alarme falso na cara de quem fez tudo certo.
AVISO_SITE_URL=""
MARCA_AVISO_SITE_URL="$PROJECT_DIR/.deskcomm-site-url-avisado"
if [ -n "${SUPABASE_ACCESS_TOKEN:-}" ]; then
  bash "$KIT_DIR/marca-emails.sh" --projeto "$PROJECT_DIR" || true
  : > "$MARCA_AVISO_SITE_URL" 2>/dev/null || true   # o passo automático rodou
elif [ ! -e "$MARCA_AVISO_SITE_URL" ]; then
  AVISO_SITE_URL=1
fi

# ── 5. App novo ──────────────────────────────────────────────────────────────
step "Reiniciando o app na versão nova"
# Imagem da TAG publicada (não "latest" solto): garante que o código (checkout
# acima) e a imagem do container sejam sempre da mesma versão. Gravada no .env,
# não só exportada: o compose lê a imagem de lá, e um `up -d` rodado à mão
# depois voltaria pro ":latest" do install — desfazendo a atualização.
#
# As TRÊS imagens são gravadas juntas, na mesma versão. O worker e o scheduler
# passaram a ter imagem publicada porque, antes, eram `build:`-only no compose:
# `dc pull` os PULAVA ("Skipped - No image to be pulled") e o `dc up -d` abaixo
# recriava o contêiner sobre a imagem velha, sem `--build`. Resultado: o worker
# — que é o runtime do agente de IA — ficava congelado no código do dia da
# instalação e atravessava todas as atualizações. Esta é a linha que conserta
# isso para o parque já instalado, sem que ninguém precise editar arquivo.
#
# `gravar_imagens` também resolve o pull_policy pela mutabilidade da tag: como
# aqui o alvo é sempre uma tag de versão (imutável), sai `missing`. Isso além de
# tudo desfaz o "missing" que um rollback anterior deixava para trás — antes ele
# ficava no .env para sempre, e o `up -d` manual do dono nunca mais puxava nada.
# Lido ANTES de `gravar_imagens` corrigir — senão a informação some. Este é o
# estado que a execução ANTERIOR deixou, e o dono nunca soube: o `update.sh`
# antigo grava só `APP_IMAGE`, e o worker fica seguindo um canal móvel.
PIN_FALTANDO_ANTES="$(pin_incompleto .env)"

# O snapshot que torna o rollback possível (#1955, critério 4): os OITO pins de
# versão do `.env` ANTES de gravar os novos. É a última janela em que a versão
# anterior ainda está escrita — depois de `gravar_imagens` + dos `export` logo
# abaixo, TODO `up -d` seguinte (inclusive o da volta e o do gatilho de saída)
# já aponta para a versão nova. É por isso que a instalação da issue terminou
# com os serviços em `Created`: a "volta" usava imagens que não existiam.
armar_rollback_de_versao .env

# `VERSAO_ALVO` vem do passo 3.5, que baixou exatamente estas imagens.
export APP_IMAGE="${IMG_APP}:${VERSAO_ALVO}"
export WORKER_IMAGE="${IMG_WORKER}:${VERSAO_ALVO}"
export SCHEDULER_IMAGE="${IMG_SCHEDULER}:${VERSAO_ALVO}"
export VOICE_AGENT_IMAGE="${IMG_VOICE_AGENT}:${VERSAO_ALVO}"
# ── A IDENTIDADE DO BUILD QUE O `up -d` FAZ SOZINHO (#5196) ─────────────────
#
# Worker, scheduler e voice-agent têm `build:` ao lado do `image:` e o Compose
# os constrói sozinhos quando a imagem não desceu no passo 3.5 — gravando SOB A
# TAG OFICIAL desta versão (`${WORKER_IMAGE}` etc.). Até aqui esse caminho
# passava ZERO de identidade: a imagem saía com `APP_VERSION=dev` (o default
# dos Dockerfiles) e sem `org.opencontainers.image.revision`, e o
# `_runtime.sh` — que lê exatamente esse label — gravava `source_verified:
# false`. Com `*_PULL_POLICY=missing` no `.env`, a tag já existia no disco e o
# Docker nunca mais puxava a oficial: a confirmação de versão do parque ficava
# travada sem ninguém ter pedido build nenhum.
#
# `APP_VERSION` é a versão ALVO: o código no disco É ela (o `git checkout` da
# tag aconteceu lá em cima). `APP_REVISION` é o commit que o `checkout` deixou
# — a revisão de onde a imagem é construída de verdade —, mas SÓ com a árvore
# limpa: o `git checkout` mantém mudança local que não diverge da versão nova,
# e o `COPY . .` a levaria para dentro de uma imagem carimbada como oficial.
# Árvore suja, ou git que não responde, vai vazia: label vazio é aceito pelo
# Compose e o `_runtime.sh` já o trata como não-medido (igual a hoje). A regra
# mora em `revisao_da_arvore_limpa` (_common.sh). Nada de herdar `APP_REVISION`
# do ambiente: o valor é medido aqui, nunca aceito de fora.
export APP_VERSION="$VERSAO_ALVO"
export APP_REVISION="$(revisao_da_arvore_limpa "$PROJECT_DIR")"
# `gravar_imagens` também cria, só na lacuna, o par VAPID dos avisos com o app
# fechado (`completar_par_vapid`), e nunca troca um par que já existe. Mora lá
# dentro, e não numa linha daqui, porque é ela que o update.sh ANTIGO chama
# depois de reler o kit: assim o par chega já na primeira atualização, antes do
# `up -d` abaixo.
gravar_imagens .env "$VERSAO_ALVO"

# Os segredos da chamada de voz (spec 18), para quem instalou antes dela existir.
# LACUNA apenas — chave presente, mesmo vazia, é decisão de quem opera. Isto NÃO
# liga a feature: sem `voz` em COMPOSE_PROFILES o serviço nem é criado. O que
# isto compra é o dia em que o dono QUISER ligar não começar por inventar dois
# segredos num editor dentro da VPS, que é o passo manual que a doutrina de
# packaging proíbe.
VOZ_CRIADA="$(completar_segredos_da_voz .env)" || VOZ_CRIADA=""
[ -n "$VOZ_CRIADA" ] && c_ylw "  (preparei as credenciais da chamada de voz no .env — ela segue DESLIGADA)"

# Sem `dc pull` aqui (#5580): as imagens desceram no passo 3.5, com o CRM no ar.
# Este ponto rodava com app, worker e scheduler PARADOS, e o download inteiro
# era tempo de CRM fora do ar. O `up -d` logo abaixo sobe o que já está no
# disco (`missing`, gravado por `gravar_imagens`) e só busca no registro a peça
# que o passo 3.5 não trouxe. Worker, scheduler e voz têm `build:` ao lado do
# `image:`, e o Compose os constrói sozinho em QUALQUER falha de pull (medido —
# não só na de arquitetura). O `app` fica SEM `build:` de propósito (#1060): se
# a imagem dele não está no disco, o `up -d` FALHA e quem decide é o portão
# `build_local_permitido` mais abaixo — que o passo 3.5 já consultou, e com o
# registro fora ele recusou antes de parar qualquer coisa.

# A rede do proxy externo é declarada como EXTERNA no compose: se ela sumiu
# (um `docker network prune`, ou o `down -v` que o próprio kit ensina como
# caminho de recomeço), o `up -d` abaixo morre em "network X declared as
# external, but could not be found" — e este script roda sozinho pelo agent.sh,
# então ninguém está lendo a tela para decifrar isso. Mesma função do install.sh.
garantir_rede_do_proxy
# Antes de qualquer `up -d`: a configuração NOVA do Caddy (Caddyfile desta
# versão + caddy-sites/ do operador + imagem já puxada) passa pela conferência.
# Recusada, nem o `up -d` do parque nem a recriação lá embaixo tocam no proxy
# que está no ar (#2724; ver conferir_config_do_proxy em _common.sh).
PROXY_RECUSA=""
case "${REVERSE_PROXY:-caddy}" in
traefik|npm|cloudflared) ;;
*) conferir_config_do_proxy || true ;;
esac
# O `up -d` falha por imagem ausente no disco e, com ele, a atualização inteira:
# numa VPS de arquitetura diferente da das imagens publicadas o `pull` acima não
# traz nada. Worker, scheduler e voz têm `build:` ao lado do `image:` e o
# Compose os constrói sozinho em QUALQUER falha de pull (medido — tag
# inexistente, registro fora por DNS, "no matching manifest"); o `app` NÃO tem,
# de propósito (#1060) — é a falta da imagem dele que faz o `up -d` falhar e
# entrega a decisão a esta guarda, única que julga quando o registro não
# responde. Sem ela o script terminava como se tivesse dado certo e o dono
# ficava na versão velha sem saber; pelo botão "Atualizar" do site, pior: o
# agente roda sozinho no cron e não há ninguém lendo a tela para desconfiar.
#
# O gatilho é o CÓDIGO DE SAÍDA, nunca o texto do erro — arquitetura da VPS, tag
# ainda publicando, pacote privado no registro e registro fora do ar caem no
# mesmo caminho, sem depender de casar em inglês uma frase que o Docker muda. O
# custo é o pior caso: um `up -d` que falhe por outro motivo gasta o build antes
# de desistir. É o preço de não adivinhar.
# ⛔ O AVISO DESCE AQUI, e nao no gatilho de saida.
#
# MEDIDO na atualizacao real para a v1.17.21: o gatilho roda depois de mais
# quatro etapas — baixar imagem, recriar, conferir saude, conferir automacoes. E
# o roteamento do aviso tem prioridade 500, ACIMA da regra do app. Resultado: o
# CRM voltava ao ar e quem abrisse continuava vendo "estamos atualizando" por
# minutos, com o sistema ja funcionando. Aviso que mente e pior que aviso nenhum:
# a pessoa vai embora achando que o sistema esta fora.
#
# `restaurar_servicos` segue chamando o mesmo `manutencao_desce` — ele e
# `docker rm -f ... || true`, idempotente de proposito, e la ele cobre o caminho
# de ERRO, onde este ponto aqui nunca chega a ser alcancado.
manutencao_desce
CONSTRUIU_AQUI=""
if ! subir_o_parque; then
  # ── O PORTÃO DO BUILD LOCAL (#1955, critério 2) ─────────────────────────
  # O gatilho continua sendo o CÓDIGO DE SAÍDA do `up -d` (nunca o texto do
  # erro — arquitetura, tag publicando, pacote privado e registro fora caem no
  # mesmo caminho), mas a CONSTRUÇÃO deixou de ser o que acontece SOZINHO
  # quando quem falhou é o REGISTRO: foi o que transformou um apagão de DNS em
  # OOM no `next-build` e a instalação em 502.
  #
  # Quem tem registro respondendo continua se recuperando sozinho — é a
  # recuperação de arquitetura do #1060/#1143 e ela não pode sumir. Quem quer
  # construir de propósito pede com DESKCOMM_BUILD_LOCAL=1.
  if ! build_local_permitido "$VERSAO_ALVO"; then
    c_red "✖ A atualização não terminou: o registro de imagens não responde, e a construção local está DESLIGADA por padrão."
    c_ylw "  Sem resposta do registro (DNS/rede) a construção local gastaria a memória"
    c_ylw "  desta VPS e deixaria os serviços parados — é exatamente o defeito da #1955."
    c_ylw "  A versão anterior volta sozinha no fim desta saída; o diagnóstico fica em:"
    c_ylw "    .deskcomm-update-diagnostico.log"
    c_ylw "  Para construir as imagens aqui DE PROPÓSITO (mais lento, exige memória):"
    c_ylw "    DESKCOMM_BUILD_LOCAL=1 bash hostgator-setup-kit/update.sh --to $TARGET_TAG --force"
    exit 1
  fi
  if construir_aqui_e_subir "$VERSAO_ALVO"; then
    CONSTRUIU_AQUI=1
  else
    c_red "✖ A atualização não terminou: nem as imagens prontas desta versão nem a construção aqui funcionaram."
    c_ylw "  A versão anterior volta sozinha no fim desta saída. O erro está logo acima;"
    c_ylw "  para reproduzir só a construção: docker compose $(dc_files) -f ${COMPOSE_BUILD} build"
    exit 1
  fi
fi

# O Caddyfile entra no container por bind mount de UM ARQUIVO, e bind mount de
# arquivo fica preso ao inode. O `git pull` não edita o arquivo: escreve outro e
# renomeia, gerando inode novo — o container continua lendo o antigo, para
# sempre. Medido nesta VPS: host inode 3283869, container 3271833, com o
# conteúdo velho lá dentro.
#
# Sem este force-recreate, TODA mudança de proxy enviada numa atualização
# (inclusive correção de segurança na borda) some em silêncio: o update diz
# "concluída" e a configuração antiga segue valendo.
#
# Com proxy externo não há Caddy para recriar — e não basta o profile inativo
# do override: nomear o serviço explicitamente (`up -d ... caddy`) ATIVA o
# profile dele no Compose e sobe o contêiner assim mesmo, indo bater de frente
# com o Traefik nas portas 80/443. O resultado era um "⚠ não consegui recriar o
# proxy" em TODA atualização de quem usa proxy externo: alarme falso, num
# momento em que o dono precisa confiar no que está lendo.
case "${REVERSE_PROXY:-caddy}" in
traefik|npm|cloudflared)
  c_grn "✓ proxy externo (${REVERSE_PROXY}): o Caddy não é usado aqui — nada a recarregar"
  ;;
*)
  recriar_o_proxy || true
  ;;
esac

# ── 6. O app voltou no ar? ───────────────────────────────────────────────────
step "Conferindo se o app voltou no ar"
ok=""
wait_app_healthy 20 3 >/dev/null && ok=1
if [ -n "$ok" ]; then
  # ── E OS OUTROS SERVIÇOS? (#1955, critério 6) ─────────────────────────
  # O app responder não é o parque inteiro de pé: worker, scheduler e o proxy
  # sobem no MESMO `up -d` e podem ter ficado em `Created`/`Exited` pela mesma
  # imagem que faltou. A promessa da issue é "saiem saudáveis OU o rollback
  # roda" — e rollback só roda se alguém CONSTATAR o serviço fora. Lista vazia
  # (o `ps` não respondeu) não derruba nada: só se devolve a versão anterior
  # havendo um serviço positivamente fora do ar.
  FORA_DO_AR="$(servicos_fora_do_ar || true)"
  if [ -n "$FORA_DO_AR" ]; then c_red "✖ O app respondeu, mas estes serviços NÃO subiram: $FORA_DO_AR"; c_ylw "  Voltando para a versão anterior automaticamente — o desfecho está no fim desta saída."; exit 1; fi
  # Daqui para baixo a atualização ACABOU: é o único ponto em que todas as
  # peças provaram estar de pé, e por isso é aqui que o rollback é desarmado.
  UPDATE_STATUS="concluído"
  desarmar_rollback_de_versao
  # O marcador que a guarda de arquitetura lê (#1778). Instalações antigas só
  # seriam reconhecidas pelo contêiner — que um `down` sem `-v` apaga. Gravar
  # aqui, com o app saudável, fecha esse caso a partir desta atualização.
  # Falhar em gravar não desfaz nada: a guarda segue caindo no sinal do
  # contêiner para arquiteturas que ainda não têm imagens publicadas.
  marcar_instalacao_feita "$TARGET_TAG" || true
  # Depois de o CRM provar que está de pé, e sem poder desfazer isso.
  atualizar_trabalhadores || avisar_trabalhadores_parados
  if [ -n "$BANCO_INCOMPLETO" ]; then
    c_ylw "⚠ App no ar e saudável, mas o banco NÃO terminou limpo — o que fazer está no fim desta saída."
  else
    c_grn "✓ Atualização concluída — app no ar e saudável."
    # Dito AQUI, no fim, porque é o que sobra na tela do site: o agent.sh manda o
    # rabo da saída, e o build local encheu as linhas de cima com a própria
    # construção. Sem esta frase o dono lê "concluída" e não faz ideia de que a
    # VPS dele passou 20 minutos construindo imagens.
    if [ -n "$CONSTRUIU_AQUI" ]; then
      c_ylw "  (as três imagens desta versão foram construídas aqui nesta VPS: as"
      c_ylw "   prontas não servem para a arquitetura dela. Toda atualização aqui"
      c_ylw "   segue o mesmo caminho — é mais lento e não precisa de nada manual.)"
    fi
    # A versão que a tela mostra NÃO é escrita aqui: quem renova o retrato do
    # host é o `agent.sh`, e ele é o PAI desta execução quando a atualização vem
    # do painel. Numa atualização feita por SSH não há ninguém para gravar até o
    # cron do host (`*/5`) rodar — e nesses minutos o painel oferece a versão que
    # JÁ está no ar, que é a mesma família do #1101 lida ao contrário.
    # Só aparece na execução de fora: no caminho do painel o cadeado é herdado
    # ($TRAVA_PROPRIA vazio) e a frase seria mentira.
    if [ -n "$TRAVA_PROPRIA" ]; then
      c_ylw "  A versão na tela confirma no próximo heartbeat do host (a cada 5 min)."
      # Com `cd`: o script também roda da pasta ACIMA do projeto (o
      # `enter_project` do início entra em `deskcommcrm/` e fixa `PROJECT_DIR`),
      # e o shell de quem leu continua lá, onde o caminho relativo não existe.
      c_ylw "  Para confirmar agora:  cd \"$PROJECT_DIR\" && bash hostgator-setup-kit/agent.sh"
    fi
  fi
  # Dito no fim, e não no início, porque é aqui que o dono lê. Se a execução
  # anterior deixou o pin pela metade, ele nunca soube — a tela dizia "concluída"
  # e o worker seguia um canal móvel. Agora ele sabe que existiu e que acabou.
  if [ -n "$PIN_FALTANDO_ANTES" ]; then
    c_ylw "  (de quebra: a versão de $PIN_FALTANDO_ANTES estava solta e foi fixada agora)"
  fi
  # Dito aqui pelo mesmo motivo do pin: é no fim que o dono lê.
  if [ -n "$AVISO_SITE_URL" ]; then
    # O texto depende da topologia (single-server não tem o que conferir):
    # ver aviso_do_site_url, em _common.sh.
    aviso_do_site_url "${NEXT_PUBLIC_APP_URL:-https://SEU_DOMINIO}"
    : > "$MARCA_AVISO_SITE_URL" 2>/dev/null || true
  fi
else
  c_ylw "⚠ Atualizei, mas o app não respondeu 'ok'. Veja os logs:"
  c_ylw "  docker compose $(dc_files) logs --tail=50 app"
  # Código de saída != 0: é o que o agent.sh usa pra saber que precisa voltar
  # pra imagem anterior (guardada por ele ANTES do pull). Sem isso, não existe
  # rede de proteção — o app novo, quebrado, ficaria no ar sem ninguém saber.
  exit 1
fi

# ── 7. Automações (cron do drain de eventos; o da tela já subiu no bloco 0) ──
step "Conferindo as automações"
ensure_encryption_key .env
setup_event_log_drain_cron

# ── 8. Devolver o espaço das imagens antigas (#4837) ────────────────────────
# Só chega aqui quem PROVOU que a versão nova está de pé: o caminho de volta sai
# antes, com `exit 1` no passo 6, e a imagem da versão anterior é justamente
# para onde ele vai. Podar antes da prova trocaria "atualização falhou" por
# "atualização falhou e não há como voltar". Falha da poda é aviso, nunca
# aborto: a atualização já está concluída, e espaço é o que menos importa agora.
step "Liberando espaço das imagens antigas"
podar_imagens_nao_usadas || true

# ── Fim: o banco que não terminou limpo é a ÚLTIMA coisa na tela ─────────────
# Na v1.27.3 de uma VPS real o aviso do passo 4 ficou soterrado por centenas de
# linhas do docker pull, e as últimas linhas da tela eram ✓ verdes. É aqui,
# depois de tudo, que o dono lê.
if [ -n "$BANCO_INCOMPLETO" ]; then
  step "Atenção: o banco NÃO terminou limpo nesta atualização"
  c_ylw "  Os avisos completos estão no passo \"Atualizando o banco de dados\", acima."
  orientar_banco_incompleto
fi

# A estrela, depois de tudo pelo mesmo motivo do bloco acima (ver
# pedido_de_estrela, em _common.sh). Só com o banco limpo — o pedido diz "tudo
# no ar" — e só pelo terminal: pelo painel o cadeado é herdado ($TRAVA_PROPRIA
# vazio) e o rabo desta saída vai para a tela do app, onde vale a marca própria.
if [ -z "$BANCO_INCOMPLETO" ] && [ -n "$TRAVA_PROPRIA" ]; then
  pedido_de_estrela atualizacao
fi
