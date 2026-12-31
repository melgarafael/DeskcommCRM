#!/usr/bin/env bash
# Contribuidor: prepara uma melhoria ou um conserto para o próprio sistema, para você decidir se envia.
#
#   bash hostgator-setup-kit/contribuidor.sh ligar claude            # ou codex; só uma vez
#   bash hostgator-setup-kit/contribuidor.sh chave                   # guarda a chave de API só dele
#   bash hostgator-setup-kit/contribuidor.sh preparar pedido.md      # pesquisa, prepara e testa
#   bash hostgator-setup-kit/contribuidor.sh teto 2                  # quanto cada pedido pode gastar, em dólares (começa em 1)
#   bash hostgator-setup-kit/contribuidor.sh situacao
#   bash hostgator-setup-kit/contribuidor.sh desligar                # a chave fica guardada
#   bash hostgator-setup-kit/contribuidor.sh desligar --esquecer-chave
#
# Ele não abre pull request, não envia nada ao projeto e não vê o seu CRM.
# Aqui só vale chave de API: este programa usa o terminal do servidor, e a sua conta não deve ficar ao alcance dele.

source "$(dirname "$0")/_common.sh"

ARQUIVO_COMPOSE=docker-compose.contribuidor.yml
PROJETO=deskcomm-contribuidor
GUARDADO="${HOME:-/root}/.deskcomm-contribuidor" # fora da pasta do CRM: nem o .env, nem a cópia de segurança, nem a imagem a levam
MEMORIA_LIVRE_MINIMA_KB=2500000
DISCO_MINIMO_KB=10485760
DISCO_DE_RESERVA_KB=4194304 # abaixo disto o que está rodando é parado: este disco é o do CRM
LIMITE_DO_PEDIDO=40000
PRAZO_DO_PROGRAMA=3700
PRAZO_DO_TESTE=900
TETO_PADRAO=1
TETO_MINIMO=0.50 TETO_MAXIMO=10 # os mesmos de docker/contribuidor/gasto.py

ajuda() { sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; }
nome_do_programa() { case "$1" in claude) printf 'Claude Code' ;; codex) printf 'Codex' ;; esac; }
programa_ligado() { cat "$GUARDADO/programa" 2>/dev/null || true; }

teto_valido() { [[ "$1" =~ ^[0-9]{1,2}(\.[0-9]{1,2})?$ ]] && awk -v v="$1" -v n="$TETO_MINIMO" -v m="$TETO_MAXIMO" 'BEGIN { exit !(v >= n && v <= m) }'; }
teto_atual() {  # sem nada guardado, o padrão; devolve 1 se o que está guardado não vale
  local t="$TETO_PADRAO"
  [ ! -e "$GUARDADO/teto" ] || t="$(cat "$GUARDADO/teto" 2>/dev/null)" || return 1
  teto_valido "$t" && printf '%s' "$t"
}
teto_maior() { LC_ALL=C awk -v t="$1" -v m="$TETO_MAXIMO" 'BEGIN { if (t < m) print (t < 2 ? 2 : t * 2 < m ? t * 2 : m) }'; } # vazio: já é o máximo
pedir_teto() { die "O teto de gasto guardado em $GUARDADO/teto não vale. Nada foi enviado. Escolha outro, em dólares, de $TETO_MINIMO a $TETO_MAXIMO: bash hostgator-setup-kit/contribuidor.sh teto 2"; }

exigir_ligado() {
  PROGRAMA="$(programa_ligado)"
  case "$PROGRAMA" in claude|codex) ;; *) die "O Contribuidor está desligado neste servidor. Ligue com: bash hostgator-setup-kit/contribuidor.sh ligar claude" ;; esac
}
exigir_pessoa() { { [ -t 0 ] && [ -t 1 ]; } || die "Este comando precisa de você no terminal. Rode direto no servidor, não por um script."; }

FILHO="" VIGIA="" VIGIADO=""
# O que demora roda em segundo plano, para o Ctrl+C valer na hora. Por isso, também, nunca dentro de um cano ou de $( ).
esperar() {
  local codigo=0
  FILHO=$!
  [ -z "$VIGIADO" ] || vigiar_disco "$VIGIADO"
  wait "$FILHO" || codigo=$?
  parar_vigia
  FILHO=""
  return "$codigo"
}
com_limite() { if command -v timeout >/dev/null 2>&1; then exec timeout -k 5 "$@"; else shift; exec "$@"; fi; }

# Ambiente limpo: o do CRM foi carregado neste shell, e nada dele pode chegar a este projeto.
compose() {  # compose <prazo em segundos> <arquivo que vira a entrada> <argumentos...>
  local prazo="$1" entrada="$2"; shift 2
  com_limite "$prazo" env -i PATH="$PATH" HOME="${HOME:-/root}" ${DOCKER_HOST:+DOCKER_HOST="$DOCKER_HOST"} \
    CONTRIBUIDOR_IMAGE="$IMAGEM" CONTRIBUIDOR_PULL_POLICY=never COMMIT="${COMMIT:-}" TETO="${TETO_DO_PEDIDO:-$TETO_PADRAO}" \
    PROGRAMA="$([ "$PROGRAMA" = codex ] && echo codex || echo claude_code)" \
    docker compose --progress quiet --env-file /dev/null -f "$ARQUIVO_COMPOSE" "$@" < "$entrada" 8>&- 9>&- & # sem as travas: quem sobra de um corte não as segura
  esperar
}

interromper() {  # primeiro para quem está criando contêineres; só depois a limpeza, que é do EXIT
  trap '' INT TERM HUP
  [ -z "$FILHO" ] || { kill -TERM "$FILHO" 2>/dev/null; wait "$FILHO" 2>/dev/null; } || true
  exit 130
}

