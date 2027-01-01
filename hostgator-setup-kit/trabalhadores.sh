#!/usr/bin/env bash
# Trabalhadores de IA neste servidor: ligar, conectar a sua conta, conferir e desligar.
#
#   bash hostgator-setup-kit/trabalhadores.sh ligar claude          # ou codex, ou os dois
#   bash hostgator-setup-kit/trabalhadores.sh entrar claude         # conecta a SUA conta
#   bash hostgator-setup-kit/trabalhadores.sh codigo claude         # o código que a tela pede para usar a conta
#   bash hostgator-setup-kit/trabalhadores.sh situacao
#   bash hostgator-setup-kit/trabalhadores.sh sair claude           # desconecta a conta
#   bash hostgator-setup-kit/trabalhadores.sh desligar              # a conta fica guardada
#   bash hostgator-setup-kit/trabalhadores.sh desligar --esquecer-contas
#
# Ligar aqui só prepara o servidor. Quem escolhe o que os trabalhadores fazem é
# você, na tela do CRM.

source "$(dirname "$0")/_common.sh"

# O que cada peça pede, com folga: um programa pode usar 2 GB sozinho.
MEMORIA_TOTAL_MINIMA_KB=7000000 # 8 GB vendidos: o sistema sempre mostra menos
MEMORIA_LIVRE_MINIMA_KB=2500000
DISCO_MINIMO_KB=3145728
DOCKER_MINIMO=28

ajuda() { sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; }

nome_do_programa() { case "$1" in claude) printf 'Claude Code' ;; codex) printf 'Codex' ;; esac; }

exigir_programa() {
  case "${1:-}" in
    claude|codex) ;;
    *) die "Diga qual: claude ou codex. Exemplo: bash hostgator-setup-kit/trabalhadores.sh $2 claude" ;;
  esac
}

exigir_ligado() {  # exigir_ligado <programa>
  case " $(programas_dos_trabalhadores)" in
    *" $1 "*) trabalhadores_ligados && return 0 ;;
  esac
  die "O $(nome_do_programa "$1") não está ligado neste servidor. Ligue com: bash hostgator-setup-kit/trabalhadores.sh ligar $1"
}

da_memoria() { awk -v c="$1:" '$1 == c { print $2 }' "${MEMINFO:-/proc/meminfo}" 2>/dev/null; }

# Tudo o que pode dizer não é conferido ANTES de escrever qualquer coisa.
conferir_servidor() {
  local arq docker_v total livre disco
  arq="$(uname -m)"
  case "$arq" in
    x86_64|amd64) ;;
    *) die "Este servidor é do tipo $arq, e os trabalhadores de IA só funcionam em servidores x86_64 por enquanto. Nada foi mudado." ;;
  esac
  docker_v="$(docker version --format '{{.Server.Version}}' 2>/dev/null | cut -d. -f1)"
  case "$docker_v" in
    ''|*[!0-9]*) die "O Docker não respondeu. Nada foi mudado." ;;
  esac
  [ "$docker_v" -ge "$DOCKER_MINIMO" ] \
    || die "O Docker deste servidor é o $docker_v, e o isolamento dos trabalhadores precisa do $DOCKER_MINIMO ou mais novo. Atualize o Docker e tente de novo. Nada foi mudado."
  total="$(da_memoria MemTotal)"; livre="$(da_memoria MemAvailable)"
  [ "${total:-0}" -ge "$MEMORIA_TOTAL_MINIMA_KB" ] \
    || die "Este servidor tem $(kb_em_gb "${total:-0}") de memória. Os trabalhadores precisam de um servidor de 8 GB, para o CRM não ficar sem. Nada foi mudado."
  # Já ligados, a memória deles está ocupada e isso não é falta.
  trabalhadores_ligados || [ "${livre:-0}" -ge "$MEMORIA_LIVRE_MINIMA_KB" ] \
    || die "Só há $(kb_em_gb "${livre:-0}") de memória livre agora. Os trabalhadores precisam de $(kb_em_gb "$MEMORIA_LIVRE_MINIMA_KB"). Nada foi mudado."
  disco="$(espaco_livre_kb "$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || printf /)")" \
    || disco="$(espaco_livre_kb "$PROJECT_DIR")" || disco=0
  [ "$disco" -ge "$DISCO_MINIMO_KB" ] \
    || die "Só há $(kb_em_gb "$disco") livres no disco. Os trabalhadores precisam de $(kb_em_gb "$DISCO_MINIMO_KB"). Nada foi mudado."
}

