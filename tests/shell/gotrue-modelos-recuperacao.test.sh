#!/usr/bin/env bash
# #2109 — a recuperação de senha num install-single-server.sh.
#
# O QUE ESTÁ SOB PROVA: o instalador, rodando com um domínio de exemplo, grava
# no `.env` do Supabase as duas chaves que fazem o GoTrue buscar o molde NO APP
# (GOTRUE_MAILER_TEMPLATES_RECOVERY e ..._CONFIRMATION) — e o override do
# compose entrega essas chaves ao contêiner `auth`. Sem elas o GoTrue sobe no
# modelo padrão, o link vai para `/auth/v1/verify` e devolve a sessão no
# FRAGMENTO da URL; fragmento nunca chega ao servidor, `app/auth/confirm` não
# acha `code` nem `token_hash` e manda o clique para `/login?error=link_invalido`.
# Ninguém consegue trocar a própria senha.
#
# O CAMINHO é o instalador INTEIRO, com dublê de `docker` no PATH e
# `install.sh` trocado por um registrador: nada sobe, nada é baixado, nenhum
# contêiner é tocado, e o `.env` que sai é o do instalador de verdade.
#
# Caso de controle: um molde que o operador já apontou não é sobrescrito.
#
# #2587 — o molde aponta para o app pela REDE PRIVADA (`http://app:3000`), não
# pelo domínio público: de dentro do contêiner do auth, o domínio resolve para o
# IP da própria VPS, e atrás de um Traefik externo esse retorno dá timeout.
#
# O assunto dos dois e-mails (caso 10): o GoTrue o lê de `GOTRUE_MAILER_SUBJECTS_*`,
# e sem elas o single-server mandava o padrão dele, em inglês.

set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
KIT="$ROOT_DIR/hostgator-setup-kit"
OVERRIDE="$KIT/supabase-single-server.override.yml"
INSTALADOR="$KIT/install-single-server.sh"
DOMINIO="crm.exemplo.com.br"
FAILS=0

check() {
  local descricao="$1"
  shift
  if "$@"; then
    printf '  ✓ %s\n' "$descricao"
  else
    printf '  ✗ %s\n' "$descricao"
    FAILS=$((FAILS + 1))
  fi
}

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# ── Dublês ──────────────────────────────────────────────────────────────────
# `docker`: sem ele o instalador morre na porta de entrada, e com ele ele não
# toca em contêiner nenhum. Toda chamada sai 0 e vazia — não há outra árvore
# dona dos contêineres (as guardas passam), não há linha no banco (o SMTP não
# sincroniza) e o `up -d` do Supabase não sobe nada.
mkdir -p "$WORK/bin"
cat > "$WORK/bin/docker" <<'DUBLO'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "${DOCKER_LOG:-/dev/null}"
exit 0
DUBLO
chmod +x "$WORK/bin/docker"

# `install.sh`: o passo canônico (imagens, compose do CRM, bootstrap) é outro
# teste. Aqui ele só prova que foi chamado — o que está sob prova é o que o
# instalador de single-server grava ao redor dele.
instalador_canonico_dublo() {  # instalador_canonico_dublo <árvore>
  cat > "$1/hostgator-setup-kit/install.sh" <<'DUBLO'
#!/usr/bin/env bash
printf 'chamado\n' >> "${INSTALL_SH_LOG:-/dev/null}"
exit 0
DUBLO
  chmod +x "$1/hostgator-setup-kit/install.sh"
}