# Um pedido por vez neste servidor. É uma trava só dele: a do CRM nunca fica presa por um pedido.
tomar_trava() {
  command -v flock >/dev/null 2>&1 || return 0
  (umask 077; mkdir -p "$GUARDADO") && exec 8>"$GUARDADO/em-uso" || die "Não consegui gravar em $GUARDADO."
  flock -n 8 || die "O Contribuidor já está em uso neste servidor. Espere ele terminar e tente de novo."
}

# Só pergunta, e solta: com uma atualização ou restauração no meio, as peças e a versão não são de confiar.
crm_parado_no_meio() {
  tomar_trava_de_atualizacao || die "Há uma atualização em andamento neste servidor. Espere ela terminar e tente de novo."
  # Depois da trava: a restauração a segura enquanto roda, e só ao soltar diz se ficou inteira.
  if acesso_pendente; then avisar_sistema_desligado; die "Nada foi mudado."; fi
  if [ -n "${TRAVA_PROPRIA:-}" ]; then exec 9>&-; unset DESKCOMM_UPDATE_LOCK_FD TRAVA_PROPRIA; fi
}

# Um volume do Docker não tem tamanho máximo, então quem mede é daqui. A falta de espaço fica marcada até o fim, e a marca é
# um arquivo que SOME: num disco cheio não daria para criar um.
abrir_temporaria() {
  TEMPORARIA="$(umask 077; mktemp -d)" && : > "$TEMPORARIA/com_espaco" || die "Não consegui criar uma pasta temporária."
}
tem_espaco() {  # três leituras seguidas sem resposta contam como falta de espaço
  local livre i
  [ -e "$TEMPORARIA/com_espaco" ] || return 1
  for i in 1 2 3; do
    [ "$i" = 1 ] || { sleep "${INTERVALO:-3}" & wait $! || true; }
    livre="$(espaco_livre_kb "$PASTA_DO_DOCKER")" || continue
    [ "$livre" -lt "$DISCO_DE_RESERVA_KB" ] || return 0
    break
  done
  rm -f "$TEMPORARIA/com_espaco"
  return 1
}
exigir_espaco() {
  tem_espaco || die "O disco do servidor ficou com menos de $(kb_em_gb "$DISCO_DE_RESERVA_KB") livres, ou não deu para medir, e parei para não atrapalhar o CRM. O que tinha sido gravado foi apagado. Libere espaço e tente de novo."
}
# Insiste até quem espera mandar parar: o contêiner pode nascer depois da primeira tentativa, e a remoção pode falhar.
vigiar_disco() {  # vigiar_disco <contêiner, ou - para um download, que não tem um>
  # O pedido de parar que chegasse no meio do nascimento rodaria nele a limpeza deste shell, e apagaria a pasta em uso.
  # Ignorar, e não anotar: no bash 5 o filho que herda uma resposta ao TERM ainda roda a limpeza. O Ctrl+C não passa por aqui.
  trap '' TERM
  (
    trap 'exit 0' TERM
    while sleep "${INTERVALO:-3}" & wait $!; do
      tem_espaco && continue
      if [ "$1" = - ]; then kill -TERM "$FILHO"; else docker rm -fv "$1"; fi || true
    done
  ) >/dev/null 2>&1 8>&- 9>&- &
  VIGIA=$!
  trap interromper TERM
}
vigiado() {  # vigiado <contêiner ou -> <comando...>: não começa sem espaço, e é parado se ele acabar no meio
  local codigo=0
  tem_espaco || return 1
  VIGIADO="$1"; shift
  "$@" || codigo=$?
  VIGIADO=""
  return "$codigo"
}
rodar_vigiado() {  # rodar_vigiado <prazo> <entrada> <nome> <argumentos do run...>
  local prazo="$1" entrada="$2" nome="$PROJETO-$3" codigo=0; shift 3
  vigiado "$nome" compose "$prazo" "$entrada" run --rm -T --name "$nome" "$@" || codigo=$?
  # O prazo só derruba o comando daqui; o contêiner que não termina continuaria rodando.
  docker rm -fv "$nome" >/dev/null 2>&1 || true
  return "$codigo"
}
# Insiste: enquanto nasce ele ignora o pedido, e com um só a espera não acabaria nunca.
parar_vigia() {
  [ -n "$VIGIA" ] || return 0
  while kill -TERM "$VIGIA" 2>/dev/null; do sleep 0.1; done
  wait "$VIGIA" 2>/dev/null || true
  VIGIA=""
}

com_erros() { "$@" 2>&1; }

# O que um contêiner escreve não tem tamanho certo, e o disco daqui é o do CRM: o corte vem antes de gravar.
guardar() {  # guardar <inicio|fim> <máximo de bytes> <arquivo> <comando...>: devolve o código de saída do comando
  local cano="$TEMPORARIA/cano" corte codigo=0 parte="$1" maximo="$2" arquivo="$3"; shift 3
  rm -f "$cano"; mkfifo "$cano" || return 1
  if [ "$parte" = fim ]; then tail -c "$maximo" < "$cano" > "$arquivo" &
  else { head -c "$maximo"; cat > /dev/null; } < "$cano" > "$arquivo" & fi
  corte=$!
  "$@" > "$cano" || codigo=$?
  wait "$corte" || return 1
  rm -f "$cano"
  return "$codigo"
}

