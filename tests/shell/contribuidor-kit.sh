#!/usr/bin/env bash
# Contribuidor no kit: o que a pessoa confirma antes de algo sair, o que chega (e o que não chega) aos
# contêineres, e o que sobra no disco.
#
#   bash tests/shell/contribuidor-kit.sh      (o trabalhadores-kit.test.sh o chama)
#
# Docker, uname e flock são dublês, e nenhum contêiner sobe: o que se prova é QUAIS comandos o kit dá, com que
# ambiente e com que entrada. O isolamento de verdade é medido à parte, com contêineres reais.
set -uo pipefail
REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd -P)"
WORK="$(mktemp -d)" && [ -d "$WORK" ] && [ "$WORK" != / ] || { echo "sem pasta de trabalho"; exit 1; }
trap 'rm -rf "$WORK"' EXIT
REAL_UNAME="$(command -v uname)"

FAILS=0
check() { if "${@:2}"; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s\n' "$1"; FAILS=$((FAILS + 1)); fi; }
tem() { grep -qF -- "$1" "$2"; }
nao_tem() { ! grep -qF -- "$1" "$2"; }
igual() { [ "$1" = "$2" ]; }
modo() { python3 -c 'import os,sys; print(oct(os.stat(sys.argv[1]).st_mode & 0o777)[2:])' "$1"; }
nada_subiu() { ! grep -qE ' (run|up|exec) ' "$DOCKER_LOG"; }

mkdir -p "$WORK/bin" "$WORK/saida" "$WORK/casa" "$WORK/tmp"
export DOCKER_LOG="$WORK/docker.log"
# O kit limpa o ambiente antes de chamar o Docker, então o dublê acha tudo pela própria pasta.
cat > "$WORK/bin/docker" <<'STUB'
#!/usr/bin/env bash
W="$(cd "$(dirname "$0")/.." && pwd)"; cfg() { cat "$W/cfg-$1" 2>/dev/null || printf '%s' "$2"; }
# Um contêiner que escreve sem parar, e o que ficou no disco do servidor logo depois.
muito() { [ ! -e "$W/cfg-enorme" ] || { head -c 3000000 /dev/zero | tr '\0' x; sleep 0.2; find "$W/tmp" -type f -size +150k >> "$W/gordos"; }; }
printf ' %s \n' "$*" >> "$W/docker.log"
[ "$1" != compose ] || env >> "$W/ambiente.log"
# As travas que este comando herdou, e se o disco acabou enquanto o contêiner rodava.
for t in 8 9; do if { true >&"$t"; } 2>/dev/null && [ "$1" = compose ]; then echo "$t: $*" >> "$W/herdou"; fi; done
trap 'echo parou >> "$W/parou"; exit 143' TERM
# Um contêiner que dura alguns segundos: nasce depois de `cfg-nasce`, e só o que já nasceu pode ser removido.
demora() {
  local i n; n="$(cfg "$1" 0)"; echo $$ >> "$W/rodando"; rm -f "$W/removido"; sleep "$(cfg nasce 0)"; touch "$W/vivo"
  for i in $(seq 1 "${n}0"); do [ ! -e "$W/removido" ] || { rm -f "$W/vivo"; exit 137; }; sleep 0.1; done
  rm -f "$W/vivo"; [ "$n" = 0 ] || echo "$1" >> "$W/foi-ate-o-fim"
}
if [ -s "$W/cfg-enche-em" ]; then case " $* " in *"$(cat "$W/cfg-enche-em")"*) cp "$W/cfg-livre" "$W/livre"; echo 2 > "$W/cfg-etapa"; demora etapa ;; esac; fi
case " $* " in
  *"{{.Server.Version}}"*) cfg docker 29.1.0; exit 0 ;;
  *"{{.DockerRootDir}}"*) echo /; exit 0 ;;
  *" --name deskcomm-contribuidor-preparar preparar "*) muito; printf 'baixando\n%040d\n' 7; exit 0 ;;
  *" pull -q "*deskcomm-trabalhadores*) demora baixa; [ ! -e "$W/cfg-privada" ]; exit ;;
  *" image inspect "*) [ ! -e "$W/cfg-baixa" ]; exit ;;
  *" exec -T porta sh "*) cat > "$W/chave-recebida"; exit 0 ;;
  *" --name deskcomm-contribuidor-programa programa "*) cat > "$W/pedido-recebido"; printf 'x\033[31m\n'; [ ! -e "$W/cfg-enche" ] || echo 1000 > "$W/livre"
    python3 - "$W"/deskcommcrm/.update.lock "$W"/casa/.deskcomm-contribuidor/em-uso <<'LIVRE' > "$W/presas"