# ── A árvore falsa: o que o instalador encontra numa VPS recém-criada ──────
# O `.env` do Supabase é o que o setup.sh oficial DEIXA antes do instalador
# mexer nele — por isso o bloco de download do próprio instalador é pulado.
montar_arvore() {  # montar_arvore <árvore> [<chave>=<valor> ...] (extras no .env do Supabase)
  local raiz="$1"; shift
  mkdir -p "$raiz/hostgator-setup-kit" "$raiz/.runtime/supabase"
  cp "$KIT"/*.sh "$raiz/hostgator-setup-kit/"
  cp "$OVERRIDE" "$raiz/hostgator-setup-kit/"
  instalador_canonico_dublo "$raiz"
  {
    printf 'ANON_KEY=anon_de_teste\n'
    printf 'SERVICE_ROLE_KEY=service_de_teste\n'
    printf 'POSTGRES_PASSWORD=senha_de_teste\n'
    printf 'API_GW_HTTP_PORT=8000\n'
    printf 'DISABLE_SIGNUP=false\n'
    for linha in "$@"; do printf '%s\n' "$linha"; done
  } > "$raiz/.runtime/supabase/.env"
  chmod 600 "$raiz/.runtime/supabase/.env"
}

rodar_instalador() {  # rodar_instalador <árvore> [<CHAVE>=<valor> ...] (exportadas)
  local raiz="$1"; shift
  PATH="$WORK/bin:$PATH" SINGLE_SERVER_ALLOW_LOW_MEMORY=1 DOCKER_LOG="$WORK/docker.log" \
    INSTALL_SH_LOG="$WORK/install-sh.log" "$@" \
    bash "$raiz/hostgator-setup-kit/install-single-server.sh" --domain "$DOMINIO" \
    > "$WORK/saida.log" 2>&1
}

# Duas árvores: uma para o caso comum, outra para o caso de controle. O
# instalador morre cedo em erro de guarda/dublê, e um caso não pode deixar
# resto para o outro.
ARVORE="$WORK/fresca"
montar_arvore "$ARVORE"
CONTROLE="$WORK/controle"
montar_arvore "$CONTROLE" \
  'GOTRUE_MAILER_TEMPLATES_RECOVERY=https://molde.do.operador.br/recupera'

echo "modelos de recuperação do GoTrue (#2109)"

check "instalador roda até o fim com o domínio de exemplo" rodar_instalador "$ARVORE"
check "o install.sh canônico foi chamado (o instalador não morreu antes dele)" \
  test -s "$WORK/install-sh.log"
check "o dublê do docker foi o que o instalador usou (nada subiu de verdade)" \
  test -s "$WORK/docker.log"

ENV_SB="$ARVORE/.runtime/supabase/.env"
RECOVERY="GOTRUE_MAILER_TEMPLATES_RECOVERY=http://app:3000/email-templates/recovery"
CONFIRMACAO="GOTRUE_MAILER_TEMPLATES_CONFIRMATION=http://app:3000/email-templates/confirmation"
# O padrão ANTIGO do kit (antes do #2587): o domínio público.
RECOVERY_ANTIGO="GOTRUE_MAILER_TEMPLATES_RECOVERY=https://$DOMINIO/email-templates/recovery"
CONFIRMACAO_ANTIGA="GOTRUE_MAILER_TEMPLATES_CONFIRMATION=https://$DOMINIO/email-templates/confirmation"

# (1) As duas linhas, com a base INTERNA do app (rede privada) — não o domínio
#     público, que de dentro do auth só se alcança pelo IP da própria VPS.
check "grava o molde de recuperação de senha apontando para o app" \
  grep -qxF "$RECOVERY" "$ENV_SB"
check "grava o molde de confirmação de cadastro apontando para o app" \
  grep -qxF "$CONFIRMACAO" "$ENV_SB"

# (2) Uma linha por chave: `set_env_var` apaga a chave antes de escrever, e uma
#     cópia sobrando deixaria o compose interpolando o último valor — invisível
#     para quem lê o arquivo.
conta() { grep -c "^$1=" "$ENV_SB" || true; }
check "cada chave aparece exatamente uma vez no .env do Supabase" \
  test "$(conta GOTRUE_MAILER_TEMPLATES_RECOVERY)" = 1 -a \
       "$(conta GOTRUE_MAILER_TEMPLATES_CONFIRMATION)" = 1

# (3) A gravação é ANTES do `dc_supabase up -d --wait`: no primeiro boot o auth
#     já nasce configurado, e numa re-execução o compose recria o contêiner cujo
#     ambiente mudou. Se gravasse depois, a instalação terminaria com o GoTrue
#     no modelo padrão até alguém reiniciar o serviço à mão.
linha_gravacao="$(grep -n '^[[:space:]]*gravar_modelos_do_gotrue ' "$INSTALADOR" | head -1 | cut -d: -f1)"
linha_boot="$(grep -nE '^[[:space:]]*dc_supabase up -d --wait' "$INSTALADOR" | head -1 | cut -d: -f1)"
gravacao_antes_do_boot() {
  [ -n "$linha_gravacao" ] && [ -n "$linha_boot" ] && [ "$linha_gravacao" -lt "$linha_boot" ]
}
check "modelos gravados antes de o Supabase subir" gravacao_antes_do_boot

# (4) Re-execução (o instalador ensinado a rodar de novo) não duplica nem troca.
check "segunda execução termina sem erro" rodar_instalador "$ARVORE"
check "segunda execução é idempotente: as mesmas duas linhas, ainda uma por chave" \
  bash -c 'grep -qxF "$1" "$2" && grep -qxF "$3" "$2" && [ "$(grep -c "^GOTRUE_MAILER_TEMPLATES_RECOVERY=" "$2")" = 1 ] && [ "$(grep -c "^GOTRUE_MAILER_TEMPLATES_CONFIRMATION=" "$2")" = 1 ]' \
  _ "$RECOVERY" "$ENV_SB" "$CONFIRMACAO"

# (5) CASO DE CONTROLE: o operador já apontou um molde próprio. O instalador
#     preserva o que existe e completa só o que falta.
check "controle: instalador roda sobre um .env que já tem um molde" \
  rodar_instalador "$CONTROLE"
ENV_C="$CONTROLE/.runtime/supabase/.env"
check "controle: molde de recuperação já posto pelo operador não é sobrescrito" \
  grep -qxF 'GOTRUE_MAILER_TEMPLATES_RECOVERY=https://molde.do.operador.br/recupera' "$ENV_C"
check "controle: a chave que faltava é gravada ao lado da pré-existente" \
  grep -qxF "$CONFIRMACAO" "$ENV_C"

# (6) O `.env` só muda o contêiner se o compose mapear a chave: o compose
#     oficial não mapeia GOTRUE_MAILER_TEMPLATES_*, então o override é parte
#     da correção — e o default vazio preserva o molde padrão do GoTrue.
check "override entrega o molde de confirmação ao serviço auth (default vazio)" \
  grep -qxF '      GOTRUE_MAILER_TEMPLATES_CONFIRMATION: "${GOTRUE_MAILER_TEMPLATES_CONFIRMATION:-}"' "$OVERRIDE"
check "override entrega o molde de recuperação ao serviço auth (default vazio)" \
  grep -qxF '      GOTRUE_MAILER_TEMPLATES_RECOVERY: "${GOTRUE_MAILER_TEMPLATES_RECOVERY:-}"' "$OVERRIDE"
# O bloco do auth é RECORTADO (de `  auth:` até o próximo serviço), não uma
# janela de N linhas: a janela fixa vazava para o serviço seguinte e perdia o
# fim do auth quando o `environment` crescesse.
bloco_auth() { awk '/^  auth:$/{d=1;next} d&&/^  [^ #]/{exit} d' "$OVERRIDE"; }
check "auth permanece na rede padrão do Supabase" \
  bash -c 'grep -qxF "      default: {}" <<<"$1"' _ "$(bloco_auth)"
check "auth alcança o app pela rede privada" \
  bash -c 'grep -qxF "      deskcomm_private: {}" <<<"$1"' _ "$(bloco_auth)"
check "a rede privada que o auth usa é a declarada no topo do override" \
  bash -c 'awk "/^networks:\$/{d=1;next} d" "$1" | grep -qxF "  deskcomm_private:"' _ "$OVERRIDE"

# (7) QUEM JÁ INSTALOU: o update.sh chama `atualizar_supabase_single_server`
#     (_common.sh), e é no CORPO dela que a gravação tem de acontecer — numa
#     atualização quem executa é o update.sh ANTIGO, que relê o _common.sh
#     novo (#1653). O .env de partida é o de uma instalação anterior a este
#     conserto: tem o SITE_URL que o instalador gravou e nenhuma das chaves.
#     A ref já é a pinada, então o update.sh oficial do Supabase não é chamado.
ANTIGA="$WORK/antiga"
SB_A="$ANTIGA/.runtime/supabase"
mkdir -p "$SB_A"
ref_pinada="$(bash -c 'KIT_DIR="$1"; . "$KIT_DIR/_common.sh"; printf %s "$SUPABASE_REF"' _ "$KIT")"
printf 'ref=%s\n' "$ref_pinada" > "$SB_A/.supabase-version"
instalacao_antiga() {  # instalacao_antiga [<linha extra do .env>]
  { printf 'SITE_URL=https://%s\n' "$DOMINIO"; printf 'DISABLE_SIGNUP=false\n'
    [ $# -gt 0 ] && printf '%s\n' "$1"; } > "$SB_A/.env"
}
# O compose do Supabase roda sob `env -i` (dc_supabase): o caminho do log vai
# ESCRITO no dublê, porque DOCKER_LOG não sobrevive até ele.
mkdir -p "$WORK/bin-update"
{ printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" >> %q\nexit 0\n' "$WORK/docker-update.log"; } \
  > "$WORK/bin-update/docker"
chmod +x "$WORK/bin-update/docker"
atualizar_antiga() {
  PATH="$WORK/bin-update:$PATH" PROJECT_DIR="$ANTIGA" \
    bash -c 'KIT_DIR="$1"; . "$KIT_DIR/_common.sh"; atualizar_supabase_single_server' _ "$KIT" \
    > "$WORK/update.log" 2>&1
}
instalacao_antiga
check "update: atualizar_supabase_single_server termina bem numa instalação antiga" atualizar_antiga
check "update: quem já instalou recebe o molde de recuperação" grep -qxF "$RECOVERY" "$SB_A/.env"
check "update: quem já instalou recebe o molde de confirmação" grep -qxF "$CONFIRMACAO" "$SB_A/.env"
check "update: o Supabase sobe depois da gravação (o compose recria o auth)" \
  grep -qF 'compose up -d --wait' "$WORK/docker-update.log"
instalacao_antiga 'GOTRUE_MAILER_TEMPLATES_RECOVERY=https://molde.do.operador.br/recupera'
atualizar_antiga
check "update: molde que o operador já apontou não é sobrescrito" \
  grep -qxF 'GOTRUE_MAILER_TEMPLATES_RECOVERY=https://molde.do.operador.br/recupera' "$SB_A/.env"
check "update: e a chave que faltava é completada" grep -qxF "$CONFIRMACAO" "$SB_A/.env"
# (8) #2587 — QUEM JÁ INSTALOU com o padrão antigo (o domínio público, que o
#     próprio kit gravou) é migrado para a base interna. O que o operador
#     apontou para outro lugar fica — inclusive outro molde no mesmo domínio.
instalacao_antiga "$RECOVERY_ANTIGO"
printf '%s\n' "$CONFIRMACAO_ANTIGA" >> "$SB_A/.env"
atualizar_antiga
check "update: o molde de recuperação no padrão antigo do kit vai para a rede privada" \
  grep -qxF "$RECOVERY" "$SB_A/.env"
check "update: o molde de confirmação no padrão antigo do kit vai para a rede privada" \
  grep -qxF "$CONFIRMACAO" "$SB_A/.env"
check "update: a migração não deixa a linha antiga para trás" \
  bash -c '! grep -q "^GOTRUE_MAILER_TEMPLATES_.*=https://" "$1"' _ "$SB_A/.env"
instalacao_antiga "GOTRUE_MAILER_TEMPLATES_RECOVERY=https://$DOMINIO/meu-molde/recovery"
atualizar_antiga
check "update: molde do operador no MESMO domínio, fora do padrão do kit, fica" \
  grep -qxF "GOTRUE_MAILER_TEMPLATES_RECOVERY=https://$DOMINIO/meu-molde/recovery" "$SB_A/.env"

# (9) A GUARDA é estreita: aceita https:// e EXATAMENTE a base interna do app.
#     Outro http (localhost, sobretudo) não grava nada — dentro do contêiner
#     do auth, localhost é o próprio auth.
printf 'DISABLE_SIGNUP=false\n' > "$SB_A/.env"
bash -c 'KIT_DIR="$1"; . "$KIT_DIR/_common.sh"; gravar_modelos_do_gotrue "$2" "http://localhost:3000"' \
  _ "$KIT" "$SB_A/.env" > /dev/null 2>&1
check "guarda: base http que não é a interna do app (localhost) não grava molde" \
  bash -c '! grep -q "^GOTRUE_MAILER_TEMPLATES_" "$1"' _ "$SB_A/.env"
atualizar_antiga
check "update: sem SITE_URL, o molde interno é gravado (não depende do domínio)" \
  grep -qxF "$RECOVERY" "$SB_A/.env"

# (10) O ASSUNTO. O GoTrue o lê de uma configuração própria, nunca do molde: sem
#      `GOTRUE_MAILER_SUBJECTS_*` ele manda o padrão dele, em inglês, por cima
#      do corpo em português. Gravado pelo mesmo caminho dos moldes — na
#      instalação e na atualização —, sem a marca (a do revendedor mora no
#      banco), e o que o operador escreveu fica.
ASSUNTO_CONFIRMACAO="GOTRUE_MAILER_SUBJECTS_CONFIRMATION=Confirme seu e-mail"
ASSUNTO_RECOVERY="GOTRUE_MAILER_SUBJECTS_RECOVERY=Redefinir sua senha"
check "assunto: a instalação grava o da confirmação" grep -qxF "$ASSUNTO_CONFIRMACAO" "$ENV_SB"
check "assunto: a instalação grava o da recuperação" grep -qxF "$ASSUNTO_RECOVERY" "$ENV_SB"
check "assunto: uma linha por chave, também depois da segunda execução" \
  test "$(conta GOTRUE_MAILER_SUBJECTS_CONFIRMATION)" = 1 -a \
       "$(conta GOTRUE_MAILER_SUBJECTS_RECOVERY)" = 1
check "assunto: sem o nome do produto (a marca do revendedor mora no banco)" \
  bash -c '! grep -qi "^GOTRUE_MAILER_SUBJECTS_.*deskcomm" "$1"' _ "$ENV_SB"
check "assunto: override entrega o da confirmação ao serviço auth (default vazio)" \
  grep -qxF '      GOTRUE_MAILER_SUBJECTS_CONFIRMATION: "${GOTRUE_MAILER_SUBJECTS_CONFIRMATION:-}"' "$OVERRIDE"
check "assunto: override entrega o da recuperação ao serviço auth (default vazio)" \
  grep -qxF '      GOTRUE_MAILER_SUBJECTS_RECOVERY: "${GOTRUE_MAILER_SUBJECTS_RECOVERY:-}"' "$OVERRIDE"
check "assunto: as duas chaves estão no bloco do auth, e não em outro serviço" \
  bash -c 'grep -qF "GOTRUE_MAILER_SUBJECTS_CONFIRMATION" <<<"$1" && grep -qF "GOTRUE_MAILER_SUBJECTS_RECOVERY" <<<"$1"' _ "$(bloco_auth)"
instalacao_antiga
atualizar_antiga
check "assunto: quem já instalou recebe os dois pela atualização" \
  bash -c 'grep -qxF "$1" "$3" && grep -qxF "$2" "$3"' _ "$ASSUNTO_CONFIRMACAO" "$ASSUNTO_RECOVERY" "$SB_A/.env"
instalacao_antiga 'GOTRUE_MAILER_SUBJECTS_RECOVERY=Sua senha nova na Loja'
atualizar_antiga
check "assunto: o que o operador escreveu não é sobrescrito" \
  grep -qxF 'GOTRUE_MAILER_SUBJECTS_RECOVERY=Sua senha nova na Loja' "$SB_A/.env"
check "assunto: e o que faltava é completado" grep -qxF "$ASSUNTO_CONFIRMACAO" "$SB_A/.env"

# (11) O IDIOMA do assunto (#4302). O corpo do molde o app serve no idioma do
#      `.env` (`APP_LOCALE`); o assunto mora em `GOTRUE_MAILER_SUBJECTS_*` e
#      tem de acompanhar — corpo em espanhol com assunto em português é o
#      meio-e-mail que a issue descreve. A frase de cada idioma é LITERAL no
#      `case` de `assunto_do_email_de_acesso`: molde com variável cairia no
#      português quando a chave faltasse.
IDIOMA_ES="$WORK/idioma-es"
mkdir -p "$IDIOMA_ES/app" "$IDIOMA_ES/supabase"
printf 'APP_LOCALE=es\n' > "$IDIOMA_ES/app/.env"
printf 'DISABLE_SIGNUP=false\n' > "$IDIOMA_ES/supabase/.env"
bash -c 'KIT_DIR="$1"; . "$KIT_DIR/_common.sh"; gravar_modelos_do_gotrue "$2" "http://app:3000" "$3"' \
  _ "$KIT" "$IDIOMA_ES/supabase/.env" "$IDIOMA_ES/app/.env" > /dev/null 2>&1
check "idioma: instalação em espanhol grava o assunto da confirmação em espanhol" \
  grep -qxF "GOTRUE_MAILER_SUBJECTS_CONFIRMATION=Confirma tu correo" "$IDIOMA_ES/supabase/.env"
check "idioma: instalação em espanhol grava o assunto da recuperação em espanhol" \
  grep -qxF "GOTRUE_MAILER_SUBJECTS_RECOVERY=Restablecer tu contraseña" "$IDIOMA_ES/supabase/.env"
# Quem já instalou: um .env do Supabase NOVO com só a semente em português.
# Acrescentar a semente ao .env acima não prova nada — ele já tem a linha em
# espanhol, e `valor_do_env` lê a primeira ocorrência da chave.
SEMENTE_PT="$WORK/idioma-es-semente"
mkdir -p "$SEMENTE_PT"
printf 'DISABLE_SIGNUP=false\nGOTRUE_MAILER_SUBJECTS_CONFIRMATION=Confirme seu e-mail\n' > "$SEMENTE_PT/.env"
bash -c 'KIT_DIR="$1"; . "$KIT_DIR/_common.sh"; gravar_modelos_do_gotrue "$2" "http://app:3000" "$3"' \
  _ "$KIT" "$SEMENTE_PT/.env" "$IDIOMA_ES/app/.env" > /dev/null 2>&1
check "idioma: a semente em português de quem já instalou é corrigida" \
  grep -qxF "GOTRUE_MAILER_SUBJECTS_CONFIRMATION=Confirma tu correo" "$SEMENTE_PT/.env"
check "idioma: e a linha em português não fica para trás" \
  bash -c '! grep -qxF "GOTRUE_MAILER_SUBJECTS_CONFIRMATION=Confirme seu e-mail" "$1"' _ "$SEMENTE_PT/.env"
# (12) O mesmo para o inglês (#6284): a reescrita da semente vale para todo
#      idioma que não é pt-BR, não só para o espanhol. Antes do #6352 a
#      condição era `= "es"`, e uma instalação em inglês ficava com o assunto
#      em português que o kit gravou — este é o caso que vigia essa volta.
IDIOMA_EN="$WORK/idioma-en"
mkdir -p "$IDIOMA_EN/app" "$IDIOMA_EN/supabase"
printf 'APP_LOCALE=en\n' > "$IDIOMA_EN/app/.env"
printf 'DISABLE_SIGNUP=false\nGOTRUE_MAILER_SUBJECTS_CONFIRMATION=Confirme seu e-mail\nGOTRUE_MAILER_SUBJECTS_RECOVERY=Redefinir sua senha\n' \
  > "$IDIOMA_EN/supabase/.env"
bash -c 'KIT_DIR="$1"; . "$KIT_DIR/_common.sh"; gravar_modelos_do_gotrue "$2" "http://app:3000" "$3"' \
  _ "$KIT" "$IDIOMA_EN/supabase/.env" "$IDIOMA_EN/app/.env" > /dev/null 2>&1
check "idioma: em inglês, a semente em português da confirmação é reescrita" \
  grep -qxF "GOTRUE_MAILER_SUBJECTS_CONFIRMATION=Confirm your email" "$IDIOMA_EN/supabase/.env"
check "idioma: em inglês, a semente em português da recuperação é reescrita" \
  grep -qxF "GOTRUE_MAILER_SUBJECTS_RECOVERY=Reset your password" "$IDIOMA_EN/supabase/.env"
check "idioma: em inglês, nenhuma linha de assunto em português fica para trás" \
  bash -c '! grep -qE "^GOTRUE_MAILER_SUBJECTS_[A-Z]+=(Confirme seu e-mail|Redefinir sua senha)$" "$1"' _ "$IDIOMA_EN/supabase/.env"

if [[ "$FAILS" -ne 0 ]]; then
  printf '\n%d teste(s) falharam.\n' "$FAILS"
  printf -- '--- saída do instalador (últimas 20 linhas) ---\n'
  tail -20 "$WORK/saida.log" 2>/dev/null || true
  exit 1
fi

printf '\nTodos os testes dos modelos de recuperação passaram.\n'