gravar_programas() {
  set_env_var .env TRABALHADORES_PROGRAMAS "$1"
  export TRABALHADORES_PROGRAMAS="$1"
}

campo() { sed -n "s/.*\"$2\": \"\{0,1\}\([a-z0-9_.]*\).*/\1/p" <<<"$1"; }

retrato() {  # retrato <programa|programa-chave> → o que o porteiro sabe agora, ou nada
  dc_trabalhadores 20 exec -T "porteiro-$1" cat /tmp/situacao.json 2>/dev/null || true
}

esperar_sinal() {  # esperar_sinal <programa> → 0 se ele abriu nos dois contêineres
  local i
  for i in $(seq 1 "${TENTATIVAS_DO_SINAL:-30}"); do
    [ "$(campo "$(retrato "$1")" saudavel)" = "true" ] && [ "$(campo "$(retrato "$1-chave")" saudavel)" = "true" ] && return 0
    sleep "${INTERVALO_DO_SINAL:-3}"
  done
  return 1
}

frase_da_conta() {
  case "$1" in
    conectada)       printf 'conta conectada' ;;
    desconectada)    printf 'nenhuma conta conectada' ;;
    vencida)         printf 'a conta precisa ser conectada de novo' ;;
    limite_atingido) printf 'a conta chegou ao limite do plano; volta sozinha quando ele renovar' ;;
    *)               printf 'não deu para saber como está a conta' ;;
  esac
}

ligar() {
  local p pedidos="" antes="${TRABALHADORES_PROGRAMAS:-}" falhou=""
  [ $# -gt 0 ] || set -- $(programas_dos_trabalhadores)
  [ $# -gt 0 ] || die "Diga qual ligar: claude, codex, ou os dois. Exemplo: bash hostgator-setup-kit/trabalhadores.sh ligar claude"
  for p in "$@"; do exigir_programa "$p" ligar; done
  [ -f "$COMPOSE_TRABALHADORES" ] || die "Esta versão do CRM ainda não tem os trabalhadores de IA. Atualize com: bash hostgator-setup-kit/update.sh"
  conferir_servidor

  for p in claude codex; do
    case " $* $(programas_dos_trabalhadores)" in *" $p "*) pedidos="${pedidos:+$pedidos,}$p" ;; esac
  done
  # Vazio também é lacuna: sem ele o CRM não atende os trabalhadores.
  if [ "${#TRABALHADORES_SECRET}" -lt 32 ]; then
    TRABALHADORES_SECRET="$(openssl rand -hex 32)" || die "Não consegui criar o segredo. Nada foi mudado."
    export TRABALHADORES_SECRET
    set_env_var .env TRABALHADORES_SECRET "$TRABALHADORES_SECRET"
  fi
  # A imagem dos trabalhadores acompanha a do CRM que já está rodando.
  case "${APP_IMAGE:-}" in
    "$IMG_APP":*)
      export TRABALHADORES_IMAGE="${IMG_TRABALHADORES}:${APP_IMAGE##*:}" TRABALHADORES_PULL_POLICY="${APP_PULL_POLICY:-always}"
      set_env_var .env TRABALHADORES_IMAGE "$TRABALHADORES_IMAGE"
      set_env_var .env TRABALHADORES_PULL_POLICY "$TRABALHADORES_PULL_POLICY" ;;
  esac

  export TRABALHADORES_PROGRAMAS="$pedidos" # só no ambiente: o .env muda quando tudo tiver dado certo
  step "Baixando os programas (cerca de 300 MB cada)"
  if ! dc config -q || ! baixar_trabalhadores; then
    export TRABALHADORES_PROGRAMAS="$antes"
    die "Não consegui baixar os programas. O CRM não foi tocado. $QUANDO_TENTAR"
  fi

  step "Ligando"
  # Daqui em diante o CRM é recriado: ele precisa conhecer o segredo e a rede nova.
  gravar_programas "$pedidos"
  if ! dc up -d app || ! wait_app_healthy 40 3 >/dev/null; then
    falhou="o CRM não voltou saudável com eles"
  elif ! subir_trabalhadores; then
    falhou="eles não subiram"
  else
    for p in $(programas_dos_trabalhadores); do
      esperar_sinal "$p" || falhou="o $(nome_do_programa "$p") não abriu"
    done
  fi
  if [ -n "$falhou" ]; then
    c_ylw "Não deu certo: $falhou. Voltando para como estava."
    remover_trabalhadores || true
    gravar_programas "$antes"
    dc up -d app && wait_app_healthy 40 3 >/dev/null || c_red "✖ O CRM não respondeu depois da volta. Rode: bash hostgator-setup-kit/healthcheck.sh"
    subir_trabalhadores || true
    die "Os trabalhadores de IA não foram ligados."
  fi

  for p in "$@"; do
    c_grn "✓ $(nome_do_programa "$p") ligado neste servidor: $(frase_da_conta "$(campo "$(retrato "$p")" conta)")."
  done
  printf '\nPara usar a sua conta:  bash hostgator-setup-kit/trabalhadores.sh entrar %s\n' "$1"
  printf 'Para usar uma chave de API, cadastre a chave na tela do CRM. Aqui não precisa de mais nada.\n'
}