import fcntl, os, sys
for c in sys.argv[1:]:
    try: fcntl.flock(os.open(c, os.O_RDWR), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError: print(os.path.basename(c))
LIVRE
    demora dorme; exit 0 ;;
  *" cat /tmp/entrega.json "*) cfg entrega ''; exit 0 ;;
  *" cat /tmp/situacao.json "*) muito; cfg situacao '{"motivo": null}'; exit 0 ;;
  *" conferir extrair "*) cat > /dev/null; cfg recusa ''; [ ! -s "$W/cfg-recusa" ]; exit ;;
  *" --entrypoint cat conferir /saida/"*) u="${!#}"; cat "$W/saida/${u##*/}" 2>/dev/null || exit; [ "${u##*/}" != pesquisa.md ] || muito; exit ;;
  *"/conferir.py aplicar "*) exit "$(cfg aplicar 0)" ;;
  *" testar "*) echo comeco; muito; [ ! -e "$W/cfg-enche-no-teste" ] || echo 1000 > "$W/livre"; demora teste-dorme; echo feito >&2; exit "$(cfg teste 0)" ;;
  *" rm -fv deskcomm-contribuidor-"*) [ -e "$W/vivo" ] || exit 0
    [ ! -e "$W/cfg-remocao-falha" ] || { rm "$W/cfg-remocao-falha"; exit 1; }
    touch "$W/removido"; [ ! -e "$W/cfg-remocao-lenta" ] || sleep 1; exit 0 ;;
  *" conferir redigir "*) tar -xf - -C "$W/resultados"; exit 0 ;;