limpar() {  # tudo o que é de um pedido; o programa baixado fica
  local c
  c="$(docker ps -aq --filter "label=com.docker.compose.project=$PROJETO" 2>/dev/null)" || true
  # shellcheck disable=SC2086
  [ -z "$c" ] || docker rm -fv $c >/dev/null 2>&1 || true
  docker volume rm -f "${PROJETO}_base" "${PROJETO}_trabalho" "${PROJETO}_prova" "${PROJETO}_saida" >/dev/null 2>&1 || true
}

escolher_imagem() {  # a mesma versão do CRM que está rodando; do .env, só o nome da imagem segue adiante
  case "${APP_IMAGE:-}" in
    "$IMG_APP":*) IMAGEM="${IMG_TRABALHADORES}:${APP_IMAGE##*:}"; POLITICA="${APP_PULL_POLICY:-always}" ;;
    *) IMAGEM="${TRABALHADORES_IMAGE:-${IMG_TRABALHADORES}:stable}"; POLITICA="${TRABALHADORES_PULL_POLICY:-always}" ;;
  esac
}

baixar_imagem() { com_limite 900 docker pull -q "$IMAGEM" >/dev/null 8>&- 9>&- & esperar; }
preparar_pecas() {  # imagem, volumes e programa de IA; o que já está aqui não é baixado de novo
  if [ "$POLITICA" = always ] || ! docker image inspect "$IMAGEM" >/dev/null 2>&1; then
    [ "$POLITICA" = never ] || vigiado - baixar_imagem \
      || { ! tem_espaco || orientar_download_da_imagem "$IMAGEM" "$POLITICA"; return 1; }
  fi
  rodar_vigiado 900 /dev/null pastas pastas \
    && vigiado - compose 1800 /dev/null pull -q --policy missing preparar || return 1
  rodar_vigiado 3600 /dev/null instalar instalar "$([ "$PROGRAMA" = codex ] && echo codex || echo claude_code)" && return 0
  # Parado no meio por falta de espaço, o que ele já tinha baixado também ocupa.
  [ -e "$TEMPORARIA/com_espaco" ] || docker volume rm -f "${PROJETO}_programas" >/dev/null 2>&1 || true
  return 1
}

conferir_servidor() {
  local docker_v livre disco
  case "$(uname -m)" in x86_64|amd64) ;; *) die "O Contribuidor só funciona em servidores x86_64 por enquanto. Nada foi mudado." ;; esac
  docker_v="$(docker version --format '{{.Server.Version}}' 2>/dev/null | cut -d. -f1)"
  case "$docker_v" in ''|*[!0-9]*) die "O Docker não respondeu. Nada foi mudado." ;; esac
  [ "$docker_v" -ge 28 ] || die "O Docker deste servidor é o $docker_v, e o isolamento do Contribuidor precisa do 28 ou mais novo. Nada foi mudado."
  livre="$(awk '$1 == "MemAvailable:" { print $2 }' "${MEMINFO:-/proc/meminfo}" 2>/dev/null)"
  [ "${livre:-0}" -ge "$MEMORIA_LIVRE_MINIMA_KB" ] \
    || die "Só há $(kb_em_gb "${livre:-0}") de memória livre agora. O Contribuidor precisa de $(kb_em_gb "$MEMORIA_LIVRE_MINIMA_KB"). Nada foi mudado."
  PASTA_DO_DOCKER="$(docker info --format '{{.DockerRootDir}}' 2>/dev/null)" && [ -n "$PASTA_DO_DOCKER" ] && disco="$(espaco_livre_kb "$PASTA_DO_DOCKER")" \
    || die "Não deu para medir o espaço livre no disco. Nada foi mudado."
  [ "$disco" -ge "$DISCO_MINIMO_KB" ] \
    || die "Só há $(kb_em_gb "$disco") livres no disco. O Contribuidor precisa de $(kb_em_gb "$DISCO_MINIMO_KB"). Nada foi mudado."
}

ligar() {
  case "${1:-}" in claude|codex) PROGRAMA="$1" ;; *) die "Diga qual: claude ou codex. Exemplo: bash hostgator-setup-kit/contribuidor.sh ligar claude" ;; esac
  conferir_servidor; tomar_trava
  step "Baixando o $(nome_do_programa "$PROGRAMA") (cerca de 300 MB)"
  abrir_temporaria
  trap 'parar_vigia; limpar; rm -rf -- "$TEMPORARIA"' EXIT; trap interromper INT TERM HUP
  limpar
  preparar_pecas || { exigir_espaco; die "Não consegui baixar. O CRM não foi tocado. $QUANDO_TENTAR"; }
  (umask 077; mkdir -p "$GUARDADO" && printf '%s\n' "$PROGRAMA" > "$GUARDADO/programa") || die "Não consegui gravar em $GUARDADO."
  c_grn "✓ Contribuidor ligado neste servidor, com o $(nome_do_programa "$PROGRAMA")."
  [ -s "$GUARDADO/chave-$PROGRAMA" ] || printf '\nFalta a chave de API dele:  bash hostgator-setup-kit/contribuidor.sh chave\n'
}

chave() {
  local c onde
  exigir_ligado; exigir_pessoa
  case "$PROGRAMA" in claude) onde="console.anthropic.com" ;; codex) onde="platform.openai.com" ;; esac
  printf 'Crie em %s uma chave de API só para o Contribuidor, e ponha nela um limite de gasto.\n' "$onde"
  printf 'Não use a chave do CRM. O que você colar não aparece na tela.\n'
  IFS= read -r -s -p "Chave: " c; echo
  # Só o que uma chave tem: sem espaço, sem aspas, sem quebra de linha.
  { [[ "$c" =~ ^[A-Za-z0-9_.-]+$ ]] && [ "${#c}" -ge 20 ] && [ "${#c}" -le 300 ]; } || die "Isso não parece uma chave de API. Nada foi guardado."
  case "$c" in "${ANTHROPIC_API_KEY:-}"|"${OPENAI_API_KEY:-}"|"${OPENROUTER_API_KEY:-}") die "Essa é a chave que o CRM já usa. Crie outra só para o Contribuidor. Nada foi guardado." ;; esac
  (umask 077; mkdir -p "$GUARDADO" && rm -f "$GUARDADO/chave-$PROGRAMA" && printf '%s' "$c" > "$GUARDADO/chave-$PROGRAMA") \
    || die "Não consegui guardar a chave em $GUARDADO."
  c_grn "✓ Chave guardada em $GUARDADO, onde só o administrador deste servidor lê."
}