# Com a pessoa no terminal. O programa fala direto com ela, e nada do que aparece fica gravado.
com_a_conta() {  # com_a_conta <programa> <entrar|sair>
  local p="$1" modo="$2" rc=0 conf
  exigir_programa "$p" "$modo"; exigir_ligado "$p"
  { [ -t 0 ] && [ -t 1 ]; } || die "Este comando precisa de você no terminal. Rode direto no servidor, não por um script."
  if [ "$(campo "$(retrato "$p")" ocupado)" = "true" ]; then
    read -r -p "Há um trabalho em andamento, e ele vai ser interrompido. Continuar? (sim/não) " conf
    [ "$conf" = "sim" ] || die "Nada foi mudado."
  fi
  dc_trabalhadores 60 up -d --pull never --no-build "porteiro-$p" >/dev/null 2>&1 || die "Os trabalhadores não estão de pé. Rode: bash hostgator-setup-kit/trabalhadores.sh ligar $p"
  dc_trabalhadores 60 stop "trabalhador-$p" >/dev/null 2>&1 || die "Não consegui pausar o $(nome_do_programa "$p"). Nada foi mudado."
  # shellcheck disable=SC2064
  trap "fechar_janela $p" EXIT
  trap 'exit 130' INT TERM HUP
  dc_trabalhadores 20 exec -T "porteiro-$p" touch /tmp/login || die "Não consegui abrir a conexão. Nada foi mudado."
  # Sem com_prazo: ele fecha o teclado. Quem tem prazo é o iniciar.py, lá dentro.
  # shellcheck disable=SC2046
  docker compose $(dc_files) --profile "trabalhadores-$p" run --rm --no-deps --pull never "trabalhador-$p" \
    python3 /opt/trabalhadores/iniciar.py "$modo" || rc=$?
  if [ "$rc" -eq 0 ] && [ "$modo" = entrar ]; then mostrar_codigo "$p"; fi
  return "$rc"
}

# Quem calcula é o porteiro, dentro do contêiner: o segredo nunca passa por aqui.
mostrar_codigo() {  # mostrar_codigo <programa>
  local codigo
  exigir_programa "${1:-}" codigo; exigir_ligado "$1"
  codigo="$(dc_trabalhadores 20 exec -T "porteiro-$1" python3 /opt/trabalhadores/porteiro.py codigo 2>/dev/null)" || codigo=""
  [[ "$codigo" =~ ^[A-Z0-9]{10}$ ]] || die "Não consegui gerar o código agora. Espere um minuto e tente de novo: bash hostgator-setup-kit/trabalhadores.sh codigo $1. Se ninguém entrou na conta ainda: bash hostgator-setup-kit/trabalhadores.sh entrar $1"
  printf '\nPara usar a conta do %s, digite este código na tela do CRM, em Trabalhadores:\n\n    %s\n\n' "$(nome_do_programa "$1")" "${codigo:0:5}-${codigo:5}"
  printf 'Ele vale por pelo menos 30 minutos. Só passe para quem vai usar esta conta.\n'
  printf 'Para outro código:  bash hostgator-setup-kit/trabalhadores.sh codigo %s\n' "$1"
}

fechar_janela() {
  sleep 2 # o porteiro olha a janela a cada segundo: é ela que diz que a pessoa acabou de entrar
  dc_trabalhadores 20 exec -T "porteiro-$1" rm -f /tmp/login >/dev/null 2>&1 || true
  subir_trabalhadores || c_ylw "⚠ O trabalhador não voltou. Rode: bash hostgator-setup-kit/trabalhadores.sh ligar $1"
}