esac
exit 0
STUB
cat > "$WORK/bin/flock" <<'STUB'
#!/usr/bin/env bash
W="$(cd "$(dirname "$0")/.." && pwd)"; echo "$2" >> "$W/travas.log"; [ ! -e "$W/travado-$2" ] || exit 1
exec python3 -c 'import fcntl, sys; fcntl.flock(int(sys.argv[1]), fcntl.LOCK_EX | fcntl.LOCK_NB)' "$2" 2>/dev/null
STUB
printf '#!/usr/bin/env bash\ncase "$*" in *http_code*) printf 403 ;; *) exit 22 ;; esac\n' > "$WORK/bin/curl" # o registro sem o passe de leitura
printf '#!/usr/bin/env bash\necho Filesystem 1024-blocks Used Available Capacity Mounted\necho x 1 1 "$(cat "%s/livre" 2>/dev/null || echo 90000000)" 1%% /\n' "$WORK" > "$WORK/bin/df"
printf '#!/usr/bin/env bash\n[ "$*" = "-m" ] && { echo "${FAKE_ARCH:-x86_64}"; exit 0; }\nexec "%s" "$@"\n' "$REAL_UNAME" > "$WORK/bin/uname"
chmod +x "$WORK"/bin/*
printf 'MemAvailable: 8000000 kB\n' > "$WORK/meminfo"
# Um terminal de mentira: responde cada pergunta quando ela aparece.
cat > "$WORK/terminal.py" <<'PY'
import os, pty, signal, sys, time
respostas = [(p.encode(), r.encode() + b"\n") for p, r in (a.split("=>", 1) for a in sys.argv[1:sys.argv.index("--")])]
pid, fd = pty.fork()
if not pid:
    signal.signal(signal.SIGINT, signal.SIG_DFL)  # rodada em segundo plano, a suíte herda o Ctrl+C ignorado
    os.execvp("bash", ["bash", *sys.argv[sys.argv.index("--") + 1:]])
visto = b""
while True:
    try:
        parte = os.read(fd, 4096)
    except OSError:
        break
    if not parte:
        break
    sys.stdout.buffer.write(parte)
    visto += parte
    if respostas and respostas[0][0] in visto:
        visto = b""
        time.sleep(respostas[0][1] == b"\x03\n")  # Ctrl+C no meio do que está rodando, não antes de começar
        os.write(fd, respostas.pop(0)[1])
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
PY

PROJ="$WORK/deskcommcrm"
mkdir -p "$PROJ/supabase"
cp -RL "$REPO_ROOT/hostgator-setup-kit" "$PROJ/"
cp "$REPO_ROOT/docker-compose.contribuidor.yml" "$PROJ/"
printf 'select 1;\n' > "$PROJ/supabase/baseline.sql"
printf 'services:\n  app:\n    image: x\n' > "$PROJ/docker-compose.prod.yml"
NS="$(sed -n 's/^IMG_NS="\(.*\)"$/\1/p' "$REPO_ROOT/hostgator-setup-kit/_common.sh" | head -1)"
CHAVE_DO_CRM=chave-do-crm-ficticia-0123456789 CHAVE=chave-ficticia-0123456789abcdef
printf '%s\n' "APP_IMAGE=$NS/deskcommcrm:0.9.0" APP_PULL_POLICY=missing "ANTHROPIC_API_KEY=$CHAVE_DO_CRM" INTERNAL_SECRET=segredo-do-crm \
  SUPABASE_DB_URL=postgresql://x/y NEXT_PUBLIC_APP_URL=https://crm.exemplo.com.br CONTRIBUIDOR_IMAGE=imagem-errada COMMIT=errado > "$PROJ/.env"
OUT="$WORK/saida.txt"
kit() {  # kit <pergunta=>resposta...> -- <argumentos>: num terminal
  local r=(); while [ "$1" != -- ]; do r+=("$1"); shift; done; shift
  : > "$DOCKER_LOG"; : > "$WORK/ambiente.log"; rm -f "$WORK/livre" "$WORK/removido" "$WORK/rodando" "$WORK/parou" "$WORK/herdou" "$WORK/travas.log" "$WORK/vivo" "$WORK/foi-ate-o-fim"; RC=0
  (cd "$PROJ" && env HOME="$WORK/casa" MEMINFO="$WORK/meminfo" INTERVALO="${INTERVALO:-0}" TMPDIR="$WORK/tmp" PATH="$WORK/bin:$PATH" python3 "$WORK/terminal.py" \
    ${r[@]+"${r[@]}"} -- hostgator-setup-kit/contribuidor.sh "$@") > "$OUT" 2>&1 < /dev/null || RC=$?
}
GUARDADO="$WORK/casa/.deskcomm-contribuidor"

echo "ligar"
kit -- preparar pedido.md
check "desligado: não prepara, e diz como ligar" tem "contribuidor.sh ligar claude" "$OUT"
FAKE_ARCH=aarch64 kit -- ligar claude; check "recusa servidor de outro tipo" tem "x86_64" "$OUT"; check "sem subir nada" nada_subiu
echo 27.0 > "$WORK/cfg-docker"; kit -- ligar claude; check "recusa Docker antigo" tem "28 ou mais novo" "$OUT"; rm "$WORK/cfg-docker"
printf 'MemAvailable: 900000 kB\n' > "$WORK/meminfo"; kit -- ligar claude; check "recusa sem memória" tem "memória livre" "$OUT"
check "e não guarda nada" igual "$(ls -A "$WORK/casa")" ""
printf 'MemAvailable: 8000000 kB\n' > "$WORK/meminfo"
touch "$WORK/travado-9"; kit -- ligar claude; check "espera a atualização do CRM" tem "atualização em andamento" "$OUT"; check "sem tocar no Docker" nada_subiu; rm "$WORK/travado-9"
touch "$WORK/cfg-privada" "$WORK/cfg-baixa"; kit -- ligar claude; rm "$WORK/cfg-privada" "$WORK/cfg-baixa"
check "a imagem ainda não é pública: diz quem resolve" sh -c '[ "$1" -ne 0 ] && grep -q "DeskcommCRM/issues" "$2" && ! grep -q "Tente de novo daqui" "$2"' _ "$RC" "$OUT"
check "  sem ensinar a construir a imagem no servidor" sh -c '! grep -q "docker build" "$1"' _ "$OUT"
kit -- ligar claude; check "liga" igual "$RC" 0
check "com o programa pedido" tem "run --rm -T --name deskcomm-contribuidor-instalar instalar claude_code" "$DOCKER_LOG"

echo "chave"
kit "Chave: =>$CHAVE_DO_CRM" -- chave; check "recusa a chave do CRM" tem "o CRM já usa" "$OUT"
kit "Chave: =>duas palavras com espaço aqui" -- chave; check "recusa o que não é chave" tem "não parece uma chave" "$OUT"
check "nada guardado" test ! -e "$GUARDADO/chave-claude"
kit "Chave: =>$CHAVE" -- chave; check "guarda" igual "$RC" 0
check "só o dono lê o arquivo" igual "$(modo "$GUARDADO/chave-claude")" 600
check "e a pasta" igual "$(modo "$GUARDADO")" 700
check "não aparece na tela" nao_tem "$CHAVE" "$OUT"
check "não vai para o .env do CRM" nao_tem "$CHAVE" "$PROJ/.env"
(cd "$PROJ" && HOME="$WORK/casa" PATH="$WORK/bin:$PATH" bash hostgator-setup-kit/contribuidor.sh chave <<<"$CHAVE") > "$OUT" 2>&1
check "sem terminal, não aceita" tem "precisa de você no terminal" "$OUT"

echo "teto de gasto"
kit -- teto; check "começa em 1 dólar" tem "até US$ 1." "$OUT"
for v in 0 0.05 0.49 10.01 11 100 -1 1.234 "1 2" abc '1;x' 1e1; do kit -- teto "$v"; check "recusa $v" tem "de 0.50 a 10" "$OUT"; done
check "nada guardado" test ! -e "$GUARDADO/teto"
kit -- teto 2,50; check "aceita com vírgula" tem "até US$ 2.50." "$OUT"; check "guarda" igual "$(cat "$GUARDADO/teto")" 2.50
kit -- situacao; check "a situação mostra" tem "até US$ 2.50." "$OUT"
check "o mínimo e o máximo são os da porta" igual "$(sed -n 's/^TETO_MINIMO=\(0.5\)0 TETO_MAXIMO=\([0-9]*\).*/\1, \2/p' "$REPO_ROOT/hostgator-setup-kit/contribuidor.sh")" "$(sed -n 's/^TETO_MINIMO, TETO_MAXIMO = \([0-9., ]*[0-9]\).*/\1/p' "$REPO_ROOT/docker/contribuidor/gasto.py")"

printf 'ligue de novo\n' > "$WORK/pedido.md"
for v in "" abc 0 0.49 99 "2 3"; do
  printf '%s' "$v" > "$GUARDADO/teto"
  kit "nenhum): =>" "Escreva sim: =>nao" -- preparar "$WORK/pedido.md"; check "guardado '$v' não vale: para, e pede outro" tem "Escolha outro" "$OUT"; check "  nada saiu, nem foi perguntado" igual "$RC$(nada_subiu && echo nada)$(grep -c '  | ' "$OUT")" 1nada0
done
kit -- teto; check "  o comando também diz" tem "não vale" "$OUT"
kit -- situacao; check "  e a situação" tem "nenhum pedido começa" "$OUT"; check "  sem mostrar valor nenhum" nao_tem "gastar até" "$OUT"
kit -- teto 2,50; check "  com um novo, volta a valer" igual "$RC$(cat "$GUARDADO/teto")" 02.50