teto() {
  local t="${1:-}" atual
  [ -n "$t" ] || { atual="$(teto_atual)" || pedir_teto; echo "Cada pedido pode gastar até US$ $atual. Para mudar: bash hostgator-setup-kit/contribuidor.sh teto 2"; return 0; }
  t="${t/,/.}"
  teto_valido "$t" || die "Diga um valor em dólares, de $TETO_MINIMO a $TETO_MAXIMO. Exemplo: bash hostgator-setup-kit/contribuidor.sh teto 2. Nada foi mudado."
  (umask 077; mkdir -p "$GUARDADO" && printf '%s\n' "$t" > "$GUARDADO/teto") || die "Não consegui gravar em $GUARDADO."
  c_grn "✓ Cada pedido pode gastar até US$ $t."
}

# O que a pessoa vai ler tem de ser o que vai ser enviado: sem caractere que se esconde na tela.
normalizar() {
  # A lista de docker/contribuidor/ocultos.py, em bytes; o teste de lá compara as duas caractere por caractere.
  local q=$'[\x80-\xbf]' ocultos
  ocultos=($'\xc2[\x80-\x9f\xad]' $'\xcd\x8f' $'\xd8[\x80-\x85\x9c]' $'\xdb\x9d' $'\xdc\x8f' $'\xe0(\xa2[\x90\x91]|\xa3\xa2)'
    $'\xe1(\x85[\x9f\xa0]|\x9e[\xb4\xb5]|\xa0[\x8b-\x8f])' $'\xe2(\x80[\x8b-\x8f\xa8-\xae]|\x81[\xa0-\xaf]|\xa0\x80)' $'\xe3\x85\xa4'
    $'\xee'"$q$q" $'\xef([\x80-\xa3]'"$q"$'|\xb8[\x80-\x8f]|\xbb\xbf|\xbe\xa0|\xbf[\xb0-\xbb])'
    $'\xf0(\x91\x82\xbd|\x91\x83\x8d|\x93\x90[\xb0-\xbf]|\x9b\xb2[\xa0-\xa3]|\x9d\x85[\xb3-\xba])'
    $'\xf3(\xa0'"$q|"$'[\xb0-\xbf]'"$q)$q" $'\xf4[\x80-\x8f]'"$q$q")
  LC_ALL=C tr -d '\000-\010\013-\037\177' < "$1" \
    | LC_ALL=C sed -E -e $'s/\xc2\xa0/ /g' -e "s/$(IFS='|'; printf '%s' "${ocultos[*]}")//g"
}

# Telefone, documento, conta ou código postal de qualquer país: sete algarismos ou mais, juntos ou separados. Antes saem os
# números comuns. É a mesma regra de lib/trabalhadores/contribuidor/texto.ts, e as duas passam pelos mesmos casos, em
# tests/fixtures/contribuidor-dado-pessoal.tsv.
sem_numero_comum() {
  local a='(^|[^0-9.,/-])' d='([^0-9./-]|[./-]+([^0-9]|$)|$)' f='([^0-9 ()./_-]|[ ()./_-]+([^0-9 ()./_-]|$)|$)' regras # f: nem depois de um espaço
  regras=(
    -e "s%${a}(19|20)[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])${d}%\1#\5%g"                      # 2026-12-29
    -e "s%${a}(0?[1-9]|[12][0-9]|3[01])[/.-](0?[1-9]|1[0-2])[/.-](19|20)[0-9]{2}${d}%\1#\5%g"            # 29/12/2026
    -e "s%(^|[^0-9 )]|[^0-9) ] )(19|20)[0-9]{2} ?[/-] ?(19|20)[0-9]{2}${d}%\1#\4%g"                    # 2025-2026, e não o fim de um telefone
    -e "s%([$]|€) ?[0-9]{1,3}([.][0-9]{3})*(,[0-9]{1,2})${f}%\1#\4%g"                                  # R$ 1.250.000,00: sem os centavos, pode ser um documento
    -e "s%${a}[0-9]{1,3}([.]000)+${f}%\1#\3%g"                                                          # 1.000.000, e não 12.345.000
    -e "s%${a}[0-9]{1,2}[.][0-9]{1,3}[.][0-9]{1,2}${d}%\1#\2%g"                                          # versão 1.173.0
  )
  LC_ALL=C sed -E "${ALGARISMOS[@]}" -e $'s/\t|\xe2\x80[\x80-\x8a\xaf]|\xe2\x81\x9f|\xe3\x80\x80/ /g' -e $'s/\xe2\x80[\x90-\x95]|\xe2\x88\x92/-/g' \
    "${regras[@]}" "${regras[@]}" "$1" # duas vezes: vizinhos dividem o espaço
}
# O zero de cada escrita, em bytes; os outros nove vêm em fila. O teste do kit confere com a tabela do Unicode.
ZEROS="d9a0 dbb0 df80 e0a5a6 e0a7a6 e0a9a6 e0aba6 e0ada6 e0afa6 e0b1a6 e0b3a6 e0b5a6 e0b7a6 e0b990 e0bb90 e0bca0 e18180 e18290 e19fa0
  e1a090 e1a586 e1a790 e1aa80 e1aa90 e1ad90 e1aeb0 e1b180 e1b190 ea98a0 eaa390 eaa480 eaa790 eaa7b0 eaa990 eaafb0 efbc90 f09092a0
  f090b4b0 f090b580 f09181a6 f09183b0 f09184b6 f0918790 f0918bb0 f0919190 f0919390 f0919990 f0919b80 f0919b90 f0919b9a f0919cb0
  f091a3a0 f091a590 f091afb0 f091b190 f091b590 f091b6a0 f091bd90 f09684b0 f096a9a0 f096ab80 f096ad90 f096b5b0 f09cb3b0 f09d9f8e
  f09d9f98 f09d9fa2 f09d9fac f09d9fb6 f09e8580 f09e8bb0 f09e93b0 f09e97b1 f09ea590 f09fafb0"