situacao() {
  local p r c
  trabalhadores_ligados || { echo "Os trabalhadores de IA estão desligados neste servidor."; return 0; }
  for p in $(programas_dos_trabalhadores); do
    r="$(retrato "$p")"; c="$(retrato "$p-chave")"
    if [ -z "$r" ] || [ -z "$c" ]; then
      c_red "✖ $(nome_do_programa "$p"): parado. Rode: bash hostgator-setup-kit/trabalhadores.sh ligar $p"
      continue
    fi
    if [ "$(campo "$r" saudavel)$(campo "$c" saudavel)" = "truetrue" ]; then
      c_grn "✓ $(nome_do_programa "$p") $(campo "$r" versao): pronto; $(frase_da_conta "$(campo "$r" conta)")."
    elif [ "$(campo "$r" ocupado)$(campo "$c" ocupado)" = "falsefalse" ]; then
      c_ylw "⚠ $(nome_do_programa "$p"): o programa ainda não abriu. Se continuar assim em 2 minutos, rode: bash hostgator-setup-kit/trabalhadores.sh ligar $p"
    fi
    [ "$(campo "$r" ocupado)$(campo "$c" ocupado)" = "falsefalse" ] || echo "  $(nome_do_programa "$p"): há um trabalho em andamento."
    [ "$(campo "$r" crm)" != "false" ] || {
      c_ylw "  O CRM não está respondendo a ele. Confira se o CRM abre no navegador e se Trabalhadores de IA está instalado, em Modo administrador › Módulos."
      c_ylw "  Depois refaça a ligação entre os dois: bash hostgator-setup-kit/trabalhadores.sh ligar $p"
    }
  done
}

desligar() {
  local esquecer="" projeto v
  case "${1:-}" in
    '') ;;
    --esquecer-contas) esquecer=1 ;;
    *) die "Não conheço '$1'. Use: desligar, ou desligar --esquecer-contas" ;;
  esac
  if trabalhadores_ligados; then
    remover_trabalhadores || die "Não consegui parar os trabalhadores. Nada mais foi mudado; tente de novo."
    gravar_programas ""
    dc up -d app && wait_app_healthy 40 3 >/dev/null || die "Os trabalhadores pararam, mas o CRM não respondeu depois. Rode: bash hostgator-setup-kit/healthcheck.sh"
  fi
  c_grn "✓ Trabalhadores de IA desligados neste servidor."
  if [ -z "$esquecer" ]; then
    echo "  A conta conectada continua guardada. Para apagar: bash hostgator-setup-kit/trabalhadores.sh desligar --esquecer-contas"
    return 0
  fi
  projeto="$(nome_do_projeto_atual)"
  for v in trabalhadores-login-claude trabalhadores-login-codex trabalhadores-programas; do
    docker volume inspect "${projeto}_$v" >/dev/null 2>&1 || continue
    docker volume rm "${projeto}_$v" >/dev/null || die "Não consegui apagar a conta guardada (${projeto}_$v). Tente de novo."
  done
  c_grn "✓ As contas guardadas neste servidor foram apagadas."
}

comando="${1:-}"; shift || true
case "$comando" in
  ligar|entrar|sair|desligar|situacao|codigo) ;;
  ''|-h|--ajuda|--help) ajuda; exit 0 ;;
  *) ajuda >&2; die "Não conheço o comando '$comando'." ;;
esac
enter_project
TRABALHADORES_SECRET="${TRABALHADORES_SECRET:-}"
if [ "$comando" != situacao ] && [ "$comando" != codigo ]; then
  recusar_projeto_de_outra_arvore || die "Nada foi mudado."
  tomar_trava_de_atualizacao || die "Há uma atualização em andamento neste servidor. Espere ela terminar e tente de novo."
  # Depois da trava: a restauração a segura enquanto roda, e só ao soltar diz se ficou inteira.
  if acesso_pendente; then avisar_sistema_desligado; die "Nada foi mudado."; fi
fi
case "$comando" in
  ligar) ligar "$@" ;;
  entrar|sair) com_a_conta "${1:-}" "$comando" ;;
  desligar) desligar "$@" ;;
  situacao) situacao ;;
  codigo) mostrar_codigo "${1:-}" ;;
esac