echo "o que não pode sair"
SIM="Escreva sim: =>sim" NOMES="nenhum): =>Loja da Ana , Padaria Fictícia"
recusado() {  # recusado <o que é> <texto> <trecho esperado>
  printf '%b' "$2" > "$WORK/pedido.md"; kit "$NOMES" "$SIM" -- preparar "$WORK/pedido.md"
  check "$1" tem "$3" "$OUT"; check "  nada saiu" nada_subiu
}
recusado "e-mail" 'fale com ana@exemplo.com' "Parece e-mail"
recusado "telefone com DDD" 'ligue (11) 91234-5678' "Parece telefone"
check "  mostra a linha como a pessoa escreveu" tem 'linha 1:ligue (11) 91234-5678' "$OUT"
recusado "número partido por caractere invisível" 'ligue 923\xe2\x80\x8b456\xe2\x81\xa0789' "Parece telefone"
recusado "travessão e espaço de outra largura" 'ligue 11\xe2\x80\x8998765\xe2\x80\x934321' "Parece telefone"
recusado "nome informado, em maiúsculas" 'na LOJA DA ANA deu erro' "Aparece \"Loja da Ana\""
recusado "nome escondido com caractere invisível" 'na loja da \xe2\x80\x8bana deu erro' "Aparece \"Loja da Ana\""
recusado "arquivo vazio" ' \n' "está vazio"
printf 'A soma sai errada.\n' > "$WORK/pedido.md"
printf 'Em 29/12/2026 às 10:30 (2026-12-29T10:30), na versão 1.173.0, a soma de R$ 1.250,00 com US$ 10,50 saiu errada para 100 pessoas. Ver #9001.\n' > "$WORK/comum.md"
kit "$NOMES" "Escreva sim: =>nao" -- preparar "$WORK/comum.md"; check "data, valor, versão e número de issue não são dado de cliente" tem "Escreva sim" "$OUT"
kit "$NOMES" "Escreva sim: =>s" -- preparar "$WORK/pedido.md"; check "sem o sim escrito, nada sai" nada_subiu
(cd "$PROJ" && HOME="$WORK/casa" MEMINFO="$WORK/meminfo" PATH="$WORK/bin:$PATH" bash hostgator-setup-kit/contribuidor.sh preparar "$WORK/pedido.md" < <(printf '\nsim\n')) > "$OUT" 2>&1
check "confirmação não vem de script" tem "precisa de você no terminal" "$OUT"

echo "a mesma lista de casos da tela do CRM"
casos="$REPO_ROOT/tests/fixtures/contribuidor-dado-pessoal.tsv"
# As funções do kit, sem o resto dele: um processo para a lista inteira.
{ echo 'c_ylw() { echo "$*"; }'; sed -n '/^normalizar() {/,/^}/p;/^sem_numero_comum() {/,/^}/p;/^ZEROS=/,/"$/p;/^preparar_algarismos() {/,/^}/p;/^sem_acento() {/,/^}/p;/^procurar_dados() {/,/^}/p' "$REPO_ROOT/hostgator-setup-kit/contribuidor.sh"; cat <<'LER'
while IFS=$'\t' read -r esperado caso; do
  printf 'Ver %s.' "$caso" > "$1/cru"; normalizar "$1/cru" > "$1/caso"
  if procurar_dados "$1/caso" "" >/dev/null; then deu=recusa; else deu=passa; fi
  echo "$deu"; [ "$deu" = "$esperado" ] || echo "ERRADO $caso"
done < "$2"
LER
} > "$WORK/casos.sh"
bash "$WORK/casos.sh" "$WORK" "$casos" > "$WORK/casos.txt" 2>&1
check "todos dão o esperado: $(grep -vE '^(recusa|passa)$' "$WORK/casos.txt" | head -5)" igual "$(grep -cE '^(recusa|passa)$' "$WORK/casos.txt")$(grep -c ERRADO "$WORK/casos.txt")" "$(wc -l < "$casos" | tr -d ' ')0"