preparar_algarismos() {  # `９` e `٩` são 9
  local d z i todos
  ALGARISMOS=()
  for d in 0 1 2 3 4 5 6 7 8 9; do
    todos=""
    for z in $ZEROS; do
      printf -v z '%s%02x' "${z%??}" "$((16#${z: -2} + d))"
      todos+="|"; for ((i = 0; i < ${#z}; i += 2)); do todos+="\\x${z:i:2}"; done
    done
    printf -v todos '%b' "${todos#|}"
    ALGARISMOS+=(-e "s/$todos/$d/g")
  done
}
sem_acento() {  # `JOSÉ` acha `josé` e `jose`, seja qual for o idioma do servidor
  local c=$'\xc3'
  LC_ALL=C sed -E -e $'s/\xcc[\x80-\xbf]|\xcd[\x80-\xaf]//g' -e "s/$c"$'[\x80-\x85\xa0-\xa5]/a/g' -e "s/$c"$'[\x87\xa7]/c/g' \
    -e "s/$c"$'[\x88-\x8b\xa8-\xab]/e/g' -e "s/$c"$'[\x8c-\x8f\xac-\xaf]/i/g' -e "s/$c"$'[\x91\xb1]/n/g' \
    -e "s/$c"$'[\x92-\x96\x98\xb2-\xb6\xb8]/o/g' -e "s/$c"$'[\x99-\x9c\xb9-\xbc]/u/g' -e "s/$c"$'[\x9d\xbd\xbf]/y/g'
}
procurar_dados() {  # procurar_dados <arquivo> <nomes separados por vírgula> → mostra o que achou; 0 se achou algo
  local arquivo="$1" nome liso achou=1 ALGARISMOS
  preparar_algarismos
  mostrar() { [ -z "$2" ] || { c_ylw "  $1:"; printf '%s\n' "$2" | sed 's/^/    linha /'; achou=0; }; }
  como_escrito() { cut -d: -f1 | sort -nu | while IFS= read -r l; do printf '%s:%s\n' "$l" "$(sed -n "${l}p" "$arquivo")"; done; }
  linhas_com() { sem_numero_comum "$arquivo" | LC_ALL=C grep -anE -- "$1" | como_escrito; }
  mostrar "Parece e-mail" "$(linhas_com '[^[:space:]@]@[^[:space:]@]+\.[A-Za-z]')"
  mostrar "Parece telefone, documento, conta ou código postal" "$(linhas_com '[0-9]([ .()/_-]{0,3}[0-9]){6,}')"
  while IFS= read -r nome; do
    nome="$(sed 's/^[[:space:]]*//;s/[[:space:]]*$//' <<<"$nome")"
    [ -n "$nome" ] || continue
    liso="$(sem_acento <<<"$nome")"
    mostrar "Aparece \"$nome\"" "$({
      if [ "${#liso}" -le 4 ] && [[ "$liso" != *[^[:ascii:]]* ]]; then # `Sá` está dentro de `necessário`: nome curto só vale sem letra colada
        sem_acento < "$arquivo" | LC_ALL=C grep -aniE -- "(^|[^A-Za-z])$(sed 's/[][\.*^$+?(){}|]/\\&/g' <<<"$liso")([^A-Za-z]|$)"
      else
        grep -aniF -- "$nome" "$arquivo"; sem_acento < "$arquivo" | LC_ALL=C grep -aniF -- "$liso"
      fi
    } | como_escrito)"
  done < <(tr ',' '\n' <<<"$2")
  return "$achou"
}

avisar_teto() {  # antes de a pessoa confirmar: parado no meio, o que foi gasto não volta
  local maior; maior="$(teto_maior "$TETO_DO_PEDIDO")"
  printf '\nEste pedido pode gastar até US$ %s da sua chave. Uma chamada à IA que possa passar disso não é enviada.\n' "$TETO_DO_PEDIDO"
  printf 'Por isso um pedido grande pode parar antes do teto e sem resultado, e o que já foi gasto não volta.\n'
  [ -z "$maior" ] || printf 'Se o seu for grande, responda não e aumente o teto antes: bash hostgator-setup-kit/contribuidor.sh teto %s\n' "$maior"
}

confirmar_pedido() {  # confirmar_pedido <arquivo da pessoa> <cópia que será enviada>
  local nomes conf
  [ -f "$1" ] || die "Não achei o arquivo $1."
  [ "$(wc -c < "$1")" -le "$LIMITE_DO_PEDIDO" ] || die "O texto é grande demais (o máximo é $LIMITE_DO_PEDIDO caracteres)."
  ! command -v iconv >/dev/null 2>&1 || iconv -f UTF-8 -t UTF-8 "$1" >/dev/null 2>&1 || die "O arquivo não está em UTF-8. Salve como texto simples e tente de novo."
  normalizar "$1" > "$2"
  grep -q '[^[:space:]]' "$2" || die "O arquivo está vazio."
  printf '\nEste é o texto inteiro que vai para o fornecedor da IA:\n\n'
  sed 's/^/  | /' "$2"
  printf '\n\nEscreva os nomes que não podem aparecer: sua empresa, clientes, pessoas. Separe por vírgula.\n'
  IFS= read -r -p "Nomes (Enter se não houver nenhum): " nomes
  if procurar_dados "$2" "$nomes"; then
    die "O texto tem dado que pode ser de cliente. Tire, ou troque por um exemplo inventado, e tente de novo. Nada foi enviado."
  fi
  avisar_teto
  printf '\nA procura automática não acha tudo. Leia o texto acima mais uma vez.\n'
  read -r -p "Você confirma que não há nenhum dado de cliente nele? Escreva sim: " conf
  [ "$conf" = "sim" ] || die "Nada foi enviado."
}

campo() { sed -n "s/.*\"$2\": \"\{0,1\}\([a-z0-9_]*\).*/\1/p" "$1"; }

explicar_parada() {  # explicar_parada <situacao.json>
  local ate gasto maior
  case "$(campo "$1" motivo)" in
    limite_do_github)
      ate="$(campo "$1" pausa_ate)"
      echo "O GitHub só aceita um número pequeno de consultas por hora, e o limite foi atingido. O pedido foi interrompido, e o que já estava feito não ficou guardado."
      echo "Dá para rodar o mesmo comando depois das $(date -d "@$ate" +%H:%M 2>/dev/null || date -r "$ate" +%H:%M). Ele recomeça do início, e gasta de novo." ;;
    chave_recusada)       echo "O fornecedor recusou a chave. Guarde outra com: bash hostgator-setup-kit/contribuidor.sh chave" ;;
    sem_saldo)            echo "A conta da chave está sem saldo no fornecedor." ;;
    sem_permissao)        echo "A chave não tem permissão para usar o modelo." ;;
    limite_do_fornecedor) echo "O fornecedor da IA disse que a chave chegou ao limite. Tente mais tarde." ;;
    fornecedor_fora)      echo "O fornecedor da IA está com problema. Tente mais tarde." ;;
    limite_de_dinheiro)
      gasto="$(gasto_em_dolares "$1")"; maior="$(teto_maior "$TETO_DO_PEDIDO")"
      echo "O pedido foi parado porque a próxima chamada à IA poderia passar do teto de US$ $TETO_DO_PEDIDO. Ela não foi enviada.${gasto:+ Até aqui foram gastos cerca de US$ $gasto.}"
      if [ -n "$maior" ]; then
        echo "Para um pedido grande, aumente o teto e rode de novo: bash hostgator-setup-kit/contribuidor.sh teto $maior"
        echo "Ou tente um pedido menor. Nos dois casos ele recomeça do início, e gasta de novo."
      else
        echo "Este já é o maior teto. Tente um pedido menor. Ele recomeça do início, e gasta de novo."
      fi ;;
    modelo_recusado)
      echo "O programa pediu um modelo de IA que está fora da lista do Contribuidor ou sem preço conhecido, e sem o preço o teto de gasto não vale. A chamada não foi enviada."
      echo "Atualize o CRM, que traz a lista nova: bash hostgator-setup-kit/update.sh" ;;
    conteudo_recusado)
      echo "O programa usou um tipo de conteúdo que o Contribuidor não aceita, como um PDF, e a chamada não foi enviada. Repetir o mesmo pedido gasta de novo e pode parar no mesmo lugar."
      echo "No pedido, não aponte para PDF nem para outro documento: escreva em texto o que importa. Se já era assim, atualize o CRM: bash hostgator-setup-kit/update.sh" ;;
    limite_de_pedidos)    echo "O programa passou do limite de pedidos de uma tarefa e foi parado, para não gastar mais. Tente um pedido menor." ;;
    *)                    echo "O programa terminou sem entregar o resultado. Tente de novo, com um pedido mais curto e mais claro." ;;
  esac
}