# Todo algarismo que o Python desta máquina conhece, de qualquer escrita, vira o de 0 a 9.
python3 - "$WORK/escritas" "$WORK/esperado" <<'PY'
import sys, unicodedata
d = [chr(c) for c in range(0x110000) if unicodedata.category(chr(c)) == "Nd"]
open(sys.argv[1], "w", encoding="utf-8").write("".join(x + "\n" for x in d))
open(sys.argv[2], "w").write("".join(f"{unicodedata.digit(x)}\n" for x in d))
PY
cat > "$WORK/resto.sh" <<'LER'
ALGARISMOS=(); preparar_algarismos; sem_numero_comum "$1/escritas" | cmp -s - "$1/esperado" || echo "ERRADO algarismos"
printf 'Falar com JOSÉ.\nou Conceição\nou com Jose\u0301\n' > "$1/nomes"
procura() { printf '%s\n' "$2" > "$1/um"; for idioma in C en_US.UTF-8; do LC_ALL=$idioma procurar_dados "$1/um" "$3" > /dev/null && deu=acha || deu=passa; [ "$deu" = "$4" ] || echo "ERRADO $3 em: $2"; done; }
COMUM="Na semana passada fazer o pedido foi necessário: a tela inesperada mostra o total errado, e precisa recarregar no sábado."
for nome in Sá Zé Ana Inês; do procura "$1" "$COMUM" "$nome" passa; done
procura "$1" "O cliente Sa ligou" Sá acha; procura "$1" "O cliente SÁ ligou" sá acha; procura "$1" "Sá" Sá acha; procura "$1" "(zé_2)" Zé acha
procura "$1" "a loja C&A. fechou" "C&A" acha; procura "$1" "a loja CXA fechou" "C.A" passa; procura "$1" "falar com D'A hoje" "D'A" acha; procura "$1" "perfil @conceicaosilva" Conceição acha
for idioma in C en_US.UTF-8; do LC_ALL=$idioma procurar_dados "$1/nomes" "josé"; LC_ALL=$idioma procurar_dados "$1/nomes" "CONCEICAO"; done
LER
{ sed '/^while /,$d' "$WORK/casos.sh"; cat "$WORK/resto.sh"; } > "$WORK/nomes.sh"
bash "$WORK/nomes.sh" "$WORK" > "$WORK/nomes.txt" 2>&1
check "algarismo de qualquer escrita é algarismo" nao_tem ERRADO "$WORK/nomes.txt"
check "nome curto só vale sem letra colada: $(grep ERRADO "$WORK/nomes.txt" | head -5)" nao_tem ERRADO "$WORK/nomes.txt"
check "nome com acento é achado em maiúsculas e em qualquer idioma do servidor" igual "$(grep -c 'linha 1:Falar com JOSÉ' "$WORK/nomes.txt")$(grep -c 'linha 2:ou Conceição' "$WORK/nomes.txt")$(grep -c 'linha 3:' "$WORK/nomes.txt")" 222

echo "preparar"
printf '{"situacao": "novo", "conclusao": "x"}' > "$WORK/cfg-entrega"; mkdir "$WORK/resultados"
printf 'diff --git a/a b/a\n' > "$WORK/saida/mudanca.patch"; printf 'vitest\trun\ta.test.ts\neslint\ta.ts\n' > "$WORK/saida/comandos"
for f in pesquisa testes minuta-do-pr como-abrir; do echo "$f" > "$WORK/saida/$f.md"; done; echo "fix: x" > "$WORK/saida/titulo.txt"
printf '{"motivo": null, "pausa_ate": 0, "pedidos": 3, "gasto": 432100}' > "$WORK/cfg-situacao"
printf 'A soma sai\x1b[2K errada na tela.\nSegunda linha.' > "$WORK/pedido.md"
echo 1 > "$WORK/cfg-teste"
kit "$NOMES" "$SIM" -- preparar "$WORK/pedido.md"
check "termina" igual "$RC" 0
check "mostra o texto inteiro antes de perguntar" tem "  | Segunda linha." "$OUT"
check "o programa recebe exatamente o que foi mostrado" igual "$(cat "$WORK/pedido-recebido")" "$(printf 'A soma sai[2K errada na tela.\nSegunda linha.')"
check "a chave entra pela porta" igual "$(cat "$WORK/chave-recebida")" "$CHAVE"
check "  e não aparece em comando nem em variável" nao_tem "$CHAVE" <(cat "$DOCKER_LOG" "$WORK/ambiente.log" "$OUT")
check "nenhuma variável do CRM chega ao Docker" nao_tem "segredo-do-crm" "$WORK/ambiente.log"
check "  só estas" igual "$(cut -d= -f1 "$WORK/ambiente.log" | grep -vE '^(PWD|OLDPWD|SHLVL|_|__CF.*|LC_CTYPE)$' | sort -u | tr '\n' ' ')" "COMMIT CONTRIBUIDOR_IMAGE CONTRIBUIDOR_PULL_POLICY HOME PATH PROGRAMA TETO "
check "o teto escolhido chega à porta" tem "TETO=2.50" "$WORK/ambiente.log"
check "diz quanto gastou" tem "US$ 0.43 (teto: US$ 2.50)" "$OUT"
check "  e o .env não é lido" igual "$(grep -c '^ compose ' "$DOCKER_LOG")" "$(grep -cE -- '--env-file /dev/null -f [^ ]*compose[^ ]*yml ' "$DOCKER_LOG")"
check "  e uma atualização no meio não troca as peças" nao_tem " -f docker-compose.contribuidor.yml " "$DOCKER_LOG"
check "a imagem é a da versão do CRM" tem "CONTRIBUIDOR_IMAGE=$NS/deskcomm-trabalhadores:0.9.0" "$WORK/ambiente.log"
check "o commit é o que foi baixado" tem "COMMIT=0000000000000000000000000000000000000007" "$WORK/ambiente.log"
porta_antes() { [ "$(grep -n ' rm -sf porta ' "$DOCKER_LOG" | cut -d: -f1)" -lt "$(grep -n ' conferir extrair ' "$DOCKER_LOG" | cut -d: -f1)" ]; }
check "a porta morre antes de a mudança ser aberta" porta_antes
check "o código de saída é o do contêiner" igual "$(cat "$WORK/resultados/1.codigo")$(cat "$WORK/resultados/2.codigo")" 11
check "  e a pessoa é avisada" tem "Há teste que não passou" "$OUT"
check "seis arquivos" igual "$(ls "$PROJ/contribuicoes/1" | tr '\n' ' ')" "como-abrir.md minuta-do-pr.md mudanca.patch pesquisa.md testes.md titulo.txt "
check "só o dono lê" igual "$(modo "$PROJ/contribuicoes/1/pesquisa.md")" 600
check "a pasta não entra no controle de versão" igual "$(cat "$PROJ/contribuicoes/.gitignore")" "*"
check "os volumes do pedido são apagados" tem "volume rm -f deskcomm-contribuidor_base deskcomm-contribuidor_trabalho" <(tail -1 "$DOCKER_LOG")
check "nada de código de cor vindo do programa" nao_tem $'x\x1b[31m' "$OUT"
check "nenhum contêiner segura trava, nem a dele, nem a do CRM" test ! -e "$WORK/herdou"
check "enquanto o programa trabalha, só a trava dele está presa: a do CRM está solta" igual "$(cat "$WORK/presas")" em-uso
removidos() { grep -c " rm -fv deskcomm-contribuidor-$1 " "$DOCKER_LOG"; }
check "o contêiner do programa e o de cada teste são removidos pelo nome" igual "$(removidos programa)$(removidos teste)" 13

echo 7 > "$WORK/cfg-teste"; touch "$WORK/cfg-enorme"
kit "$NOMES" "$SIM" -- preparar "$WORK/pedido.md"
check "saída enorme: termina" igual "$RC" 0
check "  o corte vem antes do disco" igual "$(cat "$WORK/gordos")" ""
check "  fica o fim, com os erros" igual "$(wc -c < "$WORK/resultados/1.saida" | tr -d ' ')$(tail -c 7 "$WORK/resultados/1.saida")" "6000xfeito"
check "  e o código de saída é o do teste" igual "$(cat "$WORK/resultados/1.codigo")" 7
check "  o resultado também tem tamanho máximo" igual "$(wc -c < "$PROJ/contribuicoes/2/pesquisa.md" | tr -d ' ')" 2000000
rm -r "$WORK/cfg-enorme" "$PROJ/contribuicoes/2"
rm "$WORK/cfg-situacao"

rm "$WORK/cfg-teste"; echo 'mexe em .github' > "$WORK/cfg-recusa"; mv "$WORK/saida/mudanca.patch" "$WORK/guardado"
rm "$WORK/saida/testes.md" "$WORK/saida/titulo.txt" "$WORK/saida/minuta-do-pr.md" "$WORK/saida/como-abrir.md"
kit "$NOMES" "$SIM" -- preparar "$WORK/pedido.md"
check "mudança recusada: diz o motivo e guarda só a pesquisa" igual "$(ls "$PROJ/contribuicoes/2")$(grep -c 'mexe em .github' "$OUT")" "pesquisa.md1"
rm "$WORK/cfg-recusa"; printf '{"situacao": "ja_existe"}' > "$WORK/cfg-entrega"
kit "$NOMES" "$SIM" -- preparar "$WORK/pedido.md"
check "já existe: diz, e nenhum teste roda" tem "já existe ou já está sendo tratado" "$OUT"; check "  nenhum" nao_tem " testar " "$DOCKER_LOG"
mv "$WORK/guardado" "$WORK/saida/mudanca.patch"; printf '{"situacao": "novo"}' > "$WORK/cfg-entrega"; echo 1 > "$WORK/cfg-aplicar"
kit "$NOMES" "$SIM" -- preparar "$WORK/pedido.md"
check "patch que não aplica não é entregue" test "$RC" != 0 -a ! -e "$PROJ/contribuicoes/4"
rm "$WORK/cfg-entrega" "$WORK/cfg-aplicar"; printf '{"motivo": "limite_do_github", "pausa_ate": 1893456000, "pedidos": 2}' > "$WORK/cfg-situacao"
kit "$NOMES" "$SIM" -- preparar "$WORK/pedido.md"
check "limite do GitHub: diz até quando" grep -qE 'depois das [0-9]{2}:[0-9]{2}\.' "$OUT"
check "  e que recomeça do início, gastando de novo" tem "recomeça do início, e gasta de novo" "$OUT"; check "  sem prometer pausa" nao_tem Pausei "$OUT"
check "  e limpa" tem "volume rm" <(tail -1 "$DOCKER_LOG")
printf '{"motivo": "modelo_recusado", "gasto": 0}' > "$WORK/cfg-situacao"
kit "$NOMES" "$SIM" -- preparar "$WORK/pedido.md"
check "modelo fora da lista: diz por quê e o que fazer" tem "sem preço conhecido" "$OUT"; check "  e nada foi preparado" igual "$RC" 1

printf '{"motivo": "conteudo_recusado", "gasto": 300000}' > "$WORK/cfg-situacao"
kit "$NOMES" "$SIM" -- preparar "$WORK/pedido.md"
check "conteúdo que não é aceito: diz por quê e o que fazer" tem "não aponte para PDF" "$OUT"; check "  sem mandar só tentar de novo" nao_tem "Tente de novo, com um pedido mais curto" "$OUT"