gasto_em_dolares() {  # gasto_em_dolares <situacao.json>; vazio se a porta não disse
  local g; g="$(campo "$1" gasto)"
  [[ ! "$g" =~ ^[0-9]+$ ]] || LC_ALL=C awk -v g="$g" 'BEGIN { printf "%.2f", g / 1000000 }'
}
mostrar_gasto() {  # mostrar_gasto <situacao.json>
  local g; g="$(gasto_em_dolares "$1")"
  [ -n "$g" ] || return 0
  printf '  Gasto deste pedido, contado para cima quando o fornecedor não declarou o consumo: cerca de US$ %s (teto: US$ %s).\n' "$g" "$TETO_DO_PEDIDO"
}

parar_testes() {  # parar_testes <resultado>: a mudança já foi paga, então fica, com o motivo
  docker volume rm -f "${PROJETO}_prova" >/dev/null 2>&1 || true
  printf 'Parado: o disco do servidor ficou com pouco espaço, ou não deu para medir. Os testes seguintes não rodaram.' > "$1.saida"; printf 137 > "$1.codigo"
  c_ylw "    o disco do servidor ficou com pouco espaço, ou não deu para medir: parei os testes"
}

rodar_testes() {  # rodar_testes <comandos> <pasta dos resultados>: um contêiner por comando, e o código de saída é o do Docker
  local i=0 partes codigo
  while IFS=$'\t' read -r -a partes <&3; do
    [ "${#partes[@]}" -gt 1 ] || continue
    i=$((i + 1)); codigo=0
    printf "  %s\n" "${partes[0]}"
    printf '%s' "${partes[*]}" > "$2/$i.comando"
    guardar fim 6000 "$2/$i.saida" com_erros rodar_vigiado "$PRAZO_DO_TESTE" /dev/null teste -w /prova/repo testar "${partes[@]}" || codigo=$?
    [ -e "$TEMPORARIA/com_espaco" ] || { parar_testes "$2/$i"; return 0; }
    case "$codigo" in 124|137) printf '\nParado: passou do tempo máximo, ou da memória, de um teste.' >> "$2/$i.saida" ;; esac
    printf '%s' "$codigo" > "$2/$i.codigo"
    if [ "$codigo" = 0 ]; then c_grn "    ✓ passou"; else c_ylw "    não passou (código $codigo)"; fi
  done 3< "$1"
}

preparar() {
  local i n destino f prontos="" tem_mudanca="" situacao
  [ -n "${1:-}" ] || die "Diga o arquivo com o pedido. Exemplo: bash hostgator-setup-kit/contribuidor.sh preparar pedido.md"
  exigir_ligado; exigir_pessoa
  [ -s "$GUARDADO/chave-$PROGRAMA" ] || die "Falta a chave de API. Guarde com: bash hostgator-setup-kit/contribuidor.sh chave"
  TETO_DO_PEDIDO="$(teto_atual)" || pedir_teto # lido uma vez: o que a pessoa vê é o que a porta recebe
  conferir_servidor
  abrir_temporaria
  trap 'rm -rf -- "$TEMPORARIA"' EXIT
  trap interromper INT TERM HUP
  confirmar_pedido "$1" "$TEMPORARIA/pedido"

  tomar_trava # só agora: uma pergunta parada não segura nada, e o CRM pode ter mudado enquanto ela esperava
  crm_parado_no_meio
  trap 'parar_vigia; limpar; rm -rf -- "$TEMPORARIA"' EXIT
  # O CRM pode ser atualizado no meio deste pedido, e a pasta dele muda: as peças seguem as do começo.
  cp "$ARQUIVO_COMPOSE" "$TEMPORARIA/compose.yml" && ARQUIVO_COMPOSE="$TEMPORARIA/compose.yml" || die "Não consegui gravar na pasta temporária."
  limpar
  step "Preparando o espaço isolado"
  preparar_pecas || { exigir_espaco; die "Não consegui baixar as peças. Nada foi enviado. $QUANDO_TENTAR"; }
  step "Baixando o código público e as dependências (alguns minutos)"
  guardar fim 1000 "$TEMPORARIA/preparar" rodar_vigiado 3000 /dev/null preparar preparar || true
  exigir_espaco
  COMMIT="$(tail -1 "$TEMPORARIA/preparar")"
  [[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || die "Não consegui baixar o código. Nada foi enviado."

  step "Pesquisando e preparando com o $(nome_do_programa "$PROGRAMA") (até 1 hora e US$ $TETO_DO_PEDIDO)"
  compose 120 /dev/null up -d porta || die "Não consegui abrir o espaço isolado. Nada foi enviado."
  # A chave vai pela entrada, para a memória da porta: não aparece em comando, variável nem disco do Docker.
  compose 30 "$GUARDADO/chave-$PROGRAMA" exec -T porta sh -c 'umask 077 && cat > /tmp/chave.tmp && mv /tmp/chave.tmp /tmp/chave' \
    || die "Não consegui entregar a chave. Nada foi enviado."
  for i in $(seq 1 30); do compose 20 /dev/null exec -T porta test -f /tmp/pronto 2>/dev/null && break; sleep "${INTERVALO:-1}"; done
  rodar_vigiado "$PRAZO_DO_PROGRAMA" "$TEMPORARIA/pedido" programa programa > >(LC_ALL=C tr -d '\000-\010\013-\037\177') 2>&1 || true
  guardar inicio 10000 "$TEMPORARIA/situacao.json" compose 30 /dev/null exec -T porta cat /tmp/situacao.json 2>/dev/null || true
  guardar inicio 4194304 "$TEMPORARIA/entrega.json" compose 30 /dev/null exec -T porta cat /tmp/entrega.json 2>/dev/null || true
  # A chave morre aqui, antes de qualquer código da mudança rodar.
  compose 60 /dev/null rm -sf porta >/dev/null 2>&1 || true
  mostrar_gasto "$TEMPORARIA/situacao.json"
  # Com a entrega na mão, a falta de espaço só tira os testes: o resultado já foi pago.
  [ -s "$TEMPORARIA/entrega.json" ] || { exigir_espaco; c_ylw "$(explicar_parada "$TEMPORARIA/situacao.json")"; die "Nada foi preparado."; }

  step "Conferindo"
  guardar inicio 10000 "$TEMPORARIA/recusa" compose 300 "$TEMPORARIA/entrega.json" run --rm -T conferir extrair \
    || [ -s "$TEMPORARIA/recusa" ] || die "A conferência falhou. Nada foi guardado."
  mkdir "$TEMPORARIA/resultados"
  do_resultado mudanca.patch "$TEMPORARIA/mudanca.patch"
  if [ -s "$TEMPORARIA/mudanca.patch" ]; then
    tem_mudanca=1
    if rodar_vigiado 600 "$TEMPORARIA/mudanca.patch" teste testar python3 /programas/codigo/contribuidor/conferir.py aplicar; then
      do_resultado comandos "$TEMPORARIA/comandos"
      rodar_testes "$TEMPORARIA/comandos" "$TEMPORARIA/resultados"
    elif [ ! -e "$TEMPORARIA/com_espaco" ]; then
      printf 'preparar a cópia para os testes' > "$TEMPORARIA/resultados/1.comando"; parar_testes "$TEMPORARIA/resultados/1"
    else
      die "A mudança preparada não se aplica ao código original, e por isso não foi guardada."
    fi
  fi
  # Daqui em diante, mesmo com o disco no fim: são poucos MB, e é o que o pedido já pagou.
  tar -C "$TEMPORARIA/resultados" -cf "$TEMPORARIA/resultados.tar" . && compose 120 "$TEMPORARIA/resultados.tar" run --rm -T conferir redigir \
    || die "Não consegui escrever o resultado."

  umask 077
  mkdir -p contribuicoes && printf '*\n' > contribuicoes/.gitignore # a pasta não suja a cópia do código
  n=1; until mkdir "contribuicoes/$n" 2>/dev/null; do n=$((n + 1)); [ "$n" -lt 10000 ] || die "Não consegui criar a pasta do resultado."; done
  destino="contribuicoes/$n"
  for f in pesquisa.md mudanca.patch testes.md titulo.txt minuta-do-pr.md como-abrir.md; do
    if do_resultado "$f" "$destino/$f" && [ -s "$destino/$f" ]; then prontos="$prontos $f"; else rm -f "$destino/$f"; fi
  done
  [ -n "$prontos" ] || die "O resultado saiu vazio."

  printf '\n'; c_grn "✓ Pronto em $PROJECT_DIR/$destino"
  situacao="$(sed -n 's/^{"situacao": "\([a-z_]*\)".*/\1/p' "$TEMPORARIA/entrega.json")"
  if [ "$situacao" = ja_existe ]; then
    echo "  Isso já existe ou já está sendo tratado, então não preparei mudança. Veja pesquisa.md."
  elif [ -z "$tem_mudanca" ]; then
    c_ylw "  A mudança foi recusada na conferência: $(LC_ALL=C tr -d '\000-\037\177' < "$TEMPORARIA/recusa"). A pesquisa ficou guardada."
  else
    echo "  Comece por como-abrir.md. Nada foi enviado: quem decide é você."
    if grep -qvx 0 "$TEMPORARIA"/resultados/*.codigo 2>/dev/null; then c_ylw "  Há teste que não passou. Veja testes.md antes de decidir."; fi
  fi
}

do_resultado() {  # do_resultado <nome> <arquivo daqui>; o que não existe fica vazio
  guardar inicio 2000000 "$2" compose 60 /dev/null run --rm -T --entrypoint cat conferir "/saida/$1" 2>/dev/null || true
}

situacao() {
  local p t; p="$(programa_ligado)"
  [ -n "$p" ] || { echo "O Contribuidor está desligado neste servidor."; return 0; }
  c_grn "✓ Contribuidor ligado, com o $(nome_do_programa "$p")."
  if [ -s "$GUARDADO/chave-$p" ]; then echo "  Chave de API: guardada."; else c_ylw "  Falta a chave de API: bash hostgator-setup-kit/contribuidor.sh chave"; fi
  if t="$(teto_atual)"; then echo "  Cada pedido pode gastar até US$ $t."
  else c_ylw "  O teto de gasto guardado não vale, e nenhum pedido começa. Escolha outro: bash hostgator-setup-kit/contribuidor.sh teto 2"; fi
  if [ -n "$(docker ps -q --filter "label=com.docker.compose.project=$PROJETO" 2>/dev/null)" ]; then echo "  Há um pedido sendo preparado agora."; fi
  p="$(ls contribuicoes 2>/dev/null | sort -n | tail -1)" || true
  [ -z "$p" ] || echo "  Último resultado: $PROJECT_DIR/contribuicoes/$p"
}

desligar() {
  case "${1:-}" in ''|--esquecer-chave) ;; *) die "Não conheço '$1'. Use: desligar, ou desligar --esquecer-chave" ;; esac
  PROGRAMA=claude
  tomar_trava
  limpar
  compose 120 /dev/null down -v --remove-orphans >/dev/null 2>&1 || die "Não consegui remover as peças. Tente de novo."
  rm -f "$GUARDADO/programa"
  c_grn "✓ Contribuidor desligado neste servidor. O que está em contribuicoes/ continua lá."
  if [ "${1:-}" = --esquecer-chave ]; then
    rm -rf -- "$GUARDADO"; [ ! -e "$GUARDADO" ] || die "Não consegui apagar $GUARDADO."
    c_grn "✓ A chave foi apagada deste servidor. Apague também no site do fornecedor."
  elif ls "$GUARDADO"/chave-* >/dev/null 2>&1; then
    echo "  A chave continua guardada. Para apagar: bash hostgator-setup-kit/contribuidor.sh desligar --esquecer-chave"
  fi
}

comando="${1:-}"; shift || true
case "$comando" in
  ligar|chave|teto|preparar|situacao|desligar) ;;
  ''|-h|--ajuda|--help) ajuda; exit 0 ;;
  *) ajuda >&2; die "Não conheço o comando '$comando'." ;;
esac
# O caminho do pedido é de onde a pessoa está, e o enter_project pode trocar de pasta.
if [ "$comando" = preparar ] && [ -n "${1:-}" ]; then case "$1" in /*) ;; *) set -- "$PWD/$1" ;; esac; fi
enter_project
[ -f "$ARQUIVO_COMPOSE" ] || die "Esta versão do CRM ainda não tem o Contribuidor. Atualize com: bash hostgator-setup-kit/update.sh"
escolher_imagem
if [ "$comando" != situacao ]; then
  recusar_projeto_de_outra_arvore || die "Nada foi mudado."
  crm_parado_no_meio
fi
"$comando" "$@"