for v in 1:0.72:2 2.50:0.72:5 6:0.72:10 10:0.72:; do
  IFS=: read -r limite gasto maior <<<"$v"
  printf '{"motivo": "limite_de_dinheiro", "gasto": 716000}' > "$WORK/cfg-situacao"
  if [ "$limite" = 1 ]; then rm "$GUARDADO/teto"; else echo "$limite" > "$GUARDADO/teto"; fi # sem nada guardado, vale o padrão
  kit "$NOMES" "$SIM" -- preparar "$WORK/pedido.md"
  check "teto de US$ $limite: diz que a próxima chamada poderia passar dele" tem "a próxima chamada à IA poderia passar do teto de US$ $limite. Ela não foi enviada. Até aqui foram gastos cerca de US$ $gasto." "$OUT"
  check "  sem dizer que chegou ao teto" nao_tem "chegou ao teto" "$OUT"
  sed '/Você confirma/,$d' "$OUT" > "$WORK/antes"; sed '1,/Você confirma/d' "$OUT" > "$WORK/depois"
  check "  avisa antes de a pessoa confirmar" tem "pode gastar até US$ $limite da sua chave" "$WORK/antes"
  check "    e que um pedido grande pode parar antes" tem "pode parar antes do teto e sem resultado" "$WORK/antes"
  if [ -n "$maior" ]; then
    check "  ensina a aumentar, antes e depois" igual "$(grep -c "contribuidor.sh teto $maior"$'\r*$' "$WORK/antes")$(grep -c "contribuidor.sh teto $maior"$'\r*$' "$WORK/depois")" 11
  else
    check "  no maior teto, não manda aumentar" nao_tem "contribuidor.sh teto" "$OUT"; check "    e diz que é o maior" tem "já é o maior teto" "$OUT"
  fi
done
echo 2.50 > "$GUARDADO/teto"

echo 60 > "$WORK/cfg-dorme"
kit "$NOMES" "$SIM" "x[31m=>"$'\003' -- preparar "$WORK/pedido.md"
check "Ctrl+C para na hora" igual "$RC" 130; check "  e limpa" tem "volume rm" <(tail -1 "$DOCKER_LOG"); rm "$WORK/cfg-dorme"
check "  só depois de parar quem criava contêineres" igual "$(cat "$WORK/parou" 2>/dev/null)" parou
vivo() { local p; for p in $(cat "$WORK/rodando"); do kill -0 "$p" 2>/dev/null && return 0; done; return 1; }
check "  e nada continua rodando" igual "$(vivo && echo vivo)" ""

echo 60 > "$WORK/cfg-baixa"
kit "$NOMES" "$SIM" "isolado=>"$'\003' -- preparar "$WORK/pedido.md"
check "Ctrl+C também vale enquanto baixa a imagem" igual "$RC$(cat "$WORK/parou" 2>/dev/null)" 130parou; rm "$WORK/cfg-baixa"

echo "as travas"
touch "$WORK/travado-9"; kit "$NOMES" "$SIM" -- preparar "$WORK/pedido.md"
check "com atualização em andamento, nem pergunta" nao_tem "Escreva sim" "$OUT"; rm "$WORK/travado-9"
kit "$NOMES" "Escreva sim: =>nao" -- preparar "$WORK/pedido.md"
check "enquanto pergunta, nenhuma trava dele" nao_tem 8 "$WORK/travas.log"
touch "$WORK/travado-8"; kit "$NOMES" "$SIM" -- preparar "$WORK/pedido.md"
check "um pedido por vez" tem "já está em uso" "$OUT"; check "  sem mexer no que está rodando" nao_tem "volume rm" "$DOCKER_LOG"
kit -- desligar; check "desligar espera o pedido em andamento" tem "já está em uso" "$OUT"; check "  e não remove nada" nao_tem " down " "$DOCKER_LOG"; rm "$WORK/travado-8"

echo "o disco do servidor"
touch "$WORK/cfg-enche"; echo 20 > "$WORK/cfg-dorme"
kit "$NOMES" "$SIM" -- preparar "$WORK/pedido.md"
check "enchendo, o programa é parado e a pessoa sabe" tem "disco do servidor ficou com menos de" "$OUT"
check "  e limpa" tem "volume rm" <(tail -1 "$DOCKER_LOG"); rm "$WORK/cfg-dorme"
printf '{"situacao": "novo"}' > "$WORK/cfg-entrega"
for caso in "enchendo com a entrega pronta" "enchendo, e o programa parado depois de entregar"; do
  antes="$(ls "$PROJ/contribuicoes" | sort -n | tail -1)"; rm -f "$WORK/resultados/"*
  kit "$NOMES" "$SIM" -- preparar "$WORK/pedido.md"
  check "$caso: o resultado fica, e nenhum teste roda" igual "$RC$(cat "$WORK/resultados/1.codigo" 2>/dev/null)$(grep -c 'repo testar ' "$DOCKER_LOG")" 01370
  check "  com o motivo" tem "pouco espaço" "$OUT"; check "  sem dizer que apagou" nao_tem "foi apagado" "$OUT"
  check "  numa pasta nova" test "$(ls "$PROJ/contribuicoes" | sort -n | tail -1)" -gt "$antes"
  echo 20 > "$WORK/cfg-dorme"
done; rm "$WORK/cfg-enche" "$WORK/cfg-dorme"
antes="$(ls "$PROJ/contribuicoes" | sort -n | tail -1)"
touch "$WORK/cfg-enche-no-teste"; echo 20 > "$WORK/cfg-teste-dorme"
kit "$NOMES" "$SIM" -- preparar "$WORK/pedido.md"
check "enchendo num teste, os testes param e o resultado fica" igual "$RC$(cat "$WORK/foi-ate-o-fim" 2>/dev/null)" 0
check "  com o motivo" tem "pouco espaço" "$WORK/resultados/1.saida"
check "  numa pasta nova" test "$(ls "$PROJ/contribuicoes" | sort -n | tail -1)" -gt "$antes"
rm "$WORK/cfg-enche-no-teste" "$WORK/cfg-teste-dorme"
sem_espaco() {  # sem_espaco <o que é> <pedaço do comando em que o disco enche> <comando do kit...>: é parado, e a pessoa sabe
  printf '%s' "$2" > "$WORK/cfg-enche-em"; kit "$NOMES" "$SIM" -- "${@:3}"
  check "$1: é parado" test -e "$WORK/livre" -a ! -e "$WORK/foi-ate-o-fim"
  check "  e a pessoa sabe" tem "disco do servidor ficou com menos de" "$OUT"
  check "  e limpa" tem "volume rm" <(tail -1 "$DOCKER_LOG")
  rm -f "$WORK/cfg-enche-em"
}
C=deskcomm-contribuidor
for livre in 1000 ""; do
  printf '%s' "$livre" > "$WORK/cfg-livre"; como="$([ -n "$livre" ] && echo "disco cheio" || echo "disco sem leitura")"
  touch "$WORK/cfg-baixa"; sem_espaco "$como ao baixar a imagem dele" " pull -q $NS" preparar "$WORK/pedido.md"; rm "$WORK/cfg-baixa"
  check "  nada depois disso" nada_subiu
  sem_espaco "$como ao baixar a outra imagem" " pull -q --policy" preparar "$WORK/pedido.md"
  sem_espaco "$como ao instalar" "--name $C-instalar " ligar claude
  check "  o programa pela metade é apagado" tem "volume rm -f ${C}_programas" "$DOCKER_LOG"
  sem_espaco "$como ao baixar o código" "--name $C-preparar " preparar "$WORK/pedido.md"
  check "  e a porta nem abre" nao_tem " up -d porta" "$DOCKER_LOG"
  mv "$WORK/cfg-entrega" "$WORK/entrega-guardada" # parado antes de entregar
  sem_espaco "$como com o programa" "--name $C-programa " preparar "$WORK/pedido.md"
  mv "$WORK/entrega-guardada" "$WORK/cfg-entrega"
  antes="$(ls "$PROJ/contribuicoes" | sort -n | tail -1)"; rm -f "$WORK/resultados/"*
  printf 'conferir.py aplicar ' > "$WORK/cfg-enche-em"; kit "$NOMES" "$SIM" -- preparar "$WORK/pedido.md"; rm "$WORK/cfg-enche-em"
  check "$como ao aplicar a mudança: ela fica, com o motivo, e nenhum teste roda" igual \
    "$RC$(cat "$WORK/foi-ate-o-fim" 2>/dev/null)$(cat "$WORK/resultados/1.codigo")$(grep -c 'pouco espaço' "$WORK/resultados/1.saida")$(grep -c 'repo testar ' "$DOCKER_LOG")" 013710
  check "  numa pasta nova" test "$(ls "$PROJ/contribuicoes" | sort -n | tail -1)" -gt "$antes"
done
echo 1000 > "$WORK/cfg-livre"; echo 1 > "$WORK/cfg-nasce"; rm "$WORK/cfg-entrega"
sem_espaco "contêiner que nasce depois da primeira remoção" "--name $C-programa " preparar "$WORK/pedido.md"; rm "$WORK/cfg-nasce"
touch "$WORK/cfg-remocao-falha"; sem_espaco "remoção que falha uma vez" "--name $C-programa " preparar "$WORK/pedido.md"
touch "$WORK/cfg-remocao-lenta"; sem_espaco "remoção que demora a responder" "--name $C-programa " preparar "$WORK/pedido.md"; rm "$WORK/cfg-remocao-lenta"
rm "$WORK/cfg-livre" "$WORK/cfg-etapa"
printf '#!/usr/bin/env bash\nexit 1\n' > "$WORK/df-mudo"; cp "$WORK/bin/df" "$WORK/df-bom"; cat "$WORK/df-mudo" > "$WORK/bin/df"
kit "$NOMES" "$SIM" -- preparar "$WORK/pedido.md"; check "sem leitura desde o começo, nem pergunta" igual "$(grep -c 'Não deu para medir' "$OUT")$(grep -c 'Escreva sim' "$OUT")$(nada_subiu && echo nada)" 10nada
cat "$WORK/df-bom" > "$WORK/bin/df"

echo "situação e desligar"
kit -- situacao; check "situação" tem "Chave de API: guardada" "$OUT"
kit -- desligar; check "desliga e guarda a chave" test ! -e "$GUARDADO/programa" -a -s "$GUARDADO/chave-claude"
check "  os resultados ficam" test -e "$PROJ/contribuicoes/1/pesquisa.md"
kit -- desligar --esquecer-chave; check "esquece a chave" test ! -e "$GUARDADO"
[ "$FAILS" -eq 0 ] || { echo "FALHOU — $FAILS"; exit 1; }
echo "ok"
