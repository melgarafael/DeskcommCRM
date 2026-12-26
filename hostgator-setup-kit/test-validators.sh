#!/usr/bin/env bash
#
# Testa os validadores do install.sh — as guardas que impedem alguém de avançar
# a instalação com um dado errado. Só casos que NÃO dependem de rede: formato,
# papel da chave, projeto cruzado, Direct-connection e senha não codificada.
# As checagens online (curl/psql) são provadas na instalação real.
#
#   bash hostgator-setup-kit/test-validators.sh
#
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
# Um GIT_DIR herdado (suíte rodada de dentro de um hook ou de um `rebase --exec`)
# manda por cima de todo `cd`/`git -C` dos repositórios descartáveis abaixo, e a
# escrita cai no repositório de quem roda. Zerar o ambiente local do git é o
# idioma canônico do próprio git para isso.
unset $(git rev-parse --local-env-vars)

# O _common.sh vem antes porque é dele que saem `nome_do_projeto_compose`,
# `veredito_rede_do_proxy` e `garantir_rede_do_proxy` — o install.sh e o update.sh
# compartilham essas três, e a suíte exercita as três de um lugar só.
. ./_common.sh

# Lê UMA chave do .env pelo `load_env` do kit, e não por grep de formato.
#
# Os três laços de packaging abaixo casavam a LINHA (`^CHAVE='?valor'?$`), o que
# amarrava a asserção ao encoding do `.env` — e quebrou quando o `envq` passou a
# escrever aspas duplas para o Docker Compose aceitar apóstrofo (`Sant'Ana`).
# Comparar VALOR em vez de TEXTO torna o teste imune ao encoding, que é
# justamente o que ele nunca quis testar. `load_env` roda em subshell: não
# vaza variável para o caso seguinte.
valor_no_env() {
  ( load_env "$1" >/dev/null 2>&1; eval "printf '%s' \"\${$2:-}\"" )
}

INSTALL_SH_LIB=1 . ./install.sh
set +e   # os dois ligam `set -e`; aqui esperamos validadores falharem de propósito

fail=0

# ── Sandbox de CHAVES DE IA: o ambiente de quem roda é uma SEGUNDA fonte que o
# install.sh lê — e este caso instala SEM chave (issue #1570) ────────────────
# `pendencia_da_ia` (install.sh:2012) decide o aviso da tela final lendo
# AI_GATEWAY_API_KEY e a chave do provedor DIRETO DO AMBIENTE, não só do .env;
# o caso "instalar SEM chave de IA" limpava apenas o .env (grep -v abaixo) e
# deixava o ambiente de quem roda decidir o veredito. Medido em 24/09/2026: com
# AI_GATEWAY_API_KEY exportada, a suíte reprova com a MESMA mensagem do run
# 35948236372 — `✗ a tela final não avisa
# que a IA ainda não atende`, 1 de 1 — porque o install grava a chave herdada
# de volta no .env (`envq AI_GATEWAY_API_KEY`, install.sh:1702) e nenhum
# assertion daqui cobra o gateway. Os outros três nomes contaminam ANTES:
# ANTHROPIC_API_KEY → 2 vermelhos (provedor + `veio com valor`), OPENAI_API_KEY
# → 2, OPENROUTER_API_KEY → 3 (contamina o AI_PROVIDER na entrevista).
# Zerando as quatro aqui, TODO caso nasce sem chave e cada caso decide as
# chaves que quer pelo .env que escreve — mesma hermetização que a linha
# `SUPABASE_ACCESS_TOKEN=` já faz por chamada lá embaixo.
# O passo do CI não exporta chave de IA (env: só VERIFY_INICIO e PNPM_HOME) e o
# mesmo SHA passou na re-execução: isto hermetiza a suíte para quem roda com
# chave no terminal, mas NÃO é a causa da intermitência da #1570.
# A causa medida é o cano das asserções. Com `set -o pipefail` (topo do
# arquivo), `printf '%s' "$saida" | grep -q X` reprova quando o `grep -q` acha a
# frase e sai ANTES de o `printf` terminar de escrever: o `printf` leva SIGPIPE
# (status 141), o pipefail faz o pipeline inteiro falhar, e o `!` lê isso como
# "a frase não está lá". Medido em 02/10/2026 (ubuntu:24.04, bash 5.2, 1 CPU),
# sobre a SAÍDA REAL deste caso: taxas baixas e variáveis pelo cano (de 1 a 6
# em 6000, conforme a asserção), sempre com status 141/0, e zero em 6000 com
# here-string.
# Por isso toda asserção `grep -q` deste arquivo lê a variável por `<<<"$var"`
# — sem cano, não há quem leve SIGPIPE. Não volte ao `printf | grep -q`.
export ANTHROPIC_API_KEY= OPENAI_API_KEY= OPENROUTER_API_KEY= AI_GATEWAY_API_KEY=

# ── Sandbox: a suíte NÃO pode escrever no crontab da máquina de quem a roda ──
# Não é hipótese: os testes JÁ sujaram o crontab do mantenedor com 10 linhas
# órfãs — uma delas um `curl` com Bearer batendo num domínio de exemplo a cada
# minuto, apontando para um diretório temporário que a própria suíte apaga.
# Daqui em diante o `crontab` que os testes enxergam é um dublê que grava em
# CRONTAB_SANDBOX; a checagem no fim do arquivo compara o crontab REAL de antes
# com o de depois e reprova se mudou.
SUITE_TMP="$(mktemp -d)"
trap 'rm -rf "$SUITE_TMP"' EXIT
CRONTAB_SANDBOX="$SUITE_TMP/crontab-dubles.txt"      # o que os testes escreveram
CRONTAB_REAL_ANTES="$SUITE_TMP/crontab-real-antes.txt"
CRONTAB_REAL_DEPOIS="$SUITE_TMP/crontab-real-depois.txt"
# Sem crontab na máquina, `crontab -l` sai 1 e o arquivo fica vazio — o mesmo
# estado de "usuário sem crontab". A distinção não importa para a comparação;
# o que importa é ela ser feita com o MESMO comando nas duas pontas.
crontab -l >"$CRONTAB_REAL_ANTES" 2>/dev/null || : >"$CRONTAB_REAL_ANTES"

# dublar_uname_amd64 <diretório bin do sandbox>
#
# Os cenários abaixo medem o instalador, não o processador de quem roda a
# suíte. Fixamos o ambiente em x86_64 para que os fixtures e valores de imagem
# desses casos permaneçam determinísticos; a aceitação de ARM64 tem prova
# própria em tests/shell/arquitetura-kit.test.sh. Só `uname -m` é dublado;
# qualquer outro uso vai ao `uname` real.
UNAME_REAL="$(command -v uname)"
dublar_uname_amd64() {
  cat > "$1/uname" <<STUB
#!/usr/bin/env bash
[ "\$*" = "-m" ] && { printf 'x86_64\n'; exit 0; }
exec "$UNAME_REAL" "\$@"
STUB
  chmod +x "$1/uname"
}
# ok <descrição> <pass|reject> <validador> <valor> [trecho esperado na mensagem]
#
# O trecho esperado não é firula: sem ele o teste passa por acaso. Provado —
# ao remover o guard da Direct connection, a URL seguia até o psql e era
# rejeitada por *falha de conexão*, com o teste ainda verde. Rejeição só conta
# quando é pelo motivo certo, e é a mensagem que diz o motivo à pessoa.
ok() {
  local desc="$1" expect="$2" fn="$3" val="${4-}" want="${5-}"
  local out rc
  if out="$("$fn" "$val" 2>&1)"; then rc=0; else rc=$?; fi
  if [ "$expect" = pass ]; then
    if [ $rc -eq 0 ]; then printf '  ✓ %s\n' "$desc"
    else printf '  ✗ %s  (esperava aceitar, rejeitou: %s)\n' "$desc" "$(printf '%s' "$out" | head -1)"; fail=1; fi
    return
  fi
  if [ $rc -eq 0 ]; then
    printf '  ✗ %s  (esperava rejeitar, aceitou)\n' "$desc"; fail=1; return
  fi
  if [ -n "$want" ] && ! grep -qi -- "$want" <<<"$out"; then
    printf '  ✗ %s  (rejeitou, mas pelo motivo errado)\n     esperava falar de: %s\n     disse: %s\n' \
      "$desc" "$want" "$(printf '%s' "$out" | head -1)"; fail=1; return
  fi
  printf '  ✓ %s\n' "$desc"
}

# A anon/service_role e a db_url comparam contra o projeto declarado.
NEXT_PUBLIC_SUPABASE_URL="https://abcdefghijklmnop.supabase.co"

# JWT falso: header.payload.assinatura, payload com role e ref.
mkjwt() {
  local payload; payload="$(printf '{"iss":"supabase","ref":"%s","role":"%s"}' "$2" "$1" \
    | base64 | tr -d '\n' | tr '+/' '-_' | tr -d '=')"
  printf 'eyJhbGciOiJIUzI1NiJ9.%s.assinatura' "$payload"
}

echo "domínio"
ok "aceita subdomínio"        pass   v_domain "crm.empresa.com.br"
ok "rejeita com https://"     reject v_domain "https://crm.empresa.com.br"  "sem https"
ok "rejeita com caminho"      reject v_domain "crm.empresa.com.br/app"      "sem barra"
ok "rejeita sem ponto"        reject v_domain "localhost"                   "falta o ponto"

echo "e-mail"
ok "aceita e-mail válido"     pass   v_email "voce@empresa.com.br"
ok "rejeita sem @"            reject v_email "voce.empresa.com.br"          "inválido"

echo "idioma: os códigos do menu (pt-BR, es, en, fr, uk), e o atalho numérico do menu"
# O `en` já era idioma do PRODUTO — `lib/i18n/registro.ts` o registra com nível
# `telas_principais` e o catálogo vive em `lib/i18n/traducoes/en.json`. Quem não o
# conhecia era o instalador: o menu oferecia dois e a normalização do `.env`
# mandava para pt-BR tudo que não fosse espanhol (#755).
#
# A lista aqui é a do REGISTRO do produto, não uma terceira: `en` e não `en-US`
# (com a tag pura o navegador resolve data e número pela região de quem lê), e
# `en-US` de propósito NÃO entra — quem digitar isso no `.env` à mão cai no
# padrão na gravação, em vez de gravar um código que o produto não tem.
ok "aceita pt-BR (código)"     pass   v_locale "pt-BR"
ok "aceita pt-BR (opção 1)"    pass   v_locale "1"
ok "aceita es (código)"        pass   v_locale "es"
ok "aceita es (opção 2)"       pass   v_locale "2"
ok "aceita en (código)"        pass   v_locale "en"
ok "aceita en (opção 3)"       pass   v_locale "3"
ok "aceita fr (código)"        pass   v_locale "fr"
ok "aceita fr (opção 4)"       pass   v_locale "4"
ok "aceita uk (código)"        pass   v_locale "uk"
ok "aceita uk (opção 5)"       pass   v_locale "5"
ok "aceita Enter (vazio)"      pass   v_locale ""
# A recusa só conta se a MENSAGEM ensinar a opção nova: um menu que aceita `4` e
# uma mensagem que não o cita deixa quem digitou `5` sem saber que o francês existe
# (#6273; até ali a opção fora do menu era `4`, e a mensagem citava o inglês).
# O número de fora é `99`, e não o seguinte ao último: com o seguinte, todo idioma
# novo reprovava aqui por passar a existir (foi o que o francês fez, no PR #6282).
ok "rejeita opção fora do menu"   reject v_locale "99"    "5 (Українська)"
ok "rejeita código não registrado" reject v_locale "en-US" "5 (Українська)"

echo "idioma: a gravação usa a MESMA tabela da validação (o código, não o número)"
# `codigo_do_idioma` é a tabela única das duas pontas. Duas listas divergem no
# primeiro idioma novo, e o sintoma é mudo: o menu aceita `3`, a normalização não
# conhece `3` e a instalação nasce em português — foi o defeito do modo `--yes`,
# que não passa por `v_locale` nenhuma e por isso nem recusa nem avisa.
for par in "1:pt-BR" "2:es" "3:en" "4:fr" "5:uk" "pt-BR:pt-BR" "es:es" "en:en" "fr:fr" "uk:uk" ":pt-BR"; do
  entrada="${par%%:*}"; esperado="${par##*:}"; obtido=""
  obtido="$(codigo_do_idioma "$entrada" 2>/dev/null || true)"
  if [ "$obtido" != "$esperado" ]; then
    printf '  ✗ idioma [%s] devia virar [%s] e virou [%s]\n' \
      "${entrada:-Enter}" "$esperado" "${obtido:-(vazio)}"; fail=1
  else
    printf '  ✓ idioma [%s] → [%s]\n' "${entrada:-Enter}" "$obtido"
  fi
done
if codigo_do_idioma "en-US" >/dev/null 2>&1; then
  printf '  ✗ en-US foi aceito pela tabela — os códigos são os de lib/i18n/registro.ts\n'; fail=1
else
  printf '  ✓ en-US (fora do registro) é recusado; o .env cai no padrão pt-BR\n'
fi

echo "URL do Supabase: a da nuvem E a de um Supabase próprio"
# O gate de formato exigia `.supabase.co` e matava quem roda Supabase
# self-hosted com a frase "Ela termina em .supabase.co" — recusa do dado CERTO, e
# sem saída nenhuma: não existe o que digitar que passe. Agora o formato só exige
# https://, e a mensagem de recusa precisa ensinar os DOIS casos, senão ela
# recria o mesmo beco em prosa.
#
# FRONTEIRA (o cabeçalho deste arquivo): aqui se mede só o `case` de formato. A
# chamada a /auth/v1/verify é dublada, porque prender esta suíte a DNS é trocar
# um teste por um oráculo. O que aquela chamada prova de fato — e o que ela NÃO
# prova — é medição de instalação real; ver o relatório da triagem.
sburl_ok() {  # sburl_ok <descrição> <pass|reject> <url> [trecho esperado]...
  local desc="$1" expect="$2" url="$3" out rc want
  shift 3
  out="$(bash -c '
      INSTALL_SH_LIB=1 . ./install.sh
      set +e
      # Só o formato está sob teste: para o dublê, todo host é um GoTrue (o
      # JSON que /auth/v1/verify devolve sem parâmetros, como medido).
      curl() { printf '\''{"msg":"Verify requires a verification type"}\n400'\''; }
      v_supabase_url "$1"' _ "$url" 2>&1)"; rc=$?
  if [ "$expect" = pass ]; then
    if [ $rc -eq 0 ]; then printf '  ✓ %s\n' "$desc"
    else printf '  ✗ %s  (esperava aceitar, rejeitou: %s)\n' "$desc" "$(printf '%s' "$out" | head -1)"; fail=1; fi
    return
  fi
  if [ $rc -eq 0 ]; then printf '  ✗ %s  (esperava rejeitar, aceitou)\n' "$desc"; fail=1; return; fi
  for want in "$@"; do
    if ! grep -qi -- "$want" <<<"$out"; then
      printf '  ✗ %s  (rejeitou, mas a mensagem não fala de: %s)\n     disse: %s\n' \
        "$desc" "$want" "$(printf '%s' "$out" | head -1)"; fail=1; return
    fi
  done
  printf '  ✓ %s\n' "$desc"
}
sburl_ok "aceita a URL da nuvem"                pass   "https://abcdefghijklmnop.supabase.co"
# ESTE é o caso que não existia: Supabase próprio, host que não tem .supabase.co.
sburl_ok "aceita Supabase próprio (self-hosted)" pass  "https://db-crm.exemplo.com.br"
sburl_ok "aceita host sem ponto (Supabase na rede interna)" pass "https://supabase-interno"
# Sem https:// continua sendo recusa — é o que quebra o curl logo abaixo, e o
# caso do `.supabase.co` colado sem esquema tem mensagem própria, mais específica.
sburl_ok "rejeita .supabase.co colado sem esquema" reject "abcdefghijklmnop.supabase.co" "https://"
sburl_ok "rejeita http:// (sem TLS)"               reject "http://db-crm.exemplo.com.br" "https://"
# A mensagem tem de nomear os DOIS mundos. Uma recusa que só fala da nuvem
# devolve o self-hoster ao beco de onde esta correção o tirou — o defeito
# migraria do `case` para a prosa, onde não há catraca nenhuma.
sburl_ok "a recusa ensina o caso da NUVEM"         reject "meu-supabase" "supabase.co"
sburl_ok "a recusa ensina o caso do Supabase PRÓPRIO" reject "meu-supabase" "servidor"

echo "URL do Supabase: quem responde tem de ser o GoTrue, não qualquer servidor"
# O validador aceitava QUALQUER código HTTP diferente de 000. Medido numa VPS
# com Coolify (PR 4, E7 Passo 1): a 127.0.0.1:8000 é o PAINEL do Coolify e
# responde 302 — e teria passado como "o Supabase local". A 8001 (o Envoy do
# Supabase) é a certa.
#
# O dublê reproduz o que foi MEDIDO, sem chave (a URL é perguntada antes das
# chaves, então o validador não tem apikey para mandar):
#   - Envoy self-hosted e gateway da nuvem: /auth/v1/health → 401 (o gateway
#     exige apikey; ninguém do GoTrue respondeu ainda); /auth/v1/verify é rota
#     ABERTA (link de e-mail) e quem responde é o GoTrue: 400 com o JSON dele.
#   - Coolify na 8000: 302 com HTML de redirecionamento para /login, em tudo.
#   - Um site qualquer: 200 com HTML.
# O dublê imita `-o` e `-w` do curl de verdade, para não amarrar o teste à
# forma da chamada — só ao que o servidor responde.
gotrue_curl_duble() {
  curl() {
    local a prev="" url="" fmt="" so_codigo=0 body code
    for a; do
      case "$prev" in -w) fmt="$a";; -o) so_codigo=1;; esac
      case "$a" in http://*|https://*) url="$a";; esac
      prev="$a"
    done
    case "$url" in
      http://127.0.0.1:8001/auth/v1/verify*|https://*.supabase.co/auth/v1/verify*|https://db-crm.exemplo.com.br/auth/v1/verify*)
        body='{"code":400,"error_code":"validation_failed","msg":"Verify requires a verification type"}'; code=400;;
      http://127.0.0.1:8001/*|https://*.supabase.co/*|https://db-crm.exemplo.com.br/*)
        body='Unauthorized'; code=401;;
      https://api.exemplo.com.br/*)
        # Uma API qualquer que devolve JSON com "msg" e 200: o corpo sozinho
        # não separa ela do GoTrue; o código separa.
        body='{"ok":true,"msg":"pong"}'; code=200;;
      http://127.0.0.1:8000/*)
        body='<!DOCTYPE html><html><head><title>Redirecting to http://127.0.0.1:8000/login</title></head></html>'; code=302;;
      *)
        body='<!DOCTYPE html><html><body>Bem-vindo</body></html>'; code=200;;
    esac
    [ "$so_codigo" = 1 ] || printf '%s' "$body"
    [ -z "$fmt" ] || { fmt="${fmt//%\{http_code\}/$code}"; printf "$fmt"; }
    return 0
  }
}
gotrue_ok() {  # gotrue_ok <descrição> <pass|reject> <url> <single-server: 0|1> <url interna> [trecho esperado]...
  local desc="$1" expect="$2" url="$3" ss="$4" interna="$5" out rc want
  shift 5
  out="$(bash -c "
      INSTALL_SH_LIB=1 . ./install.sh
      set +e
      $(declare -f gotrue_curl_duble)
      gotrue_curl_duble
      SINGLE_SERVER=\"\$2\" SUPABASE_INTERNAL_URL=\"\$3\"
      v_supabase_url \"\$1\"" _ "$url" "$ss" "$interna" 2>&1)"; rc=$?
  if [ "$expect" = pass ]; then
    if [ $rc -eq 0 ]; then printf '  ✓ %s\n' "$desc"
    else printf '  ✗ %s  (esperava aceitar, rejeitou: %s)\n' "$desc" "$(printf '%s' "$out" | head -1)"; fail=1; fi
    return
  fi
  if [ $rc -eq 0 ]; then printf '  ✗ %s  (esperava rejeitar, aceitou)\n' "$desc"; fail=1; return; fi
  for want in "$@"; do
    if ! grep -qi -- "$want" <<<"$out"; then
      printf '  ✗ %s  (rejeitou, mas a mensagem não fala de: %s)\n     disse: %s\n' \
        "$desc" "$want" "$(printf '%s' "$out" | head -1)"; fail=1; return
    fi
  done
  printf '  ✓ %s\n' "$desc"
}
# O caso medido: single-server apontando para a porta do painel do Coolify.
gotrue_ok "single-server: painel do Coolify (302) é RECUSADO" reject \
  "https://crm.exemplo.com.br" 1 "http://127.0.0.1:8000" "não é o Supabase" "127.0.0.1:8000"
# O caso certo da mesma VPS: o Envoy do Supabase na 8001.
gotrue_ok "single-server: o Envoy do Supabase (GoTrue) é ACEITO" pass \
  "https://crm.exemplo.com.br" 1 "http://127.0.0.1:8001"
# Sem quebrar a nuvem: o gateway dela também deixa /auth/v1/verify aberto.
gotrue_ok "nuvem: projeto .supabase.co é ACEITO" pass \
  "https://abcdefghijklmnop.supabase.co" 0 ""
gotrue_ok "Supabase próprio atrás de domínio é ACEITO" pass \
  "https://db-crm.exemplo.com.br" 0 ""
# O mesmo defeito fora do single-server: a URL do SITE da empresa no lugar da
# do Supabase respondia 200 e passava.
gotrue_ok "um site qualquer (200 HTML) é RECUSADO" reject \
  "https://www.exemplo.com.br" 0 "" "não é o Supabase"
# "msg" no corpo não basta: o GoTrue devolve 400 ali (medido no GoTrue do kit,
# v2.196.0). Uma API que responda 200 com "msg" não é o Supabase.
gotrue_ok "200 com 'msg' no corpo é RECUSADO" reject \
  "https://api.exemplo.com.br" 0 "" "não é o Supabase" "HTTP 200"

echo "chaves do Supabase (formato/papel/projeto)"
ok "rejeita service_role no campo anon" reject v_anon    "$(mkjwt service_role abcdefghijklmnop)" "preciso da 'anon'"
ok "rejeita anon no campo service_role" reject v_service "$(mkjwt anon abcdefghijklmnop)"         "preciso da 'service_role'"
ok "rejeita chave de outro projeto"     reject v_anon    "$(mkjwt anon zzzzzzzzzzzzzzzz)"         "OUTRO projeto"
ok "rejeita texto que não é chave"      reject v_anon    "minha-chave-secreta"                    "não parece uma chave"

echo "connection string"
ok "rejeita [YOUR-PASSWORD] não trocado" reject v_db_url "postgresql://postgres.abcdefghijklmnop:[YOUR-PASSWORD]@aws-1-us-west-2.pooler.supabase.com:5432/postgres" "troque isso pela senha"
ok "rejeita Direct connection (IPv6)"    reject v_db_url "postgresql://postgres:senha@db.abcdefghijklmnop.supabase.co:5432/postgres"                                "Session pooler"
ok "rejeita string de outro projeto"     reject v_db_url "postgresql://postgres.zzzzzzzzzzzzzzzz:senha@aws-1-us-west-2.pooler.supabase.com:5432/postgres"          "mesmo projeto"
ok "rejeita o que não é URL de Postgres" reject v_db_url "aws-1-us-west-2.pooler.supabase.com"                                                                     "começa com postgresql"

echo "connection string: Supabase PRÓPRIO não tem <ref> de projeto"
# A comparação de projeto lê o `postgres.<ref>` do pooler DA NUVEM. Num Supabase
# self-hosted não existe <ref> e a role pode ser qualquer uma, então a checagem
# acusava "a string é do projeto 'crmuser', mas a URL é do projeto 'db-crm'" —
# frase sobre duas coisas que não existem, e sem saída. Agora ela só roda quando
# a URL é mesmo da nuvem.
#
# O caso da nuvem está aqui de novo (já existe acima) porque a asserção é OUTRA:
# lá se mede a mensagem, aqui se mede que a recusa acontece ANTES de encostar no
# banco. É essa fronteira que o `case` novo poderia ter movido sem ninguém ver.
#
# O que sobra barrando o dado errado no caminho self-hosted é SÓ o `select 1`, e
# ele prova que o banco RESPONDE, não que é o banco certo: medido, uma string
# apontando para o banco de outra pessoa passa. Isto está no relatório da
# triagem como achado — não é um teste vermelho aqui de propósito.
db_ok() {  # db_ok <descrição> <pass|reject> <NEXT_PUBLIC_SUPABASE_URL> <string> [trecho esperado]
  local desc="$1" expect="$2" sburl="$3" conn="$4" want="${5-}" dir out rc tocou
  dir="$(mktemp -d)"; mkdir -p "$dir/bin"
  # O `select 1` roda via `docker run postgres:17-alpine`. O dublê não é
  # conveniência: sem ele um caso de ACEITE baixaria imagem e abriria conexão de
  # rede, que é justamente o que o cabeçalho deste arquivo promete não fazer.
  # Ele deixa um rastro para a asserção de vacuidade logo abaixo.
  printf '#!/usr/bin/env bash\ntouch "%s/tocou-no-banco"\nprintf 1\n' "$dir" > "$dir/bin/docker"
  chmod +x "$dir/bin/docker"
  out="$(env PATH="$dir/bin:$PATH" NEXT_PUBLIC_SUPABASE_URL="$sburl" bash -c '
      INSTALL_SH_LIB=1 . ./install.sh
      set +e
      v_db_url "$1"' _ "$conn" 2>&1)"; rc=$?
  tocou=nao; [ -e "$dir/tocou-no-banco" ] && tocou=sim
  rm -rf "$dir"
  if [ "$expect" = pass ]; then
    if [ $rc -ne 0 ]; then
      printf '  ✗ %s  (esperava aceitar, rejeitou: %s)\n' "$desc" "$(printf '%s' "$out" | head -1)"; fail=1
    elif [ "$tocou" != sim ]; then
      # Vacuidade: aceitar SEM chegar ao psql é outro defeito com a mesma cara de
      # verde — seria um `return 0` antecipado, e a instalação seguiria com uma
      # connection string que ninguém testou.
      printf '  ✗ %s  (aceitou sem nunca tentar conectar — return 0 antecipado?)\n' "$desc"; fail=1
    else printf '  ✓ %s\n' "$desc"; fi
    return
  fi
  if [ $rc -eq 0 ]; then printf '  ✗ %s  (esperava rejeitar, aceitou)\n' "$desc"; fail=1; return; fi
  if [ -n "$want" ] && ! grep -qi -- "$want" <<<"$out"; then
    printf '  ✗ %s  (rejeitou, mas pelo motivo errado)\n     disse: %s\n' "$desc" "$(printf '%s' "$out" | head -1)"; fail=1; return
  fi
  if [ "$tocou" = sim ]; then
    printf '  ✗ %s  (recusou só DEPOIS de tentar conectar — a guarda é de formulário)\n' "$desc"; fail=1; return
  fi
  printf '  ✓ %s\n' "$desc"
}
db_ok "próprio: role arbitrária deixa de virar 'projeto'" pass \
  "https://db-crm.exemplo.com.br" "postgresql://crmuser:senha@db-crm.exemplo.com.br:5432/postgres"
db_ok "próprio: role 'postgres' segue passando"           pass \
  "https://db-crm.exemplo.com.br" "postgresql://postgres:senha@db-crm.exemplo.com.br:5432/postgres"
# A regressão que importa: afrouxar o self-hosted não podia afrouxar a NUVEM,
# onde o <ref> existe e apontar para o projeto errado é o erro clássico.
db_ok "NUVEM: projeto cruzado continua barrado antes do banco" reject \
  "https://abcdefghijklmnop.supabase.co" \
  "postgresql://postgres.zzzzzzzzzzzzzzzz:senha@aws-1-us-west-2.pooler.supabase.com:5432/postgres" \
  "mesmo projeto"
db_ok "NUVEM: mesmo projeto passa"                        pass \
  "https://abcdefghijklmnop.supabase.co" \
  "postgresql://postgres.abcdefghijklmnop:senha@aws-1-us-west-2.pooler.supabase.com:5432/postgres"
# A URL da nuvem NÃO chega sempre terminando em '.supabase.co'. O address bar do
# navegador entrega barra final; quem copia da documentação traz caminho; quem
# cola com o mouse traz espaço. Decidir "é nuvem?" pela string inteira desliga a
# comparação de projeto em silêncio nesses três casos — e o desfecho é o pior
# possível: o baseline.sql vai para um banco e o app fala com outro, cada um de
# um projeto. Estes três casos guardam a extração de HOST que impede isso.
for _sufixo in "/" "/rest/v1" " "; do
  db_ok "NUVEM com '${_sufixo}' na URL: projeto cruzado continua barrado" reject \
    "https://abcdefghijklmnop.supabase.co${_sufixo}" \
    "postgresql://postgres.zzzzzzzzzzzzzzzz:senha@aws-1-us-west-2.pooler.supabase.com:5432/postgres" \
    "mesmo projeto"
done
unset _sufixo
# E o outro lado da mesma extração: Supabase próprio com barra final continua
# sendo Supabase próprio — a correção acima não pode reintroduzir a recusa do
# dado certo que este PR veio tirar.
db_ok "próprio com barra final segue sem comparar projeto" pass \
  "https://db-crm.exemplo.com.br/" "postgresql://crmuser:senha@db-crm.exemplo.com.br:5432/postgres"
# Quem responde a connection string ANTES da URL (ou pula a URL) não tem com o
# que comparar — e não pode ser barrado por isso.
db_ok "sem URL respondida ainda: não há o que comparar"   pass \
  "" "postgresql://postgres.zzzzzzzzzzzzzzzz:senha@aws-1-us-west-2.pooler.supabase.com:5432/postgres"

echo "chaves de IA e senha"
ok "rejeita chave Anthropic com prefixo errado" reject v_anthropic "sk-proj-abc123" "começa com 'sk-ant-'"
# `v_openrouter` foi referenciada como validador do campo da OpenRouter sem
# nunca ter sido definida — e a suíte não tinha uma linha sequer que a
# mencionasse. Este caso é o que faz a AUSÊNCIA da função ser vermelha: um nome
# inexistente devolve 127, que `ok` lê como rejeição, então o par (rejeita por
# prefixo / aceita vazio-não) é o que separa "existe e valida" de "não existe".
ok "rejeita chave OpenRouter com prefixo errado" reject v_openrouter "sk-ant-abc123" "começa com 'sk-or-'"
ok "rejeita chave OpenRouter vazia"              reject v_openrouter ""              "começa com 'sk-or-'"
ok "rejeita chave OpenAI com prefixo errado"    reject v_openai    "minha-chave"    "começa com 'sk-'"
ok "aceita OpenAI vazia (é opcional)"           pass   v_openai    ""
ok "rejeita senha curta"                        reject v_password  "1234567"        "muito curta"
ok "aceita senha de 8+"                         pass   v_password  "12345678"

echo "rede fora do ar: o sentinela 000 (issue #190)"
# O dublê de curl das outras seções é `printf 200` INCONDICIONAL, então o ramo
# `000` de todos os seis validadores nunca era exercitado por nenhum caso — e foi
# assim que ele passou 6 versões sendo código morto.
#
# O dublê aqui imita o curl DE VERDADE quando a rede falha: `-w '%{http_code}'`
# faz ele IMPRIMIR `000` e sair com código de erro. Era essa dupla que quebrava o
# `|| echo 000` de dentro da substituição de comando: o echo CONCATENAVA com o
# que o curl já tinha impresso e a variável virava `000000`, que não casa com
# nenhum ramo. Os dois desfechos eram errados, em direções opostas — e os dois
# estão cobertos abaixo, porque consertar um e não medir o outro deixaria metade
# do defeito viva.
rede_morta() {  # rede_morta <descrição> <pass|reject> <validador> <valor> [trecho esperado]...
  local desc="$1" expect="$2" fn="$3" val="$4" out rc want
  shift 4
  out="$(bash -c '
      INSTALL_SH_LIB=1 . ./install.sh
      NEXT_PUBLIC_SUPABASE_URL="https://abcdefghijklmnop.supabase.co"
      set +e
      # curl real com -w: imprime 000 E devolve exit != 0.
      curl() { printf 000; return 6; }
      "$1" "$2"' _ "$fn" "$val" 2>&1)"; rc=$?
  if [ "$expect" = pass ] && [ $rc -ne 0 ]; then
    printf '  ✗ %s  (esperava seguir, barrou: %s)\n' "$desc" "$(printf '%s' "$out" | head -1)"; fail=1; return
  fi
  if [ "$expect" = reject ] && [ $rc -eq 0 ]; then
    printf '  ✗ %s  (esperava barrar, seguiu)\n' "$desc"; fail=1; return
  fi
  for want in "$@"; do
    if ! grep -qi -- "$want" <<<"$out"; then
      printf '  ✗ %s  (a mensagem não fala de: %s)\n     disse: %s\n' \
        "$desc" "$want" "$(printf '%s' "$out" | head -1)"; fail=1; return
    fi
  done
  printf '  ✓ %s\n' "$desc"
}

# LADO 1 — o relatado: a URL inalcançável era ACEITA. `v_supabase_url` é o único
# dos seis que exige resposta online, e o `000` dele era inalcançável: medido em
# f9abedd0, `rc=0` e saída vazia para um host que não resolve.
rede_morta "URL de Supabase inalcançável é RECUSADA" reject v_supabase_url \
  "https://abcdefghijklmnop.supabase.co" "não consegui alcançar"

# LADO 2 — o oposto, e pior para quem instala: com a rede fora, a chave CERTA
# caía no ramo `*)` e era RECUSADA com "Confira a chave e o projeto" — o erro
# acusando quem configurou, num laço do qual não se sai digitando certo. O código
# sempre quis avisar e seguir; era a variável `000000` que não deixava.
rede_morta "chave service_role correta SEGUE com aviso" pass v_service \
  "$(mkjwt service_role abcdefghijklmnop)" "não consegui checar" "sigo com ela"
rede_morta "chave anon correta SEGUE com aviso"         pass v_anon \
  "$(mkjwt anon abcdefghijklmnop)"         "sigo com ela"

# Os três de IA já seguiam (o `*)` deles também é tolerante), mas a mensagem
# mostrava `000000` ao usuário. Aqui se cobra o ramo certo, não só o desfecho:
# sem checar o texto, um `*)` disfarçado de `000` passaria.
rede_morta "chave Anthropic segue pelo ramo 000"  pass v_anthropic  "sk-ant-abc123" "não consegui checar"
rede_morta "chave OpenRouter segue pelo ramo 000" pass v_openrouter "sk-or-abc123"  "não consegui checar"
rede_morta "chave OpenAI segue pelo ramo 000"     pass v_openai     "sk-abc123"     "não consegui checar"

# ── A prova da chave, no single-server, bate no Supabase LOCAL ────────────────
# Defeito medido numa instalação real (10/10/2026; single-server com o domínio
# atrás de Cloudflare no modo proxy): a fase 2 provava a chave contra
# NEXT_PUBLIC_SUPABASE_URL, mas quem serve essa URL é o Caddy DESTA instalação,
# que só sobe DEPOIS desta fase — o proxy devolve 521 e a instalação PARA
# mandando conferir uma chave que está certa. O `curl` abaixo é o juiz: ele
# registra QUAL endereço foi chamado e responde por host (a pública, 521 ou 200
# conforme o caso; o gateway local do Supabase, sempre 200).
prova_no_local() {  # prova_no_local <descrição> <SINGLE_SERVER> <resposta da pública> <url esperada>
  local desc="$1" single="$2" publica="$3" esperada="$4" log chamadas rc
  log="$(mktemp)"
  SINGLE_DO_CASO="$single" PUBLICA_DO_CASO="$publica" CURL_LOG="$log" \
  JWT_DO_CASO="$(mkjwt anon abcdefghijklmnop)" bash -c '
      INSTALL_SH_LIB=1 . ./install.sh
      set +e
      NEXT_PUBLIC_SUPABASE_URL="https://abcdefghijklmnop.supabase.co"
      SUPABASE_INTERNAL_URL="http://127.0.0.1:8000"
      SINGLE_SERVER="$SINGLE_DO_CASO"
      curl() {
        local a url=""
        for a in "$@"; do case "$a" in http://*|https://*) url="$a";; esac; done
        printf "%s\n" "$url" >> "$CURL_LOG"
        case "$url" in
          http://127.0.0.1:8000/*) printf 200;;
          *) printf "%s" "$PUBLICA_DO_CASO";;
        esac
        return 0
      }
      v_anon "$JWT_DO_CASO"' >/dev/null 2>&1
  rc=$?
  chamadas="$(cat "$log" 2>/dev/null)"
  if [ -n "$chamadas" ] && [ "$chamadas" != "$esperada" ]; then
    printf '  ✗ %s  (chamou o endereço errado)\n     esperava: %s\n     chamou:   %s\n' \
      "$desc" "$esperada" "$chamadas"; fail=1
  elif [ $rc -ne 0 ]; then
    printf '  ✗ %s  (a chave CERTA foi recusada)\n' "$desc"; fail=1
  else
    printf '  ✓ %s\n' "$desc"
  fi
  rm -f "$log"
}

prova_no_local "single-server com o proxy no caminho: a chave certa SEGUE (prova no Supabase local)" \
  1 521 "http://127.0.0.1:8000/auth/v1/settings"
prova_no_local "fora do single-server: a prova continua na URL pública que o operador deu" \
  0 200 "https://abcdefghijklmnop.supabase.co/auth/v1/settings"

echo "leitura do .env (load_env)"
. ./_common.sh
set +e
TMP="$(mktemp -d)"
cat > "$TMP/.env" <<'EOF'
# comentário deve ser ignorado
APP_NAME='Loja do João'
SENHA_COM_HASH='a#b'
SENHA_COM_CIFRAO='p$ass'
COM_ASPAS_DUPLAS="valor com espaço"
SEM_ASPAS=simples
LEGADO_SEM_ASPAS=Loja Antiga
linha sem igual
EOF
( load_env "$TMP/.env"
  eq() { if [ "$2" = "$3" ]; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s  esperava [%s] obteve [%s]\n' "$1" "$3" "$2"; exit 1; fi; }
  eq "nome com espaço"            "$APP_NAME"            "Loja do João"
  eq "senha com # não trunca"     "$SENHA_COM_HASH"      'a#b'
  eq "senha com \$ não expande"    "$SENHA_COM_CIFRAO"    'p$ass'
  eq "aspas duplas"               "$COM_ASPAS_DUPLAS"    "valor com espaço"
  eq "sem aspas"                  "$SEM_ASPAS"           "simples"
  eq "legado sem aspas c/ espaço" "$LEGADO_SEM_ASPAS"    "Loja Antiga"
) || fail=1
rm -rf "$TMP"

echo "credenciais do provisionamento (sb_carrega_credenciais)"
# Este bloco existe porque a leitura já foi feita com `eval`, e com `eval` ela
# EXECUTAVA o conteúdo: o provisionamento imprime `CHAVE='valor'` sem escapar a
# aspa simples, e SUPABASE_REGION — que vem do ambiente — é interpolada dentro da
# connection string. Medido: com `eval`, o marcador abaixo era criado.
TMP2="$(mktemp -d)"
(
  MARCA="$TMP2/executou"
  # Exatamente o que o provisionamento emite quando a região traz uma aspa simples.
  VENENO="postgresql://postgres.ref:senha@aws-0-sa-east-1'\$(touch $MARCA)'.pooler.supabase.com:5432/postgres"
  PATH_ANTES="$PATH"
  unset NEXT_PUBLIC_SUPABASE_URL NEXT_PUBLIC_SUPABASE_ANON_KEY SUPABASE_SERVICE_ROLE_KEY SUPABASE_DB_URL

  sb_carrega_credenciais "$(printf "SUPABASE_DB_URL='%s'\n" "$VENENO")"

  eq() { if [ "$2" = "$3" ]; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s  esperava [%s] obteve [%s]\n' "$1" "$3" "$2"; exit 1; fi; }
  if [ -e "$MARCA" ]; then printf '  ✗ aspa simples no valor EXECUTOU comando\n'; exit 1; fi
  printf '  ✓ aspa simples no valor não executa comando\n'
  eq "valor com aspa chega literal"    "${SUPABASE_DB_URL:-}"  "$VENENO"

  # Chave fora da lista fixa é ignorada — a saída não pode criar variável qualquer.
  sb_carrega_credenciais "PATH='/pwn'"
  eq "chave desconhecida é ignorada"   "$PATH"                 "$PATH_ANTES"

  # E o caminho feliz continua inteiro.
  unset SUPABASE_DB_URL
  sb_carrega_credenciais "$(printf "NEXT_PUBLIC_SUPABASE_URL='https://abc.supabase.co'\nSUPABASE_DB_URL='postgresql://u:p@h:5432/postgres'\n")"
  eq "url normal chega íntegra"        "${NEXT_PUBLIC_SUPABASE_URL:-}" "https://abc.supabase.co"
  eq "db_url normal chega íntegra"     "${SUPABASE_DB_URL:-}"          "postgresql://u:p@h:5432/postgres"
) || fail=1
rm -rf "$TMP2"

echo "integração: o install.sh não INTERPRETA a saída do provisionamento"
# O bloco de cima guarda a FUNÇÃO; este guarda o PONTO DE CHAMADA — trocar
# `sb_carrega_credenciais "$_sb_out"` de volta por `eval "$_sb_out"` passava
# despercebido, porque a função continuava correta e ninguém mais a chamava.
#
# Guarda o COMPORTAMENTO, não o texto: uma asserção do tipo "não existe a palavra
# eval" pegaria só a reincidência literal, e `. <(printf %s "$_sb_out")` executa
# igual. Aqui o install.sh roda de verdade (docker é stub, nada de rede) com um
# provisionamento que devolve uma aspa simples no valor; se qualquer mecanismo
# interpretar aquilo, o marcador aparece.
TMP3="$(mktemp -d)"
(
  MARCA="$TMP3/executou"
  mkdir -p "$TMP3/bin" "$TMP3/proj"
  cp install.sh _common.sh _manifestos.sh _i18n.sh "$TMP3/"
  : > "$TMP3/proj/docker-compose.prod.yml"
  cat > "$TMP3/bin/docker" <<'STUBDOCKER'
#!/usr/bin/env bash
if [ "${1:-}" = buildx ] && [ "${2:-}" = imagetools ] && [ "${3:-}" = inspect ]; then
  case " $* " in
    *' --raw '*) printf '%s' '{"schemaVersion":2,"manifests":[{"platform":{"os":"linux","architecture":"amd64"}}]';;
    *) printf 'linux/amd64\n';;
  esac
fi
exit 0
STUBDOCKER
  chmod +x "$TMP3/bin/docker"
  cat > "$TMP3/bin/curl" <<'STUBCURL'
#!/usr/bin/env bash
case "$*" in
  *releases/latest*) printf '%s' '{"tag_name":"v1.66.1"}' ;;
  *ghcr.io/token*) printf '%s' '{"token":"teste"}' ;;
  *ghcr.io/v2/*) printf 200 ;;
  *) printf 200 ;;
esac
STUBCURL
  chmod +x "$TMP3/bin/curl"
  dublar_uname_amd64 "$TMP3/bin"
  cat > "$TMP3/supabase-provision.sh" <<'PROV'
#!/usr/bin/env bash
# O que o provisionamento emite quando SUPABASE_REGION (que vem do ambiente)
# traz uma aspa simples: ela fecha o literal do printf e o resto vira código.
VENENO="postgresql://u:p@aws-0-x'\$(touch $MARCA)'.pooler.supabase.com:5432/postgres"
printf "NEXT_PUBLIC_SUPABASE_URL='https://ref.supabase.co'\n"
printf "NEXT_PUBLIC_SUPABASE_ANON_KEY='a'\n"
printf "SUPABASE_SERVICE_ROLE_KEY='s'\n"
printf "SUPABASE_DB_URL='%s'\n" "$VENENO"
PROV

  saida="$(cd "$TMP3/proj" && env PATH="$TMP3/bin:$PATH" MARCA="$MARCA" \
    SUPABASE_ACCESS_TOKEN=fake NEXT_PUBLIC_SUPABASE_URL= \
    DESKCOMM_RELEASES_LATEST_URL=https://example.invalid/releases/latest \
    bash "$TMP3/install.sh" --yes 2>&1 || true)"

  # Sem esta checagem o teste passaria por VACUIDADE: se o install.sh morresse
  # antes do bloco (stub quebrado, refactor movendo o trecho), nada executaria o
  # veneno e o silêncio seria lido como aprovação.
  if ! grep -q "credenciais entraram sozinhas" <<<"$saida"; then
    printf '  ✗ o install.sh não chegou ao bloco do Supabase — teste inconclusivo, não verde\n'
    printf '%s\n' "$saida" | tail -12
    exit 1
  fi
  if [ -e "$MARCA" ]; then
    printf '  ✗ o install.sh INTERPRETOU a saída do provisionamento (eval/source no ponto de chamada?)\n'; exit 1
  fi
  printf '  ✓ ponto de chamada não interpreta a saída\n'
) || fail=1
rm -rf "$TMP3"

echo "sincronia: o install.sh grava as chaves que o .env.hostgator.example promete"
# O install.sh monta o .env a partir de uma LISTA FECHADA de `envq` e fecha com
# `} > .env`, que TRUNCA. Chave fora da lista simplesmente não é gravada — e se a
# pessoa a tiver posto à mão, some no próximo install, num script que o README
# vende como idempotente. Medido: uma chave posta à mão é carregada por load_env
# e depois DESCARTADA na escrita.
#
# Passou despercebido porque o env-example-sync do repo compara .env.example com
# lib/env.ts e nunca olha para o install.sh — ninguém guardava esta ponta.
#
# DÍVIDA: chaves que o install.sh hoje não grava. A lista só pode ENCOLHER; se
# uma delas passar a ser gravada, o teste manda tirá-la daqui.
DIVIDA="AGENT_DISPATCH_CONSUMER NUVEMSHOP_APP_ID NUVEMSHOP_CLIENT_ID NUVEMSHOP_CLIENT_SECRET"
EXEMPLO="${EXEMPLO_ENV:-../.env.hostgator.example}"
if [ ! -f "$EXEMPLO" ]; then
  # Pular é aceitável (o kit também roda solto, fora do repo), mas em voz alta:
  # pulo silencioso é indistinguível de teste que passou.
  printf '  — pulado: %s não existe (kit fora do repositório)\n' "$EXEMPLO"
else
  regua_quebrou=0
  GRAVA="$(grep -oE '^[[:space:]]*envq [A-Z_0-9]+' install.sh | awk '{print $2}' | sort -u)" || regua_quebrou=1
  # VACUIDADE — a lista de escrita é a régua deste caso, e uma régua CURTA acusa
  # o inocente. `$GRAVA` sai de um pipeline de três estágios; quando a máquina
  # está saturada ele às vezes volta truncado, e o efeito não é um teste que
  # falha em reconhecer o defeito: é um teste que INVENTA um, nomeando chaves que
  # o install.sh grava na linha seguinte.
  #
  # Medido duas vezes com load average acima de 30, no mesmo dia e no mesmo
  # arquivo: uma rodada acusou VAPID_PUBLIC_KEY, outra ANTHROPIC_API_KEY e
  # WAHA_HMAC_SECRET — as três com `envq` presente no install.sh, e as duas
  # rodadas seguintes verdes. Conjuntos diferentes a cada vez é a assinatura de
  # régua truncada, não de defeito.
  #
  # O piso fixo de 30 não pegava isso: 30 é menos da metade da régua real, e a
  # truncagem parcial (67 → 40, digamos) passava por baixo da guarda e saía como
  # acusação. Piso escolhido à mão ainda encolhe de valor relativo a cada chave
  # nova, sem avisar. O que separa "régua truncada" de "chave faltando" é contar
  # a MESMA régua duas vezes, por caminhos independentes: a lista acima e uma
  # contagem direta no install.sh, de um processo só — sem pipeline, logo sem
  # leitura parcial. Batendo, a régua está inteira e as acusações abaixo têm
  # chão; divergindo, ou voltando o pipeline acima com status ≠ 0, o desfecho é
  # INCONCLUSIVO — nunca "chave faltando". A contagem direta é por CHAVE ÚNICA,
  # como a lista: `envq DOMAIN` escrito em dois ramos de um `if` é uma chave só,
  # e contar linhas acusaria régua truncada para sempre com a régua inteira.
  #
  # A contagem dupla fecha a truncagem, mas não era ela a causa das acusações
  # soltas da issue #1153: as rodadas registradas acusaram uma ou duas chaves
  # espalhadas, e uma régua truncada perde a CAUDA — para deixar de fora aquelas
  # chaves teria de acusar de 14 a 54 ao mesmo tempo. O que produz uma acusação
  # solta é a checagem POR CHAVE, que era um `printf | grep -qx` por chave: um
  # processo por chave, que pode falhar sozinho sob carga, lido pelo `&&` como
  # "ausente" para QUALQUER status ≠ 0. `na_regua` responde a pertença sem abrir
  # processo nenhum. Qual falha do sistema devolvia o status ≠ 0 não foi medido
  # (carga ~17: 0 em 6000); o conserto não depende de saber.
  na_regua() { case $'\n'"$GRAVA"$'\n' in *$'\n'"$1"$'\n'*) return 0 ;; esac; return 1; }
  n_grava="$(printf '%s\n' "$GRAVA" | grep -c . || true)"
  n_real="$(awk 'match($0, /^[[:space:]]*envq [A-Z_0-9]+/) { k = substr($0, RSTART, RLENGTH); sub(/^[[:space:]]*envq /, "", k); u[k] = 1 } END { n = 0; for (k in u) n++; print n }' install.sh)" || regua_quebrou=1
  if [ "${regua_quebrou:-0}" -ne 0 ] || [ "${n_grava:-0}" -ne "${n_real:-0}" ]; then
    printf '  ✗ a lista de escrita voltou com %s chave(s) contra %s na contagem direta — a régua está truncada, não o install.sh\n' "${n_grava:-0}" "${n_real:-0}"
    printf '     (cenário INCONCLUSIVO: sem régua inteira, toda acusação abaixo seria falsa)\n'
    fail=1
  else
  novas=""
  for k in $(grep -oE '^[A-Z_0-9]+=' "$EXEMPLO" | tr -d '=' | sort -u); do
    na_regua "$k" && continue
    case " $DIVIDA " in *" $k "*) continue ;; esac
    novas="$novas $k"
  done
  if [ -n "$novas" ]; then
    printf '  ✗ o .env.hostgator.example promete chave(s) que o install.sh não grava:%s\n' "$novas"
    printf '     quem instalar pelo kit não recebe essa configuração; quem puser à mão perde no próximo install\n'
    fail=1
  else
    printf '  ✓ nenhuma chave nova fora da lista de escrita\n'
  fi
  # Só com a régua inteira: no ramo inconclusivo, conferir a dívida contra uma
  # régua que não temos imprimiria um ✓ calculado sobre nada.
  estagnada=""
  for k in $DIVIDA; do
    na_regua "$k" && estagnada="$estagnada $k"
  done
  if [ -n "$estagnada" ]; then
    printf '  ✗ já é gravada pelo install.sh — tire da lista DÍVIDA deste teste:%s\n' "$estagnada"
    fail=1
  else
    printf '  ✓ dívida ainda condiz (%s chaves conhecidas, só pode encolher)\n' "$(printf '%s' "$DIVIDA" | wc -w | tr -d ' ')"
  fi
  fi
fi

echo "resposta afirmativa (resposta_sim)"
# O gate do DNS comparava a resposta com a string "s" EXATA: quem digitava "S"
# ou "sim" — a resposta certa, com a tecla errada — era morto por um `die` que
# ainda dizia "Ajuste o DNS", frase que não corresponde ao que a pessoa
# escolheu. Mesmo defeito no reset-mfa.sh. Estes casos são o contrato de que
# nenhum prompt do kit volte a ler a intenção pela grafia.
sim_ok() {  # sim_ok <descrição> <sim|nao> <entrada>
  local desc="$1" esperado="$2" val="${3-}" real
  if resposta_sim "$val"; then real=sim; else real=nao; fi
  if [ "$real" = "$esperado" ]; then printf '  ✓ %s\n' "$desc"
  else printf '  ✗ %s  (esperava %s, deu %s para "%s")\n' "$desc" "$esperado" "$real" "$val"; fail=1; fi
}
sim_ok "s minúsculo"             sim "s"
sim_ok "S maiúsculo"             sim "S"
sim_ok "sim por extenso"         sim "sim"
sim_ok "SIM em caixa alta"       sim "SIM"
sim_ok "y (teclado em inglês)"   sim "y"
sim_ok "yes"                     sim "yes"
sim_ok "si (español)"            sim "si"
sim_ok "sí com acento"           sim "sí"
sim_ok "Sí maiúsculo"            sim "Sí"
sim_ok "SÍ em caixa alta"        sim "SÍ"
sim_ok "так (українською)"       sim "так"
sim_ok "Т maiúsculo cirílico"   sim "Т"
sim_ok "espaço em volta"         sim "  s  "
sim_ok "ні é não"                nao "ні"
sim_ok "Enter (vazio) é não"     nao ""
sim_ok "n"                       nao "n"
sim_ok "nao"                     nao "nao"
sim_ok "não com acento"          nao "não"
sim_ok "palavra qualquer"        nao "talvez"
sim_ok "'sims' não vira sim"     nao "sims"

echo "gêmeas: resposta_sim vale nos DOIS arquivos"
# Esta suíte sourceia install.sh, mas outros blocos sourceiam _common.sh — e a
# definição que sobrevive é a do último. Descoberto sabotando: com a gêmea do
# install.sh devolvendo "sim" para tudo, os casos acima continuavam VERDES,
# porque quem respondia era a cópia boa do _common.sh. Metade da correção
# estava sem rede. Cada gêmea passa a ser exercitada dentro do seu arquivo,
# num shell separado.
gemea_ok() {  # gemea_ok <arquivo> <entrada> <sim|nao>
  local arq="$1" val="$2" esperado="$3" real
  if bash -c 'INSTALL_SH_LIB=1 . "./$0" >/dev/null 2>&1; resposta_sim "$1"' "$arq" "$val"
  then real=sim; else real=nao; fi
  if [ "$real" = "$esperado" ]; then printf '  ✓ %s: "%s" → %s\n' "$arq" "$val" "$real"
  else printf '  ✗ %s: "%s" deu %s, esperava %s\n' "$arq" "$val" "$real" "$esperado"; fail=1; fi
}
for arquivo in install.sh _common.sh; do
  gemea_ok "$arquivo" "S"      sim
  gemea_ok "$arquivo" "sim"    sim
  gemea_ok "$arquivo" "sí"     sim
  gemea_ok "$arquivo" "так"    sim
  gemea_ok "$arquivo" "nao"    nao
  gemea_ok "$arquivo" ""       nao
done

echo "RAM: o aviso não pode cair em quem comprou a VPS recomendada"
# MemTotal é sempre MENOR que o vendido (o kernel reserva). Medido: 8 GiB
# configurados reportam 8025284 KB (95,7%). Os valores abaixo são o que cada
# tamanho de VPS realmente reporta — o de 4 GB é o caso que este teste existe
# para proteger, nas duas convenções em que provedores vendem "4 GB".
ram_ok() {  # ram_ok <descrição> <avisa|silencia> <mem_kb>
  local desc="$1" esperado="$2" kb="$3" real
  if ram_abaixo_do_recomendado "$kb"; then real=avisa; else real=silencia; fi
  if [ "$real" = "$esperado" ]; then printf '  ✓ %s\n' "$desc"
  else printf '  ✗ %s  (%s KB → %s, esperava %s)\n' "$desc" "$kb" "$real" "$esperado"; fail=1; fi
}
ram_ok "VPS de 4 GiB (95,7% reportado)"        silencia 4012000
ram_ok "VPS de 4 GB decimais (pior caso)"      silencia 3735000
ram_ok "VPS de 8 GB (medido de verdade)"       silencia 8025284
ram_ok "VPS de 3 GB — abaixo do recomendado"   avisa    2900000
ram_ok "VPS de 2 GB — o plano que não dá conta" avisa   1950000

echo "saúde do app (wait_app_healthy)"
# O install.sh dava o app por bom quando a PORTA 3000 aceitava conexão — o que
# acontece assim que o Node sobe, antes de ele saber se alcança o banco. O caso
# "corpo vazio" abaixo é exatamente esse: com o probe antigo era verde, e o
# "Instalação concluída!" saía por cima de um app quebrado.
# Os payloads abaixo são o CONTRATO REAL da rota, capturado do app em produção
# — não um formato inventado aqui. A versão anterior destes testes mockava
# {"status":"ok"}, que o produto NUNCA emite: `ok` é o vocabulário dos checks
# individuais, e o status geral usa healthy|degraded|unhealthy. O teste passava
# validando um contrato que não existia.
HEALTHY='{"data":{"status":"healthy","version":"0.1.0","checks":{"supabase":{"status":"ok","latency_ms":268},"redis":{"status":"ok","latency_ms":4},"waha":{"status":"ok","latency_ms":6}}}}'
DEGRADED='{"data":{"status":"degraded","checks":{"supabase":{"status":"ok"},"waha":{"status":"degraded","error":"not_configured"}}}}'
UNHEALTHY='{"data":{"status":"unhealthy","checks":{"supabase":{"status":"down","error":"http_500"},"redis":{"status":"ok"}}}}'

saude_ok() {  # saude_ok <descrição> <saudavel|nao> <status> <corpo real>
  local desc="$1" esperado="$2" st="$3" corpo="$4" real
  if ST="$st" CORPO="$corpo" bash -c '
        . ./_common.sh
        app_health_probe() { printf "%s\n%s\n" "${ST}" "${CORPO}"; }
        wait_app_healthy 2 0
      ' >/dev/null 2>&1
  then real=saudavel; else real=nao; fi
  if [ "$real" = "$esperado" ]; then printf '  ✓ %s\n' "$desc"
  else printf '  ✗ %s  (deu %s, esperava %s)\n' "$desc" "$real" "$esperado"; fail=1; fi
}
saude_ok "healthy (payload real de produção)"   saudavel healthy   "$HEALTHY"
saude_ok "degraded: serviço opcional sem config" saudavel degraded "$DEGRADED"
saude_ok "unhealthy AINDA QUE o redis esteja ok" nao      unhealthy "$UNHEALTHY"
saude_ok "porta aberta, app mudo"                nao      ''        ''
saude_ok "proxy devolveu HTML de erro"           nao      ''        '<html>502 Bad Gateway</html>'

echo "prazo dos comandos com o docker (#5055)"
# `com_prazo` é o que impede o healthcheck de parar num `docker compose exec`
# que herda o terminal: o filho, em grupo de processos fora do primeiro plano,
# PARA ao ler o stdin (SIGTTIN), e o TERM do prazo fica pendente num processo
# parado — o `timeout` espera por ele para sempre. Fechar o stdin tira a leitura
# do terminal; o `-k` garante que quem ignora o TERM também não prenda o passo.
# A prova de TEMPO (o healthcheck terminando com o app mudo) fica em
# tests/shell/healthcheck-com-prazo-nao-trava.test.sh; aqui a leitura é do
# contrato, que é o que qualquer refatoração futura de `com_prazo` pode quebrar.
corpo_do_prazo="$(awk '/^com_prazo\(\)/{dentro=1} dentro{print} dentro && /^}/{exit}' ./_common.sh)"
if printf '%s' "$corpo_do_prazo" | grep -q '</dev/null'; then
  printf '  ✓ com_prazo fecha o stdin de quem roda sob prazo\n'
else
  printf '  ✗ com_prazo não fecha o stdin: um `docker compose exec` sob prazo para no terminal (SIGTTIN) e o passo não termina\n'; fail=1
fi
if printf '%s' "$corpo_do_prazo" | grep -q -- '-k 5'; then
  printf '  ✓ com_prazo mata à força 5s depois do prazo (-k)\n'
else
  printf '  ✗ com_prazo não usa -k: um comando que ignora o TERM prende o passo para sempre\n'; fail=1
fi

wait_recovers_after_probe_timeout() (
  local dir deadline body rc=0
  deadline="$(command -v timeout)"
  dir="$(mktemp -d)" || return 1
  [ -n "$dir" ] && [ "$dir" != / ] && [ -d "$dir" ] || return 1
  trap 'rm -rf "$dir"' EXIT
  # The first Docker invocation stalls. Scale the per-probe deadline down so
  # the test finishes quickly, using the real timeout to stop the child.
  cat > "$dir/docker" <<'STUB'
#!/usr/bin/env bash
if mkdir "$PROBE_TEST_DIR/first-attempt" 2>/dev/null; then
  exec sleep 12
fi
printf 'healthy\n%s\n' "$PROBE_TEST_BODY"
STUB
  cat > "$dir/timeout" <<'STUB'
#!/usr/bin/env bash
[ "$1" = 30 ] || exit 2
shift
exec "$PROBE_TEST_TIMEOUT" 1s "$@"
STUB
  chmod +x "$dir/docker" "$dir/timeout"
  # An outer deadline keeps the test bounded even if the first probe regresses.
  body="$(PROBE_TEST_DIR="$dir" PROBE_TEST_TIMEOUT="$deadline" PROBE_TEST_BODY="$HEALTHY" \
    PATH="$dir:$PATH" "$deadline" 6s bash -c '. ./_common.sh; wait_app_healthy 2 0')" || rc=$?
  if [ "$rc" -ne 0 ] || [ "$body" != "$HEALTHY" ]; then
    printf '  ✗ the second health probe should recover after the first stalls (exit %s)\n' "$rc"
    return 1
  fi
  printf '  ✓ the second health probe recovered after the first timed out\n'
)
if command -v timeout >/dev/null 2>&1; then
  wait_recovers_after_probe_timeout || fail=1
else
  printf '  - skipped the stalled Docker probe fixture because coreutils timeout is unavailable\n'
fi

echo "healthcheck.sh: veredito pelo status GERAL e código de saída (#4087)"
# O defeito: o healthcheck procurava `"status":"ok"` no JSON cru. `ok` é o
# vocabulário dos CHECKS individuais, então um app com o BANCO FORA (status
# geral `unhealthy`) mas com o Redis de pé casava no `checks.redis` e imprimia
# "✓ app saudável" — e, pior, saía 0: nem cron nem monitor podiam usá-lo como
# alarme. Medido com o payload UNHEALTHY acima, no script de antes da correção:
#   ✓ app saudável
#   EXIT=0
# A prova abaixo é de ponta a ponta e sem Docker nem rede: `docker` e `crontab`
# são dublês, e o dublê do `exec` devolve as DUAS linhas que app_health_probe
# produz (status geral, corpo).
diagnostico_ok() {  # diagnostico_ok <descrição> <0|1> <status> <corpo>
  local desc="$1" esperado="$2" st="$3" corpo="$4" real rc
  if ST="$st" CORPO="$corpo" bash -c '
        . ./_common.sh
        relatar_saude_do_app "$(printf "%s\n%s\n" "${ST}" "${CORPO}")"
      ' >/dev/null 2>&1
  then real=0; else real=1; fi
  if [ "$real" = "$esperado" ]; then printf '  ✓ %s\n' "$desc"
  else printf '  ✗ %s  (deu %s, esperava %s)\n' "$desc" "$real" "$esperado"; fail=1; fi
}
diagnostico_ok "healthy: todos os checks ok"                  0 healthy   "$HEALTHY"
diagnostico_ok "unhealthy com redis ok (o caso do #4087)"     1 unhealthy "$UNHEALTHY"
diagnostico_ok "degraded: não é 'saudável' no diagnóstico"    1 degraded  "$DEGRADED"
diagnostico_ok "status fora do vocabulário (sem_status)"      1 sem_status '{"erro":"rota antiga"}'
diagnostico_ok "app mudo: sonda vazia"                        1 ''        ''

# Regressão do grep mentiroso: se alguém voltar a decidir pelo texto do JSON em
# vez do status geral, o healthcheck volta a mentir. A varredura é no código,
# não nos comentários — por isso o literal não aparece em comentário nenhum.
if grep -qF '"status":"ok"' ./healthcheck.sh; then
  printf '  ✗ healthcheck.sh voltou a procurar o status `ok` dos checks no JSON cru\n'; fail=1
else
  printf '  ✓ healthcheck.sh não decide mais pelo `ok` dos checks\n'
fi
if grep -q 'app_health_probe' ./healthcheck.sh && grep -q 'relatar_saude_do_app' ./healthcheck.sh; then
  printf '  ✓ healthcheck.sh usa a sonda e o veredito do _common.sh\n'
else
  printf '  ✗ healthcheck.sh não usa app_health_probe/relatar_saude_do_app\n'; fail=1
fi

hc_dir="$(mktemp -d)"
cp ./healthcheck.sh ./_common.sh ./_i18n.sh ./_manifestos.sh "$hc_dir/"
printf 'NEXT_PUBLIC_SUPABASE_URL=\n' > "$hc_dir/.env"
: > "$hc_dir/docker-compose.prod.yml"
mkdir -p "$hc_dir/bin"
cat > "$hc_dir/bin/docker" <<'DUBLE'
#!/usr/bin/env bash
# Dublê do `docker compose … exec`: devolve o que a sonda do Node devolveria.
if [ -n "${HC_VAZIO:-}" ]; then exit 1; fi
case " $* " in
  *" exec "*) printf '%s\n%s\n' "${HC_STATUS:-sem_status}" "${HC_CORPO:-}" ;;
esac
exit 0
DUBLE
printf '#!/usr/bin/env bash\nexit 1\n' > "$hc_dir/bin/crontab"
chmod +x "$hc_dir/bin/docker" "$hc_dir/bin/crontab"

healthcheck_ok() {  # healthcheck_ok <descrição> <0|1> <disse saudável?> <status> <corpo>
  local desc="$1" esperado="$2" verde_esperado="$3" st="$4" corpo="$5" out rc verde
  out="$(cd "$hc_dir" && PATH="$hc_dir/bin:$PATH" HC_STATUS="$st" HC_CORPO="$corpo" \
        bash healthcheck.sh 2>&1)"
  rc=$?
  if printf '%s' "$out" | grep -q '✓ app saudável'; then verde=sim; else verde=nao; fi
  if [ "$rc" = "$esperado" ] && [ "$verde" = "$verde_esperado" ]; then
    printf '  ✓ %s\n' "$desc"
  else
    printf '  ✗ %s  (saiu %s, esperava %s; "saudável": %s, esperava %s)\n' \
      "$desc" "$rc" "$esperado" "$verde" "$verde_esperado"; fail=1
  fi
}
healthcheck_ok "banco fora + redis ok ⇒ REPROVA (sai 1)"  1 nao unhealthy "$UNHEALTHY"
healthcheck_ok "healthy de verdade ⇒ APROVA (sai 0)"      0 sim healthy   "$HEALTHY"
healthcheck_ok "degraded ⇒ REPROVA (sai 1)"               1 nao degraded  "$DEGRADED"
healthcheck_ok "status desconhecido ⇒ REPROVA (sai 1)"    1 nao sem_status '{"erro":"rota antiga"}'
out_mudo="$(cd "$hc_dir" && PATH="$hc_dir/bin:$PATH" HC_VAZIO=1 bash healthcheck.sh 2>&1)"
rc_mudo=$?
if [ "$rc_mudo" = 1 ] && ! printf '%s' "$out_mudo" | grep -q '✓ app saudável'; then
  printf '  ✓ app não respondeu ⇒ REPROVA (sai 1)\n'
else
  printf '  ✗ app não respondeu  (saiu %s; nunca pode sair 0)\n' "$rc_mudo"; fail=1
fi
rm -rf "$hc_dir"

echo "rascunho das respostas (save_partial → load_env)"
# Quem trava na connection string — a pergunta mais difícil, e a última das
# credenciais — perdia as 11 respostas anteriores. O que importa aqui é o
# ROUND-TRIP: o valor que volta tem de ser byte a byte o que foi digitado,
# senão a retomada entrega uma senha adulterada e o erro só aparece lá no
# psql. Os valores abaixo são os que quebram parser ingênuo.
partial_ok() {  # partial_ok <descrição> <valor>
  # kit capturado ANTES do cd: dentro de $( cd "$dir" && … ) o $PWD já é o
  # temporário, e passar ele como origem dos scripts fazia o subshell não achar
  # nem install.sh nem _common.sh — e o round-trip voltava vazio, indistinguível
  # de "o valor se perdeu no arquivo".
  local desc="$1" val="$2" dir out kit="$PWD"
  dir="$(mktemp -d)"
  # As duas fontes: envq/save_partial vivem no install.sh, load_env no
  # _common.sh — e o guard de biblioteca do install.sh retorna antes de
  # sourceá-lo. Carregar só um dos dois deixa a metade que falta indefinida, e
  # o round-trip volta vazio como se o valor tivesse se perdido.
  out="$(cd "$dir" && PARTIAL_FILE=".p" bash -c '
      . "$1/_common.sh"
      INSTALL_SH_LIB=1 . "$1/install.sh"
      SENHA="$2"
      save_partial SENHA
      unset SENHA
      load_env .p
      printf "%s" "$SENHA"
    ' _ "$kit" "$val")"
  rm -rf "$dir"
  if [ "$out" = "$val" ]; then printf '  ✓ %s\n' "$desc"
  else printf '  ✗ %s\n     escreveu: [%s]\n     voltou:   [%s]\n' "$desc" "$val" "$out"; fail=1; fi
}
partial_ok "senha simples"              'abc123'
partial_ok "com espaço"                 'minha senha boa'
partial_ok "com # (não é comentário)"   'se#nha'
partial_ok "com \$ (não expande)"       'se$nha$HOME'
partial_ok "com aspa simples"           "se'nha"
partial_ok "com aspas duplas"           'se"nha"'
partial_ok "com barra invertida"        'C:\rota\nova'
partial_ok "com crase"                  'se`nha`'
partial_ok "connection string real"     'postgresql://postgres.abc:p%40ss@aws-1-sa-east-1.pooler.supabase.com:5432/postgres'

echo "formato do .env: os TRÊS consumidores leem o que o envq escreve"
# O .env não tem um leitor, tem três, e cada um traz um parser diferente:
#
#   1. `load_env` (_common.sh) — leitura manual, por onde passa todo script do kit
#   2. `env_file: .env` do docker-compose.prod.yml (:34 e :71)
#   3. `source .env && curl …` — a receita do README (:143)
#
# Até 2026-08 esta suíte só exercitava o (1), e com um fixture sem apóstrofo. O
# (2) é o buraco por onde o defeito passou: com aspas simples, o envq gravava
# `APP_NAME='Sant'\''Ana Odontologia'` — shell válido, e recusado INTEIRO pelo
# parser de dotenv do Compose (medido no v2.38.2):
#
#   failed to read .env: line 1: unexpected character "\" in variable name
#   "\''Ana Odontologia'"
#
# Não era um comando: `config`, `ps` e `pull` saíam todos rc=1. O comprador
# terminava a instalação com Supabase provisionado, schema aplicado, admin
# criado, e todo comando docker do kit morto — por causa do apóstrofo do nome da
# clínica dele.
#
# Por isso a lista de valores é UMA só e os três blocos abaixo a percorrem
# inteira: um encoding que agrada dois leitores e quebra o terceiro é
# exatamente a forma que o defeito teve.
ENV_CASOS=(
  "apóstrofo — o caso que quebrava o Compose|Sant'Ana Odontologia"
  'aspas duplas|Casa "Bela"'
  'cifrão não expande|Loja P$ss'
  'cerquilha não é comentário|Loja #1'
  "combinado, como um nome real|D'Ávila & Cia #2 \$X"
  'barra invertida|C:\rota\nova'
  'senha com apóstrofo|se nh@ Sant'"'"'Ana 8'
  # A crase é o caractere que separa "valor errado" de "comando executado": sem
  # escape, o `source` do README roda o que estiver entre elas. RESIDUAL MEDIDO:
  # o parser de dotenv do Compose desfaz `\"`, `\\` e `\$`, mas NÃO desfaz a
  # crase escapada — o contêiner recebe `Loja \`date\` Ltda`. Escapá-la assim
  # mesmo é a escolha registrada no comentário do envq (valor feio no contêiner
  # < execução de comando). Os dois outros consumidores recebem o valor intacto,
  # e é isso que os casos abaixo exigem deles.
  'crase (sem escape o source EXECUTA)|Loja `date` Ltda'
)

# Escreve UM .env com o envq REAL do install.sh, na pasta pedida. Sai do
# install.sh de verdade (não uma reimplementação): um envq copiado para cá
# ficaria verde com o install.sh sabotado, que é o modo de falha registrado no
# bloco `reexec_neg` no fim deste arquivo.
env_fixture() {  # env_fixture <dir> <dir do kit> <valor>
  rm -f "$1/.env"
  ( cd "$1" && KIT="$2" VAL="$3" bash -c '
      INSTALL_SH_LIB=1 . "$KIT/install.sh"
      envq APP_NAME "$VAL" > .env
    ' )
  # A pasta do bloco do Compose é REUSADA entre os casos: sem esta conferência,
  # uma geração que falhasse deixaria o .env do caso ANTERIOR no lugar e o caso
  # seguinte passaria medindo o fixture do vizinho — verde por vacuidade.
  [ -s "$1/.env" ]
}

le_ok() {  # le_ok <descrição> <valor>
  local desc="$1" val="$2" dir out kit="$PWD"
  dir="$(mktemp -d)"
  if ! env_fixture "$dir" "$kit" "$val"; then
    printf '  ✗ %s — o envq não gerou .env nenhum\n' "$desc"; fail=1; rm -rf "$dir"; return
  fi
  out="$(cd "$dir" && KIT="$kit" bash -c '
      . "$KIT/_common.sh"
      load_env .env
      printf "%s" "$APP_NAME"
    ')"
  rm -rf "$dir"
  if [ "$out" = "$val" ]; then printf '  ✓ %s\n' "$desc"
  else printf '  ✗ %s\n     escreveu: [%s]\n     voltou:   [%s]\n' "$desc" "$val" "$out"; fail=1; fi
}

# Este é o consumidor que NÃO perdoa: `source` é o shell interpretando o
# arquivo, então uma crase mal escapada não devolve valor errado — EXECUTA. É
# por isso que o envq escapa a crase mesmo sabendo que o Compose não a desfaz.
src_ok() {  # src_ok <descrição> <valor>
  local desc="$1" val="$2" dir out kit="$PWD"
  dir="$(mktemp -d)"
  if ! env_fixture "$dir" "$kit" "$val"; then
    printf '  ✗ %s — o envq não gerou .env nenhum\n' "$desc"; fail=1; rm -rf "$dir"; return
  fi
  # Processo separado: se o encoding regredir, quem executa o conteúdo do .env
  # é este bash descartável, não a suíte.
  out="$(cd "$dir" && bash -c 'set -a; . ./.env; set +a; printf "%s" "$APP_NAME"' 2>/dev/null)"
  rm -rf "$dir"
  if [ "$out" = "$val" ]; then printf '  ✓ %s\n' "$desc"
  else printf '  ✗ %s\n     escreveu: [%s]\n     voltou:   [%s]\n' "$desc" "$val" "$out"; fail=1; fi
}

echo "  consumidor 1 — load_env (todo script do kit)"
for _caso in "${ENV_CASOS[@]}"; do le_ok  "${_caso%%|*}" "${_caso#*|}"; done
echo "  consumidor 3 — source (a receita do README)"
for _caso in "${ENV_CASOS[@]}"; do src_ok "${_caso%%|*}" "${_caso#*|}"; done
unset _caso

echo "  consumidor 2 — docker compose (env_file: .env)"
# `docker compose config` é 100% client-side: não fala com o daemon nem baixa
# imagem (medido — com DOCKER_HOST apontando para um socket inexistente ele
# ainda acusa o erro de parse do .env). Ou seja, cabe no que o cabeçalho deste
# arquivo promete: sem rede.
#
# A asserção é "o Compose CONSEGUE LER o arquivo", e não a igualdade do valor,
# por uma razão medida: a saída do `config` re-escapa `$` como `$$` (é o
# encoding de interpolação do próprio compose), então comparar byte a byte
# reprovaria um arquivo correto. E ler é o que o defeito impedia — rc=1 em
# config, ps e pull.
if ! docker compose version >/dev/null 2>&1; then
  # Pulo em voz alta, nomeando o que ficou sem cobertura: pulo silencioso é
  # indistinguível de teste que passou.
  printf '  — pulado: sem `docker compose` nesta máquina\n'
  printf '     NÃO foi medido: se o .env gerado pelo envq é legível pelo `env_file:` do compose\n'
  printf '     (é o consumidor pelo qual o defeito do apóstrofo passou; os outros dois acima rodaram)\n'
else
  DC_DIR="$(mktemp -d)"
  cat > "$DC_DIR/docker-compose.yml" <<'YML'
services:
  app:
    image: alpine:3.20
    env_file: .env
YML
  dc_ok() {  # dc_ok <descrição> <valor>
    local desc="$1" val="$2" err rc kit="$PWD"
    if ! env_fixture "$DC_DIR" "$kit" "$val"; then
      printf '  ✗ %s — o envq não gerou .env nenhum\n' "$desc"; fail=1; return
    fi
    err="$(cd "$DC_DIR" && docker compose config -q 2>&1)"; rc=$?
    if [ $rc -eq 0 ]; then printf '  ✓ %s\n' "$desc"
    else printf '  ✗ %s — o Compose recusou o .env (rc=%s)\n     %s\n' "$desc" "$rc" "$(printf '%s' "$err" | head -1)"; fail=1; fi
  }
  for _caso in "${ENV_CASOS[@]}"; do dc_ok "${_caso%%|*}" "${_caso#*|}"; done
  unset _caso

  # CONTROLE POSITIVO. Sem ele os casos acima passariam por vacuidade: um
  # `docker compose config` que ignorasse o env_file, ou um .env vazio, também
  # sairiam rc=0. Aqui o formato ANTIGO é escrito à mão — é o que o kit gravava
  # antes de 2026-08 — e TEM de ser recusado. Se um dia isto ficar verde, o
  # Compose passou a aceitar `'\''` e a razão de existir do encoding novo mudou:
  # releia o comentário do envq antes de mexer em qualquer coisa.
  cat > "$DC_DIR/.env" <<'EOF'
APP_NAME='Sant'\''Ana Odontologia'
EOF
  if (cd "$DC_DIR" && docker compose config -q >/dev/null 2>&1); then
    printf '  ✗ controle positivo: o Compose ACEITOU o formato antigo de aspas simples\n'
    printf '     os casos acima deixaram de distinguir o defeito da correção\n'; fail=1
  else
    printf '  ✓ controle positivo: o formato ANTIGO (aspas simples) é recusado pelo Compose\n'
  fi
  rm -rf "$DC_DIR"
fi

echo "retrocompatibilidade: o .env de uma instalação antiga continua legível"
# Quem instalou antes de 2026-08 tem um .env em aspas simples com `'\''`, e ele
# NÃO é reescrito ao atualizar: o update.sh só troca APP_IMAGE e APP_PULL_POLICY
# (:159 e :165) e deixa as outras chaves como estavam. Se o ramo de
# aspas simples do load_env sumir num "agora é tudo aspas duplas", o kit novo
# passa a devolver senha e connection string com quatro caracteres a mais, e a
# instalação antiga quebra na atualização, longe de qualquer pista.
#
# O fixture é escrito à mão, no formato ANTIGO, de propósito: gerá-lo com o
# envq de hoje mediria o formato de hoje e não teria nada de retrocompatível.
TMP_LEGADO="$(mktemp -d)"
cat > "$TMP_LEGADO/.env" <<'EOF'
APP_NAME='Sant'\''Ana Odontologia'
SENHA_LEGADA='se'\''nha com espaço'
DB_LEGADA='postgresql://postgres.abc:p%40ss@aws-1-sa-east-1.pooler.supabase.com:5432/postgres'
CIFRAO_LEGADO='p$ass'
EOF
( . ./_common.sh
  load_env "$TMP_LEGADO/.env"
  eq() { if [ "$2" = "$3" ]; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s  esperava [%s] obteve [%s]\n' "$1" "$3" "$2"; exit 1; fi; }
  eq "nome antigo com apóstrofo"   "$APP_NAME"      "Sant'Ana Odontologia"
  eq "senha antiga com apóstrofo"  "$SENHA_LEGADA"  "se'nha com espaço"
  eq "connection string antiga"    "$DB_LEGADA"     'postgresql://postgres.abc:p%40ss@aws-1-sa-east-1.pooler.supabase.com:5432/postgres'
  eq "cifrão antigo não expande"   "$CIFRAO_LEGADO" 'p$ass'
) || fail=1
rm -rf "$TMP_LEGADO"

echo "cron: instalar uma instância não pode silenciar a outra"
# Fixture = o crontab REAL de uma VPS com produção rodando (o Bearer trocado por
# placeholder). O filtro antigo era `grep -v 'event-log-drain'`, que casava com
# a linha de QUALQUER instalação: subir uma segunda instância na mesma máquina
# apagava as duas linhas da primeira, em silêncio.
CRONTAB_VIZINHO='0 8 * * * /root/trend-radar/run_full_vps.sh
* * * * * curl -fsS -H "Authorization: Bearer SEGREDO" "https://crm.deskcomm.com.br/api/v1/cron/event-log-drain" >/dev/null 2>&1
*/5 * * * * cd /root/Aula-Youtube/DeskcommCRM && bash hostgator-setup-kit/agent.sh >/dev/null 2>&1'

cron_ok() {  # cron_ok <descrição> <esperado_no_resultado> <marcador> <legado> <linha_nova>
  local desc="$1" espera="$2" marcador="$3" legado="$4" nova="$5" out
  out="$(printf '%s\n' "$CRONTAB_VIZINHO" | cron_merge "$marcador" "$legado" "$nova")"
  if grep -qF -e "$espera" <<<"$out"; then printf '  ✓ %s\n' "$desc"
  else printf '  ✗ %s\n     sumiu do crontab: %s\n' "$desc" "$espera"; fail=1; fi
}
NOVO_TAG='# deskcomm:/root/instalacao-nova'
NOVA_URL='https://crm-novo.exemplo.com.br/api/v1/cron/event-log-drain'
cron_ok "o drain do vizinho sobrevive"  'crm.deskcomm.com.br/api/v1/cron/event-log-drain' \
        "$NOVO_TAG" "$NOVA_URL" "* * * * * curl \"$NOVA_URL\" $NOVO_TAG"
cron_ok "o agente do vizinho sobrevive" 'cd /root/Aula-Youtube/DeskcommCRM && bash hostgator-setup-kit/agent.sh' \
        "$NOVO_TAG" "cd /root/instalacao-nova && bash hostgator-setup-kit/agent.sh" \
        "*/5 * * * * cd /root/instalacao-nova && bash hostgator-setup-kit/agent.sh $NOVO_TAG"
cron_ok "a linha alheia (trend-radar) sobrevive" '/root/trend-radar/run_full_vps.sh' \
        "$NOVO_TAG" "$NOVA_URL" "* * * * * curl \"$NOVA_URL\" $NOVO_TAG"

# Re-executar a MESMA instalação substitui a própria linha em vez de empilhar —
# inclusive a legada, escrita antes de o marcador existir.
reexec="$(printf '%s\n' "$CRONTAB_VIZINHO" | cron_merge '# deskcomm:/root/Aula-Youtube/DeskcommCRM' \
          'cd /root/Aula-Youtube/DeskcommCRM && bash hostgator-setup-kit/agent.sh' \
          '*/5 * * * * cd /root/Aula-Youtube/DeskcommCRM && bash hostgator-setup-kit/agent.sh # deskcomm:/root/Aula-Youtube/DeskcommCRM')"
n_agent="$(printf '%s\n' "$reexec" | grep -cF 'hostgator-setup-kit/agent.sh')"
if [ "$n_agent" = 1 ]; then printf '  ✓ re-executar a mesma instalação não duplica a linha\n'
else printf '  ✗ re-executar duplicou: %s linhas de agent.sh\n' "$n_agent"; fail=1; fi

# As DUAS linhas da mesma instalação têm de coexistir. Com um marcador só por
# instalação (sem o papel), a segunda função a rodar apagava a linha da
# primeira — as duas casavam com o mesmo marcador. Medido na VPS: depois de
# instalar sobrava só o agente, e o CRM ficava SEM o drain de eventos, com a
# automação inteira parada em silêncio. Este teste roda as duas em sequência,
# como a instalação faz.
DIR=/root/instalacao-nova
TAG_DRAIN="# deskcomm:${DIR}:drain"; TAG_AGENT="# deskcomm:${DIR}:agent"
L_DRAIN="* * * * * curl \"https://novo.exemplo.com.br/api/v1/cron/event-log-drain\" $TAG_DRAIN"
L_AGENT="*/5 * * * * cd ${DIR} && bash hostgator-setup-kit/agent.sh $TAG_AGENT"
depois_drain="$(printf '%s\n' "$CRONTAB_VIZINHO" | cron_merge "$TAG_DRAIN" 'https://novo.exemplo.com.br/api/v1/cron/event-log-drain' "$L_DRAIN")"
depois_agent="$(printf '%s\n' "$depois_drain" | cron_merge "$TAG_AGENT" "cd ${DIR} && bash hostgator-setup-kit/agent.sh" "$L_AGENT")"
# Conta as DUAS linhas pelo que elas fazem (a URL do drain, o cd do agente), não
# pelo formato do marcador: uma asserção sobre o marcador reprovaria uma mudança
# de formato inofensiva e passaria por perto do que importa, que é as duas
# tarefas continuarem agendadas.
tem_drain="$(printf '%s\n' "$depois_agent" | grep -cF 'novo.exemplo.com.br/api/v1/cron/event-log-drain')"
tem_agent="$(printf '%s\n' "$depois_agent" | grep -cF "cd ${DIR} && bash hostgator-setup-kit/agent.sh")"
if [ "$tem_drain" -ge 1 ] && [ "$tem_agent" -ge 1 ]; then
  printf '  ✓ drain e agente da mesma instalação coexistem\n'
else
  printf '  ✗ uma apagou a outra (drain=%s, agente=%s — esperava 1 de cada)\n' "$tem_drain" "$tem_agent"; fail=1
fi

echo "cron: o segredo não vai para a linha do crontab (nem para o syslog)"
# O `cron` do Ubuntu registra no syslog a linha de comando de cada execução. Com
# o Bearer escrito na linha, o segredo das rotas de cron ia para o log a cada
# minuto — medido numa VPS de produção em 2026-09-17: 24.827 linhas no journal.
# O cenário parte da linha LEGADA, a que toda instalação existente tem.
TMP_CRON="$(mktemp -d)"
(
  . ./_common.sh
  # Dublê em FUNÇÃO, e não no PATH: `command -v crontab` e os dois lados do cano
  # enxergam a função, e o crontab real de quem roda a suíte nunca é tocado.
  crontab() {
    case "${1:-}" in
      -l) [ -f "$TMP_CRON/crontab" ] || return 1; cat "$TMP_CRON/crontab" ;;
      -)  cat > "$TMP_CRON/crontab.novo" && mv "$TMP_CRON/crontab.novo" "$TMP_CRON/crontab" ;;
    esac
  }
  step() { :; }; psql_run() { :; }
  PROJECT_DIR="$TMP_CRON/projeto"; mkdir -p "$PROJECT_DIR"
  NEXT_PUBLIC_APP_URL="https://crm.exemplo.com.br"
  URL="$NEXT_PUBLIC_APP_URL/api/v1/cron/event-log-drain"
  printf '* * * * * curl -fsS -H "Authorization: Bearer segredo-velho-a1b2c3" "%s" >/dev/null 2>&1 # deskcomm:%s:drain\n' \
    "$URL" "$PROJECT_DIR" > "$TMP_CRON/crontab"
  CAB="$PROJECT_DIR/.env.cron-drain"
  checa() { if eval "$2"; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s\n' "$1"; exit 1; fi; }

  INTERNAL_CRON_SECRET="segredo-novo-9f8e7d"; INTERNAL_SECRET=""
  setup_event_log_drain_cron >/dev/null 2>&1
  checa "a linha do drain continua existindo (controle de vacuidade)" \
    '[ "$(grep -cF "$URL" "$TMP_CRON/crontab")" = 1 ]'
  checa "nenhuma linha do crontab carrega o segredo novo" \
    '! grep -qF "segredo-novo-9f8e7d" "$TMP_CRON/crontab"'
  checa "a linha legada, com o segredo velho, foi substituída" \
    '! grep -qF "segredo-velho-a1b2c3" "$TMP_CRON/crontab"'
  # Desde a #2235 a linha do host não carrega mais o `curl`: ela chama o VIGIA
  # (`hostgator-setup-kit/drain-watchdog.sh`), que só dispara o dreno quando o
  # contêiner `scheduler` desta instalação não está de pé. O segredo continua
  # fora da linha — quem lê o cabeçalho passou a ser o script, e as duas metades
  # são cobradas separadamente para o segredo não voltar para o crontab por
  # ninguém ter olhado o outro lado.
  checa "a linha chama o vigia do dreno (e não um curl solto)" \
    'grep -F "$URL" "$TMP_CRON/crontab" | grep -qF "drain-watchdog.sh" && ! grep -F "$URL" "$TMP_CRON/crontab" | grep -q "curl "'
  checa "o vigia lê o cabeçalho do arquivo" \
    'grep -qF -- "-H @\"\$cabecalho\"" ./drain-watchdog.sh' 
  checa "o arquivo tem o cabeçalho que a rota espera" \
    '[ "$(cat "$CAB")" = "Authorization: Bearer segredo-novo-9f8e7d" ]'
  # `stat -c` é GNU; no macOS o equivalente é `stat -f '%Lp'` (mesma forma usada mais
  # abaixo neste arquivo). No Windows o `stat` do Git Bash não reflete o chmod; no CI, Linux, reflete.
  checa "o arquivo nasce só para o dono (600)" \
    '[ "$(stat -c "%a" "$CAB" 2>/dev/null || stat -f "%Lp" "$CAB" 2>/dev/null)" = 600 ]'

  # Trocar o segredo no `.env` e rodar o update de novo é a rotação inteira.
  INTERNAL_CRON_SECRET="segredo-rotacionado-4c3b2a"
  setup_event_log_drain_cron >/dev/null 2>&1
  checa "rodar de novo com segredo novo regrava o arquivo" \
    '[ "$(cat "$CAB")" = "Authorization: Bearer segredo-rotacionado-4c3b2a" ]'
  checa "e não empilha linha no crontab" \
    '[ "$(grep -cF "$URL" "$TMP_CRON/crontab")" = 1 ]'
) || fail=1
rm -rf "$TMP_CRON"

echo "provisionamento do Supabase: senha do banco"
# Dois testes distintos, porque o defeito e o contrato moram em lugares
# diferentes — e o primeiro teste que escrevi aqui era VÁCUO por não separá-los.
#
# (1) CALL SITE. O bug era a atribuição no escopo do script: com pipefail, o
#     SIGPIPE do `tr` virava o status da atribuição e o `set -e` matava tudo,
#     logo depois de a senha existir. Medido: o mesmo pipe DENTRO de uma função
#     sobrevive (o status passa a ser o do printf final), no escopo sai 141.
#     Então testar a função não pega a regressão que importa — quem pega é
#     rodar o script e exigir que ele CHEGUE ao passo seguinte.
#     O passo 3 imprime o título antes de tocar a rede, então a asserção não
#     depende de a API responder (e o token aqui é propositalmente inválido).
saida="$(SUPABASE_ACCESS_TOKEN=token-invalido-de-teste SUPABASE_ORG_ID=org-de-teste \
         SUPABASE_PROVISION_STATE="$SUITE_TMP/senha-do-teste.env" \
         bash ./supabase-provision.sh "Projeto de Teste" sa-east-1 2>&1 || true)"
if grep -q 'Criando o projeto' <<<"$saida"; then
  printf '  ✓ o script passa da geração da senha e chega ao passo de criar\n'
else
  printf '  ✗ o script MORREU antes de criar o projeto (o defeito voltou)\n'
  printf '     última linha vista: %s\n' "$(printf '%s' "$saida" | sed -E 's/\x1b\[[0-9;]*m//g' | grep -v '^$' | tail -1)"
  fail=1
fi

# (2) CONTRATO da senha. Ela entra na connection string: um '@' ou '/' aqui
#     parte o host no meio, e o erro só apareceria no psql.
senha="$(bash -c 'set -euo pipefail; SUPABASE_PROVISION_LIB=1 . ./supabase-provision.sh; gen_db_pass' 2>/dev/null)"
if [ "${#senha}" = 32 ]; then printf '  ✓ 32 caracteres\n'
else printf '  ✗ senha com %s caracteres, esperava 32\n' "${#senha}"; fail=1; fi
case "$senha" in
  *[!A-Za-z0-9]*) printf '  ✗ tem caractere que quebra a connection string\n'; fail=1;;
  '')             printf '  ✗ senha vazia\n'; fail=1;;
  *)              printf '  ✓ só alfanuméricos (não parte a connection string)\n';;
esac

echo "provisionamento do Supabase: leitura das chaves e senha do banco"
# POR QUE ESTES CENÁRIOS EXISTEM (issue #856): o GET /projects/<ref>/api-keys
# passou a devolver `api_key` ANTES de `name`, e a leitura antiga casava
# `"name":"anon"` e só então procurava `api_key` no que vinha DEPOIS, até o `}`.
# No dia em que a API mudou, o passo 5 morreu com "Não consegui ler
# anon/service_role" num projeto JÁ criado — e a senha do banco, que só existia
# na memória do processo, foi junto (a vaga do plano grátis também).
#
# Por isso os cenários abaixo rodam o SCRIPT INTEIRO contra uma API de mentira
# (dublês de curl e de docker no PATH, nada de rede): provar que a função de
# leitura lê não prova que a instalação deixa de morrer no passo 5, e é o script
# inteiro que quem instala roda. O CONTROLE é a resposta na ordem ANTIGA (a que
# sempre funcionou) e o CENÁRIO OPOSTO é a resposta SEM as chaves — que tem de
# morrer, e morrer deixando a senha no disco.
PROV_TMP="$SUITE_TMP/provisionamento"
KIT_DIR="$(pwd)"
mkdir -p "$PROV_TMP/bin" "$PROV_TMP/proj"
cat > "$PROV_TMP/bin/curl" <<'DUBLECURL'
#!/usr/bin/env bash
# Dublê de curl: responde o que o supabase-provision.sh pergunta, a partir da
# fixture que o cenário apontou em DUBLE_CHAVES. A ordem dos casos importa —
# .../api-keys também casa com */projects/*, e vem primeiro.
url=""
for a in "$@"; do case "$a" in https://api.supabase.com/*) url="$a" ;; esac; done
case "$url" in
  */api-keys)   cat "${DUBLE_CHAVES:?dublê de curl sem DUBLE_CHAVES}" ;;
  */projects/*) printf '{"status":"ACTIVE_HEALTHY"}' ;;
  */projects)   printf '{"ref":"%s"}' "${DUBLE_REF:-abcdefghijklmnop}" ;;
  *)            printf '{"message":"dublê sem resposta para %s"}' "$url"; exit 22 ;;
esac
DUBLECURL
cat > "$PROV_TMP/bin/docker" <<'DUBLEDOCKER'
#!/usr/bin/env bash
# Dublê de docker: o passo 6 PROVA cada host de pooler com uma conexão real.
# Aqui o primeiro candidato responde — o teste não é sobre o pooler, é sobre a
# senha chegar inteira até lá.
printf '%s\n' "$*" >> "${DOCKER_LOG:-/dev/null}"
exit 0
DUBLEDOCKER
chmod +x "$PROV_TMP/bin/curl" "$PROV_TMP/bin/docker"

# Fixtures: o essencial de cada forma da resposta (valores obviamente de teste).
cat > "$PROV_TMP/chaves-ordem-nova.json" <<'JSON'
[{"api_key":"chave-anon-nova","id":"a1","type":"publishable","name":"anon"},{"api_key":"chave-service-nova","id":"a2","type":"secret","name":"service_role"}]
JSON
cat > "$PROV_TMP/chaves-ordem-antiga.json" <<'JSON'
[{"id":"a1","name":"anon","api_key":"chave-anon-antiga"},{"id":"a2","name":"service_role","api_key":"chave-service-antiga"}]
JSON
cat > "$PROV_TMP/chaves-sem-as-chaves.json" <<'JSON'
[{"api_key":"chave-de-outra-coisa","id":"a1","name":"outra"}]
JSON

# rodar_prov <chaves> <projeto> <arquivo de estado> [senha imposta]
#   → stdout em $PROV_TMP/out, stderr em $PROV_TMP/err, código em $prov_rc.
#     Os dois canais ficam separados porque é o stdout (as 4 linhas do .env) que
#     carrega a senha em claro, e o stderr é o resumo visual — que não pode
#     carregá-la.
prov_rc=0
rodar_prov() {
  ( cd "$PROV_TMP/proj" && env PATH="$PROV_TMP/bin:$PATH" \
      SUPABASE_ACCESS_TOKEN=token-de-teste SUPABASE_ORG_ID=org-de-teste \
      SUPABASE_DB_PASS="${4:-}" SUPABASE_PROVISION_STATE="$3" \
      DUBLE_CHAVES="$1" DUBLE_REF=abcdefghijklmnop DOCKER_LOG="$PROV_TMP/docker.log" \
      bash "$KIT_DIR/supabase-provision.sh" "$2" sa-east-1 ) >"$PROV_TMP/out" 2>"$PROV_TMP/err"
  prov_rc=$?
}
senha_do_estado() { [ -f "$1" ] && sed -n "s/^SUPABASE_DB_PASS='\(.*\)'$/\1/p" "$1" | head -1 || true; }
url_do_estado() { grep -qF "postgres.abcdefghijklmnop:$1@aws-0-sa-east-1.pooler.supabase.com:5432/postgres" "$2"; }

# (1) O CASO DA ISSUE: api_key ANTES de name. A asserção cobra o VALOR lido, não
#     a presença da linha — presença passaria com qualquer chave.
rodar_prov "$PROV_TMP/chaves-ordem-nova.json" "Projeto de Teste" "$PROV_TMP/estado-novo"
if [ "$prov_rc" -eq 0 ] \
   && grep -qF "NEXT_PUBLIC_SUPABASE_ANON_KEY='chave-anon-nova'" "$PROV_TMP/out" \
   && grep -qF "SUPABASE_SERVICE_ROLE_KEY='chave-service-nova'" "$PROV_TMP/out"; then
  printf '  ✓ lê as chaves com api_key ANTES de name (o defeito da #856 não volta)\n'
else
  printf '  ✗ não leu as chaves na ordem nova (rc=%s)\n' "$prov_rc"
  printf '     o script disse: %s\n' "$(sed -E 's/\x1b\[[0-9;]*m//g' "$PROV_TMP/err" | grep -v '^$' | tail -2 | tr '\n' ' ')"
  fail=1
fi

# (2) A outra metade da issue: a senha do banco. Ela tem de existir em arquivo de
#     600, com 32 caracteres, e ser EXATAMENTE a que entrou na connection string.
senha1="$(senha_do_estado "$PROV_TMP/estado-novo")"
# `stat -c` é GNU; no macOS o equivalente é `stat -f '%Lp'`. Sem o segundo ramo, a
# asserção abaixo reprova na máquina de quem tria (o `|| printf '?'` engole o erro
# e o modo vira '?'), com um ✗ que não é do conserto. Medido em Darwin 25.4.0:
# `stat -c '%a' /etc/hosts` → "stat: illegal option -- c".
modo1="$(stat -c '%a' "$PROV_TMP/estado-novo" 2>/dev/null || stat -f '%Lp' "$PROV_TMP/estado-novo" 2>/dev/null || printf '?')"
if [ "${#senha1}" -eq 32 ] && [ "$modo1" = 600 ] && url_do_estado "$senha1" "$PROV_TMP/out"; then
  printf '  ✓ senha guardada em 600 e é a mesma que foi para a connection string\n'
else
  printf '  ✗ a senha não sobreviveu (caracteres=%s, modo=%s)\n' "${#senha1}" "$modo1"
  fail=1
fi

# (3) E ela NÃO aparece no resumo visual: quem instala costuma mandar print
#     pedindo ajuda, e a senha do banco dá acesso direto ao banco.
if [ -n "$senha1" ] && grep -qF "$senha1" "$PROV_TMP/err"; then
  printf '  ✗ a senha apareceu em claro no resumo (stderr)\n'; fail=1
else
  printf '  ✓ o resumo visual segue mascarado (senha só no arquivo e no .env)\n'
fi

# (4) CONTROLE: a ordem ANTIGA continua funcionando. Sem este cenário, um
#     conserto que só soubesse ler a ordem nova passaria no teste da #856 e
#     quebraria onde a API ainda responde na ordem antiga.
rodar_prov "$PROV_TMP/chaves-ordem-antiga.json" "Projeto de Teste" "$PROV_TMP/estado-antigo"
if [ "$prov_rc" -eq 0 ] \
   && grep -qF "NEXT_PUBLIC_SUPABASE_ANON_KEY='chave-anon-antiga'" "$PROV_TMP/out" \
   && grep -qF "SUPABASE_SERVICE_ROLE_KEY='chave-service-antiga'" "$PROV_TMP/out"; then
  printf '  ✓ lê as chaves também com name antes de api_key (ordem antiga)\n'
else
  printf '  ✗ a ordem antiga parou de funcionar (rc=%s)\n' "$prov_rc"; fail=1
fi

# (5) CENÁRIO OPOSTO: resposta SEM anon/service_role (API mudou de novo, ou token
#     de outra organização). O certo é MORRER — e morrer dizendo onde a senha
#     ficou, para ninguém recriar o projeto e queimar a segunda vaga do grátis.
rodar_prov "$PROV_TMP/chaves-sem-as-chaves.json" "Projeto de Teste" "$PROV_TMP/estado-sem-chaves"
falou_motivo=""; grep -qF 'Não consegui ler anon/service_role' "$PROV_TMP/err" && falou_motivo=1
falou_onde=""
[ -f "$PROV_TMP/estado-sem-chaves" ] && grep -qF 'a senha do banco está guardada em' "$PROV_TMP/err" && falou_onde=1
if [ "$prov_rc" -ne 0 ] && [ -n "$falou_motivo" ] && [ -n "$falou_onde" ]; then
  printf '  ✓ resposta sem as chaves morre pelo motivo certo e diz onde a senha ficou\n'
else
  printf '  ✗ esperava morrer dizendo o motivo e onde a senha ficou (rc=%s, motivo=%s, caminho=%s)\n' \
    "$prov_rc" "${falou_motivo:-não}" "${falou_onde:-não}"; fail=1
fi

# (6) RETOMADA: rodar de novo com o MESMO arquivo e o MESMO projeto reaproveita a
#     senha. Gerar outra aqui é o que deixaria o banco com uma senha órfã.
senha_antes="$(senha_do_estado "$PROV_TMP/estado-sem-chaves")"
rodar_prov "$PROV_TMP/chaves-ordem-nova.json" "Projeto de Teste" "$PROV_TMP/estado-sem-chaves"
if [ "$prov_rc" -eq 0 ] && [ -n "$senha_antes" ] && url_do_estado "$senha_antes" "$PROV_TMP/out"; then
  printf '  ✓ a retomada reaproveita a senha guardada em vez de gerar outra\n'
else
  printf '  ✗ a retomada trocou a senha do banco\n'; fail=1
fi

# (7) CENÁRIO OPOSTO do reaproveitamento: OUTRO projeto no mesmo arquivo tem de
#     ganhar senha nova — guardar por máquina repetiria a senha de banco entre
#     dois clientes provisionados no mesmo VPS.
rodar_prov "$PROV_TMP/chaves-ordem-nova.json" "Outro Projeto" "$PROV_TMP/estado-sem-chaves"
senha_outro="$(senha_do_estado "$PROV_TMP/estado-sem-chaves")"
if [ "$prov_rc" -eq 0 ] && [ -n "$senha_outro" ] && [ "$senha_outro" != "$senha_antes" ]; then
  printf '  ✓ outro projeto no mesmo arquivo gera outra senha (não repete credencial)\n'
else
  printf '  ✗ outro projeto reaproveitou a senha do anterior\n'; fail=1
fi

# (8) SUPABASE_DB_PASS imposta: a válida é a que entra na connection string; a que
#     tem caractere de URL (@, :) morre avisando POR QUE — ela entra crua, sem
#     percent-encoding, e o erro só apareceria no psql do passo 6, com cara de
#     problema de rede.
rodar_prov "$PROV_TMP/chaves-ordem-nova.json" "Projeto de Teste" "$PROV_TMP/estado-imposta" "senha-imposta-1"
if [ "$prov_rc" -eq 0 ] && url_do_estado "senha-imposta-1" "$PROV_TMP/out"; then
  printf '  ✓ SUPABASE_DB_PASS imposta é a que vai para a connection string\n'
else
  printf '  ✗ SUPABASE_DB_PASS imposta não chegou à connection string\n'; fail=1
fi
rodar_prov "$PROV_TMP/chaves-ordem-nova.json" "Projeto de Teste" "$PROV_TMP/estado-imposta2" "senha@com@arroba"
if [ "$prov_rc" -ne 0 ] && grep -qF 'partiria o host' "$PROV_TMP/err"; then
  printf '  ✓ SUPABASE_DB_PASS com caractere que quebra a URL morre explicando\n'
else
  printf '  ✗ SUPABASE_DB_PASS inválida passou (rc=%s)\n' "$prov_rc"; fail=1
fi

echo "e-mails de acesso: marca-emails.sh"
# POR QUE ESTE BLOCO EXISTE: o e-mail de confirmação de conta é o PRIMEIRO
# artefato que um cliente do revendedor recebe, e ele é montado por um processo
# de TERCEIRO (o GoTrue). Nenhum teste do app o alcança — o único jeito de
# vigiar isso é exercitar o script que empurra o texto.
#
# Os casos abaixo cobrem tudo o que dá para provar SEM rede: renderização,
# escape, e as três saídas que não podem derrubar a instalação. O caminho com
# rede (PATCH + releitura) foi medido à mão contra a Management API em
# 2026-08-14 e está declarado no cabeçalho do script.
ME_TMP="$(mktemp -d)"

# (1) Sem token, sai 0 e ENSINA o passo manual. Este é o caso comum: quem cria
#     o projeto no painel e cola as 4 credenciais nunca teve token nenhum.
saida_me="$(SUPABASE_ACCESS_TOKEN= bash ./marca-emails.sh --env /dev/null 2>&1)"; rc_me=$?
if [ $rc_me -ne 0 ]; then
  printf '  ✗ sem token o script saiu %s — ele NÃO pode derrubar o install.sh\n' "$rc_me"; fail=1
else
  printf '  ✓ sem token: sai 0 (a instalação continua)\n'
fi
if grep -q 'SUPABASE_ACCESS_TOKEN' <<<"$saida_me"; then
  printf '  ✓ sem token: diz qual é a chave que falta\n'
else
  printf '  ✗ sem token: a mensagem não nomeia SUPABASE_ACCESS_TOKEN\n'; fail=1
fi
# O passo manual tem de ensinar `&`. Foi um `?` nesta mesma receita (na doc de
# deploy) que gravou o link quebrado no projeto de produção.
if grep -q '{{ .RedirectTo }}&token_hash' <<<"$saida_me"; then
  printf '  ✓ sem token: o passo manual ensina o separador & (nunca ?)\n'
else
  printf '  ✗ sem token: o passo manual não mostra o link com &\n'; fail=1
fi

# (2) Supabase PRÓPRIO (self-hosted) não tem Management API: com token e tudo,
#     o certo é ensinar o caminho do GoTrue, não tentar um PATCH que não existe.
saida_me="$(SUPABASE_ACCESS_TOKEN=sbp_de_teste NEXT_PUBLIC_SUPABASE_URL=https://supabase.meucliente.com.br \
            bash ./marca-emails.sh --env /dev/null 2>&1)"; rc_me=$?
if [ $rc_me -eq 0 ] && grep -q 'GOTRUE_MAILER_TEMPLATES' <<<"$saida_me"; then
  printf '  ✓ Supabase próprio: sai 0 e manda para o caminho do GoTrue\n'
else
  printf '  ✗ Supabase próprio: rc=%s, mensagem sem GOTRUE_MAILER_TEMPLATES\n' "$rc_me"; fail=1
fi

# (2b) CONTRATO, e não é preferência de estilo: `GOTRUE_MAILER_TEMPLATES_*` só
#      aceita URL http(s). O GoTrue COLA no fim do SITE_URL tudo o que não
#      começa com `http` e busca por HTTP (supabase/auth v2.196.0,
#      internal/mailer/templatemailer/template.go:456) — então um caminho de
#      arquivo não dá erro: ele faz o GoTrue pedir `https://DOMINIO/opt/...`,
#      receber o HTML da tela de login e mandar ISSO na caixa de entrada.
#      Aconteceu numa instalação real em 2026-09-09 e o Gmail marcou como
#      phishing. Varremos o kit inteiro porque três scripts imprimem estas
#      linhas hoje (install.sh, marca-emails.sh, healthcheck.sh) e o quarto que
#      aparecer não vai lembrar deste parágrafo.
fora_do_contrato="$(grep -rhoE 'GOTRUE_MAILER_TEMPLATES_[A-Z]+=[^ "'"'"']*' ./*.sh \
                    | grep -vE '=(https?://|\$\{[A-Za-z_]+:-https?://)' || true)"
if [ -z "$fora_do_contrato" ]; then
  printf '  ✓ todo GOTRUE_MAILER_TEMPLATES_* que o kit imprime é URL http(s)\n'
else
  printf '  ✗ o kit imprime GOTRUE_MAILER_TEMPLATES_* que NÃO é URL http(s):\n'
  printf '%s\n' "$fora_do_contrato" | sed 's/^/      /'
  fail=1
fi

# (2c) VACUIDADE do healthcheck: ele decide "o app serve o molde certo"
#      procurando `token_hash={{ .TokenHash }}` na resposta da rota. Se o
#      gerador do molde parar de emitir essa string, a sonda passa a responder
#      "versão anterior à correção" para TODA instalação — inclusive as
#      corretas —, e ninguém percebe, porque o aviso é plausível. Este caso
#      amarra os dois lados.
assinatura='token_hash={{ .TokenHash }}'
if grep -qF "$assinatura" ./healthcheck.sh \
   && grep -qF "$assinatura" ../lib/email/templates/acesso-gotrue.ts; then
  printf '  ✓ a sonda do healthcheck procura a assinatura que o molde emite\n'
else
  printf '  ✗ healthcheck e lib/email/templates/acesso-gotrue.ts discordam da assinatura\n'; fail=1
fi

# (3) VACUIDADE: os modelos no disco precisam TER o placeholder, senão o caso
#     (4) compararia a ausência de marca com a ausência de marca e passaria.
for modelo in ../supabase/templates/confirmation.html ../supabase/templates/recovery.html; do
  if grep -q '__APP_NAME__' "$modelo"; then
    printf '  ✓ %s tem __APP_NAME__ para substituir\n' "$(basename "$modelo")"
  else
    printf '  ✗ %s NÃO tem __APP_NAME__ — a substituição abaixo não prova nada\n' "$(basename "$modelo")"; fail=1
  fi
done

# (4) Renderização com um nome HOSTIL. `&` no lado direito de um `sed` (ou de um
#     `${x//p/r}` no bash 5.2) vale como "o trecho casado" — medido: `Loja
#     <b>Top</b> & Cia` saía `Loja <lt;b>gt;Top…`. E `<b>` cru injetaria markup
#     no corpo do e-mail de todo cliente do revendedor.
SUPABASE_ACCESS_TOKEN= APP_NAME='Loja <b>Top</b> & Cia' APP_ACCENT_HEX='#f2c94c' \
  bash ./marca-emails.sh --env /dev/null --render-em "$ME_TMP/render" >/dev/null 2>&1
rend="$ME_TMP/render/confirmation.html"
if [ ! -f "$rend" ]; then
  printf '  ✗ --render-em não escreveu confirmation.html\n'; fail=1
else
  if grep -q '__APP_NAME__\|__ACCENT__\|__ACCENT_FG__' "$rend"; then
    printf '  ✗ sobrou placeholder no HTML renderizado: %s\n' "$(grep -o '__[A-Z_]*__' "$rend" | sort -u | tr '\n' ' ')"; fail=1
  else
    printf '  ✓ nenhum placeholder sobrou no HTML renderizado\n'
  fi
  if grep -qF 'Loja &lt;b&gt;Top&lt;/b&gt; &amp; Cia' "$rend"; then
    printf '  ✓ o nome da marca sai escapado (nada de markup injetado no e-mail)\n'
  else
    printf '  ✗ o nome da marca NÃO saiu escapado: %s\n' "$(grep -o 'Sua conta no [^.]*' "$rend" | head -1)"; fail=1
  fi
  # Amarelo é claro: texto branco em cima seria ilegível. É o caso exato que o
  # `#ffffff` fixo produzia — e é a marca que um revendedor cola sem avisar.
  if grep -q 'color: #171f15' "$rend"; then
    printf '  ✓ accent claro (#f2c94c) escolhe texto ESCURO\n'
  else
    printf '  ✗ accent claro não escolheu texto escuro: %s\n' "$(grep -o 'background: #f2c94c[^"]*' "$rend" | head -1)"; fail=1
  fi
  # A nota de manutenção do topo do modelo fala de placeholder e de --render-em:
  # é endereçada a quem edita o repositório, não ao cliente final.
  if grep -q 'MODELO — os' "$rend"; then
    printf '  ✗ a nota interna do modelo foi junto para dentro do e-mail\n'; fail=1
  else
    printf '  ✓ a nota interna do modelo fica fora do e-mail\n'
  fi
fi

# (5) O par claro/escuro: accent escuro tem de escolher BRANCO. Sem este caso,
#     um `frente_sobre` que devolvesse sempre "#171f15" passaria no caso (4).
SUPABASE_ACCESS_TOKEN= APP_NAME='Marca Escura' APP_ACCENT_HEX='#0b3d2e' \
  bash ./marca-emails.sh --env /dev/null --render-em "$ME_TMP/escuro" >/dev/null 2>&1
if grep -q 'color: #ffffff' "$ME_TMP/escuro/confirmation.html" 2>/dev/null; then
  printf '  ✓ accent escuro (#0b3d2e) escolhe texto BRANCO\n'
else
  printf '  ✗ accent escuro não escolheu texto branco\n'; fail=1
fi

# (6) Hex inválido no .env não pode virar CSS quebrado no e-mail: cai no accent
#     do produto, que é o mesmo piso de lib/branding/saida.ts.
SUPABASE_ACCESS_TOKEN= APP_NAME='Marca Torta' APP_ACCENT_HEX='verde-limão' \
  bash ./marca-emails.sh --env /dev/null --render-em "$ME_TMP/torto" >/dev/null 2>&1
if grep -q 'background: #506d48; background: #506d48' "$ME_TMP/torto/confirmation.html" 2>/dev/null; then
  printf '  ✓ APP_ACCENT_HEX inválido cai no accent do produto\n'
else
  printf '  ✗ APP_ACCENT_HEX inválido virou CSS inválido: %s\n' \
    "$(grep -o 'background: [^;]*;' "$ME_TMP/torto/confirmation.html" 2>/dev/null | head -2 | tr '\n' ' ')"; fail=1
fi

rm -rf "$ME_TMP"

# (7) O VALIDADOR da cor, no install.sh — a outra ponta dos casos (4)-(6).
#     `v_hex` é estreito de propósito: aceita SÓ `#` + 6 dígitos, que é a única
#     forma que o `case` de `marca-emails.sh:125` reconhece. O `ehHexValido` do app
#     (`lib/branding/rampa.ts:49`) aceita mais quatro (`#abc`, `abc`, `aabbcc`),
#     e deixá-las passar aqui produziria o pior desfecho: a cor do revendedor na
#     tela e o verde do produto no primeiro e-mail — split-brain que ninguém
#     percebe, porque cada metade parece certa sozinha.
ok "cor em hex de 6 dígitos"                pass   v_hex "#7a5cd6"
ok "cor vazia (Enter) — o campo é opcional" pass   v_hex ""
ok "nome de cor não é hex"                  reject v_hex "verde-limão" "6 dígitos"
ok "hex de 3 dígitos: o e-mail não o lê"    reject v_hex "#7a5"        "6 dígitos"

# (8) REGRESSÃO DO LAÇO. O caso de integração da VPS limpa já prova o
#     comportamento (a cor respondida volta pelo `load_env`); este aqui existe
#     para NOMEAR a linha que falta quando aquele reprova — "a cor não voltou"
#     não diz a quem lê que o buraco é a lista de `envq`.
if grep -qE '^[[:space:]]*envq APP_ACCENT_HEX' install.sh; then
  printf '  ✓ o install.sh grava APP_ACCENT_HEX no .env\n'
else
  printf '  ✗ o install.sh NÃO grava APP_ACCENT_HEX: perguntar sem gravar faz a pessoa\n'
  printf '     responder e perder a resposta na mesma execução (o bloco fecha com `} > .env`,\n'
  printf '     que trunca a partir da lista de envq).\n'; fail=1
fi

echo "proxy reverso: quem está com as portas 80/443"
# A versão anterior só sabia procurar Traefik. Qualquer outro proxy — inclusive o
# Caddy de OUTRO DeskcommCRM na mesma VPS — caía no ramo "portas livres", e a
# instalação seguia até a fase 4 para morrer com "Bind for 0.0.0.0:80 failed:
# port is already allocated". Medido numa VPS com produção rodando.
# dono_das_portas lê o que o `docker ps` imprime de verdade. Os casos com "->"
# vêm da coluna Ports real; o que decide é o lado ANTES da seta (a porta do
# HOST). A primeira versão disto olhava a porta INTERNA e errava dos dois lados.
dono_ok() {  # dono_ok <descrição> <esperado: nome|imagem ou vazio> <linhas do docker ps>
  local desc="$1" esperado="$2" linhas="$3" real
  real="$(printf '%s\n' "$linhas" | dono_das_portas || true)"
  if [ "$real" = "$esperado" ]; then printf '  ✓ %s\n' "$desc"
  else printf '  ✗ %s\n     deu:      [%s]\n     esperava: [%s]\n' "$desc" "$real" "$esperado"; fail=1; fi
}
dono_ok "proxy publicando 80 no host é encontrado" \
  'traefik|infra|traefik:v3.3' 'traefik|infra|traefik:v3.3|0.0.0.0:80->80/tcp, [::]:80->80/tcp'
dono_ok "app em 8080->80 NÃO é ocupante (80 do host livre)" \
  '' 'phpmyadmin|web|phpmyadmin:latest|0.0.0.0:8080->80/tcp'
dono_ok "proxy sem privilégio (80->8080) É ocupante" \
  'traefik|infra|traefik:v3' 'traefik|infra|traefik:v3|0.0.0.0:80->8080/tcp'
dono_ok "Caddy de outro Deskcomm é encontrado" \
  'outro-caddy-1|outro|caddy:2-alpine' 'outro-caddy-1|outro|caddy:2-alpine|0.0.0.0:80->80/tcp, 0.0.0.0:443->443/tcp'
dono_ok "contêiner sem porta publicada é ignorado" \
  '' 'worker|app|meu/worker|'
dono_ok "só 443 no host também conta" \
  'proxy|infra|nginx' 'proxy|infra|nginx|0.0.0.0:443->443/tcp'
# A varredura NÃO exclui mais ninguém: quem decide é o chamador, comparando o
# projeto. Excluir aqui produzia um "ocupado por ninguém" — bloqueio sem
# comando acionável — porque o teste de bind não tem como se auto-excluir.
dono_ok "contêiner desta instalação é IDENTIFICADO (com o projeto)" \
  'crm-caddy-1|meu-projeto|caddy:2-alpine' 'crm-caddy-1|meu-projeto|caddy:2-alpine|0.0.0.0:80->80/tcp'
# Sem label de compose, o campo do meio vem VAZIO — com IFS de tab ele colapsava
# e a imagem sumia, fazendo um Traefik de `docker run` virar intruso.
dono_ok "contêiner sem label de compose mantém a imagem" \
  'meu-traefik||traefik:v3.1' 'meu-traefik||traefik:v3.1|0.0.0.0:80->80/tcp'

echo "proxy reverso: é um Traefik?"
tk_ok() {  # tk_ok <descrição> <sim|nao> <imagem> <nome>
  local desc="$1" esperado="$2" real
  if eh_traefik "${3:-}" "${4:-}"; then real=sim; else real=nao; fi
  if [ "$real" = "$esperado" ]; then printf '  ✓ %s\n' "$desc"
  else printf '  ✗ %s  (deu %s, esperava %s)\n' "$desc" "$real" "$esperado"; fail=1; fi
}
tk_ok "imagem traefik"                   sim "traefik:v3.3"      "proxy-01"
tk_ok "nome com maiúsculas (TRAEFIK)"    sim "meureg/proxy:3"    "TRAEFIK-PROXY"
tk_ok "coolify-proxy é traefik na imagem" sim "traefik:v2.11"    "coolify-proxy"
tk_ok "caddy não é traefik"              nao "caddy:2-alpine"    "outro-caddy-1"
tk_ok "nginx não é traefik"              nao "nginxproxy/nginx"  "webproxy"

echo "proxy reverso: a decisão"
dec_ok() {  # dec_ok <descrição> <esperado> <ocupadas> <proj_dono> <proj_atual> <img> <nome> [árvore_dono] [árvore_atual]
  local desc="$1" esperado="$2" real
  real="$(decide_proxy "${3:-}" "${4:-}" "${5:-}" "${6:-}" "${7:-}" "${8:-}" "${9:-}")"
  if [ "$real" = "$esperado" ]; then printf '  ✓ %s\n' "$desc"
  else printf '  ✗ %s  (deu %s, esperava %s)\n' "$desc" "$real" "$esperado"; fail=1; fi
}
dec_ok "portas livres → nosso Caddy"        caddy    ""        ""          "crm" ""              ""
# ESTE é o caso que a revisão pegou: o teste de bind não tem como se
# auto-excluir, então numa re-execução as portas aparecem ocupadas — pelo nosso
# PRÓPRIO Caddy. Tratar isso como intruso bloqueia a instalação que o kit manda
# rodar de novo para corrigir uma resposta, e sem nem um comando acionável.
dec_ok "re-execução: portas com esta mesma instalação" caddy "80 e 443" "crm" "crm" "caddy:2-alpine" "crm-caddy-1"
dec_ok "Caddy de OUTRO Deskcomm → bloqueia" bloqueia "80 e 443" "outro"     "crm" "caddy:2-alpine" "outro-caddy-1"
# O fixture acima nomeia "outro Deskcomm" mas usa projeto DIFERENTE ("outro" vs
# "crm") — e é justamente o nome do projeto que NÃO difere no caso real: o
# projeto do compose é o basename da pasta, e toda cópia do repo se chama
# DeskcommCRM. Medido numa VPS de produção em 2026-08-24: a instalação de uma
# aula em /root/apagar7/DeskcommCRM viu o Caddy da produção em
# /root/DeskcommCRM com o MESMO projeto `deskcommcrm`, concluiu "é a
# re-execução" e subiu por cima — trocando o banco do CRM no ar sem um aviso.
# Quem distingue as duas é a ÁRVORE (label com.docker.compose.project.working_dir),
# não o nome.
dec_ok "cópia irmã: mesmo projeto, OUTRA árvore → bloqueia" \
  bloqueia "80 e 443" "deskcommcrm" "deskcommcrm" "caddy:2-alpine" "deskcommcrm-caddy-1" \
  "/root/DeskcommCRM" "/root/apagar7/DeskcommCRM"
# O outro lado da mesma moeda: re-execução DE VERDADE é mesma árvore, e tem de
# seguir passando (é o caminho que o kit manda usar para corrigir uma resposta).
dec_ok "re-execução real: mesmo projeto, MESMA árvore → segue" \
  caddy "80 e 443" "deskcommcrm" "deskcommcrm" "caddy:2-alpine" "deskcommcrm-caddy-1" \
  "/root/DeskcommCRM" "/root/DeskcommCRM"
# Contêiner sem o label de árvore (não foi o compose que criou, ou é antigo):
# não dá para afirmar que é cópia irmã, e fechar aqui quebraria re-execução
# legítima. Mantém o comportamento anterior — a varredura de portas continua
# sendo a rede que pega o resto.
dec_ok "sem árvore conhecida: mantém o comportamento anterior" \
  caddy "80 e 443" "deskcommcrm" "deskcommcrm" "caddy:2-alpine" "deskcommcrm-caddy-1" \
  "" "/root/apagar7/DeskcommCRM"
dec_ok "Traefik da hospedagem → por ele"    traefik  "80 e 443" "coolify"   "crm" "traefik:v3.3"   "coolify-proxy"
dec_ok "ocupante não identificado → bloqueia" bloqueia "80"     ""          "crm" ""              ""
dec_ok "projeto vazio não casa projeto vazio" bloqueia "80"     ""          ""    "nginx"         "web"

echo "proxy reverso: Traefik em MODO HOST (o caso da Hostinger, issue #139)"
# Os fixtures acima têm todos porta publicada, e por isso a suíte inteira passava
# sem nunca exercitar o proxy em modo host — o cenário que gerou a issue.
# Medido no docker 28.3.2: contêiner em `--network host` sai do `docker ps` com a
# coluna Ports VAZIA, inclusive quando subido com `-p 80:80` (o daemon avisa
# "Published ports are discarded when using host network mode"). Controle
# positivo: o mesmo nginx numa bridge com `-p 8080:80` sai com
# "0.0.0.0:8080->80/tcp". Logo, dono_das_portas NUNCA o encontra — é por isso que
# existe uma segunda varredura, sobre `docker ps --filter network=host`.
uni_ok() {  # uni_ok <descrição> <esperado: nome|projeto|imagem ou vazio> <linhas>
  local desc="$1" esperado="$2" linhas="$3" real
  real="$(printf '%s\n' "$linhas" | unico_traefik || true)"
  if [ "$real" = "$esperado" ]; then printf '  ✓ %s\n' "$desc"
  else printf '  ✗ %s\n     deu:      [%s]\n     esperava: [%s]\n' "$desc" "$real" "$esperado"; fail=1; fi
}
# Ports vazio é o dado REAL do modo host, não um campo esquecido no fixture.
uni_ok "Traefik em modo host (Ports vazio) é encontrado" \
  'traefik|hostinger|traefik:v3.3' 'traefik|hostinger|traefik:v3.3|'
uni_ok "entre outros contêineres em modo host, acha o Traefik" \
  'proxy-hostinger||traefik:v3' 'node-exporter||prom/node-exporter|
proxy-hostinger||traefik:v3|
netdata||netdata/netdata|'
# Fecha FECHADO no plural: com dois não dá para saber qual está com 80/443, e
# apontar para o errado publica um CRM que instala "com sucesso" e não responde.
uni_ok "dois Traefiks → não elege ninguém" \
  '' 'traefik-a||traefik:v3|
traefik-b||traefik:v2.11|'
uni_ok "nenhum Traefik → não elege ninguém" \
  '' 'nginx-host||nginx:alpine|'
uni_ok "lista vazia → não elege ninguém" '' ''

echo "proxy reverso: qual rede gravar em TRAEFIK_NETWORK"
# As duas conclusões são OPOSTAS e as duas foram, em algum momento, a única
# implementada. Bridge própria → a rede do PROXY (medido com Traefik v3.3: com o
# label na rede do projeto a requisição fica em HTTP 000). Modo host → uma bridge
# NOSSA (medido: contêiner em `--network host` alcança por IP um contêiner numa
# bridge separada, HTTP 200; e o compose recusa `external` apontando para a rede
# que ele mesmo criaria).
rt_ok() {  # rt_ok <descrição> <esperado> <netmode> <redes do contêiner> <bridge do projeto>
  local desc="$1" esperado="$2" real
  real="$(rede_do_traefik "${3:-}" "${4:-}" "${5:-}")"
  if [ "$real" = "$esperado" ]; then printf '  ✓ %s\n' "$desc"
  else printf '  ✗ %s  (deu [%s], esperava [%s])\n' "$desc" "$real" "$esperado"; fail=1; fi
}
# NetworkMode e Networks medidos no docker 28.3.2 (não inventados): rede custom
# devolve o nome dela nos dois campos; modo host devolve "host" nos dois.
rt_ok "Traefik em bridge própria → a rede DELE"  coolify    coolify    "coolify "        crm_proxy
rt_ok "Traefik na bridge default → bridge"       bridge     bridge     "bridge "         crm_proxy
rt_ok "Traefik em 2 redes com a coolify → coolify" coolify    coolify    "coolify web "    crm_proxy
# O docker devolve as redes em ORDEM ALFABÉTICA (o template percorre um mapa), e
# "a primeira" era a rede que vence o sorteio do alfabeto, não a que o painel usa
# para os sites. Medido numa VPS com Coolify: com uma rede "aaa-simulado"
# pendurada no coolify-proxy, a descoberta devolveu aaa-simulado.
rt_ok "2 redes, coolify NÃO é a primeira → coolify" coolify coolify   "aaa-simulado coolify " crm_proxy
# Sem a coolify entre elas não há como saber qual é a do proxy: vazio, e quem
# chama recusa mandando declarar TRAEFIK_NETWORK. Chutar pode ligar o CRM à rede
# de outro projeto, ou a uma rede `internal` que derruba o `up -d`.
rt_ok "2 redes sem a coolify → não escolhe (vazio)" ''      rede-a     "rede-a rede-b "  crm_proxy
# ESTE é o defeito da issue #139: em modo host `.NetworkSettings.Networks` devolve
# a string "host", que é uma rede de driver `host` — gravá-la em TRAEFIK_NETWORK
# mata o `up -d` com "network host declared as external, but could not be found".
rt_ok "modo host NÃO grava a pseudo-rede 'host'" crm_proxy  host       "host "           crm_proxy

echo "proxy reverso: como o Traefik da hospedagem chama as portas 80 e 443"
# `web`/`websecure` é convenção da documentação, não regra. O EasyPanel usa
# `http`/`https`, e o Traefik ignora em SILÊNCIO um label que aponte para um
# entrypoint inexistente: nenhum erro no log, a rota nunca nasce, o domínio cai
# no 404 do painel. Medido numa VPS com EasyPanel — 6 contêineres no ar,
# /api/v1/health saudável por dentro, site mudo por fora.
ep_ok() {  # ep_ok <descrição> <esperado: "<http> <https>"> <env e args do contêiner>
  local desc="$1" esperado="$2" real
  real="$(entrypoints_do_traefik "${3:-}")"
  if [ "$real" = "$esperado" ]; then printf '  ✓ %s\n' "$desc"
  else printf '  ✗ %s  (deu [%s], esperava [%s])\n' "$desc" "$real" "$esperado"; fail=1; fi
}
# Env copiado do contêiner easypanel-traefik de uma VPS real.
ep_ok "EasyPanel (env, http/https)" "http https" 'TRAEFIK_ENTRYPOINTS_HTTP_ADDRESS=:80
TRAEFIK_ENTRYPOINTS_HTTPS_ADDRESS=:443
TRAEFIK_PROVIDERS_DOCKER=true'
# A grafia da documentação, que é como sobe quem segue o traefik.io.
ep_ok "flags clássicas (web/websecure)" "web websecure" '--entrypoints.web.address=:80
--entrypoints.websecure.address=:443'
# camelCase é aceito pelo Traefik e aparece em tutorial antigo.
ep_ok "flag em camelCase" "web websecure" '--entryPoints.web.address=:80
--entryPoints.websecure.address=:443'
# Endereço com IP: a porta continua sendo o que decide.
ep_ok "address com IP explícito" "http https" '--entrypoints.http.address=0.0.0.0:80
--entrypoints.https.address=0.0.0.0:443'
# Nada reconhecido → vazio, e quem chama fica com o default. Sem isto, um Traefik
# configurado por arquivo (que o inspect não vê) apagaria os nomes que funcionam.
ep_ok "sem entrypoint declarado → vazio" " " 'TRAEFIK_PROVIDERS_DOCKER=true'
# Só HTTPS declarado: o :443 é o que decide a rota do site, e o :80 fica no default.
ep_ok "só o :443 declarado" " https" '--entrypoints.https.address=:443'
# Entrypoint de outra coisa (métricas, dashboard) não vira o do site.
ep_ok "porta alheia não vira entrypoint do site" "http https" '--entrypoints.metrics.address=:8082
--entrypoints.http.address=:80
--entrypoints.https.address=:443'

echo "proxy reverso: a rede externa existe e serve?"
vr_ok() {  # vr_ok <descrição> <esperado> <driver encontrado> <rede> <bridge do projeto> [attachable]
  local desc="$1" esperado="$2" real
  # O attachable só é passado quando o caso o declara, e isso NÃO é firula de
  # assinatura: a chamada de 3 argumentos é o call site de antes do Swarm, e ela
  # tem de continuar recusando overlay. Passar "" sempre apagaria essa medição em
  # silêncio — a função trata ausente e vazio igual, então os dois casos ficariam
  # verdes pelo mesmo caminho e o de compatibilidade deixaria de existir.
  if [ $# -ge 6 ]; then real="$(veredito_rede_do_proxy "${3:-}" "${4:-}" "${5:-}" "$6")"
  else                  real="$(veredito_rede_do_proxy "${3:-}" "${4:-}" "${5:-}")"; fi
  if [ "$real" = "$esperado" ]; then printf '  ✓ %s\n' "$desc"
  else printf '  ✗ %s  (deu %s, esperava %s)\n' "$desc" "$real" "$esperado"; fail=1; fi
}
vr_ok "bridge existente → segue"                  ok            bridge  coolify    crm_proxy
# Sem este caso a instalação NOVA em modo host morre: a bridge do projeto ainda
# não existe (quem a cria é este instalador), e recusar aqui só deixaria instalar
# quem já tivesse instalado antes.
vr_ok "a bridge do PROJETO ainda não existe → cria" criar       ""      crm_proxy  crm_proxy
vr_ok "rede de outro que não existe → morre"      inexistente   ""      coolify    crm_proxy
# TRAEFIK_NETWORK=host escrito à mão: existe, mas não aceita contêiner de bridge.
vr_ok "driver host → morre"                       driver_errado host    host       crm_proxy
# Chamada com 3 argumentos DE PROPÓSITO: é o call site de antes do attachable.
# Sem este caso, apagar o `att` de garantir_rede_do_proxy (deixando a função
# intacta e o símbolo presente) não seria pego por teste nenhum.
vr_ok "driver overlay, chamada de 3 args → morre" driver_errado overlay traefik    crm_proxy
# Sem bridge do projeto conhecida (chamada defensiva), ausência volta a ser morte.
vr_ok "sem rede nossa declarada → não inventa"    inexistente   ""      crm_proxy  ""

# ── Overlay do Swarm ────────────────────────────────────────────────────────
# Numa VPS com Docker Swarm o Traefik vive numa overlay, e a recusa por driver
# matava a instalação com "ponha a bridge certa em TRAEFIK_NETWORK" — instrução
# impossível de seguir, porque ali bridge do Traefik não existe. O que separa a
# overlay que SERVE da que não serve é o --attachable: sem ele um contêiner de
# compose comum não entra na rede e o `up -d` morre em "could not attach to
# network". Por isso o veredito lê os DOIS campos, nunca só o driver.
#
# Os valores abaixo são o que `docker network inspect -f '{{.Attachable}}'`
# imprime DE VERDADE (medido no docker 28.3.2): `true` ou `false`, minúsculo e
# sem aspas, e VAZIO quando a rede não existe (aí o inspect sai != 0). Um teste
# escrito com "True" ou "1" guardaria um formato que o Docker não emite.
vr_ok "overlay attachable → serve como bridge"     ok            overlay traefik crm_proxy true
vr_ok "overlay SEM attachable → morre"             driver_errado overlay traefik crm_proxy false
# Vazio é a resposta de quem não sabe, não um "pode entrar". Tratar ausência de
# resposta como permissão é exatamente o falhar-em-verde que este arquivo existe
# para impedir.
vr_ok "overlay com attachable vazio → morre"       driver_errado overlay traefik crm_proxy ""
# O attachable NÃO pode virar critério único: a bridge default do Docker e as que
# os painéis criam reportam Attachable=false (medido no docker 28.3.2, inclusive
# na rede `bridge`). Exigi-lo de todo mundo quebraria toda instalação com Traefik
# em bridge que hoje funciona — que é a maioria.
vr_ok "bridge com attachable=false segue ok"       ok            bridge  coolify crm_proxy false
# E o driver continua mandando: attachable=true numa rede `host` não muda que
# contêiner de bridge não entra nela.
vr_ok "host com attachable=true continua morrendo" driver_errado host    host    crm_proxy true

echo "proxy reverso: o CALL SITE pergunta o attachable ao Docker"
# Guardar a função não guarda a correção. Apagar o `att=` e o 4º argumento de
# `garantir_rede_do_proxy` deixa `veredito_rede_do_proxy` intacta, o símbolo
# presente e todo grep verde — e a VPS com Swarm volta a morrer, no update.sh
# que o agent.sh roda sozinho a cada 5 minutos, sem ninguém lendo a tela. É o
# call site que precisa de rede, e aqui o _common.sh roda de verdade contra um
# `docker` dublê que responde como um Swarm responderia.
rede_e2e() {  # rede_e2e <descrição> <segue|morre> <driver> <attachable>
  local desc="$1" esperado="$2" drv="$3" att="$4" dir real perguntou kit="$PWD"
  dir="$(mktemp -d)"; mkdir -p "$dir/bin"
  cat > "$dir/bin/docker" <<STUB
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$dir/chamadas.log"
if [ "\$1" = network ] && [ "\$2" = inspect ]; then
  case "\$*" in
    *Driver*)     printf '$drv\n'; exit 0 ;;
    *Attachable*) printf '$att\n'; exit 0 ;;
  esac
fi
exit 0
STUB
  chmod +x "$dir/bin/docker"
  # O kit é capturado ANTES do cd: dentro do subshell o \$PWD já é o temporário,
  # e o _common.sh não seria encontrado — o teste "morreria" por não achar o
  # arquivo, indistinguível de uma recusa legítima.
  if (cd "$dir" && env PATH="$dir/bin:$PATH" REVERSE_PROXY=traefik \
        TRAEFIK_NETWORK=traefik PROJECT_DIR="$dir" \
        bash -c '. "$1/_common.sh"; garantir_rede_do_proxy' _ "$kit") >/dev/null 2>&1
  then real=segue; else real=morre; fi
  # Vacuidade: "segue" só significa alguma coisa se o call site TIVER perguntado
  # o attachable ao Docker. Sem esta checagem, um call site que parasse de
  # perguntar — e um veredito que aceitasse overlay de olhos fechados — passaria
  # com a mesma cara de aprovado.
  perguntou=nao
  grep -q 'Attachable' "$dir/chamadas.log" 2>/dev/null && perguntou=sim
  rm -rf "$dir"
  if [ "$perguntou" != sim ]; then
    printf '  ✗ %s  (o call site não perguntou o attachable ao Docker)\n' "$desc"; fail=1
  elif [ "$real" = "$esperado" ]; then printf '  ✓ %s\n' "$desc"
  else printf '  ✗ %s  (deu %s, esperava %s)\n' "$desc" "$real" "$esperado"; fail=1; fi
}
rede_e2e "overlay attachable: install/update seguem" segue overlay true
rede_e2e "overlay sem attachable: morre explicando"  morre overlay false

echo "proxy reverso: NPM (Nginx Proxy Manager)"
# NPM nunca é auto-detectado (ao contrário do Traefik, ele não fala por labels) —
# é sempre REVERSE_PROXY=npm escrito à mão no .env. O que precisa de prova é o
# CALL SITE: dc()/dc_files() entram o override certo, e garantir_rede_do_proxy
# não deixa o `up -d` morrer no erro opaco do compose quando a rede do NPM sumiu
# (prune, down -v) — o mesmo risco que o Traefik já tinha, e o update.sh roda
# sozinho pelo agent.sh, sem ninguém lendo a tela.
if REVERSE_PROXY=npm dc_files | grep -q 'docker-compose.npm.yml'; then
  printf '  ✓ dc_files() entra o docker-compose.npm.yml com REVERSE_PROXY=npm\n'
else
  printf '  ✗ dc_files() não entrou o docker-compose.npm.yml com REVERSE_PROXY=npm (deu: %s)\n' \
    "$(REVERSE_PROXY=npm dc_files)"; fail=1
fi
if REVERSE_PROXY=caddy dc_files | grep -q 'docker-compose.npm.yml'; then
  printf '  ✗ dc_files() entrou o docker-compose.npm.yml SEM REVERSE_PROXY=npm (vacuidade)\n'; fail=1
else
  printf '  ✓ REVERSE_PROXY=caddy (default): dc_files() não menciona o override do NPM\n'
fi

npm_rede_e2e() {  # npm_rede_e2e <descrição> <segue|morre> <rede existe: 0 ok, 1 sumiu>
  local desc="$1" esperado="$2" existe="$3" dir real kit="$PWD"
  dir="$(mktemp -d)"; mkdir -p "$dir/bin"
  cat > "$dir/bin/docker" <<STUB
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$dir/chamadas.log"
[ "\$1" = network ] && [ "\$2" = inspect ] && exit $existe
exit 0
STUB
  chmod +x "$dir/bin/docker"
  if (cd "$dir" && env PATH="$dir/bin:$PATH" REVERSE_PROXY=npm PROJECT_DIR="$dir" \
        bash -c '. "$1/_common.sh"; garantir_rede_do_proxy' _ "$kit") >/dev/null 2>&1
  then real=segue; else real=morre; fi
  rm -rf "$dir"
  if [ "$real" = "$esperado" ]; then printf '  ✓ %s\n' "$desc"
  else printf '  ✗ %s  (deu %s, esperava %s)\n' "$desc" "$real" "$esperado"; fail=1; fi
}
npm_rede_e2e "rede do NPM presente: install/update seguem"        segue 0
npm_rede_e2e "rede do NPM sumiu (prune/down -v): morre explicando" morre 1

echo "proxy reverso: Cloudflare Tunnel (atrás de NAT)"
# Como o NPM, o cloudflared é sempre declarado à mão no .env — não há nada para
# detectar. O que se prova é o CALL SITE (dc()/dc_files() entram o override) e
# que garantir_rede_do_proxy NÃO exige rede externa: o cloudflared sobe na rede
# interna do próprio compose.
if REVERSE_PROXY=cloudflared dc_files | grep -q 'docker-compose.cloudflared.yml'; then
  printf '  ✓ dc_files() entra o docker-compose.cloudflared.yml com REVERSE_PROXY=cloudflared\n'
else
  printf '  ✗ dc_files() não entrou o docker-compose.cloudflared.yml (deu: %s)\n' \
    "$(REVERSE_PROXY=cloudflared dc_files)"; fail=1
fi
if REVERSE_PROXY=caddy dc_files | grep -q 'docker-compose.cloudflared.yml'; then
  printf '  ✗ dc_files() entrou o override do Cloudflare SEM REVERSE_PROXY=cloudflared (vacuidade)\n'; fail=1
else
  printf '  ✓ REVERSE_PROXY=caddy (default): dc_files() não menciona o override do Cloudflare\n'
fi
# garantir_rede_do_proxy com cloudflared não pode nem olhar rede externa: não há
# nenhuma. O dublê responde "inexistente" para qualquer inspect — se a função
# tentasse conferir, morreria pedindo TRAEFIK_NETWORK.
_cloudflared_rede() {  # → segue | morre
  local dir real kit="$PWD"
  dir="$(mktemp -d)"; mkdir -p "$dir/bin"
  cat > "$dir/bin/docker" <<STUB
#!/usr/bin/env bash
exit 1
STUB
  chmod +x "$dir/bin/docker"
  if (cd "$dir" && env PATH="$dir/bin:$PATH" REVERSE_PROXY=cloudflared PROJECT_DIR="$dir" \
        bash -c '. "$1/_common.sh"; garantir_rede_do_proxy' _ "$kit") >/dev/null 2>&1
  then real=segue; else real=morre; fi
  rm -rf "$dir"
  printf '%s' "$real"
}
if [ "$(_cloudflared_rede)" = segue ]; then
  printf '  ✓ cloudflared não exige rede externa: garantir_rede_do_proxy segue sem tocar o Docker\n'
else
  printf '  ✗ cloudflared tentou conferir rede externa e morreu (não usa nenhuma)\n'; fail=1
fi

echo "proxy reverso: quanta confiança a eleição merece"
# A eleição por porta publicada traz a evidência (a coluna Ports diz ':80->'); a
# varredura por modo host não traz nenhuma — em modo host a coluna é vazia para
# TODOS, então ela só sabe dizer "há um único Traefik em modo host aqui".
cf_ok() {  # cf_ok <descrição> <esperado> <veio da varredura host> <noninteractive>
  local desc="$1" esperado="$2" real
  real="$(confianca_no_dono_das_portas "${3:-}" "${4:-}")"
  if [ "$real" = "$esperado" ]; then printf '  ✓ %s\n' "$desc"
  else printf '  ✗ %s  (deu %s, esperava %s)\n' "$desc" "$real" "$esperado"; fail=1; fi
}
cf_ok "dono pela coluna Ports → segue (tem prova)"          segue    0 0
cf_ok "dono pela coluna Ports, --yes → segue"               segue    0 1
cf_ok "eleito pela varredura host, interativo → pergunta"   pergunta 1 0
cf_ok "eleito pela varredura host, --yes → recusa"          recusa   1 1

# ── Fixture de VPS: os scripts do kit rodam DE VERDADE contra dublês ────────
# Os blocos de unidade acima guardam as FUNÇÕES; os de integração abaixo guardam
# o CAMINHO INTEIRO, que é onde esta correção já falhou uma vez. O ramo do modo
# host chegou a ser escrito sendo INALCANÇÁVEL: dependia de `traefik_container`,
# atribuído só quando o dono das portas era identificado pela coluna Ports —
# vazia em modo host. As funções ficavam certas e a VPS continuava morrendo no
# painel "porta 80 já ocupada".
#
# São três VPS diferentes daqui pra frente, e o que muda entre elas é SÓ o dublê
# do `docker`. Curl, crontab e .env são os mesmos: uma cópia por cenário seria
# uma cópia para envelhecer sozinha.
#
# .env completo para o modo --yes: o que interessa aqui é o proxy, e as demais
# respostas só precisam passar pelos validadores. REVERSE_PROXY e TRAEFIK_NETWORK
# ficam de FORA — são justamente o que o instalador decide. É preciso reescrever
# a cada rodada: o próprio install.sh grava as duas de volta no .env, e a segunda
# rodada não estaria mais decidindo nada.
BASE_ENV="DOMAIN='crm.exemplo.com.br'
ACME_EMAIL='eu@exemplo.com.br'
NEXT_PUBLIC_SUPABASE_URL='https://abcdefghijklmnop.supabase.co'
NEXT_PUBLIC_SUPABASE_ANON_KEY='$(mkjwt anon abcdefghijklmnop)'
SUPABASE_SERVICE_ROLE_KEY='$(mkjwt service_role abcdefghijklmnop)'
SUPABASE_DB_URL='postgresql://postgres.abcdefghijklmnop:senha@aws-1-sa-east-1.pooler.supabase.com:5432/postgres'
ANTHROPIC_API_KEY='sk-ant-teste'
OWNER_EMAIL='eu@exemplo.com.br'
OWNER_PASSWORD='senha12345'"

# montar_vps <raiz> <pasta do projeto>   < corpo do dublê de `docker`
# Define VPS_RAIZ / VPS_PROJ / VPS_LOG para o `rodar` logo abaixo.
montar_vps() {
  local raiz="$1" pasta="$2"
  VPS_RAIZ="$raiz"; VPS_PROJ="$raiz/$pasta"; VPS_LOG="$raiz/docker.log"
  mkdir -p "$raiz/bin" "$VPS_PROJ"
  # `marca-emails.sh` entra porque o install.sh o INVOCA no fim (passo 7). Sem
  # ele no sandbox, aquele `bash` falhava, o `|| true` engolia, e todo cenário
  # media uma instalação em que o passo dos e-mails de acesso simplesmente não
  # aconteceu — o elo mais fácil de quebrar sem ninguém ver.
  # `manutencao.sh` e a pasta `manutencao/` entram pela MESMA razao, e a lista
  # acima nasceu curta duas vezes: o `update.sh` os carrega com `source` DURO, no
  # topo, igual ao `_common.sh`. Sem eles aqui, o script morre na LINHA 21 — antes
  # de qualquer mensagem — e todo cenario reporta "o update.sh nao chegou ao
  # banco / ao fim / ao up -d", que le como defeito do produto e e cenario faltando.
  cp install.sh update.sh backup.sh _common.sh _manifestos.sh _i18n.sh marca-emails.sh manutencao.sh "$raiz/"
  cp -R manutencao "$raiz/"
  : > "$VPS_PROJ/docker-compose.prod.yml"
  cat > "$raiz/bin/docker"
  # O corpo fornecido por cada cenário continua cuidando de compose/exec.
  # O wrapper só dublê o registry OCI que o preflight novo consulta.
  mv "$raiz/bin/docker" "$raiz/bin/docker-inner"
  cat > "$raiz/bin/docker" <<'STUBOCI'
#!/usr/bin/env bash
if [ "${1:-}" = buildx ] && [ "${2:-}" = imagetools ] && [ "${3:-}" = inspect ]; then
  case " $* " in
    *' --raw '*)
      if [ -n "${DUBLE_MANIFEST:-}" ]; then printf '%s' "$DUBLE_MANIFEST"
      else printf '%s' '{"schemaVersion":2,"manifests":[{"platform":{"os":"linux","architecture":"amd64"}},{"platform":{"os":"linux","architecture":"arm64"}}]}'
      fi ;;
    *) printf 'linux/amd64\nlinux/arm64\n' ;;
  esac
  exit 0
fi
exec "$(dirname "$0")/docker-inner" "$@"
STUBOCI
  chmod +x "$raiz/bin/docker-inner"
  # Só o v_supabase_url exige resposta online (000 reprova, e quem responde tem
  # de ser o GoTrue — o ramo `*auth/v1/verify*`); os outros toleram.
  #
  # O dublê fala DOIS protocolos porque o install.sh passou a sondar o GHCR
  # antes de pinar as imagens (`ghcr_status`/`trio_publicado` no _common.sh): o
  # endpoint de token devolve JSON, o de manifest devolve o código HTTP. Um
  # dublê que respondesse `200` para tudo faria o `sed` do token sair vazio, a
  # sonda devolver `000`, e a suíte passaria a exercitar o ramo de fallback
  # achando que exercita o normal — verde medindo outra coisa.
  #
  # `DUBLE_GHCR` permite ao teste escolher o cenário: vazio/`200` = as três
  # imagens publicadas; `403` = pacote privado; `404` = não existe.
  cat > "$raiz/bin/curl" <<'STUBCURL'
#!/usr/bin/env bash
case "$*" in
  *releases/latest*) printf '{"tag_name":"%s"}' "${DUBLE_RELEASE_TAG:-v1.66.1}" ;;
  *ghcr.io/token*) printf '{"token":"dublê"}' ;;
  *ghcr.io/v2/*)   printf '%s' "${DUBLE_GHCR:-200}" ;;
  # O v_supabase_url exige o GoTrue: o JSON de /auth/v1/verify sem parâmetros.
  *auth/v1/verify*) printf '{"msg":"Verify requires a verification type"}\n400' ;;
  *)               printf 200 ;;
esac
STUBCURL
  # O install.sh e o update.sh vão até o fim, e no fim eles AGENDAM CRON. Sem
  # dublê a suíte escreveria no crontab de quem a roda — apontando para um
  # diretório temporário que ela mesma apaga em seguida. Teste que suja a máquina
  # do desenvolvedor é defeito do teste; medido: 10 linhas órfãs no crontab do
  # mantenedor, uma delas um `curl` com Bearer batendo numa URL de exemplo a cada
  # minuto.
  #
  # O dublê imita o crontab de verdade em vez de engolir tudo. A versão anterior
  # era `cat >/dev/null` INCONDICIONAL, e isso TRAVAVA A SUÍTE PARA SEMPRE: o
  # _common.sh faz `crontab -l | grep -qF ...`, o `cat` do dublê ficava lendo o
  # stdin herdado do processo — num terminal, o tty, que nunca dá EOF — e o
  # `grep` do outro lado esperava um fim que não vinha. Medido: com stdin no tty,
  # morta a marteladas depois de 90s numa suíte que roda inteira em menos disso;
  # com `< /dev/null`, passava. Um dublê só pode consumir stdin onde o comando
  # real consumiria: `crontab -` e `crontab <arquivo>`, nunca `crontab -l`.
  cat > "$raiz/bin/crontab" <<'STUB'
#!/usr/bin/env bash
: "${CRONTAB_SANDBOX:?dublê de crontab sem sandbox — não vou tocar no crontab real}"
# Substituição ATÔMICA, como o crontab de verdade (escreve um temporário e
# renomeia sobre o spool). Sem isso o dublê mente num ponto que importa: o kit
# faz `crontab -l | ... | crontab -`, os dois lados do cano rodam ao mesmo tempo,
# e um `cat > arquivo` truncava o arquivo que o leitor ainda estava lendo. O
# merge recebia um crontab vazio e cada gravação apagava a linha da anterior —
# a suíte "isolava" bem e media pouco.
grava() { cat > "$CRONTAB_SANDBOX.novo" && mv "$CRONTAB_SANDBOX.novo" "$CRONTAB_SANDBOX"; }
case "${1:-}" in
  -l) [ -f "$CRONTAB_SANDBOX" ] || { printf 'no crontab for %s\n' "$(id -un)" >&2; exit 1; }
      cat "$CRONTAB_SANDBOX" ;;
  -r) rm -f "$CRONTAB_SANDBOX" ;;
  -)  grava ;;
  -*) ;;                                # flag que o kit não usa: nada a fazer
  *)  [ -n "${1:-}" ] && grava < "$1" ;;
esac
exit 0
STUB
  chmod +x "$raiz/bin/docker" "$raiz/bin/curl" "$raiz/bin/crontab"
  dublar_uname_amd64 "$raiz/bin"
}

# rodar <script> <flags> [linha extra do .env] [respostas do modo interativo]
#   → ecoa a saída sem ANSI, zerando o log do docker antes.
#
# Sem respostas o stdin é o DA SUÍTE, de propósito: um `< /dev/null` aqui
# esconderia a trava que o dublê de crontab acima existe para não ter (era
# `cat >/dev/null` incondicional, e num tty a suíte nunca terminava). Com
# respostas, lê de um arquivo — é o único jeito de exercitar uma PERGUNTA.
# `SUPABASE_ACCESS_TOKEN=` no `env`: o install.sh chama o marca-emails.sh, e um
# token EXPORTADO no shell de quem roda a suíte entraria no cenário sem ninguém
# pedir — o teste passaria a depender da máquina, e faria chamada de rede a
# partir de um .env de mentira. O cenário declara o próprio ambiente.
rodar() {
  local script="$1" flags="$2"
  local -a release_env=()
  [ "$script" = install.sh ] && release_env=(DESKCOMM_RELEASES_LATEST_URL=https://api.github.com/repos/exemplo/releases/latest)
  printf '%s\n%s\n' "$BASE_ENV" "${3-}" > "$VPS_PROJ/.env"
  : > "$VPS_LOG"
  if [ $# -ge 4 ]; then
    printf '%s' "$4" > "$VPS_RAIZ/respostas.txt"
    (cd "$VPS_PROJ" && env PATH="$VPS_RAIZ/bin:$PATH" DOCKER_LOG="$VPS_LOG" CRONTAB_SANDBOX="$CRONTAB_SANDBOX" \
      SUPABASE_ACCESS_TOKEN= "${release_env[@]}" \
      bash "$VPS_RAIZ/$script" $flags <"$VPS_RAIZ/respostas.txt" 2>&1 || true) | sed -E 's/\x1b\[[0-9;]*m//g'
  else
    (cd "$VPS_PROJ" && env PATH="$VPS_RAIZ/bin:$PATH" DOCKER_LOG="$VPS_LOG" CRONTAB_SANDBOX="$CRONTAB_SANDBOX" \
      SUPABASE_ACCESS_TOKEN= "${release_env[@]}" \
      bash "$VPS_RAIZ/$script" $flags 2>&1 || true) | sed -E 's/\x1b\[[0-9;]*m//g'
  fi
}
# Vacuidade, usada em toda rodada do install.sh: sem isto, um install.sh que
# morresse ANTES da detecção (dublê incompleto, refactor movendo o bloco)
# passaria — a ausência do painel de bloqueio seria lida como aprovação. O
# marcador é a MECÂNICA, não uma frase: o teste de bind é a porta de entrada.
chegou_na_deteccao() {
  grep -q -- '-p 80:80' "$VPS_LOG" && return 0
  printf '  ✗ o install.sh não chegou a testar a porta 80 — teste inconclusivo, não verde\n'
  printf '     causas: %s\n' "$(printf '%s\n' "${saida:-}" | grep -E '✖|Manifesto|Registro|WAHA_IMAGE|release' | head -5 | tr '\n' ' ')"
  return 1
}
# As RESPOSTAS do modo interativo, na ordem em que o instalador pergunta: o
# proxy (o que se testa aqui), depois os 7 campos que o BASE_ENV deixa vazios de
# propósito (APP_IMAGE, OPENAI_API_KEY, APP_NAME, APP_ACCENT_HEX, SUPPORT_EMAIL,
# RESEND_API_KEY, RESEND_FROM_EMAIL — todos com Enter), a tela de conferência,
# a telemetria e o aviso de DNS ('c' = seguir assim mesmo).
# As respostas que vêm DEPOIS da do proxy reverso, na ordem em que o install.sh
# as consome. É uma fila posicional: pergunta nova no meio do script desloca
# tudo daqui para baixo, e o sintoma NÃO aponta para cá — o cenário simplesmente
# não chega onde esperava e reprova com outro nome (medido: a pergunta de qual
# IA vai atender, em `install.sh:916`, derrubou o caso do TRAEFIK_NETWORK).
#
# O primeiro `\n` é o "Enter = padrão" de `escolher_provedor` (install.sh:916),
# que roda depois da pergunta do proxy (:768) e antes da entrevista (:975).
# Quem acrescentar pergunta interativa ao install.sh acrescenta a resposta aqui,
# na mesma posição relativa.
#
# Contagem de Enters antes do 'c', medida com
#   eval "$(grep -m1 '^RESTO_DAS_PERGUNTAS=' test-validators.sh)"
#   printf '%s' "${RESTO_DAS_PERGUNTAS%%c*}" | grep -c ''
# → era 9 antes de APP_ACCENT_HEX entrar em FIELDS, 10 depois dela, e é 11
#   desde que APP_LOCALE (o idioma da instalação) entrou logo após APP_NAME.
RESTO_DAS_PERGUNTAS=$'\n\n\n\n\n\n\n\n\n\n\n\nc\n'

# A posição da cor DENTRO da fila acima — SUPABASE_ACCESS_TOKEN + 1 provedor +
# APP_IMAGE + OPENAI + APP_NAME + APP_LOCALE e ela é a 7ª. Fica numa variável porque a fila com a cor RESPONDIDA
# (abaixo) é DERIVADA da de cima em vez de copiada: duas filas posicionais
# mantidas à mão desincronizam no primeiro campo novo, e aí uma passa e a outra
# reprova com um nome que não é o dela.
POSICAO_DA_COR=7
# O idioma vem logo antes da cor: SUPABASE_ACCESS_TOKEN + 1 provedor + APP_IMAGE
# + OPENAI + APP_NAME.
POSICAO_DO_IDIOMA=6
COR_DE_TESTE='#f2c94c'
# fila_com <fila> <posição> <valor> → a mesma fila, com uma resposta no lugar de
# um Enter. `awk` porque a substituição é por NÚMERO DE LINHA: um `sed s///`
# casaria a primeira linha vazia, que é outra pergunta.
fila_com() { printf '%s' "$1" | awk -v n="$2" -v v="$3" 'NR==n{print v; next} {print}'; }

echo "integração: instalação NOVA numa VPS LIMPA (o caminho do Caddy)"
# O caminho mais percorrido de todos — VPS crua, portas livres, o kit sobe o
# próprio Caddy — e o que menos aparecia aqui: os cenários de proxy externo são
# os interessantes, então a integração só cobria eles. Um caminho sem teste é um
# caminho onde um refactor de proxy quebra a instalação COMUM sem ninguém ver:
# `set -u` está ligado, e basta uma variável do bloco Traefik deixar de receber
# default para a VPS limpa morrer em "unbound variable" na hora de escrever o
# .env — com todas as asserções de Traefik verdes.
TMP3B="$(mktemp -d)"
(
  montar_vps "$TMP3B" "crmlimpa" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
# A ordem que importa ao par VAPID: o que o `.env` e o ambiente têm NA HORA do
# `up` — é o que o contêiner recebe. Número de linha no script não prova ordem.
case "$*" in *" up "*)
  v="$(sed -n 's/^VAPID_PUBLIC_KEY=//p' .env 2>/dev/null | tail -1 | tr -d "\"'")"
  printf 'vapid-no-up arquivo=%s ambiente=%s\n' "${#v}" "${#VAPID_PUBLIC_KEY}" >> "$DOCKER_LOG" ;;
esac
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
esac
# VPS crua: o bind de teste PASSA (ninguém nas portas) e não há contêiner nenhum.
exit 0
STUB
  saida="$(rodar install.sh --yes)"
  chegou_na_deteccao || exit 1
  if ! grep -qx 'REVERSE_PROXY="caddy"' "$VPS_PROJ/.env"; then
    printf '  ✗ a VPS limpa não escolheu o Caddy: %s\n' \
      "$(grep -E '^REVERSE_PROXY=' "$VPS_PROJ/.env" || echo '(ausente)')"; exit 1
  fi
  # O .env inteiro sai de um `{ … } > .env`: uma variável sem default aborta o
  # bloco no meio e o arquivo fica PELA METADE — REVERSE_PROXY (linha do começo)
  # presente, e nada do resto. Por isso a asserção olha a ÚLTIMA linha do bloco,
  # não a mensagem de erro: `set -u` fala na língua do shell de quem roda
  # ("unbound variable" aqui, "variável sem associação" num shell em pt-BR), e
  # teste preso a texto de sistema passa em silêncio na máquina errada.
  if ! grep -qE '^OWNER_PASSWORD="' "$VPS_PROJ/.env"; then
    printf '  ✗ o .env saiu pela metade (parou antes da última linha do bloco)\n'
    printf '     últimas chaves gravadas: %s\n' \
      "$(grep -oE '^[A-Z_]+=' "$VPS_PROJ/.env" | tail -3 | tr '\n' ' ')"; exit 1
  fi
  printf '  ✓ portas livres → Caddy, e o .env sai inteiro mesmo sem proxy externo\n'
  # O par VAPID nasce com a instalação (ADR-0006, D6), e já está no .env e no
  # ambiente quando o primeiro contêiner sobe.
  pub="$(valor_no_env "$VPS_PROJ/.env" VAPID_PUBLIC_KEY)"
  priv="$(valor_no_env "$VPS_PROJ/.env" VAPID_PRIVATE_KEY)"
  if [ "${#pub}" -ne 87 ] || [ "${#priv}" -ne 43 ]; then
    printf '  ✗ a instalação nova não criou o par VAPID (pública %s, privada %s caracteres; esperado 87 e 43)\n' "${#pub}" "${#priv}"; exit 1
  fi
  if ! grep -q '^vapid-no-up ' "$VPS_LOG"; then
    printf '  ✗ nenhum `up` passou pela sonda do par — cenário inconclusivo, não verde\n'; exit 1
  fi
  if grep '^vapid-no-up ' "$VPS_LOG" | grep -vq 'arquivo=87 ambiente=87$'; then
    printf '  ✗ algum `up` subiu antes de o par estar no .env e no ambiente:\n%s\n' "$(grep '^vapid-no-up ' "$VPS_LOG")"; exit 1
  fi
  printf '  ✓ o par VAPID nasce com a instalação (87/43) e já está lá em todo `up`\n'

  # `--yes` não pergunta nada, e campo sem default e sem `opcional` morre em
  # `die` — a linha acima já provaria isso pela metade (o .env sairia truncado).
  # O que ESTA asserção acrescenta é a diferença entre AUSENTE e DECLARADA E
  # VAZIA, que `valor_no_env` não enxerga: `lib/branding/resolve.ts:416` chama a
  # chave vazia de "estado de fábrica do install.sh" e trata a camada como
  # silenciosa sobre cor. Chave ausente é a mesma coisa para o resolvedor, mas
  # não para quem abre o .env procurando onde trocar a cor.
  if ! grep -qE '^APP_ACCENT_HEX=' "$VPS_PROJ/.env"; then
    printf '  ✗ em --yes o APP_ACCENT_HEX nem apareceu no .env (esperado: declarado e vazio)\n'; exit 1
  fi
  if [ -n "$(valor_no_env "$VPS_PROJ/.env" APP_ACCENT_HEX)" ]; then
    printf '  ✗ em --yes o APP_ACCENT_HEX veio com valor: [%s] — ninguém respondeu nada\n' \
      "$(valor_no_env "$VPS_PROJ/.env" APP_ACCENT_HEX)"; exit 1
  fi
  printf '  ✓ em --yes a cor sai DECLARADA e vazia (o "estado de fábrica" do resolve.ts)\n'

  # ── A regra de ouro da doutrina de packaging, no ponto onde ela vale ───────
  # Uma instalação nova gravava `APP_IMAGE=…:latest`, e `latest` aqui significa
  # TOPO DA MAIN (o canal segue a branch default), não a última
  # release. Duas instalações feitas em semanas diferentes rodavam código
  # diferente, ambas dizendo "estou no latest" — e a issue #184 chegou com o
  # ambiente descrito como "latest do dia 06/08/2026".
  #
  # Esta prova existe porque a anterior não pegava: sabotei o install.sh para
  # voltar a gravar `:latest` fixo e a suíte inteira passou verde. A regra mais
  # importante da doutrina não tinha gate nenhum.
  #
  # Nota: nesta fixture o remoto é um dublê sem tags, então `ultima_versao_publicada`
  # devolve vazio e o install cai — de propósito — no canal móvel. Por isso a
  # asserção não é "a tag é 1.2.3": é que as TRÊS imagens saem na MESMA
  # referência e com o pull_policy que combina com ela. É o invariante que
  # sobrevive aos dois caminhos, com rede e sem.
  img_app="$(valor_no_env "$VPS_PROJ/.env" APP_IMAGE)"
  tag_app="${img_app##*:}"
  for par in "WORKER_IMAGE:deskcomm-worker" "SCHEDULER_IMAGE:deskcomm-scheduler"; do
    chave="${par%%:*}"; repo="${par##*:}"
    if [ "$(valor_no_env "$VPS_PROJ/.env" "$chave")" != "${IMG_NS}/${repo}:${tag_app}" ]; then
      printf '  ✗ %s não acompanha a versão do app (%s): %s\n' "$chave" "$tag_app" \
        "$(grep -E "^${chave}=" "$VPS_PROJ/.env" || echo '(ausente)')"
      printf '     app numa versão e worker em outra é a matriz que ninguém testou.\n'; exit 1
    fi
  done
  case "$tag_app" in
    latest|main|stable) esperado="always" ;;
    *)                  esperado="missing" ;;
  esac
  for chave in APP_PULL_POLICY WORKER_PULL_POLICY SCHEDULER_PULL_POLICY; do
    if [ "$(valor_no_env "$VPS_PROJ/.env" "$chave")" != "$esperado" ]; then
      printf '  ✗ %s devia ser %s para a tag %s: %s\n' "$chave" "$esperado" "$tag_app" \
        "$(grep -E "^${chave}=" "$VPS_PROJ/.env" || echo '(ausente)')"; exit 1
    fi
  done
  printf '  ✓ as três imagens saem na MESMA referência (%s), com pull_policy=%s\n' "$tag_app" "$esperado"

  # O .env VENCE o compose — e é por isso que este bloco existe. O compose já
  # pinava o WAHA, e o install gravava `WAHA_IMAGE=devlikeapro/waha` (sem tag,
  # isto é `:latest`) por cima: o pin existia e não alcançava ninguém. Um gate
  # que olha só o compose dá verde para essa classe inteira de defeito, e foi
  # uma sabotagem que revelou o ponto cego.
  img_waha="$(grep -E '^WAHA_IMAGE=' "$VPS_PROJ/.env" | head -1 | cut -d= -f2- | tr -d "'\"")"
  ref_waha="${img_waha##*/}"
  case "$ref_waha" in
    *:*) tag_waha="${ref_waha##*:}" ;;
    *)   tag_waha="latest" ;;   # imagem sem ':' é :latest por definição do Docker
  esac
  if [ -z "$img_waha" ] || [ "$tag_waha" = "latest" ]; then
    printf '  ✗ WAHA gravado sem pin no .env: %s (tag resolvida: %s)\n' "${img_waha:-(ausente)}" "$tag_waha"
    printf '     sem tag = :latest, e o `dc pull` de cada update entrega ao cliente qualquer\n'
    printf '     versão que o upstream publicar — sem ninguém ter testado.\n'; exit 1
  fi
  printf '  ✓ o WAHA sai pinado no .env (%s), não em :latest\n' "$img_waha"

  # ── A cor da marca sai da ENTREVISTA e chega ao .env ───────────────────────
  # Este é o caso que prova o defeito que o épico da marca deixou aberto: o
  # revendedor punha o nome dele e recebia o VERDE DO PRODUTO em todo e-mail de
  # acesso, porque `install.sh` nunca perguntava nem gravava `APP_ACCENT_HEX`
  # (medido em `c8fc877d`: `grep -c APP_ACCENT_HEX install.sh` → 0).
  #
  # Tem de ser INTERATIVO, e num `.env` que NÃO traz a chave. Duas armadilhas do
  # próprio kit tornam qualquer atalho vacuoso:
  #   1. `ask_one` devolve na primeira linha se a variável já tem valor, e o
  #      `load_env .env` de `install.sh:757` roda ANTES da entrevista — semear o .env
  #      faria o teste passar sem a pergunta nunca existir;
  #   2. enquanto a chave esteve fora da lista de `envq`, ela também estava fora
  #      de `CONHECIDAS`, então um valor posto à mão voltava pelo laço de
  #      PRESERVAÇÃO — verde medindo a preservação, não a entrevista.
  # Com a entrevista respondendo e o .env nascendo sem a chave, o único caminho
  # que produz o valor de volta é `FIELDS` + `envq`, os dois.
  saida="$(rodar install.sh "" "" "$(fila_com "$RESTO_DAS_PERGUNTAS" "$POSICAO_DA_COR" "$COR_DE_TESTE")")"
  chegou_na_deteccao || exit 1
  cor_gravada="$(valor_no_env "$VPS_PROJ/.env" APP_ACCENT_HEX)"
  if [ "$cor_gravada" != "$COR_DE_TESTE" ]; then
    printf '  ✗ a cor respondida na entrevista não chegou ao .env: [%s]\n' "$cor_gravada"
    # As duas metades falham com a MESMA cara — medido sabotando cada uma: sem o
    # `envq` a resposta é colhida e descartada; sem o campo em `FIELDS` a
    # pergunta nem acontece e o `#f2c94c` cai no campo seguinte. Quem lê precisa
    # das duas pontas, senão conserta a que já estava certa.
    printf '     esperava [%s]. São dois pontos, e o sintoma é o mesmo nos dois:\n' "$COR_DE_TESTE"
    printf '       (a) o campo APP_ACCENT_HEX em FIELDS — sem ele a pergunta não existe;\n'
    printf '       (b) o `envq APP_ACCENT_HEX` no bloco que fecha com `} > .env` — ele TRUNCA\n'
    printf '           a partir da lista de envq, então responder sem gravar perde a resposta.\n'
    printf '     últimas chaves gravadas: %s\n' \
      "$(grep -oE '^[A-Z_]+=' "$VPS_PROJ/.env" | tail -5 | tr '\n' ' ')"; exit 1
  fi
  # Vacuidade da fila: se a pergunta da cor tivesse saído de FIELDS, a resposta
  # `#f2c94c` cairia no campo seguinte (SUPPORT_EMAIL, com v_email) e o
  # instalador rejeitaria — a fila inteira desanda a partir dali. Sem esta
  # asserção o caso acima ainda passaria pelo laço de preservação num .env que
  # alguém venha a semear.
  if [ "$(valor_no_env "$VPS_PROJ/.env" SUPPORT_EMAIL)" != "" ]; then
    printf '  ✗ a fila de respostas desandou: SUPPORT_EMAIL ficou [%s], devia estar vazio\n' \
      "$(valor_no_env "$VPS_PROJ/.env" SUPPORT_EMAIL)"; exit 1
  fi
  printf '  ✓ a cor respondida na entrevista (%s) chega ao .env, e a fila não desandou\n' "$COR_DE_TESTE"

  # ── O IDIOMA respondido na entrevista chega ao .env ───────────────────────
  # Mesmo desenho do caso da cor, e pela mesma razão: a pergunta existir em
  # FIELDS não prova que a resposta é GRAVADA — foi assim que `APP_ACCENT_HEX`
  # ficou meses sendo perguntado e descartado.
  #
  # A asserção é sobre o CÓDIGO (`es`), não sobre o "2" digitado: quem lê um
  # menu numerado responde o número, e quem lê o .env — o bootstrap, o SQL que
  # cria a organização, um operador conferindo — precisa do código. A conversão
  # acontece no install; se ela sumir, `APP_LOCALE=2` chega ao banco e o
  # resolvedor de idioma o descarta em silêncio, deixando tudo em português
  # depois de a pessoa ter escolhido espanhol.
  saida="$(rodar install.sh "" "" "$(fila_com "$RESTO_DAS_PERGUNTAS" "$POSICAO_DO_IDIOMA" 2)")"
  chegou_na_deteccao || exit 1
  idioma_gravado="$(valor_no_env "$VPS_PROJ/.env" APP_LOCALE)"
  if [ "$idioma_gravado" != "es" ]; then
    printf '  ✗ o idioma respondido na entrevista não chegou ao .env como código: [%s]\n' \
      "${idioma_gravado:-(ausente)}"
    printf '     esperava [es]. Três pontos produzem o mesmo sintoma:\n'
    printf '       (a) o campo APP_LOCALE em FIELDS — sem ele a pergunta não existe;\n'
    printf '       (b) o `envq APP_LOCALE` no bloco que fecha com `} > .env`;\n'
    printf '       (c) a conversão 1/2 → pt-BR/es logo antes do envq — sem ela grava "2".\n'
    exit 1
  fi
  printf '  ✓ o idioma respondido (2) chega ao .env como código (%s)\n' "$idioma_gravado"
) || fail=1
rm -rf "$TMP3B"

echo "integração: instalação em inglês — o terceiro idioma chega ao .env E ao banco (#755)"
# A tradução inglesa já existia no produto (`lib/i18n/registro.ts:101`, nível
# `telas_principais`, catálogo em `lib/i18n/traducoes/en.json`); o que faltava era
# o INSTALADOR aceitar `en` — nas DUAS pontas, que recusavam por caminhos
# diferentes e com a mesma frase de menu: a entrevista não aceitava a opção `3`
# (`v_locale`) e o `--yes` morria em `APP_LOCALE inválido` ao validar o `.env`.
# Medido antes do conserto: `install.sh --yes` com `APP_LOCALE=en` aborta em
# "✖ APP_LOCALE inválido: Escolha 1 (Português) ou 2 (Español)".
#
# As três rodadas (pt-BR, es, en) usam o MESMO molde de sandbox e o MESMO `.env`
# de partida; o que muda é uma linha. O diff no fim é o controle de que o idioma
# novo não mexeu em mais nada.
TMP_EN="$(mktemp -d)"
(
  # Um sandbox por idioma, e não três rodadas no mesmo: a segunda instalação no
  # mesmo diretório toma outro caminho (o schema já existe e ela reaplica o
  # baseline), então a terceira rodada mediria outra coisa — e o teste passaria a
  # depender da ORDEM das rodadas, que é o oposto de medir o idioma.
  sandbox_ingles() {  # sandbox_ingles <raiz> <pasta do projeto>
    montar_vps "$1" "$2" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
# O SQL do bootstrap entra por STDIN (`psql … <<SQL`), e o dublê de `docker` só
# veria o argv: sem guardar o stdin, não haveria como provar que o idioma chegou
# ao BANCO — a asserção pararia no `.env`. Só o ramo do `psql` consome stdin, de
# propósito: um `cat` incondicional comeria a fila de respostas das entrevistas.
case " $* " in
  *" psql "*) cat >> "${DOCKER_LOG}.stdin" ;;
  *)
    case "$1" in
      compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac ;;
    esac ;;
esac
exit 0
STUB
  }

  # Segredos FIXOS no `.env` semeado: o install.sh SORTEIA estes quando faltam
  # (`: "${INTERNAL_SECRET:=$(gen_hex)}"`, install.sh:1586-1603). Num teste cujo
  # controle é o `diff` do arquivo gerado, valor sorteado é ruído que parece
  # defeito — as três rodadas sairiam diferentes em treze chaves e o diff nunca
  # fecharia. Valor curto de propósito: o que se mede aqui é que eles chegam
  # iguais nas três rodadas, não o formato (nenhum deles é validado no install).
  # Chave sorteada NOVA no install.sh precisa entrar nesta lista — o diff do fim
  # diz qual. O par VAPID fica de fora porque quem o gera é o `completar_par_vapid`,
  # e as duas linhas dele são filtradas do diff.
  SEGREDOS_FIXOS='INTERNAL_SECRET=fixo-interno
INTERNAL_CRON_SECRET=fixo-cron
NUVEMSHOP_OAUTH_ENCRYPTION_KEY=fixo-nuvemshop
CPF_ENCRYPTION_KEY=fixo-cpf
AI_CRED_AES_KEY=fixo-ia
WAHA_BYO_ENCRYPTION_KEY=fixo-waha
IMPERSONATE_COOKIE_SECRET=fixo-impersonate
LGPD_SIGNING_KEY=fixo-lgpd
WAHA_HMAC_SECRET=fixo-hmac
SRH_TOKEN=fixo-srh
WAHA_API_KEY=fixo-waha-api
WACALLS_ADMIN_PASSWORD=fixo-wacalls
WACALLS_API_TOKEN=fixo-wacalls-token'

  instalar_em() {  # instalar_em <pt-BR|es|en|fr|uk> → o install.sh --yes, com aquele idioma no .env
    printf '%s\n%s\nAPP_LOCALE=%s\n' "$BASE_ENV" "$SEGREDOS_FIXOS" "$1" > "$VPS_PROJ/.env"
    : > "${VPS_LOG}.stdin"
    (cd "$VPS_PROJ" && env PATH="$VPS_RAIZ/bin:$PATH" DOCKER_LOG="$VPS_LOG" \
      CRONTAB_SANDBOX="$CRONTAB_SANDBOX" SUPABASE_ACCESS_TOKEN= \
      DESKCOMM_RELEASES_LATEST_URL=https://api.github.com/repos/exemplo/releases/latest \
      bash "$VPS_RAIZ/install.sh" --yes </dev/null 2>&1 || true) | sed -E 's/\x1b\[[0-9;]*m//g'
  }

  for idioma in pt-BR es en fr uk; do
    # Mesmo NOME de projeto em todos: o nome entra em chave derivada do diretório,
    # e o diff do fim tem de isolar o idioma, não o sandbox.
    sandbox_ingles "$TMP_EN/vps-$idioma" "crm"
    saida="$(instalar_em "$idioma")"
    # Sem a âncora do fim, um install que morresse antes passaria: a ausência do
    # idioma errado no .env não é prova de instalação que rodou.
    if ! grep -q 'Instalação concluída' <<<"$saida"; then
      printf '  ✗ a instalação em %s não chegou à tela final — cenário inconclusivo\n' "$idioma"
      printf '     última linha: %s\n' "$(printf '%s' "$saida" | grep -v '^$' | tail -1)"
      exit 1
    fi
    gravado="$(valor_no_env "$VPS_PROJ/.env" APP_LOCALE)"
    if [ "$gravado" != "$idioma" ]; then
      printf '  ✗ instalação em %s gravou APP_LOCALE=[%s] no .env\n' "$idioma" "${gravado:-(ausente)}"
      printf '     a normalização precisa usar a MESMA tabela do v_locale (codigo_do_idioma):\n'
      printf '     duas listas deixam o menu aceitar 3 e a gravação cair em pt-BR, sem erro.\n'
      exit 1
    fi
    cp "$VPS_PROJ/.env" "$TMP_EN/env-$idioma"
    cp "${VPS_LOG}.stdin" "$TMP_EN/sql-$idioma" 2>/dev/null || : > "$TMP_EN/sql-$idioma"
    printf '  ✓ instalação em %s: .env com APP_LOCALE=%s e tela final\n' "$idioma" "$gravado"
  done

  # O BANCO, e não só o arquivo: a organização nasce com o locale escolhido (é ela
  # que responde pelos convidados que ainda não existem), e o usuário dono também.
  if ! grep -q "'Minha Empresa','en'" "$TMP_EN/sql-en"; then
    printf '  ✗ o INSERT de organizations não levou o locale em inglês\n'
    printf '     SQL capturado: %s\n' "$(grep -m1 'values (' "$TMP_EN/sql-en" || echo '(nenhum)')"
    exit 1
  fi
  if ! grep -q "set locale = 'en'" "$TMP_EN/sql-en"; then
    printf '  ✗ a re-execução não leva o inglês para a organização que ainda está no padrão\n'
    exit 1
  fi
  printf '  ✓ o inglês chega ao banco: organizations.locale e o update da re-execução\n'

  # CONTROLE — o idioma novo muda UMA linha do arquivo gerado. Se `en` mexesse em
  # outra chave (imagem, tag, proxy), o diff abaixo mostra; e pt-BR × es continua
  # byte a byte igual ao que sempre foi. Ficam de fora as duas linhas do par VAPID,
  # que a instalação sorteia por conta própria (`completar_par_vapid`, ADR-0006) e
  # não têm relação com o idioma.
  for par in "pt-BR es" "pt-BR en" "pt-BR fr" "pt-BR uk"; do
    set -- $par
    if ! diff -u <(grep -vE '^(APP_LOCALE|VAPID_PUBLIC_KEY|VAPID_PRIVATE_KEY)=' "$TMP_EN/env-$1") \
                 <(grep -vE '^(APP_LOCALE|VAPID_PUBLIC_KEY|VAPID_PRIVATE_KEY)=' "$TMP_EN/env-$2") \
                 > "$TMP_EN/diff-$1-$2"; then
      printf '  ✗ o .env gerado em %s e em %s difere em algo além do idioma:\n' "$1" "$2"
      sed 's/^/       /' "$TMP_EN/diff-$1-$2" | head -30
      exit 1
    fi
    printf '  ✓ .env de %s × %s: idêntico fora a linha do APP_LOCALE (%s bytes)\n' \
      "$1" "$2" "$(wc -c < "$TMP_EN/env-$2" | tr -d ' ')"
  done
) || fail=1
rm -rf "$TMP_EN"

echo "packaging: a instalação resolve a última versão publicada"
# O outro lado da regra de ouro: com um remoto que TEM tags, o install precisa
# escolher a maior — e não a primeira que aparecer. `git ls-remote` devolve por
# ordem alfabética de ref, onde "v1.10.0" vem ANTES de "v1.9.0"; sem o
# `--sort=-v:refname` a instalação nasceria numa versão velha achando que é a
# nova. É o tipo de erro que só aparece na décima release.
(
  # `ultima_versao_publicada` já está no escopo: o preâmbulo desta suíte faz
  # `. ./_common.sh`. Sourcear de novo dentro de um subshell que muda de
  # diretório é como a primeira versão disto quebrou.
  repo_falso="$(mktemp -d)"
  git init --quiet --bare "$repo_falso/origem.git"
  trabalho="$(mktemp -d)"
  git clone --quiet "$repo_falso/origem.git" "$trabalho/w" 2>/dev/null
  (
    cd "$trabalho/w" || exit 1
    echo x > a; git add -A; git -c user.email=t@t -c user.name=t commit --quiet -m init
    for t in v1.0.0 v1.9.0 v1.10.0 v1.2.0; do git tag "$t"; done
    git push --quiet origin HEAD --tags 2>/dev/null
  )

  achou="$(ultima_versao_publicada "$repo_falso/origem.git")"
  if [ "$achou" != "1.10.0" ]; then
    printf '  ✗ escolheu a versão errada: esperado 1.10.0, veio "%s"\n' "$achou"
    printf '     (ordem alfabética põe v1.9.0 depois de v1.10.0 — precisa de --sort=-v:refname)\n'
    rm -rf "$repo_falso" "$trabalho"; exit 1
  fi
  printf '  ✓ entre v1.0.0/v1.2.0/v1.9.0/v1.10.0, escolhe 1.10.0 (ordem de VERSÃO, não alfabética)\n'

  vazio="$(mktemp -d)"; git init --quiet --bare "$vazio/sem-tags.git"
  semtag="$(ultima_versao_publicada "$vazio/sem-tags.git")"
  if [ -n "$semtag" ]; then
    printf '  ✗ remoto sem tag devia devolver vazio, veio "%s"\n' "$semtag"
    rm -rf "$repo_falso" "$trabalho" "$vazio"; exit 1
  fi
  printf '  ✓ remoto sem tag nenhuma devolve vazio (o install cai no canal móvel e avisa)\n'
  rm -rf "$repo_falso" "$trabalho" "$vazio"
) || fail=1

echo "packaging: a instalação GRAVA a versão resolvida (não só sabe qual é)"
# A prova acima mostra que a função escolhe certo; esta mostra que o install.sh
# a USA. São coisas diferentes, e a diferença não é acadêmica: sabotei o install
# para voltar a gravar `:latest` fixo e TODA a suíte passou verde, porque nada
# ligava a função ao arquivo que o cliente recebe.
#
# Offline de propósito: REPO_URL aponta para um repositório local com tags
# conhecidas, então a asserção é exata (1.10.0) e não depende de o CI alcançar o
# GitHub. Um teste que precisa de rede para provar pinagem falha por motivo
# errado no dia em que a rede oscila.
TMP_PIN="$(mktemp -d)"
(
  origem="$TMP_PIN/origem.git"
  git init --quiet --bare "$origem"
  (
    cd "$TMP_PIN" || exit 1
    git clone --quiet "$origem" w 2>/dev/null
    cd w || exit 1
    echo x > a; git add -A; git -c user.email=t@t -c user.name=t commit --quiet -m init
    for t in v1.0.0 v1.9.0 v1.10.0; do git tag "$t"; done
    git push --quiet origin HEAD --tags 2>/dev/null
  )

  montar_vps "$TMP_PIN/vps" "crmpin" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
esac
exit 0
STUB
  export REPO_URL="$origem"
  export DUBLE_RELEASE_TAG=v1.10.0
  rodar install.sh --yes >/dev/null
  unset REPO_URL DUBLE_RELEASE_TAG

  for par in "APP_IMAGE:deskcommcrm" "WORKER_IMAGE:deskcomm-worker" "SCHEDULER_IMAGE:deskcomm-scheduler"; do
    chave="${par%%:*}"; repo="${par##*:}"
    if [ "$(valor_no_env "$VPS_PROJ/.env" "$chave")" != "${IMG_NS}/${repo}:1.10.0" ]; then
      printf '  ✗ %s não foi pinado na versão resolvida (1.10.0): %s\n' "$chave" \
        "$(grep -E "^${chave}=" "$VPS_PROJ/.env" || echo '(ausente)')"
      printf '     instalação de cliente NUNCA nasce em tag móvel — docs/doctrine/packaging.md, invariante 3.\n'
      exit 1
    fi
  done
  if [ "$(valor_no_env "$VPS_PROJ/.env" APP_PULL_POLICY)" = "always" ]; then
    printf '  ✗ tag imutável com pull_policy=always: o CRM só sobe se o GHCR estiver de pé\n'; exit 1
  fi
  printf '  ✓ com v1.0.0/v1.9.0/v1.10.0 no remoto, o .env nasce pinado em 1.10.0 (as três imagens)\n'
) || fail=1
rm -rf "$TMP_PIN"

echo "packaging: a tag do git não basta — as imagens têm de existir"
# A tag nasce minutos antes das imagens, e as do worker/scheduler só passaram a
# existir depois das releases que já estão publicadas: `deskcomm-worker:1.2.1`
# nunca vai existir, porque a v1.2.1 é passado. Sem sondar o registry, o .env do
# cliente receberia referências impossíveis e o kit as construiria aqui EM
# SILÊNCIO, do topo da main — app de uma release, worker de outro código.
#
# 403 é o caso que trava na estreia de uma imagem nova: pacote recém-criado no
# GHCR nasce privado, e repositório público não muda isso.
TMP_PRIV="$(mktemp -d)"
(
  # O remoto daqui é um FIXTURE local, como no teste de pinagem acima, e não o
  # default do repositório. Enquanto o default apontava para o upstream (com
  # tags), este caso dependia de rede e passava por acidente; num fork sem tag
  # publicada a sonda de versão volta vazia, o install cai em `latest` e o aviso
  # de build local nunca sai — o teste reprovava o fork por acidente de ambiente,
  # não por defeito. Com o fixture a asserção é determinística.
  origem="$TMP_PRIV/origem.git"
  git init --quiet --bare "$origem"
  (
    cd "$TMP_PRIV" || exit 1
    git clone --quiet "$origem" w 2>/dev/null
    cd w || exit 1
    echo x > a; git add -A; git -c user.email=t@t -c user.name=t commit --quiet -m init
    git tag v1.0.0
    git push --quiet origin HEAD --tags 2>/dev/null
  )

  montar_vps "$TMP_PRIV/vps" "crmpriv" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
esac
exit 0
STUB
  export REPO_URL="$origem"
  export DUBLE_GHCR=403          # pacote existe mas está PRIVADO
  saida="$(rodar install.sh --yes)"
  unset DUBLE_GHCR REPO_URL

  if ! grep -q "construídas neste servidor" <<<"$saida"; then
    printf '  ✗ com as imagens inalcançáveis, o instalador não avisou que ia construir aqui\n'
    printf '     silêncio aqui é o defeito: o dono não descobre que duas peças saíram do fonte local.\n'
    exit 1
  fi
  printf '  ✓ imagens inalcançáveis (403): avisa que vai construir no servidor, em vez de calar\n'

  # E ainda assim a instalação COMPLETA — construir é lento, não é impedimento.
  if ! grep -qE "^APP_IMAGE=" "$VPS_PROJ/.env"; then
    printf '  ✗ a instalação não chegou a escrever o .env\n'; exit 1
  fi
  printf '  ✓ e mesmo assim conclui a instalação (constrói é lento, não é impedimento)\n'
) || fail=1
rm -rf "$TMP_PRIV"

echo "integração: os TRÊS provedores de IA que o instalador oferece"
# A pergunta "qual IA vai atender" tem três respostas, e até aqui só uma delas
# era exercitada: todo cenário desta suíte responde Enter, e Enter é [2]
# Anthropic. As outras duas estavam quebradas, cada uma de um jeito, e a suíte
# inteira ficava verde:
#
#   [1] OpenRouter → `v_openrouter` era declarada como validador do campo e
#       nunca definida. `ask_one` despacha o validador pelo NOME, então o nome
#       inexistente vira exit 127: no modo interativo o laço repete a pergunta
#       para sempre, e no `--yes` vira "OPENROUTER_API_KEY inválido / corrija o
#       .env" com o .env certo.
#   [3] OpenAI    → quem escolhe OpenAI nunca passa pelo campo da Anthropic, e
#       o bloco que escreve o .env fazia `envq ANTHROPIC_API_KEY
#       "$ANTHROPIC_API_KEY"` sem default. Sob `set -u` isso aborta o `{ … } >
#       .env` no meio: arquivo pela metade, instalação sem como continuar.
#
# O caminho medido é o `--yes`, porque é o que o `update.sh` e a 2ª execução
# usam, e porque nele a escolha vem do .env — que é como uma instalação que já
# existe chega aqui. A asserção é a MESMA das outras rodadas: a última linha do
# bloco tem de estar presente, senão o .env saiu pela metade.
provedor_ok() {  # provedor_ok <descrição> <VAR da chave> <valor> <AI_PROVIDER esperado>
  local desc="$1" var="$2" val="$3" esperado="$4" raiz env_ia
  raiz="$(mktemp -d)"
  (
    montar_vps "$raiz" "crmia" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
esac
exit 0
STUB
    # O .env de quem escolheu ESTE provedor: a chave dele, e NENHUMA outra. É o
    # ponto todo — um .env com as três chaves esconderia os dois defeitos.
    env_ia="$(printf '%s\n' "$BASE_ENV" | grep -v '^ANTHROPIC_API_KEY=')"
    printf '%s\n%s=%s\n' "$env_ia" "$var" "'$val'" > "$raiz/crmia/.env"
    : > "$raiz/docker.log"
    saida="$(cd "$raiz/crmia" && env PATH="$raiz/bin:$PATH" DOCKER_LOG="$raiz/docker.log" \
      CRONTAB_SANDBOX="$CRONTAB_SANDBOX" bash "$raiz/install.sh" --yes 2>&1 || true \
      | sed -E 's/\x1b\[[0-9;]*m//g')"
    if grep -q 'comando não encontrado\|command not found' <<<"$saida"; then
      printf '  ✗ %s — o instalador chamou um comando que não existe:\n' "$desc"
      printf '%s\n' "$saida" | grep 'comando não encontrado\|command not found' | head -2 | sed 's/^/       /'
      exit 1
    fi
    if ! grep -qE '^OWNER_PASSWORD="' "$raiz/crmia/.env"; then
      printf '  ✗ %s — o .env saiu pela metade (parou antes da última linha do bloco)\n' "$desc"
      printf '     últimas chaves gravadas: %s\n' \
        "$(grep -oE '^[A-Z_]+=' "$raiz/crmia/.env" | tail -3 | tr '\n' ' ')"
      exit 1
    fi
    # A escolha precisa SOBREVIVER no .env, senão a 2ª execução re-adivinha —
    # e re-adivinhar é como uma instalação só-OpenRouter volta a ser tratada
    # como Anthropic.
    if ! grep -qx "AI_PROVIDER=\"$esperado\"" "$raiz/crmia/.env"; then
      printf '  ✗ %s — AI_PROVIDER não foi gravado como %s: %s\n' "$desc" "$esperado" \
        "$(grep -E '^AI_PROVIDER=' "$raiz/crmia/.env" || echo '(ausente)')"
      exit 1
    fi
    # E a chave que a pessoa tinha continua lá, com o valor dela.
    #
    # O fixture entra no formato ANTIGO (o `"'$val'"` acima, aspas simples) e sai
    # daqui no formato NOVO: o valor atravessou o load_env de um kit atualizado
    # lendo o .env de uma instalação velha, que é a rota de quem re-roda o
    # install.sh depois de atualizar o kit. Por isso a asserção compara o VALOR,
    # e o formato de entrada difere de propósito do de saída.
    if ! grep -qx "$var=\"$val\"" "$raiz/crmia/.env"; then
      printf '  ✗ %s — %s não sobreviveu: %s\n' "$desc" "$var" \
        "$(grep -E "^$var=" "$raiz/crmia/.env" || echo '(ausente)')"
      exit 1
    fi
    printf '  ✓ %s\n' "$desc"
  ) || fail=1
  rm -rf "$raiz"
}
provedor_ok "OpenRouter: instala e o .env sai inteiro"  OPENROUTER_API_KEY sk-or-v1-teste openrouter
provedor_ok "OpenAI: instala e o .env sai inteiro"      OPENAI_API_KEY     sk-teste       openai
provedor_ok "Anthropic: instala e o .env sai inteiro"   ANTHROPIC_API_KEY  sk-ant-teste   anthropic


echo "integração: instalar SEM chave de IA — o caminho que a documentação prometia (issue #670)"
# A issue #670: `docs/deploy-selfhost` promete "deixe vazio e cadastre a chave
# depois em IA › Credenciais", e o runtime concorda — `lib/env.ts` trata as três
# chaves como opcionais, e faltar todas é `warn`, não erro. O instalador, não:
# exigia uma chave que PASSASSE numa chamada real ao provedor, e a instalação
# inteira parava sem ela. Não havia caminho para subir o produto sem antes abrir
# conta num provedor de IA.
#
# O que este cenário mede é o caminho inteiro, com o .env de quem não tem conta
# em provedor nenhum: BASE_ENV sem as três chaves e sem o AI Gateway (que tem
# precedência na resolução do chat). Com o campo de volta a obrigatório, o
# `ask_one` morre em "Falta ANTHROPIC_API_KEY (modo --yes exige .env
# preenchido)" na coleta de configuração, e é a PRIMEIRA asserção que fica
# vermelha.
TMP_SEM_IA="$(mktemp -d)"
(
  montar_vps "$TMP_SEM_IA" "crmsemia" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
esac
exit 0
STUB
  mkdir -p "$VPS_PROJ/supabase"; : > "$VPS_PROJ/supabase/baseline.sql"

  # O .env da entrevista pulada: BASE_ENV sem NENHUMA chave de IA.
  printf '%s\n' "$BASE_ENV" \
    | grep -vE '^(ANTHROPIC|OPENROUTER|OPENAI)_API_KEY=|^AI_GATEWAY_API_KEY=' > "$VPS_PROJ/.env"

  rodar_sem_ia() {
    : > "$VPS_LOG"
    (cd "$VPS_PROJ" && env PATH="$VPS_RAIZ/bin:$PATH" DOCKER_LOG="$VPS_LOG" \
      CRONTAB_SANDBOX="$CRONTAB_SANDBOX" SUPABASE_ACCESS_TOKEN= \
      ANTHROPIC_API_KEY= OPENAI_API_KEY= OPENROUTER_API_KEY= AI_GATEWAY_API_KEY= \
      bash "$VPS_RAIZ/install.sh" --yes 2>&1 || true) | sed -E 's/\x1b\[[0-9;]*m//g'
  }

  saida="$(rodar_sem_ia)"

  # A marca do defeito: com o campo obrigatório, o instalador morre aqui.
  if grep -q 'exige .env preenchido' <<<"$saida"; then
    printf '  ✗ o instalador ainda morre sem chave de IA — o campo do provedor não é `opcional`\n'
    printf '     %s\n' "$(printf '%s' "$saida" | grep -m1 'exige .env preenchido')"
    exit 1
  fi
  # CONTROLE POSITIVO: "não morreu" só significa alguma coisa se a instalação
  # chegou ao fim; sem esta âncora, um install que parasse antes passaria.
  if ! grep -q 'Instalação concluída' <<<"$saida"; then
    printf '  ✗ a instalação sem chave de IA não chegou à tela final — cenário inconclusivo, não verde\n'
    printf '     última linha: %s\n' "$(printf '%s' "$saida" | grep -v '^$' | tail -1)"
    exit 1
  fi
  # O .env sai INTEIRO: sem chave, a última linha do bloco continua presente —
  # a mesma régua dos cenários de provedor acima.
  if ! grep -qE '^OWNER_PASSWORD="' "$VPS_PROJ/.env"; then
    printf '  ✗ o .env saiu pela metade na instalação sem chave de IA\n'
    printf '     últimas chaves gravadas: %s\n' \
      "$(grep -oE '^[A-Z_]+=' "$VPS_PROJ/.env" | tail -3 | tr '\n' ' ')"
    exit 1
  fi
  # A chave que ninguém respondeu sai DECLARADA e vazia — a mesma distinção
  # entre ausente e declarada-e-vazia que o caso do APP_ACCENT_HEX guarda.
  if ! grep -qE '^ANTHROPIC_API_KEY=' "$VPS_PROJ/.env"; then
    printf '  ✗ ANTHROPIC_API_KEY nem apareceu no .env (esperado: declarada e vazia)\n'; exit 1
  fi
  if [ -n "$(valor_no_env "$VPS_PROJ/.env" ANTHROPIC_API_KEY)" ]; then
    printf '  ✗ ANTHROPIC_API_KEY veio com valor [%s] — ninguém digitou nada\n' \
      "$(valor_no_env "$VPS_PROJ/.env" ANTHROPIC_API_KEY)"; exit 1
  fi
  # A TELA FINAL lembra o caminho de volta. A medição é no RABO (depois de
  # "Instalação concluída"), como no caso do Site URL: é a única tela que a
  # pessoa lê inteira, e um aviso no meio do log de dez minutos não conta.
  rabo="${saida##*Instalação concluída}"
  if ! grep -q 'A IA ainda não atende' <<<"$rabo"; then
    printf '  ✗ a tela final não avisa que a IA ainda não atende\n'
    printf '     últimas linhas da saída:\n'
    printf '%s\n' "$saida" | grep -v '^$' | tail -15 | sed 's/^/       /'
    exit 1
  fi
  if ! grep -q 'IA › Credenciais' <<<"$rabo"; then
    printf '  ✗ o aviso da tela final não diz ONDE cadastrar a chave (IA › Credenciais)\n'; exit 1
  fi
  printf '  ✓ sem chave de IA: instala, .env inteiro, e a tela final dá o caminho de volta\n'

  # O MESMO rabo lembra o caminho do ENVIO de e-mail (issue #1110): sem Resend
  # nem SMTP, o convite e o PDF de LGPD não saem, e a tela final diz onde ligar.
  if ! grep -q 'O envio de e-mail ainda não funciona' <<<"$rabo"; then
    printf '  ✗ a tela final não avisa que o envio de e-mail ainda não funciona\n'
    printf '     últimas linhas da saída:\n'
    printf '%s\n' "$saida" | grep -v '^$' | tail -15 | sed 's/^/       /'
    exit 1
  fi
  if ! grep -q 'Admin → E-mail' <<<"$rabo"; then
    printf '  ✗ o aviso da tela final não diz ONDE configurar o envio (Admin → E-mail)\n'; exit 1
  fi
  printf '  ✓ sem Resend/SMTP: a tela final dá o caminho do envio de e-mail\n'

  # ── O outro lado: com a chave, o aviso NÃO aparece ────────────────────────
  # Sem isto, um `pendencia_da_ia` que imprimisse sempre passaria no caso acima
  # e viraria ruído em toda instalação que já tem chave — inclusive nas rodadas
  # de `provedor_ok` logo acima.
  printf '%s\n' "$BASE_ENV" > "$VPS_PROJ/.env"
  saida="$(rodar_sem_ia)"
  if ! grep -q 'Instalação concluída' <<<"$saida"; then
    printf '  ✗ (controle) a segunda rodada, com chave, não chegou à tela final — cenário inconclusivo\n'
    exit 1
  fi
  if grep -q 'A IA ainda não atende' <<<"$saida"; then
    printf '  ✗ com a chave presente, a tela final avisou que falta chave de IA\n'
    printf '     (o instalador recebeu a chave do .env mas o aviso da pendência saiu mesmo assim)\n'; exit 1
  fi
  printf '  ✓ com a chave presente, o lembrete não aparece (o aviso não é ruído permanente)\n'

  # ── O outro lado do e-mail: com a Resend no .env, o aviso NÃO aparece ─────
  # Mesma régua do controle da IA: um `pendencia_do_email` que imprimisse sempre
  # viraria ruído em toda instalação que já manda e-mail.
  printf '%s\nRESEND_API_KEY=%s\nRESEND_FROM_EMAIL=%s\n' \
    "$BASE_ENV" "'re-teste'" "'eu@exemplo.com.br'" > "$VPS_PROJ/.env"
  saida="$(rodar_sem_ia)"
  if ! grep -q 'Instalação concluída' <<<"$saida"; then
    printf '  ✗ (controle do e-mail) a rodada com Resend não chegou à tela final — cenário inconclusivo\n'
    exit 1
  fi
  if grep -q 'O envio de e-mail ainda não funciona' <<<"$saida"; then
    printf '  ✗ com a Resend no .env, a tela final avisou que falta envio de e-mail\n'
    printf '     (o instalador recebeu a chave do .env mas o aviso da pendência saiu mesmo assim)\n'; exit 1
  fi
  printf '  ✓ com a Resend no .env, o lembrete do envio não aparece\n'
) || fail=1
rm -rf "$TMP_SEM_IA"


echo "integração: consentimento de telemetria no --yes (issue #668)"
# O que a #668 mediu: o `.env.hostgator.example` trazia `SENTRY_DSN=` ATIVO, o
# `load_env` definia a variável, e o `[ -z "${SENTRY_DSN+x}" ]` do install.sh
# (:1423) lia isso como "a pessoa já decidiu" — a pergunta do modo interativo e o
# `off` do modo --yes eram pulados. Toda instalação feita copiando o exemplo saía
# enviando relatório de erro sem ninguém ter escolhido.
#
# O que este bloco acrescenta aos testes de presença de texto: ele RODA o
# install.sh e lê o `.env` que sobrou, que é o arquivo com que a pessoa fica. A
# distinção que a issue pede é entre "nunca decidiu" (chave AUSENTE) e "aceitou"
# (chave DECLARADA com o token `comunidade`) — as duas viram texto igual em
# qualquer grep do fonte, e só aparecem no comportamento.
#
# A #4936 mudou o token do aceite: vazio deixou de significar "Sentry do
# projeto" e passou a significar DESLIGADO (lib/sentry/dsn.ts), então o que o
# install.sh grava no "sim" é `SENTRY_DSN=comunidade`. A chave vazia que ficou
# de quem instalou antes continua sendo PRESERVADA na reexecução (é escolha
# registrada, não lacuna) e quem a converte é o update.sh — por isso o cenário
# dela está aqui, esperando o vazio e não o token.
#
# O caso (a) COPIA do template as linhas do Sentry em vez de reescrevê-las: é
# assim que reativar a chave lá reprova aqui. Sem isso, o cenário mediria o
# fixture, não o template que a pessoa copia.
SENTRY_DO_TEMPLATE="$(grep -E '^[[:space:]]*#?[[:space:]]*SENTRY_DSN=' "$EXEMPLO" 2>/dev/null || true)"
if [ -z "$SENTRY_DO_TEMPLATE" ]; then
  # Voz alta: o kit também roda fora do repositório, e pular calado é
  # indistinguível de passar.
  printf '  — pulado: não achei linha de SENTRY_DSN em %s\n' "$EXEMPLO"
else
  telemetria_ok() {  # telemetria_ok <descrição> <linhas extras do .env> <linha esperada no .env final>
    local desc="$1" extra="$2" esperado="$3" raiz
    raiz="$(mktemp -d)"
    (
      # O cenário declara o próprio ambiente: um SENTRY_DSN exportado no shell
      # de quem roda a suíte entraria no install.sh pelo `env` do `rodar` e
      # decidiria o caso no lugar do fixture.
      unset SENTRY_DSN
      montar_vps "$raiz" "crmsentry" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
esac
exit 0
STUB
      mkdir -p "$VPS_PROJ/supabase"; : > "$VPS_PROJ/supabase/baseline.sql"
      saida="$(rodar install.sh --yes "$extra")"
      # CONTROLE POSITIVO: a régua dos cenários de provedor acima. Se o `.env`
      # saiu pela metade, a ausência da linha esperada não mede consentimento
      # nenhum — mede um install que morreu.
      if ! grep -qE '^OWNER_PASSWORD="' "$VPS_PROJ/.env"; then
        printf '  ✗ %s — o .env saiu pela metade (parou antes da última linha do bloco)\n' "$desc"
        printf '     última linha da saída: %s\n' "$(printf '%s' "$saida" | grep -v '^$' | tail -1)"
        exit 1
      fi
      if ! grep -qx "SENTRY_DSN=$esperado" "$VPS_PROJ/.env"; then
        printf '  ✗ %s — esperava SENTRY_DSN=%s, veio: %s\n' "$desc" "$esperado" \
          "$(grep -E '^SENTRY_DSN=' "$VPS_PROJ/.env" || echo '(ausente)')"
        exit 1
      fi
      printf '  ✓ %s\n' "$desc"
    ) || fail=1
    rm -rf "$raiz"
  }
  telemetria_ok "template copiado (sem escolha): o --yes grava off, não consente por ninguém" \
    "$SENTRY_DO_TEMPLATE" '"off"'
  # `comunidade` é o token do "sim" desde a #4936: vazio passou a significar
  # DESLIGADO (lib/sentry/dsn.ts), então quem aceitou precisa de valor próprio —
  # e o DSN do projeto não vai para o .env do cliente.
  telemetria_ok "quem ACEITOU (SENTRY_DSN=comunidade) continua aceitando na reexecução" \
    "SENTRY_DSN='comunidade'" '"comunidade"'
  # E quem aceitou ANTES desta versão (chave declarada e vazia) não é convertido
  # aqui: o install preserva o que está escrito e quem converte é o update.sh.
  telemetria_ok "chave vazia legada é preservada pelo install (a conversão é do update.sh)" \
    "SENTRY_DSN=''" '""'
  telemetria_ok "DSN próprio sobrevive à reexecução" \
    "SENTRY_DSN='https://abc123@o0.ingest.sentry.io/42'" '"https://abc123@o0.ingest.sentry.io/42"'
fi


echo "integração: instalação NOVA numa VPS com Traefik em modo host"
# O install.sh roda contra um `docker` dublê que imita a Hostinger: 80/443
# ocupadas, NINGUÉM publicando, um Traefik em `--network host`, e a rede do
# projeto ainda não existindo (é uma instalação nova). As três pontas medidas no
# docker 28.3.2 e no compose v2.38.2 estão nos comentários do install.sh.
#
# A pasta tem ponto e maiúscula de propósito: o nome do projeto que o compose usa
# é `crmhost_teste`, e um `basename` cru mandaria o instalador criar
# `CRM.Host_Teste_proxy` enquanto o compose procuraria outra rede.
TMP4="$(mktemp -d)"
(
  montar_vps "$TMP4" "CRM.Host_Teste" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  # `dc exec app node` é a sonda de saúde. Sem resposta o instalador tenta 30
  # vezes com 3s de intervalo, e cada rodada deste teste custaria 90 segundos —
  # suíte lenta é suíte que ninguém roda.
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
  # `--entrypoint` só aparece no porta_publicavel: o bind falha, 80/443 ocupadas.
  # Os demais `docker run` (psql do validador) seguem normais.
  run)     case "$*" in *--entrypoint*) exit 1 ;; esac; exit 0 ;;
  # Ninguém publica porta; o Traefik só aparece filtrando por rede host.
  ps)      for a in "$@"; do [ "$a" = "network=host" ] && em_host=1; done
           [ "${em_host:-0}" = 1 ] && printf 'traefik-hostinger|hostinger|traefik:v3.3|\n'; exit 0 ;;
  # Config.Env é a leitura dos entrypoints. Este Traefik chama as portas de
  # `http`/`https` (como o EasyPanel), e NÃO de web/websecure: é o que separa
  # "leu a configuração do proxy" de "repetiu o default da documentação".
  inspect) case "$*" in
             *Config.Env*)  printf 'TRAEFIK_ENTRYPOINTS_HTTP_ADDRESS=:80\nTRAEFIK_ENTRYPOINTS_HTTPS_ADDRESS=:443\n';;
             *NetworkMode*) printf 'host\n';;
             *Networks*)    printf 'host \n';;
           esac; exit 0 ;;
  # Instalação nova: a rede do projeto ainda NÃO existe.
  network) case "$2" in inspect) exit 1 ;; esac; exit 0 ;;
esac
exit 0
STUB
  LOG="$VPS_LOG"; PROJ="$VPS_PROJ"

  # ── 1) --yes sem REVERSE_PROXY: a varredura ACHA, mas não pode agir sozinha ──
  # Em modo host o Docker não mostra porta para NINGUÉM, então "único Traefik em
  # modo host" não prova "é ele quem está com as portas": com um nginx nativo
  # segurando 80/443 e um Traefik em modo host servindo outra coisa, o CRM subiria
  # atrás de um proxy que não atende — instalação "com sucesso" e site mudo. Sem
  # ninguém para perguntar, o certo é parar. E parar tem que ser DIFERENTE de não
  # achar: a recusa nomeia o contêiner encontrado e ensina a saída.
  saida="$(rodar install.sh --yes)"
  chegou_na_deteccao || exit 1
  if grep -q 'já estão ocupadas' <<<"$saida"; then
    printf '  ✗ caiu no painel genérico: a varredura de modo host não achou o Traefik\n'
    printf '     %s\n' "$(printf '%s' "$saida" | grep -m1 'já estão ocupadas')"; exit 1
  fi
  if ! grep -q "traefik-hostinger" <<<"$saida"; then
    printf '  ✗ a recusa não nomeia o Traefik encontrado — quem lê não sabe o que confirmar\n'; exit 1
  fi
  if ! grep -q 'REVERSE_PROXY=traefik' <<<"$saida"; then
    printf '  ✗ a recusa não ensina a saída (REVERSE_PROXY=traefik no .env)\n'; exit 1
  fi
  if grep -qE '^TRAEFIK_NETWORK=' "$PROJ/.env"; then
    printf '  ✗ recusou mas agiu: gravou %s no .env\n' "$(grep -E '^TRAEFIK_NETWORK=' "$PROJ/.env")"; exit 1
  fi
  printf '  ✓ --yes: acha o Traefik em modo host e RECUSA nomeando o que achou\n'

  # ── 2 e 3) interativo: a MESMA VPS, a mesma .env, só muda a resposta ────────
  # O par é o teste. Se o instalador tivesse voltado a decidir sozinho pela
  # varredura, os dois lados dariam o mesmo desfecho e um deles reprovaria — não
  # dá para passar nos dois sem ler a resposta. Por isso aqui não se procura o
  # TEXTO da pergunta: o `read -p` do bash só imprime o prompt quando o stdin é
  # um terminal, e prender o teste à prosa é prender o comportamento à redação.
  saida="$(rodar install.sh "" "" "s${RESTO_DAS_PERGUNTAS}")"
  chegou_na_deteccao || exit 1
  if ! grep -q 'traefik-hostinger' <<<"$saida"; then
    printf '  ✗ o instalador nem mostrou o que encontrou antes de agir\n'; exit 1
  fi
  # A rede é EXTERNA no compose: se não existir, o `up -d` morre em "declared as
  # external, but could not be found" — inclusive numa instalação nova, que é o
  # normal. Criar é a resposta; recusar deixaria instalar só quem já instalou.
  if ! grep -qx 'network create crmhost_teste_proxy' "$LOG"; then
    printf '  ✗ a rede do projeto não foi criada — o "up -d" morreria em "declared as external"\n'
    printf '     chamadas de rede vistas: %s\n' "$(grep '^network' "$LOG" | tr '\n' ' ')"; exit 1
  fi
  if ! grep -qx 'TRAEFIK_NETWORK="crmhost_teste_proxy"' "$PROJ/.env"; then
    printf '  ✗ TRAEFIK_NETWORK errado no .env: %s\n' "$(grep -E '^TRAEFIK_NETWORK=' "$PROJ/.env" || echo '(ausente)')"
    exit 1
  fi
  printf '  ✓ confirmando "s": cria a bridge e grava a rede com o nome que o compose usa\n'

  # O label com um entrypoint que não existe não dá erro: o Traefik ignora a rota
  # e o domínio cai no 404 do painel, com a instalação toda verde. Por isso os
  # nomes têm de vir do proxy encontrado, e não do default da documentação.
  if ! grep -qx 'TRAEFIK_ENTRYPOINT="https"' "$PROJ/.env" \
     || ! grep -qx 'TRAEFIK_ENTRYPOINT_HTTP="http"' "$PROJ/.env"; then
    printf '  ✗ os entrypoints do .env não são os do Traefik encontrado (http/:80, https/:443):\n'
    printf '     %s\n' "$(grep -E '^TRAEFIK_ENTRYPOINT' "$PROJ/.env" | tr '\n' ' ' || echo '(ausentes)')"
    exit 1
  fi
  printf '  ✓ os entrypoints gravados são os que o Traefik da hospedagem declara\n'

  saida="$(rodar install.sh "" "" "n${RESTO_DAS_PERGUNTAS}")"
  chegou_na_deteccao || exit 1
  if grep -qx 'network create crmhost_teste_proxy' "$LOG"; then
    printf '  ✗ respondendo "n" o instalador seguiu assim mesmo (criou a rede)\n'; exit 1
  fi
  if grep -qE '^TRAEFIK_NETWORK=' "$PROJ/.env"; then
    printf '  ✗ respondendo "n" ainda gravou %s no .env\n' "$(grep -E '^TRAEFIK_NETWORK=' "$PROJ/.env")"; exit 1
  fi
  printf '  ✓ respondendo "n": para, sem gravar proxy nenhum\n'

  # ── 4) REVERSE_PROXY=traefik à mão: a escolha é de quem instala ─────────────
  # É o caminho que o painel de bloqueio ENSINA — e o mais percorrido de todos.
  # Quem obedece PULA a detecção inteira e morria adiante em "Não consegui
  # descobrir a rede Docker do seu Traefik", porque `traefik_container` só era
  # preenchido dentro do ramo que foi pulado. O instalador mandava fazer uma
  # coisa que ele mesmo não sabia terminar. Aqui não há pergunta: a declaração
  # explícita no .env já é a resposta, inclusive em --yes.
  saida="$(rodar install.sh --yes "REVERSE_PROXY='traefik'")"
  chegou_na_deteccao || exit 1
  if grep -q 'Não consegui descobrir a rede' <<<"$saida"; then
    printf '  ✗ com REVERSE_PROXY=traefik no .env o instalador morre sem achar a rede\n'; exit 1
  fi
  if ! grep -qx 'TRAEFIK_NETWORK="crmhost_teste_proxy"' "$PROJ/.env"; then
    printf '  ✗ REVERSE_PROXY=traefik à mão: TRAEFIK_NETWORK saiu %s\n' \
      "$(grep -E '^TRAEFIK_NETWORK=' "$PROJ/.env" || echo '(ausente)')"; exit 1
  fi
  printf '  ✓ REVERSE_PROXY=traefik escrito à mão também acha a rede, sem perguntar\n'
) || fail=1
rm -rf "$TMP4"

echo "integração: instalar de uma CÓPIA IRMÃ, com o CRM já no ar (2026-08-24)"
# Os casos de decide_proxy acima exercitam a FUNÇÃO. Este roda o install.sh
# inteiro, porque o defeito real pode voltar por dois caminhos independentes: a
# regra (dentro de decide_proxy) ou o call site (deixar de passar a árvore). Um
# teste só da função fica verde enquanto o produto instala por cima da produção.
#
# A VPS deste teste é a que aconteceu de verdade: um DeskcommCRM no ar em
# /root/DeskcommCRM (Caddy publicando 80/443, projeto `deskcommcrm`), e o
# instalador rodando de OUTRA cópia — cuja pasta também se chama DeskcommCRM,
# então o projeto colide e a versão anterior dizia "é a re-execução, siga".
TMP_IRMA="$(mktemp -d)"
(
  montar_vps "$TMP_IRMA" "DeskcommCRM" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
  # 80/443 ocupadas: o bind de teste falha.
  run)     case "$*" in *--entrypoint*) exit 1 ;; esac; exit 0 ;;
  # O Caddy da instalação que está NO AR, com o MESMO nome de projeto.
  ps)      for a in "$@"; do [ "$a" = "network=host" ] && em_host=1; done
           [ "${em_host:-0}" = 1 ] && exit 0
           printf 'deskcommcrm-caddy-1|deskcommcrm|caddy:2-alpine|0.0.0.0:80->80/tcp, 0.0.0.0:443->443/tcp\n'
           exit 0 ;;
  # A árvore que pariu aquele contêiner — o dado que separa irmã de re-execução.
  inspect) case "$*" in *working_dir*) printf '/root/DeskcommCRM\n' ;; esac; exit 0 ;;
  network) case "$2" in inspect) exit 1 ;; esac; exit 0 ;;
esac
exit 0
STUB
  LOG="$VPS_LOG"; PROJ="$VPS_PROJ"

  saida="$(rodar install.sh --yes)"
  chegou_na_deteccao || exit 1

  # 1. Recusa. O sintoma do defeito era instalar em silêncio; qualquer coisa que
  #    não seja parar aqui é o defeito de volta.
  if ! grep -q 'Já existe um DeskcommCRM NO AR' <<<"$saida"; then
    printf '  ✗ NÃO recusou a instalação por cima da que está no ar\n'
    printf '     últimas linhas: %s\n' "$(printf '%s' "$saida" | tail -3 | tr '\n' ' ')"; exit 1
  fi
  # 2. Nomeia a árvore do OUTRO — sem isso quem lê não sabe qual pasta usar.
  if ! grep -q '/root/DeskcommCRM' <<<"$saida"; then
    printf '  ✗ a recusa não diz ONDE está a instalação que já existe\n'; exit 1
  fi
  # 3. Ensina a saída acionável (atualizar a que existe).
  if ! grep -q 'update.sh' <<<"$saida"; then
    printf '  ✗ a recusa não ensina o caminho (update.sh na pasta que já existe)\n'; exit 1
  fi
  # 4. Recusou de verdade: não pode ter subido nada. `up -d` depois da recusa
  #    seria o pior desfecho — a mensagem certa e o estrago feito assim mesmo.
  if grep -qE '^compose .*up -d' "$LOG"; then
    printf '  ✗ recusou mas subiu a stack mesmo assim: %s\n' "$(grep -m1 -E '^compose .*up -d' "$LOG")"; exit 1
  fi
  printf '  ✓ recusa, nomeia a instalação no ar e não sobe nada\n'

  # ── O outro lado: a MESMA VPS, o MESMO nome de projeto, mas rodando de dentro
  # da árvore que É a dona. Isto é re-execução legítima — o caminho que o kit
  # ensina para corrigir uma resposta — e tem de seguir. Sem este par, bastaria
  # bloquear tudo para o teste acima ficar verde.
  cat > "$VPS_RAIZ/bin/docker-inner" <<STUB2
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "\$DOCKER_LOG"
case "\$1" in
  compose) case "\$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
  run)     case "\$*" in *--entrypoint*) exit 1 ;; esac; exit 0 ;;
  ps)      for a in "\$@"; do [ "\$a" = "network=host" ] && em_host=1; done
           [ "\${em_host:-0}" = 1 ] && exit 0
           printf 'deskcommcrm-caddy-1|deskcommcrm|caddy:2-alpine|0.0.0.0:80->80/tcp, 0.0.0.0:443->443/tcp\n'
           exit 0 ;;
  inspect) case "\$*" in *working_dir*) printf '%s\n' "$VPS_PROJ" ;; esac; exit 0 ;;
  network) case "\$2" in inspect) exit 1 ;; esac; exit 0 ;;
esac
exit 0
STUB2
  chmod +x "$VPS_RAIZ/bin/docker-inner"
  saida="$(rodar install.sh --yes)"
  chegou_na_deteccao || exit 1
  if grep -q 'Já existe um DeskcommCRM NO AR' <<<"$saida"; then
    printf '  ✗ bloqueou a RE-EXECUÇÃO legítima (mesma árvore) — o kit manda rodar de novo\n'; exit 1
  fi
  printf '  ✓ e a re-execução de dentro da própria árvore continua passando\n'
) || fail=1
rm -rf "$TMP_IRMA"

echo "integração: instalação NOVA numa VPS com Traefik em bridge PRÓPRIA (Coolify)"
# O caminho NÃO-host, que é a maioria das VPS com painel — e o que a pergunta
# nova poderia ter estragado sem ninguém ver. Aqui a coluna Ports do `docker ps`
# diz quem tem as portas: existe PROVA, então não se pergunta nada, nem em --yes.
# Apertar a eleição do modo host não podia custar uma pergunta a quem nunca
# precisou dela — nem uma rede criada à toa: a bridge do painel já existe, e a
# rede a apontar é a DELE (medido com Traefik v3.3 real: com o label na rede do
# projeto a requisição fica em HTTP 000; na rede do proxy, HTTP 200).
TMP5="$(mktemp -d)"
(
  montar_vps "$TMP5" "crmcoolify" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
  run)     case "$*" in *--entrypoint*) exit 1 ;; esac; exit 0 ;;
  # O Traefik do painel PUBLICA as portas — a coluna Ports é exatamente a prova
  # que falta no modo host. A varredura por rede host não acha nada aqui.
  ps)      for a in "$@"; do [ "$a" = "network=host" ] && em_host=1; done
           [ "${em_host:-0}" = 1 ] && exit 0
           printf 'traefik-coolify|coolify|traefik:v3.3|0.0.0.0:80->80/tcp, 0.0.0.0:443->443/tcp\n'
           exit 0 ;;
  inspect) case "$*" in *NetworkMode*) printf 'coolify\n';; *Networks*) printf 'coolify \n';; esac; exit 0 ;;
  # A rede do painel já existe, e é bridge.
  network) case "$2" in inspect) printf 'bridge\n' ;; esac; exit 0 ;;
esac
exit 0
STUB
  saida="$(rodar install.sh --yes)"
  chegou_na_deteccao || exit 1
  if grep -q 'paro aqui em vez de chutar' <<<"$saida"; then
    printf '  ✗ recusou uma eleição que TEM prova (a coluna Ports diz quem publica)\n'; exit 1
  fi
  if ! grep -qx 'TRAEFIK_NETWORK="coolify"' "$VPS_PROJ/.env"; then
    printf '  ✗ TRAEFIK_NETWORK devia ser a rede do proxy: saiu %s\n' \
      "$(grep -E '^TRAEFIK_NETWORK=' "$VPS_PROJ/.env" || echo '(ausente)')"; exit 1
  fi
  if grep -q '^network create' "$VPS_LOG"; then
    printf '  ✗ criou rede à toa: %s\n' "$(grep -m1 '^network create' "$VPS_LOG")"; exit 1
  fi
  printf '  ✓ com prova na coluna Ports segue sem perguntar, e usa a rede do proxy\n'
) || fail=1
rm -rf "$TMP5"

echo "integração: Traefik pendurado em MAIS DE UMA rede Docker"
# A função acima decide; este caso prova que o install.sh obedece à decisão —
# inclusive à recusa, que só vale se o instalador PARAR em vez de cair num
# default. As redes do proxy vêm de REDES_DO_PROXY para a mesma VPS servir aos
# três desfechos.
TMP_REDES="$(mktemp -d)"
(
  montar_vps "$TMP_REDES" "crmredes" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
  run)     case "$*" in *--entrypoint*) exit 1 ;; esac; exit 0 ;;
  ps)      for a in "$@"; do [ "$a" = "network=host" ] && em_host=1; done
           [ "${em_host:-0}" = 1 ] && exit 0
           printf 'coolify-proxy|coolify|traefik:v3.3|0.0.0.0:80->80/tcp, 0.0.0.0:443->443/tcp\n'
           exit 0 ;;
  inspect) case "$*" in *NetworkMode*) printf '%s\n' "${REDES_DO_PROXY%% *}";; *Networks*) printf '%s \n' "$REDES_DO_PROXY";; esac; exit 0 ;;
  network) case "$2" in inspect) printf 'bridge\n' ;; esac; exit 0 ;;
esac
exit 0
STUB
  export REDES_DO_PROXY="aaa-simulado coolify"
  saida="$(rodar install.sh --yes)"
  chegou_na_deteccao || exit 1
  if ! grep -qx 'TRAEFIK_NETWORK="coolify"' "$VPS_PROJ/.env"; then
    printf '  ✗ com aaa-simulado e coolify, TRAEFIK_NETWORK saiu %s (esperava coolify)\n' \
      "$(grep -E '^TRAEFIK_NETWORK=' "$VPS_PROJ/.env" || echo '(ausente)')"; exit 1
  fi
  printf '  ✓ entre várias redes, prefere a coolify mesmo fora da ordem alfabética\n'

  export REDES_DO_PROXY="rede-a rede-b"
  saida="$(rodar install.sh --yes)"
  chegou_na_deteccao || exit 1
  if grep -qE '^TRAEFIK_NETWORK=' "$VPS_PROJ/.env"; then
    printf '  ✗ sem a coolify escolheu às cegas: %s\n' "$(grep -E '^TRAEFIK_NETWORK=' "$VPS_PROJ/.env")"; exit 1
  fi
  if ! grep -q 'rede-a rede-b' <<<"$saida" || ! grep -q 'TRAEFIK_NETWORK=<nome>' <<<"$saida"; then
    printf '  ✗ a recusa não nomeia as redes encontradas e/ou não manda declarar TRAEFIK_NETWORK\n'
    printf '%s\n' "$saida" | tail -5 | sed 's/^/       /'; exit 1
  fi
  printf '  ✓ sem a coolify, para nomeando as redes e mandando declarar TRAEFIK_NETWORK\n'

  saida="$(rodar install.sh --yes "TRAEFIK_NETWORK='rede-b'")"
  chegou_na_deteccao || exit 1
  if ! grep -qx 'TRAEFIK_NETWORK="rede-b"' "$VPS_PROJ/.env"; then
    printf '  ✗ TRAEFIK_NETWORK declarado não venceu a descoberta: saiu %s\n' \
      "$(grep -E '^TRAEFIK_NETWORK=' "$VPS_PROJ/.env" || echo '(ausente)')"; exit 1
  fi
  printf '  ✓ TRAEFIK_NETWORK declarado continua vencendo a descoberta\n'

  # Exportado no ambiente (sem estar no .env) passa pela MESMA condição -z.
  saida="$(TRAEFIK_NETWORK=rede-b rodar install.sh --yes)"
  chegou_na_deteccao || exit 1
  if ! grep -qx 'TRAEFIK_NETWORK="rede-b"' "$VPS_PROJ/.env"; then
    printf '  ✗ TRAEFIK_NETWORK exportado não venceu a descoberta: saiu %s\n' \
      "$(grep -E '^TRAEFIK_NETWORK=' "$VPS_PROJ/.env" || echo '(ausente)')"; exit 1
  fi
  printf '  ✓ TRAEFIK_NETWORK exportado no ambiente também vence a descoberta\n'
) || fail=1
rm -rf "$TMP_REDES"

echo "DDL: a conexão do schema é separada da que vai para os contêineres (issue #192)"
# `SUPABASE_DB_URL` acumulava dois papéis numa string só: ela vai para o `.env`
# — e o compose entrega o `.env` inteiro ao `app` e ao `worker` (`env_file`) —
# E era a mesma que rodava `create extension`, o `baseline.sql` e a promoção do
# dono. Na nuvem passa despercebido: a string do pooler já vem privilegiada. Num
# Supabase PRÓPRIO trava a primeira instalação, e a única saída era editar o
# `.env` na mão entre uma etapa e outra (issue #192, achada instalando de verdade).
#
# Os dois cenários abaixo são um par, e um sozinho não prova nada: SEM a variável
# nova nada pode mudar (o parque já instalado), e COM ela o DDL tem de ir por uma
# string enquanto o `.env` recebe a outra. Só a diferença entre os dois mostra
# que a resolução existe — um cenário sozinho fica verde com a variável ignorada.
#
# A fixture precisa do `supabase/baseline.sql`: sem esse arquivo o install.sh
# pula a etapa 7 inteira e o log não teria psql nenhum para medir. É por isso que
# nenhum cenário anterior desta suíte tocava neste caminho.

# As connection strings que chegaram ao psql/pg_dump no cenário, sem repetir.
strings_de_banco() { grep -oE '(psql|pg_dump) [^ ]+' "$VPS_LOG" | awk '{print $2}' | sort -u; }
# Idem, tirando a sonda do validador (`psql <url> -tAc select 1`): ela existe
# justamente para testar a conexão DO APP, então usar a string do app ali é o
# comportamento certo — é o que a pessoa acabou de responder. Sem esta distinção
# o caso mediria "trocaram tudo", que é outra coisa (e um defeito).
strings_de_schema() {
  grep -E '(psql|pg_dump) ' "$VPS_LOG" | grep -v -- '-tAc select 1$' \
    | grep -oE '(psql|pg_dump) [^ ]+' | awk '{print $2}' | sort -u
}
# Derivada do BASE_ENV, não copiada: duas cópias do mesmo literal desincronizam
# no dia em que o cenário-base trocar de string, e aí o teste reprova por engano.
URL_DO_APP="$(printf '%s\n' "$BASE_ENV" | sed -n "s/^SUPABASE_DB_URL='\(.*\)'$/\1/p")"
URL_DO_DONO='postgresql://supabase_admin:senhadodono@db-proprio.exemplo.com.br:5432/postgres'

TMP_DDL_A="$(mktemp -d)"
(
  montar_vps "$TMP_DDL_A" "crmddla" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
esac
exit 0
STUB
  mkdir -p "$VPS_PROJ/supabase"; : > "$VPS_PROJ/supabase/baseline.sql"
  rodar install.sh --yes >/dev/null

  # Vacuidade: sem chamada ao Postgres não há o que medir, e a lista vazia de
  # "strings erradas" seria lida como aprovação.
  n="$(grep -cE '(psql|pg_dump) ' "$VPS_LOG")"
  if [ "${n:-0}" -lt 5 ]; then
    printf '  ✗ o install.sh falou %s vez(es) com o Postgres — teste inconclusivo, não verde\n' "${n:-0}"
    printf '     (esperadas: extensões, sonda de schema, baseline, contagem de tabelas, promoção do dono)\n'; exit 1
  fi
  vistas="$(strings_de_banco)"
  if [ "$vistas" != "$URL_DO_APP" ]; then
    printf '  ✗ sem SUPABASE_DB_ADMIN_URL o kit deixou de usar a string de sempre — quem já instalou quebra:\n'
    printf '%s\n' "$vistas" | sed 's/^/       /'; exit 1
  fi
  printf '  ✓ sem a variável nova: as %s conversas com o Postgres usam a string de sempre\n' "$n"
) || fail=1
rm -rf "$TMP_DDL_A"

TMP_DDL_B="$(mktemp -d)"
(
  montar_vps "$TMP_DDL_B" "crmddlb" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
esac
exit 0
STUB
  mkdir -p "$VPS_PROJ/supabase"; : > "$VPS_PROJ/supabase/baseline.sql"
  # Pelo AMBIENTE, e não por uma linha no `.env`: é o caminho que NÃO deixa a
  # credencial do dono no arquivo que o compose entrega aos contêineres. Se o
  # cenário a declarasse no `.env`, o laço de preservação do install.sh a
  # copiaria de volta e a asserção de baixo mediria o teste, não o kit.
  export SUPABASE_DB_ADMIN_URL="$URL_DO_DONO"
  rodar install.sh --yes >/dev/null
  unset SUPABASE_DB_ADMIN_URL

  n="$(grep -cE '(psql|pg_dump) ' "$VPS_LOG")"
  if [ "${n:-0}" -lt 5 ]; then
    printf '  ✗ o install.sh falou %s vez(es) com o Postgres — teste inconclusivo, não verde\n' "${n:-0}"; exit 1
  fi
  vistas="$(strings_de_schema)"
  if [ "$vistas" != "$URL_DO_DONO" ]; then
    printf '  ✗ com SUPABASE_DB_ADMIN_URL declarada, o schema NÃO foi por ela:\n'
    printf '%s\n' "$vistas" | sed 's/^/       /'
    printf '     esperava só: %s\n' "$URL_DO_DONO"
    grep -nE '(psql|pg_dump) ' "$VPS_LOG" | sed 's/^/       /'; exit 1
  fi
  printf '  ✓ com a variável nova: todo trabalho de schema vai pela conexão do dono\n'

  # O outro lado, e é ele que distingue a correção de um "trocaram tudo": na
  # MESMA execução, a sonda que confere a connection string do app tem de
  # continuar usando a do app. Um patch que substituísse a variável em bloco
  # deixaria a asserção de cima verde e esta vermelha.
  if ! grep -qF -- "psql $URL_DO_APP -tAc select 1" "$VPS_LOG"; then
    printf '  ✗ a sonda que valida a conexão do APP deixou de usar a string do app\n'
    printf '     — ela passaria a aprovar uma credencial que o app nunca vai usar.\n'
    grep -nE 'psql .* -tAc select 1$' "$VPS_LOG" | sed 's/^/       /'; exit 1
  fi
  printf '  ✓ e a conferência da conexão do app continua sendo feita com a do app\n'

  gravada="$(valor_no_env "$VPS_PROJ/.env" SUPABASE_DB_URL)"
  if [ "$gravada" != "$URL_DO_APP" ]; then
    printf '  ✗ o .env não recebeu a string do APP: [%s]\n' "$gravada"; exit 1
  fi
  printf '  ✓ e o .env continua recebendo a string do app\n'

  # A metade que dá sentido à separação: se a credencial do dono for parar no
  # `.env`, o compose a entrega ao app e ao worker por `env_file` — e o app volta
  # a ter na mão o poder que esta issue tirou dele.
  if grep -q 'SUPABASE_DB_ADMIN_URL' "$VPS_PROJ/.env"; then
    printf '  ✗ a credencial do DONO foi gravada no .env — o compose a entrega aos contêineres:\n'
    printf '       %s\n' "$(grep -m1 'SUPABASE_DB_ADMIN_URL' "$VPS_PROJ/.env")"; exit 1
  fi
  printf '  ✓ e NÃO grava a do dono no .env (que o compose entregaria aos contêineres)\n'
) || fail=1
rm -rf "$TMP_DDL_B"

echo "DDL: o update.sh reaplica o baseline pela conexão do dono"
# O update.sh é a metade que mais dói e a que ninguém vê: ele roda sozinho pelo
# cron do agent.sh, e é ele que entrega migration nova ao clone. Com a role menor
# no `.env` — que é o que `docs/deploy-selfhost/README.md` §2 recomenda — o
# `baseline.sql` passava a falhar a cada atualização, sem ninguém lendo a tela.
#
# Aqui a variável vem do `.env` de propósito: é o único jeito de o cron ter a
# credencial, e é o que a documentação manda para quem quer atualização sozinha.
# O backup entra junto (sem `--skip-backup`) porque o `pg_dump` tem o mesmo
# problema com cara pior: com role menor ele despeja só o que ela enxerga e sai
# VERDE — backup parcial que só aparece na hora de restaurar.
TMP_DDL_C="$(mktemp -d)"
(
  montar_vps "$TMP_DDL_C" "crmddlc" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
esac
exit 0
STUB
  mkdir -p "$VPS_PROJ/supabase"; : > "$VPS_PROJ/supabase/baseline.sql"
  # O update.sh decide o que instalar por TAG: sem versão publicada ele para
  # antes do banco, e o teste passaria vazio.
  (cd "$VPS_PROJ" && git init -q -b main . \
    && git -c user.email=t@exemplo -c user.name=teste add -A \
    && git -c user.email=t@exemplo -c user.name=teste commit -qm base \
    && git tag v9.9.9) >/dev/null 2>&1

  saida="$(rodar update.sh "" "SUPABASE_DB_ADMIN_URL='$URL_DO_DONO'
INTERNAL_SECRET='segredo-de-teste'
NEXT_PUBLIC_APP_URL='https://crm.exemplo.com.br'")"

  n_dump="$(grep -cE 'pg_dump ' "$VPS_LOG")"
  n_psql="$(grep -cE 'psql ' "$VPS_LOG")"
  if [ "${n_dump:-0}" -lt 1 ] || [ "${n_psql:-0}" -lt 2 ]; then
    printf '  ✗ o update.sh não chegou ao banco (pg_dump=%s psql=%s) — inconclusivo, não verde\n' \
      "${n_dump:-0}" "${n_psql:-0}"
    printf '     última linha da saída: %s\n' "$(printf '%s' "$saida" | tail -1)"; exit 1
  fi
  vistas="$(strings_de_banco)"
  if [ "$vistas" != "$URL_DO_DONO" ]; then
    printf '  ✗ a atualização não usou a conexão do dono:\n'
    printf '%s\n' "$vistas" | sed 's/^/       /'; exit 1
  fi
  printf '  ✓ baseline (%s psql) e backup (%s pg_dump) pela conexão do dono\n' "$n_psql" "$n_dump"
) || fail=1
rm -rf "$TMP_DDL_C"

echo "install.sh re-executado: deadlock no baseline faz o arquivo ser aplicado de novo"
# Sobre um banco que JÁ tem o schema, o install.sh segue o contrato do update.sh
# (sem ON_ERROR_STOP) e tinha o mesmo buraco: um `deadlock detected` com o app no
# ar deixava um `drop policy` sem o `create` seguinte — medido numa VPS real na
# v1.27.3, pelo update.sh. A função é uma só (`reaplicar_baseline`, _common.sh),
# com suíte própria em tests/shell/baseline-reaplica-apos-disputa.test.sh; este
# caso prova que o install.sh passa por ela.
TMP_REAPLICA="$(mktemp -d)"
(
  montar_vps "$TMP_REAPLICA" "crmreaplica" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
esac
case "$*" in
  # A sonda "o schema já existe?" responde que sim: é o ramo sob prova.
  *"table_name='organizations'"*) printf '1\n' ;;
  # A 1ª aplicação do baseline perde uma disputa; as seguintes saem limpas.
  *" -f /b.sql")
    marca="$(dirname "$DOCKER_LOG")/baseline-passadas"
    printf x >> "$marca"
    [ "$(wc -c < "$marca" | tr -d ' ')" = 1 ] && printf 'psql:/b.sql:16766: ERROR:  deadlock detected\n' ;;
esac
exit 0
STUB
  mkdir -p "$VPS_PROJ/supabase"; : > "$VPS_PROJ/supabase/baseline.sql"
  export BASELINE_ESPERA_S=0
  saida="$(rodar install.sh --yes)"

  # Vacuidade: sem o ramo de schema existente, não há re-aplicação para medir.
  if ! grep -q "schema já existe" <<<"$saida"; then
    printf '  ✗ o install.sh não entrou no ramo de schema existente — teste inconclusivo, não verde\n'; exit 1
  fi
  n="$(grep -c -- '-f /b.sql' "$VPS_LOG")"
  if [ "$n" != 2 ]; then
    printf '  ✗ esperava o baseline aplicado 2 vezes (deadlock, depois limpo); foram %s\n' "$n"; exit 1
  fi
  printf '  ✓ o deadlock da 1ª passada fez o install.sh aplicar o baseline de novo\n'
  if ! grep -q "✓ schema re-aplicado" <<<"$saida"; then
    printf '  ✗ a 2ª passada saiu limpa e a tela não disse ✓ schema re-aplicado:\n'
    printf '%s\n' "$saida" | grep -iE "schema|banco|deadlock" | sed 's/^/       /'; exit 1
  fi
  if grep -q "NÃO são os esperados" <<<"$saida"; then
    printf '  ✗ o deadlock da 1ª passada virou aviso, embora a 2ª tenha curado\n'; exit 1
  fi
  printf '  ✓ e o veredito é o da última passada: ✓ schema re-aplicado, sem aviso\n'
) || fail=1
rm -rf "$TMP_REAPLICA"

echo "install.sh re-executado: aviso de banco com lista grande não derruba o instalador"
# O ramo de aviso ("⚠ Erros no banco que NÃO são os esperados") imprimia com
# `| head -20`: sob pipefail, numa lista maior que o buffer do pipe (milhares de
# "must be owner" de uma role sem dono) o head fecha cedo, o printf leva SIGPIPE e
# o set -e mata o instalador ali. Nenhum caso chegava a este ramo.
TMP_AVISO_GRANDE="$(mktemp -d)"
(
  montar_vps "$TMP_AVISO_GRANDE" "crmavisogrande" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
esac
case "$*" in
  *"table_name='organizations'"*) printf '1\n' ;;
  *" -f /b.sql")
    printf 'psql:/b.sql:16766: ERROR:  deadlock detected\n'
    for i in $(seq 1 4000); do printf 'psql:/b.sql:%s: ERROR:  must be owner of table tabela_%s\n' "$i" "$i"; done ;;
esac
exit 0
STUB
  mkdir -p "$VPS_PROJ/supabase"; : > "$VPS_PROJ/supabase/baseline.sql"
  export BASELINE_ESPERA_S=0
  saida="$(rodar install.sh --yes)"

  if ! grep -q "schema já existe" <<<"$saida"; then
    printf '  ✗ o install.sh não entrou no ramo de schema existente — teste inconclusivo, não verde\n'; exit 1
  fi
  if ! grep -q "Erros no banco que NÃO são os esperados" <<<"$saida"; then
    printf '  ✗ a lista grande não chegou ao aviso de banco\n'; exit 1
  fi
  # A linha seguinte ao bloco do schema: se ela saiu, o instalador sobreviveu ao aviso.
  if ! grep -q "verificação:" <<<"$saida"; then
    printf '  ✗ o instalador morreu no aviso de banco (a verificação de tabelas, logo depois, não saiu)\n'
    printf '%s\n' "$saida" | grep -iE "schema|banco|erro" | tail -5 | sed 's/^/       /'; exit 1
  fi
  printf '  ✓ o instalador passa do aviso de banco com uma lista maior que o buffer do pipe\n'
  n="$(grep -c -- '-f /b.sql' "$VPS_LOG")"
  if [ "$n" != 3 ]; then
    printf '  ✗ a disputa no topo da lista grande não foi reconhecida: %s passada(s), esperava 3\n' "$n"; exit 1
  fi
  printf '  ✓ e a disputa no topo foi reconhecida (3 passadas)\n'
) || fail=1
rm -rf "$TMP_AVISO_GRANDE"

echo "e-mails de acesso: quem JÁ instalou também é avisado — uma vez só"
# A população realmente quebrada hoje é quem instalou ANTES de a entrevista pedir
# o token: o Site URL do projeto dela está em `localhost:3000` e nada a alcança.
# O `install.sh` dela não perguntou nada, e o bloco de e-mails do `update.sh` só
# roda COM token — então a atualização passava calada por cima do defeito.
#
# As DUAS metades são medidas aqui, e a segunda é a que impede o conserto de
# virar um resmungo mensal: avisa na primeira atualização, e nunca mais.
TMP_AVISO="$(mktemp -d)"
(
  montar_vps "$TMP_AVISO" "crmaviso" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
# A ordem que importa ao par VAPID: o que o `.env` e o ambiente têm NA HORA do
# `up` — é o que o contêiner recebe. Número de linha no script não prova ordem.
case "$*" in *" up "*)
  v="$(sed -n 's/^VAPID_PUBLIC_KEY=//p' .env 2>/dev/null | tail -1 | tr -d "\"'")"
  printf 'vapid-no-up arquivo=%s ambiente=%s\n' "${#v}" "${#VAPID_PUBLIC_KEY}" >> "$DOCKER_LOG" ;;
esac
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
esac
exit 0
STUB
  mkdir -p "$VPS_PROJ/supabase"; : > "$VPS_PROJ/supabase/baseline.sql"
  (cd "$VPS_PROJ" && git init -q -b main . \
    && git -c user.email=t@exemplo -c user.name=teste add -A \
    && git -c user.email=t@exemplo -c user.name=teste commit -qm base \
    && git tag v9.9.9) >/dev/null 2>&1

  extra="INTERNAL_SECRET='segredo-de-teste'
NEXT_PUBLIC_APP_URL='https://crm.exemplo.com.br'"
  # Sem token — o estado de quem instalou pelo caminho documentado.
  unset SUPABASE_ACCESS_TOKEN
  # O vazio que o install grava em toda instalação: o `load_env` do update.sh o
  # EXPORTA, e o par tem de vencê-lo no ambiente também.
  extra_vazio="$extra
VAPID_PUBLIC_KEY=\"\"
VAPID_PRIVATE_KEY=\"\""
  um="$(rodar update.sh "" "$extra_vazio")"
  log_um="$(cat "$VPS_LOG")"
  env_um="$(cat "$VPS_PROJ/.env")"
  dois="$(rodar update.sh "" "$extra")"

  # CONTROLE POSITIVO: sem chegar ao fim, a ausência do aviso não mede nada.
  if ! grep -q 'Atualização concluída' <<<"$um"; then
    printf '  ✗ o update.sh não chegou ao fim — cenário inconclusivo, não verde\n'
    printf '     última linha: %s\n' "$(printf '%s' "$um" | sed -E 's/\x1b\[[0-9;]*m//g' | grep -v '^$' | tail -1)"
    exit 1
  fi
  if ! grep -q 'URL Configuration' <<<"$um"; then
    printf '  ✗ a 1ª atualização passou calada pelo Site URL — quem já instalou não fica sabendo\n'
    printf '     (o Site URL dele está em localhost:3000 e ninguém consegue redefinir a senha)\n'
    exit 1
  fi
  # O domínio PREENCHIDO, não um placeholder.
  if ! grep -q 'https://crm.exemplo.com.br/auth/confirm' <<<"$um"; then
    printf '  ✗ o aviso não traz o domínio preenchido — quem lê não sabe o que escrever\n'; exit 1
  fi
  if grep -q 'URL Configuration' <<<"$dois"; then
    printf '  ✗ a 2ª atualização repetiu o aviso — atualização que resmunga ensina a ignorar a saída\n'; exit 1
  fi
  printf '  ✓ a 1ª atualização avisa (com o domínio preenchido) e a 2ª fica calada\n'
  # O par VAPID chega a quem já instalou pela atualização, ANTES de qualquer
  # `up` — medido no `up` de verdade (no dublê), não no número da linha.
  if ! grep -q '^vapid-no-up ' <<<"$log_um"; then
    printf '  ✗ nenhum `up` passou pela sonda do par — cenário inconclusivo, não verde\n'; exit 1
  fi
  if grep '^vapid-no-up ' <<<"$log_um" | grep -vq 'arquivo=87 ambiente=87$'; then
    printf '  ✗ a atualização subiu contêiner antes de o par estar no .env e no ambiente:\n%s\n' "$(grep '^vapid-no-up ' <<<"$log_um")"; exit 1
  fi
  if [ "$(grep -c '^VAPID_PUBLIC_KEY=' <<<"$env_um")" -ne 1 ]; then
    printf '  ✗ a atualização duplicou a linha VAPID_PUBLIC_KEY no .env\n'; exit 1
  fi
  printf '  ✓ a atualização cria o par de quem tinha o vazio, antes de todo `up`, no .env e no ambiente\n'
) || fail=1
rm -rf "$TMP_AVISO"

echo "estrela: o kit pede uma vez por instalação, e nunca pelo painel"
# O pedido mora em pedido_de_estrela (_common.sh), chamado pelo fim do install.sh
# e pelo fim do update.sh. Três defeitos possíveis, os três medidos aqui: o
# pedido some; o pedido volta a cada atualização (resmungo que ensina a ignorar
# a saída); o pedido sai pelo painel, cujo rabo de saída vai para a tela do app,
# onde vale a marca própria.
(
  PROJECT_DIR="$(mktemp -d)"
  inst="$(pedido_de_estrela instalacao)"
  inst2="$(pedido_de_estrela instalacao)"
  atual="$(pedido_de_estrela atualizacao)"
  rm -rf "$PROJECT_DIR"
  if [ "$(grep -c 'docs/obrigado.md' <<<"$inst")" != 1 ] || ! grep -q '☆ Star' <<<"$inst"; then
    printf '  ✗ o fim da instalação não pede a estrela (com o link de docs/obrigado.md)\n'; exit 1
  fi
  if [ -n "$inst2$atual" ]; then
    printf '  ✗ o pedido repetiu depois de já ter saído na instalação\n'; exit 1
  fi
  printf '  ✓ a instalação pede uma vez, e nem ela nem a atualização repetem\n'
) || fail=1
TMP_ESTRELA="$(mktemp -d)"
(
  montar_vps "$TMP_ESTRELA" "crmestrela" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
esac
exit 0
STUB
  mkdir -p "$VPS_PROJ/supabase"; : > "$VPS_PROJ/supabase/baseline.sql"
  (cd "$VPS_PROJ" && git init -q -b main . \
    && git -c user.email=t@exemplo -c user.name=teste add -A \
    && git -c user.email=t@exemplo -c user.name=teste commit -qm base \
    && git tag v9.9.9) >/dev/null 2>&1
  unset SUPABASE_ACCESS_TOKEN
  extra="INTERNAL_SECRET='segredo-de-teste'
NEXT_PUBLIC_APP_URL='https://crm.exemplo.com.br'"
  um="$(rodar update.sh "" "$extra")"
  dois="$(rodar update.sh "" "$extra")"
  rm -f "$VPS_PROJ/.deskcomm-estrela-pedida"
  # O painel: o agent.sh segura o cadeado e o update.sh o HERDA pelo fd.
  painel="$(exec 9>"$VPS_PROJ/.update.lock"; export DESKCOMM_UPDATE_LOCK_FD=9; rodar update.sh "" "$extra")"

  # CONTROLE POSITIVO: sem chegar ao fim, a ausência do pedido não mede nada.
  for par in "terminal:$um" "terminal-de-novo:$dois" "painel:$painel"; do
    nome="${par%%:*}"; saida="${par#*:}"
    if ! grep -q 'Atualização concluída' <<<"$saida"; then
      printf '  ✗ %s: o update.sh não chegou ao fim — cenário inconclusivo, não verde\n' "$nome"
      printf '     última linha: %s\n' "$(printf '%s' "$saida" | grep -v '^$' | tail -1)"
      exit 1
    fi
  done
  # CONTROLE: a rodada do painel tomou mesmo o caminho do cadeado herdado.
  if ! grep -q 'próximo heartbeat' <<<"$um" || grep -q 'próximo heartbeat' <<<"$painel"; then
    printf '  ✗ as rodadas não separaram terminal e painel — cenário inconclusivo, não verde\n'; exit 1
  fi
  if [ "$(grep -c 'docs/obrigado.md' <<<"$um")" != 1 ]; then
    printf '  ✗ a 1ª atualização pelo terminal não pediu a estrela uma vez (pediu %s)\n' "$(grep -c 'docs/obrigado.md' <<<"$um")"; exit 1
  fi
  if grep -q 'docs/obrigado.md' <<<"$dois"; then
    printf '  ✗ a 2ª atualização repetiu o pedido da estrela\n'; exit 1
  fi
  if grep -q 'docs/obrigado.md' <<<"$painel" || [ -e "$VPS_PROJ/.deskcomm-estrela-pedida" ]; then
    printf '  ✗ a atualização pelo painel pediu a estrela (ou gastou o marcador sem pedir)\n'; exit 1
  fi
  printf '  ✓ a 1ª atualização pelo terminal pede, a 2ª fica calada, e o painel nunca pede\n'
) || fail=1
rm -rf "$TMP_ESTRELA"

echo "e-mails de acesso: o aviso da 1ª atualização respeita a topologia"
# O aviso acima é o da NUVEM (painel do Supabase + token sbp_). Ele saía em TODA
# topologia — o install.sh nunca cria o marcador —, e mandava quem tem o
# Supabase na própria VPS a outra conta. Pelo update.sh inteiro, até o fim:
#   - Supabase próprio fora do kit: confere SITE_URL no .env DELE, sem sbp_;
#   - single-server: nada a conferir (o kit grava SITE_URL e
#     ADDITIONAL_REDIRECT_URLS), nenhum aviso.
TMP_AVISO_TOPO="$(mktemp -d)"
(
  montar_vps "$TMP_AVISO_TOPO" "crmtopo" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
  # The successful backup fixture models an empty but valid Storage archive.
  run) case " $* " in *" tar czf - "*) exec tar czf - -T /dev/null ;; esac ;;
esac
exit 0
STUB
  cp supabase-single-server.override.yml "$TMP_AVISO_TOPO/"
  mkdir -p "$VPS_PROJ/supabase"; : > "$VPS_PROJ/supabase/baseline.sql"
  (cd "$VPS_PROJ" && git init -q -b main . \
    && git -c user.email=t@exemplo -c user.name=teste add -A \
    && git -c user.email=t@exemplo -c user.name=teste commit -qm base \
    && git tag v9.9.9) >/dev/null 2>&1
  unset SUPABASE_ACCESS_TOKEN

  proprio="$(rodar update.sh "" "INTERNAL_SECRET='segredo-de-teste'
NEXT_PUBLIC_APP_URL='https://crm.exemplo.com.br'
NEXT_PUBLIC_SUPABASE_URL='https://supabase.meucliente.com.br'")"
  rm -f "$VPS_PROJ/.deskcomm-site-url-avisado"
  mkdir -p "$VPS_PROJ/.runtime/supabase"
  printf '%s\n' "SITE_URL=https://crm.exemplo.com.br" > "$VPS_PROJ/.runtime/supabase/.env"
  single="$(rodar update.sh "" "INTERNAL_SECRET='segredo-de-teste'
NEXT_PUBLIC_APP_URL='https://crm.exemplo.com.br'
NEXT_PUBLIC_SUPABASE_URL='https://crm.exemplo.com.br'
SINGLE_SERVER=1")"

  for par in "proprio:$proprio" "single:$single"; do
    nome="${par%%:*}"; saida="${par#*:}"
    # CONTROLE POSITIVO: sem chegar ao fim, a ausência do aviso não mede nada.
    if ! grep -q 'Atualização concluída' <<<"$saida"; then
      printf '  ✗ %s: o update.sh não chegou ao fim — cenário inconclusivo, não verde\n' "$nome"
      printf '     última linha: %s\n' "$(printf '%s' "$saida" | grep -v '^$' | tail -1)"
      exit 1
    fi
    if grep -qE 'sbp_|painel do Supabase' <<<"$saida"; then
      printf '  ✗ %s: a 1ª atualização mandou buscar o token sbp_ / o painel da nuvem\n' "$nome"; exit 1
    fi
  done
  if ! grep -q 'SITE_URL=https://crm.exemplo.com.br' <<<"$proprio"; then
    printf '  ✗ Supabase próprio: o aviso não manda conferir o SITE_URL no .env dele\n'; exit 1
  fi
  if grep -q 'CONFIRA UMA COISA' <<<"$single"; then
    printf '  ✗ single-server: o aviso do Site URL saiu, e o Site URL ali é do kit\n'; exit 1
  fi
  printf '  ✓ Supabase próprio confere o SITE_URL dele, single-server fica calado — nenhum pede sbp_\n'
) || fail=1
rm -rf "$TMP_AVISO_TOPO"

echo "e-mails de acesso: o single-server fica calado já na atualização que traz o conserto"
# Na atualização que traz o conserto, quem roda é o update.sh ANTIGO (o bash lê
# o arquivo que abriu; o checkout troca o inode), com o texto da nuvem embutido.
# O que ele faz depois do checkout é reler o _common.sh NOVO e chamar
# atualizar_supabase_single_server — ANTES de decidir o aviso pelo marcador. É
# no corpo dela que o marcador nasce, ou o single-server lê o sbp_ uma última vez.
#
# O antigo é o update.sh de hoje com o bloco do aviso trocado pelo texto que ele
# embutia até a v. que trouxe aviso_do_site_url (main c71a27af7): medido em
# 2026-10-08, a reconstrução é byte a byte o update.sh daquele commit. Fica
# reconstruído, e não por `git show`, porque o CI faz checkout raso.
TMP_AVISO_ANTIGO="$(mktemp -d)"
(
  montar_vps "$TMP_AVISO_ANTIGO" "crmantigo" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
  # The successful backup fixture models an empty but valid Storage archive.
  run) case " $* " in *" tar czf - "*) exec tar czf - -T /dev/null ;; esac ;;
esac
exit 0
STUB
  cp supabase-single-server.override.yml "$TMP_AVISO_ANTIGO/"
  mkdir -p "$VPS_PROJ/supabase" "$VPS_PROJ/.runtime/supabase"; : > "$VPS_PROJ/supabase/baseline.sql"
  printf '%s\n' "SITE_URL=https://crm.exemplo.com.br" > "$VPS_PROJ/.runtime/supabase/.env"
  (cd "$VPS_PROJ" && git init -q -b main . \
    && git -c user.email=t@exemplo -c user.name=teste add -A \
    && git -c user.email=t@exemplo -c user.name=teste commit -qm base \
    && git tag v9.9.9) >/dev/null 2>&1
  VELHO="$(cat <<'VELHO'
    DOM_AVISO="$(printf '%s' "${NEXT_PUBLIC_APP_URL:-https://SEU_DOMINIO}")"
    cat <<AVISO

$(c_ylw "  ─── CONFIRA UMA COISA, UMA VEZ SÓ ─────────────────────")

  Os e-mails de acesso (esqueci minha senha, confirmação de cadastro,
  aceite de convite) levam para o endereço que estiver em Authentication
  → URL Configuration, no painel do Supabase. Instalações feitas antes de
  o instalador perguntar o token do Supabase ficaram com o padrão de
  projeto novo, \`http://localhost:3000\`, que só existe na máquina de
  quem desenvolve — e aí ninguém consegue redefinir a própria senha.

  Vale conferir. Se já estiver com os valores abaixo, não há nada a fazer:

       Site URL:       ${DOM_AVISO}
       Redirect URLs:  ${DOM_AVISO%/}/auth/confirm

  Este aviso não se repete — para o instalador cuidar disso sozinho, rode
  o update com \`export SUPABASE_ACCESS_TOKEN=sbp_...\` no ambiente.
AVISO
VELHO
)"
  # ENVIRON, e não `awk -v`: o -v interpreta as barras do \` do texto.
  VELHO="$VELHO" awk '
    /^    # O texto depende da topologia \(single-server/ { next }
    /^    # ver aviso_do_site_url, em _common\.sh\./        { next }
    /^    aviso_do_site_url /                               { print ENVIRON["VELHO"]; next }
    { print }' update.sh > "$TMP_AVISO_ANTIGO/update.sh"
  # CONTROLE: sem a troca, o cenário mediria o update.sh novo outra vez.
  if grep -q 'aviso_do_site_url' "$TMP_AVISO_ANTIGO/update.sh" \
     || ! grep -qF 'export SUPABASE_ACCESS_TOKEN=sbp_' "$TMP_AVISO_ANTIGO/update.sh"; then
    printf '  ✗ não consegui reconstruir o update.sh antigo — cenário inconclusivo, não verde\n'; exit 1
  fi
  unset SUPABASE_ACCESS_TOKEN

  single="$(rodar update.sh "" "INTERNAL_SECRET='segredo-de-teste'
NEXT_PUBLIC_APP_URL='https://crm.exemplo.com.br'
NEXT_PUBLIC_SUPABASE_URL='https://crm.exemplo.com.br'
SINGLE_SERVER=1")"
  if ! grep -q 'Atualização concluída' <<<"$single"; then
    printf '  ✗ o update.sh antigo não chegou ao fim — cenário inconclusivo, não verde\n'
    printf '     última linha: %s\n' "$(printf '%s' "$single" | grep -v '^$' | tail -1)"
    exit 1
  fi
  if grep -qE 'CONFIRA UMA COISA|sbp_' <<<"$single"; then
    printf '  ✗ single-server: o update.sh antigo + _common.sh novo ainda mandou buscar o token sbp_\n'; exit 1
  fi
  printf '  ✓ update.sh antigo + _common.sh novo: o single-server não vê o aviso sbp_\n'
) || fail=1
rm -rf "$TMP_AVISO_ANTIGO"

echo "DDL: nenhum script do kit manda a string do APP para o Postgres"
# A guarda de CLASSE. Os três cenários acima provam o install.sh e o update.sh
# pelo comportamento; esta linha alcança os irmãos que nenhuma fixture roda
# (backup.sh, restore.sh, reset-mfa.sh via psql_run) — onde o mesmo defeito
# reapareceria sem ninguém ver. Um sítio que volte a `psql "$SUPABASE_DB_URL"`
# reprova aqui.
# `--exclude` para não casar as próprias frases deste arquivo — que fala do
# defeito para explicá-lo, e ficaria eternamente vermelho por citar o que vigia.
sobrando="$(grep -nE --exclude='test-validators.sh' '(psql|pg_dump) "\$SUPABASE_DB_URL"' ./*.sh 2>/dev/null || true)"
convertidos="$(grep -hoE --exclude='test-validators.sh' '(psql|pg_dump) "\$\(url_do_schema\)"' ./*.sh 2>/dev/null | grep -c . || true)"
if [ -n "$sobrando" ]; then
  printf '  ✗ script do kit ainda manda a string do app para o Postgres:\n'
  printf '%s\n' "$sobrando" | sed 's/^/       /'
  fail=1
elif [ "${convertidos:-0}" -lt 10 ]; then
  # Vacuidade: uma varredura que não achasse NADA devolveria a mesma lista vazia
  # de infratores. O número é piso, não igualdade — sítio novo não deve reprovar.
  printf '  ✗ a varredura só achou %s sítio(s) convertido(s) — ela está cega, não limpa\n' "${convertidos:-0}"
  fail=1
else
  printf '  ✓ %s sítio(s) pela conexão do schema, nenhum pela do app\n' "$convertidos"
fi

echo "integração: update.sh quando a rede do proxy sumiu"
# O guard da rede nasceu só no install.sh, e o `dc up -d` do update.sh corre o
# mesmo risco: a bridge é um artefato como outro qualquer e some num
# `docker network prune` — ou no `down -v` que o próprio kit ensina como caminho
# de recomeço. Sem o guard, a atualização morre no opaco "network X declared as
# external, but could not be found", e pior: quem roda o update.sh é o agent.sh,
# a cada 5 minutos, sem ninguém lendo a tela.
#
# A ORDEM é metade do teste: criar a rede DEPOIS do `up -d` não serviria de nada.
TMP6="$(mktemp -d)"
(
  montar_vps "$TMP6" "crmupdate" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
  # A rede sumiu (prune / down -v): o `network inspect` não acha.
  network) case "$2" in inspect) exit 1 ;; esac; exit 0 ;;
esac
exit 0
STUB
  # O update.sh decide o que instalar por TAG: sem repositório com versão
  # publicada ele para antes de chegar ao `up -d`, e o teste passaria vazio.
  (cd "$VPS_PROJ" && git init -q -b main . \
    && git -c user.email=t@exemplo -c user.name=teste add -A \
    && git -c user.email=t@exemplo -c user.name=teste commit -qm base \
    && git tag v9.9.9) >/dev/null 2>&1

  # INTERNAL_SECRET/NEXT_PUBLIC_APP_URL entram porque é o que faz o update.sh
  # chegar ao agendamento de cron — o dublê do crontab precisa ser exercitado
  # aqui também (é o que dá lastro à checagem de isolamento no fim do arquivo).
  saida="$(rodar update.sh --skip-backup "REVERSE_PROXY='traefik'
TRAEFIK_NETWORK='crmupdate_proxy'
INTERNAL_SECRET='segredo-de-teste'
NEXT_PUBLIC_APP_URL='https://crm.exemplo.com.br'")"

  # Vacuidade: se o update.sh parou antes (git, tag, dublê incompleto), a
  # ausência do erro do compose não prova nada.
  n_up="$(grep -n -E '^compose .* up -d$' "$VPS_LOG" | head -1 | cut -d: -f1)"
  if [ -z "$n_up" ]; then
    printf '  ✗ o update.sh não chegou ao "up -d" — teste inconclusivo, não verde\n'
    printf '     última linha da saída: %s\n' "$(printf '%s' "$saida" | tail -1)"; exit 1
  fi
  n_create="$(grep -n -x 'network create crmupdate_proxy' "$VPS_LOG" | head -1 | cut -d: -f1)"
  if [ -z "$n_create" ]; then
    printf '  ✗ o update.sh não recriou a rede — o "up -d" morreria em "declared as external"\n'
    printf '     chamadas de rede vistas: %s\n' "$(grep '^network' "$VPS_LOG" | tr '\n' ' ')"; exit 1
  fi
  if [ "$n_create" -gt "$n_up" ]; then
    printf '  ✗ a rede foi criada DEPOIS do "up -d" (linha %s vs %s) — tarde demais\n' "$n_create" "$n_up"; exit 1
  fi
  printf '  ✓ o update.sh recria a bridge do proxy antes de subir a stack\n'
) || fail=1
rm -rf "$TMP6"

echo "integração: update.sh quando a rede do NPM sumiu"
# NPM nunca é "nossa" bridge — ninguém cria de novo, só morre explicando ANTES
# do `up -d`, em vez do opaco "network X declared as external, but could not
# be found" (o mesmo cuidado que o Traefik já tinha, agora pro segundo proxy
# que não fala por labels).
TMP7="$(mktemp -d)"
(
  montar_vps "$TMP7" "crmupdatenpm" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
  network) case "$2" in inspect) exit 1 ;; esac; exit 0 ;;
esac
exit 0
STUB
  (cd "$VPS_PROJ" && git init -q -b main . \
    && git -c user.email=t@exemplo -c user.name=teste add -A \
    && git -c user.email=t@exemplo -c user.name=teste commit -qm base \
    && git tag v9.9.9) >/dev/null 2>&1

  saida="$(rodar update.sh --skip-backup "REVERSE_PROXY='npm'
PROXY_NETWORK_NAME='proxy_network'
INTERNAL_SECRET='segredo-de-teste'
NEXT_PUBLIC_APP_URL='https://crm.exemplo.com.br'")"

  if grep -q -E '^compose .* up -d$' "$VPS_LOG"; then
    printf '  ✗ o update.sh subiu a stack mesmo com a rede do NPM ausente\n'; exit 1
  fi
  if ! grep -q 'PROXY_NETWORK_NAME' <<<"$saida"; then
    printf '  ✗ a morte não ensina a saída (PROXY_NETWORK_NAME no .env)\n'
    printf '     saída: %s\n' "$(printf '%s' "$saida" | tail -3)"; exit 1
  fi
  printf '  ✓ o update.sh para ANTES do "up -d" e ensina a saída\n'
) || fail=1
rm -rf "$TMP7"

echo "integração: update.sh com proxy externo nunca recria o Caddy sozinho"
# `up -d --force-recreate --no-deps caddy` NOMEIA o serviço — e nomear um
# serviço ATIVA o profile dele no Compose mesmo com o override presente (é o
# mesmo defeito que o docker-compose.traefik.yml já documenta). Com um segundo
# proxy (Traefik OU NPM) já nas portas 80/443, isso sobe um Caddy que bate de
# frente com ele. A checagem por CADA valor evita que só o Traefik continue
# coberto e o NPM (o proxy novo) reproduza o defeito que motivou o guard.
caddy_skip_e2e() {  # caddy_skip_e2e <descrição> <REVERSE_PROXY> <linha extra do .env> <deve tentar recriar: sim|nao>
  local desc="$1" rp="$2" extra="$3" esperado="$4" dir tentou
  dir="$(mktemp -d)"
  (
    montar_vps "$dir" "crmcaddyskip" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
esac
exit 0
STUB
    (cd "$VPS_PROJ" && git init -q -b main . \
      && git -c user.email=t@exemplo -c user.name=teste add -A \
      && git -c user.email=t@exemplo -c user.name=teste commit -qm base \
      && git tag v9.9.9) >/dev/null 2>&1
    rodar update.sh --skip-backup "REVERSE_PROXY='${rp}'
${extra}
INTERNAL_SECRET='segredo-de-teste'
NEXT_PUBLIC_APP_URL='https://crm.exemplo.com.br'" >/dev/null
    if grep -qF -- '--force-recreate --no-deps caddy' "$VPS_LOG"; then
      tentou=sim
    else
      tentou=nao
    fi
    if [ "$tentou" = "$esperado" ]; then printf '  ✓ %s\n' "$desc"
    else printf '  ✗ %s  (tentou recriar: %s, esperado: %s)\n' "$desc" "$tentou" "$esperado"; exit 1; fi
  ) || fail=1
  rm -rf "$dir"
}
caddy_skip_e2e "caddy (default): recria o próprio proxy"       caddy   ""                                          sim
caddy_skip_e2e "traefik: nunca recria o Caddy"                  traefik "TRAEFIK_NETWORK='crmcaddyskip_proxy'"      nao
caddy_skip_e2e "npm: nunca recria o Caddy"                      npm     "PROXY_NETWORK_NAME='proxy_network'"       nao
caddy_skip_e2e "cloudflared: nunca recria o Caddy"              cloudflared "CLOUDFLARE_TUNNEL_TOKEN='token'"     nao

echo "integração: update.sh só recria o Caddy com uma configuração que o Caddy aceitou (#2724)"
# O arquivo do operador em caddy-sites/ não trava mais a atualização; em troca,
# um arquivo errado ali faria o Caddy recriado parar e levar o CRM junto. A
# guarda confere ANTES do primeiro `up -d` (a imagem nova do Caddy também
# recria o proxy no `up -d` do parque) e, recusada, deixa o proxy antigo no ar
# e diz o motivo citando caddy-sites/. O dublê faz o papel do `caddy validate`:
# recusa quando algum .caddy da pasta tem a palavra QUEBRADO, aprova senão. E
# ele lê o stdin: se o `run` herdasse o stdin de quem roda o update.sh por pipe,
# comeria o próprio script — o dublê registra se achou algo para ler.
proxy_conferido_e2e() {  # proxy_conferido_e2e <descrição> <conteúdo do .caddy> <bom|ruim>
  local desc="$1" conteudo="$2" esperado="$3" dir saida n_val n_up
  dir="$(mktemp -d)"
  (
    montar_vps "$dir" "crmcaddysites" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$*" in
  *" run "*"caddy validate"*)
    if IFS= read -r -t 1 _l; then printf 'STDIN_CONSUMIDO\n' >> "$DOCKER_LOG"; fi
    if grep -qs QUEBRADO caddy-sites/*.caddy; then
      printf 'Error: adapting config using caddyfile: /etc/caddy/sites/wiki.caddy:2: unrecognized directive: QUEBRADO\n' >&2
      exit 1
    fi
    printf 'Valid configuration\n'; exit 0 ;;
  *" config --services"*) printf 'app\nworker\nscheduler\ncaddy\nwaha\n'; exit 0 ;;
esac
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
esac
exit 0
STUB
    (cd "$VPS_PROJ" && git init -q -b main . \
      && printf 'caddy-sites/*\n' > .gitignore \
      && git -c user.email=t@exemplo -c user.name=teste add -A \
      && git -c user.email=t@exemplo -c user.name=teste commit -qm base \
      && git tag v9.9.9) >/dev/null 2>&1
    mkdir -p "$VPS_PROJ/caddy-sites"
    printf '%s\n' "$conteudo" > "$VPS_PROJ/caddy-sites/wiki.caddy"
    saida="$(rodar update.sh --skip-backup "INTERNAL_SECRET='segredo-de-teste'
NEXT_PUBLIC_APP_URL='https://crm.exemplo.com.br'" 'linha do stdin que não é do caddy
')"
    n_val="$(grep -n 'caddy validate' "$VPS_LOG" | head -1 | cut -d: -f1)"
    # `up -d --no-deps app worker` é a subida do par VAPID recém-criado, antes da
    # decisão de versão: nomeia os dois serviços e não alcança o Caddy.
    n_up="$(grep -nE '^compose .* up -d( |$)' "$VPS_LOG" | grep -v -- '--force-recreate' | grep -v -- '--no-deps app worker$' | head -1 | cut -d: -f1)"
    falhou=""
    [ -n "$n_val" ] && [ -n "$n_up" ] && [ "$n_val" -lt "$n_up" ] \
      || { printf '    a conferência não veio antes do primeiro up -d (validate=%s up=%s)\n' "$n_val" "$n_up"; falhou=1; }
    ! grep -q STDIN_CONSUMIDO "$VPS_LOG" \
      || { printf '    a conferência comeu o stdin do update.sh\n'; falhou=1; }
    if [ "$esperado" = bom ]; then
      grep -qF -- '--force-recreate --no-deps caddy' "$VPS_LOG" \
        || { printf '    com a configuração aceita o Caddy não foi recriado\n'; falhou=1; }
      grep -qE '^compose .* up -d$' "$VPS_LOG" \
        || { printf '    o up -d do parque não foi o de sempre (sem lista de serviços)\n'; falhou=1; }
      grep -q '✓ proxy recarregado' <<<"$saida" \
        || { printf '    a saída não confirma o proxy recarregado\n'; falhou=1; }
    else
      ! grep -qF -- '--force-recreate --no-deps caddy' "$VPS_LOG" \
        || { printf '    o Caddy foi recriado com a configuração recusada\n'; falhou=1; }
      ! grep -E '^compose .* up -d' "$VPS_LOG" | grep -qw caddy \
        || { printf '    um up -d do parque alcançou o caddy\n'; falhou=1; }
      grep -qE '^compose .* up -d app worker scheduler waha$' "$VPS_LOG" \
        || { printf '    o up -d do parque não subiu os outros serviços\n'; falhou=1; }
      grep -q 'caddy-sites/' <<<"$saida" && grep -q 'unrecognized directive' <<<"$saida" \
        && grep -q 'proxy anterior segue no ar' <<<"$saida" \
        || { printf '    o aviso não cita caddy-sites/ e o motivo do Caddy\n'; falhou=1; }
    fi
    if [ -z "$falhou" ]; then printf '  ✓ %s\n' "$desc"
    else printf '  ✗ %s\n     saída: %s\n' "$desc" "$(printf '%s' "$saida" | tail -4)"; exit 1; fi
  ) || fail=1
  rm -rf "$dir"
}
proxy_conferido_e2e "arquivo bom em caddy-sites/: confere e recria o proxy" \
  "$(printf 'wiki.exemplo.com.br {\n\treverse_proxy wiki:80\n}')" bom
proxy_conferido_e2e "arquivo ruim em caddy-sites/: mantém o proxy antigo e avisa" \
  "$(printf 'wiki.exemplo.com.br {\n\tQUEBRADO\n}')" ruim

echo "nome do projeto que o docker compose usa"
# O compose faz TrimLeft("_-") no basename. Sem isso, uma pasta /root/_deskcomm
# faz o kit calcular "_deskcomm" enquanto os contêineres carregam "deskcomm" — a
# instalação deixa de se reconhecer e se trata como intrusa. Medido contra o
# docker compose v2.38.2.
np_ok() {  # np_ok <caminho> <esperado>
  local real; real="$(nome_do_projeto_compose "$1")"
  if [ "$real" = "$2" ]; then printf '  ✓ %s → %s\n' "$1" "$real"
  else printf '  ✗ %s → deu [%s], esperava [%s]\n' "$1" "$real" "$2"; fail=1; fi
}
np_ok /root/deskcommcrm  deskcommcrm
np_ok /root/DeskcommCRM  deskcommcrm
np_ok /root/_deskcomm    deskcomm
np_ok /root/-deskcomm    deskcomm
np_ok /root/_-_crm       crm
np_ok /root/_123         123
np_ok /root/deskcomm.crm deskcommcrm
np_ok /root/crm_cliente  crm_cliente

echo "re-execução: o kit é chamado por caminho RELATIVO, como o README manda"
# O harness acima sempre invoca `bash "$VPS_RAIZ/$script"` — ABSOLUTO. O README
# documenta `bash install.sh` (:34) e a re-execução como suportada (:126, :138),
# e é aí que mora a diferença: um `grep ... "$0"` DEPOIS do `cd` para o diretório
# do projeto procura o script no lugar errado e morre em "No such file or
# directory", matando a 2ª execução. Passou verde por anos porque a única sonda
# que rodava o instalador usava caminho absoluto.
#
# Este caso não roda o install.sh inteiro: isola o mecanismo (o `cd` seguido da
# leitura do próprio script), que é o que regride em silêncio.
reexec_ok() {
  local desc="$1" dir raiz achou linha
  raiz="$(mktemp -d)"; dir="$raiz/deskcommcrm"; mkdir -p "$dir"
  cp ./install.sh "$raiz/install.sh"
  # A LINHA REAL do install.sh, extraída do arquivo — não uma reimplementação.
  # Reimplementar o mecanismo aqui deixaria este caso VERDE com o install.sh
  # sabotado (medido: previ 1 vermelho e observei 0 na primeira versão deste
  # arquivo). O teste tem de executar o que o kit executa.
  linha="$(grep -n 'CONHECIDAS=' "$raiz/install.sh" | head -1 | cut -d: -f2-)"
  if [ -z "$linha" ]; then
    printf '  ✗ %s — não achei a linha CONHECIDAS= no install.sh (o teste ficou cego)\n' "$desc"; fail=1; return
  fi
  achou="$(cd "$dir" && KIT_DIR="$raiz" bash -c "
    set +e
    $linha
    printf '%s' \"\$CONHECIDAS\" | grep -c . 
  " install.sh 2>/dev/null)"
  rm -rf "$raiz"
  if [ "${achou:-0}" -gt 0 ]; then printf '  ✓ %s (%s vars)\n' "$desc" "$achou"
  else printf '  ✗ %s — o kit não se encontra depois do cd; a 2ª execução morre\n' "$desc"; fail=1; fi
}
# O CONTROLE NEGATIVO. Ele foi PROMETIDO por escrito no comentário acima e
# chamado aqui, mas nunca definido — `reexec_neg` era um comando inexistente,
# que sob um script sem `set -e` só imprime "command not found" no stderr e
# segue em frente. A suíte então terminava em "todos os validadores passaram"
# tendo executado uma asserção a menos do que dizia.
#
# Sem ele, `reexec_ok` sozinho não prova nada: uma sonda que devolvesse "achei
# vars" em qualquer circunstância também ficaria verde. Este caso roda a MESMA
# linha extraída do install.sh, trocando só `$KIT_DIR/install.sh` por `"$0"` —
# a forma que o kit tinha antes do conserto — e exige que ela FALHE. Se ela
# passar, a sonda não distingue o defeito da correção e o caso de cima é
# decorativo.
reexec_neg() {
  local dir raiz linha achou
  raiz="$(mktemp -d)"; dir="$raiz/deskcommcrm"; mkdir -p "$dir"
  cp ./install.sh "$raiz/install.sh"
  linha="$(grep -n 'CONHECIDAS=' "$raiz/install.sh" | head -1 | cut -d: -f2-)"
  if [ -z "$linha" ]; then
    printf '  ✗ controle negativo — não achei a linha CONHECIDAS= no install.sh (o teste ficou cego)\n'; fail=1; rm -rf "$raiz"; return
  fi
  # A checagem de alvo vem ANTES da substituição, e olha a linha ORIGINAL. Se
  # ela olhasse a linha já reescrita, um install.sh sabotado de volta para `"$0"`
  # deixaria este caso VERDE — ele estaria medindo exatamente o que o caso de
  # cima mede, e um controle negativo que ecoa o positivo não controla nada.
  # (Medido: previ 2 vermelhos ao sabotar o fonte e observei 1, e foi assim que
  # esta vacuidade apareceu.)
  case "$linha" in
    *'"$KIT_DIR/install.sh"'*) ;;
    *) printf '  ✗ controle negativo — a linha CONHECIDAS= não usa mais $KIT_DIR; o defeito voltou ou o caso perdeu o alvo\n'; fail=1; rm -rf "$raiz"; return;;
  esac
  # A forma ANTIGA, reconstruída a partir da linha real: o `$KIT_DIR/install.sh`
  # vira `"$0"`, e nada mais muda.
  linha="${linha//\"\$KIT_DIR\/install.sh\"/\"\$0\"}"
  achou="$(cd "$dir" && KIT_DIR="$raiz" bash -c "
    set +e
    $linha
    printf '%s' \"\$CONHECIDAS\" | grep -c .
  " install.sh 2>/dev/null)"
  rm -rf "$raiz"
  if [ "${achou:-0}" -eq 0 ]; then printf '  ✓ controle negativo: com "$0" relativo depois do cd, o kit NÃO se acha\n'
  else printf '  ✗ controle negativo FALHOU — a sonda achou %s vars mesmo com o defeito; ela não distingue nada\n' "$achou"; fail=1; fi
}
reexec_neg
reexec_ok "o bloco de variáveis conhecidas acha o kit depois do cd"

echo "cron numa VPS sem crontab nenhum (#715)"
# VPS nova não tem crontab para o root: `crontab -l` sai 1. As rodadas acima
# nunca mediram isso, porque o sandbox já tinha linhas quando elas agendavam — e
# o install.sh morria em "Ativando as automações" em toda VPS recém-criada. As
# duas funções rodam aqui sob o MESMO `set -euo pipefail` do install.sh, com o
# dublê de crontab apontado para um arquivo que não existe.
cron_vazio() (
  # Subshell: `montar_vps` define VPS_* globais, e os blocos seguintes da suíte
  # não podem herdar esta fixture.
  montar_vps "$SUITE_TMP/cron-vazio" projeto < <(printf '#!/bin/sh\nexit 0\n')
  local sandbox="$SUITE_TMP/crontab-vazio.txt"; rm -f "$sandbox"
  local out rc
  out="$(cd "$VPS_PROJ" && env PATH="$VPS_RAIZ/bin:$PATH" CRONTAB_SANDBOX="$sandbox" \
    INTERNAL_SECRET=segredo-de-teste NEXT_PUBLIC_APP_URL=https://crm.exemplo.com.br PROJECT_DIR="$VPS_PROJ" \
    bash -c 'set -euo pipefail; . "$1/_common.sh"; psql_run() { :; }
             setup_event_log_drain_cron; setup_update_agent_cron; echo CHEGOU-AO-FIM' _ "$VPS_RAIZ" 2>&1)" \
    && rc=0 || rc=$?
  if [ $rc -ne 0 ] || ! grep -q CHEGOU-AO-FIM <<<"$out"; then
    printf '  ✗ agendar o cron numa VPS sem crontab derrubou o script (saída %s)\n' "$rc"; return 1
  fi
  if [ "$(grep -c '# deskcomm:' "$sandbox" 2>/dev/null)" != 2 ]; then
    printf '  ✗ esperava 2 linhas (drain + agente) no crontab, veio %s\n' "$(grep -c '# deskcomm:' "$sandbox" 2>/dev/null || echo 0)"; return 1
  fi
  printf '  ✓ sem crontab prévio, drain e agente agendados e o script segue\n'
)
cron_vazio || fail=1

echo "isolamento: a suíte não escreve no crontab da máquina"
# Isto não é hipótese defensiva: os testes JÁ escreveram 10 linhas órfãs no
# crontab do mantenedor, uma delas um `curl` com Bearer disparando a cada minuto
# para um domínio de exemplo e apontando para um diretório temporário que a
# própria suíte apaga. Rodar teste não pode mexer na máquina de quem roda.
#
# A comparação sozinha passaria por vacuidade — um crontab que ninguém tentou
# escrever fica igual por falta de tentativa, não por isolamento. Por isso a
# primeira asserção é o CONTROLE POSITIVO: o dublê tem de ter recebido as linhas
# do kit. Só quando existe uma escrita capturada é que "o real não mudou"
# significa alguma coisa.
crontab -l >"$CRONTAB_REAL_DEPOIS" 2>/dev/null || : >"$CRONTAB_REAL_DEPOIS"
if [ ! -s "$CRONTAB_SANDBOX" ] || ! grep -q '# deskcomm:' "$CRONTAB_SANDBOX"; then
  printf '  ✗ nada foi escrito no crontab de mentira — o teste não mediu isolamento nenhum\n'
  printf '     (o kit deveria ter agendado drain e agente nas rodadas de integração)\n'
  fail=1
elif ! cmp -s "$CRONTAB_REAL_ANTES" "$CRONTAB_REAL_DEPOIS"; then
  printf '  ✗ o crontab REAL da máquina mudou durante a suíte:\n'
  diff "$CRONTAB_REAL_ANTES" "$CRONTAB_REAL_DEPOIS" | sed 's/^/       /'
  fail=1
else
  printf '  ✓ o kit agendou %s linha(s) — todas no sandbox, o crontab real intacto\n' \
    "$(grep -c '# deskcomm:' "$CRONTAB_SANDBOX")"
fi

# ───────────────────────────────────────────────────────────────────────────
# A URL DOS E-MAILS DE ACESSO — a pendência aparece na TELA FINAL (#431/#426)
# ───────────────────────────────────────────────────────────────────────────
#
# Sem `SUPABASE_ACCESS_TOKEN`, o Site URL do projeto Supabase fica em
# `localhost:3000`, e o link de "esqueci minha senha" leva a uma máquina que não
# existe fora do laptop de quem desenvolve. O `marca-emails.sh` já avisava — no
# meio de um log de dez minutos, ~200 linhas antes de uma tela verde escrita
# "Instalação concluída!". Ninguém volta para ler.
#
# O que este cenário mede é a TELA FINAL: ela tem de nomear o passo que falta e
# trazer o domínio já preenchido, para o dono resolver sem procurar nada.
TMP_URL_EMAIL="$(mktemp -d)"
(
  montar_vps "$TMP_URL_EMAIL" "crmurl" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac; exit 0 ;;
esac
exit 0
STUB
  mkdir -p "$VPS_PROJ/supabase"; : > "$VPS_PROJ/supabase/baseline.sql"
  # O estado de TODA instalação feita pelo caminho documentado: sem o token.
  unset SUPABASE_ACCESS_TOKEN
  saida="$(rodar install.sh --yes)"

  # CONTROLE POSITIVO: se a instalação nem chegou ao fim, a ausência do bloco
  # abaixo não significa nada — seria sonda cega lida como aprovação.
  if ! grep -q "Instalação concluída" <<<"$saida"; then
    printf '  ✗ a instalação não chegou à tela final — cenário inconclusivo, não verde\n'; exit 1
  fi

  # ⚠ A MEDIÇÃO É SOBRE O QUE VEM DEPOIS DA TELA FINAL, e isso não é detalhe.
  # O `marca-emails.sh` já imprime "URL Configuration" e o domínio ~200 linhas
  # ANTES — que é justamente o problema desta issue. Procurar essas strings na
  # saída INTEIRA aprova o defeito: medido, com o bloco novo removido o cenário
  # ficava verde. Só o rabo da saída distingue "avisou onde ninguém lê" de
  # "avisou onde a pessoa está olhando".
  rabo="${saida##*Instalação concluída}"
  faltou=""
  grep -q "URL Configuration" <<<"$rabo" || faltou="${faltou} URL-Configuration"
  grep -q "Site URL" <<<"$rabo" || faltou="${faltou} Site-URL"
  # O domínio PREENCHIDO, não um placeholder: quem instala não deve ter de
  # descobrir qual endereço escrever.
  grep -q "https://crm.exemplo.com.br/auth/confirm" <<<"$rabo" \
    || faltou="${faltou} Redirect-URL-com-o-dominio"
  if [ -n "$faltou" ]; then
    printf '  ✗ a tela final não avisa o que falta para os e-mails de acesso funcionarem:%s\n' "$faltou"
    printf '     (sem isso, ninguém consegue redefinir a própria senha e o dono não sabe por quê)\n'
    exit 1
  fi
  printf '  ✓ a tela final repete a pendência do Site URL, com o domínio preenchido\n'
) || fail=1

# A entrevista PERGUNTA o token — senão o caminho automático nunca é alcançado
# por quem segue o README, e a pendência acima seria permanente.
if ! grep -q 'SUPABASE_ACCESS_TOKEN|' ./install.sh; then
  printf '  ✗ a entrevista do install.sh não pergunta o SUPABASE_ACCESS_TOKEN\n'
  printf '     (sem ele o marca-emails.sh sai calado e o Site URL fica em localhost)\n'
  fail=1
elif grep -qE '^\s*envq SUPABASE_ACCESS_TOKEN' ./install.sh; then
  # Ele abre a Management API, que cria e apaga projetos. Guardá-lo numa VPS
  # trocaria um bug de primeira impressão por um passivo de segurança.
  printf '  ✗ o SUPABASE_ACCESS_TOKEN está sendo gravado no .env — ele é token de CONTA\n'
  fail=1
else
  printf '  ✓ a entrevista pergunta o token e não o guarda no .env\n'
fi

# ───────────────────────────────────────────────────────────────────────────
# O ✓ VERDE DOS E-MAILS TEM DE PROVAR O SITE URL, não só os modelos
# ───────────────────────────────────────────────────────────────────────────
#
# `marca-emails.sh` declarava sucesso relendo o MARCADOR — que prova os MODELOS
# e nada mais. O `site_url` viaja no MESMO PATCH e pode não pegar: a API aceita e
# ignora (o cabeçalho do próprio script adverte contra isso), ou o passo 4
# preserva de propósito um Site URL que o operador escolheu. Nos dois casos saía
# "✓ configurados e CONFERIDOS", exit 0, NENHUMA pendência escrita — e a tela
# final da instalação ficava muda enquanto o link do "esqueci minha senha"
# continuava levando para outro lugar. Falha em verde, que é a pior.
#
# O dublê de `curl` reproduz exatamente isso: devolve o que o PATCH mandou (logo,
# COM o marcador — o caminho verde é alcançado de verdade) e força o `site_url`
# de volta para outro domínio.
TMP_SITEURL="$(mktemp -d)"
(
  KIT_AQUI="$PWD"
  cp "$KIT_AQUI/marca-emails.sh" "$KIT_AQUI/_common.sh" "$KIT_AQUI/_manifestos.sh" "$TMP_SITEURL/" || exit 1
  mkdir -p "$TMP_SITEURL/../supabase/templates" 2>/dev/null
  # Os modelos moram em ../supabase/templates relativo ao script.
  mkdir -p "$TMP_SITEURL/kit" "$TMP_SITEURL/supabase/templates"
  cp "$KIT_AQUI/marca-emails.sh" "$KIT_AQUI/_common.sh" "$KIT_AQUI/_manifestos.sh" "$KIT_AQUI/_i18n.sh" "$TMP_SITEURL/kit/"
  cp "$KIT_AQUI/../supabase/templates/confirmation.html" \
     "$KIT_AQUI/../supabase/templates/recovery.html" "$TMP_SITEURL/supabase/templates/" || exit 1

  mkdir -p "$TMP_SITEURL/bin"
  cat > "$TMP_SITEURL/bin/curl" <<'STUB'
#!/usr/bin/env bash
# Dublê da Management API. Guarda o corpo do PATCH e o devolve nos GETs
# seguintes — com o site_url trocado por outro domínio, que é o defeito.
ESTADO="$TMPDIR_STUB/estado.json"
corpo=""; metodo=GET
prev=""
for a in "$@"; do
  case "$prev" in -X) metodo="$a";; -d) corpo="$a";; esac
  prev="$a"
done
if [ "$metodo" = PATCH ]; then
  printf '%s' "$corpo" > "$ESTADO"
  printf '{}'
  exit 0
fi
if [ -s "$ESTADO" ]; then
  sed 's#"site_url": "[^"]*"#"site_url": "https://outro-dominio.exemplo.com"#' "$ESTADO"
else
  printf '{"site_url": "https://outro-dominio.exemplo.com", "uri_allow_list": ""}'
fi
STUB
  chmod +x "$TMP_SITEURL/bin/curl"

  PEND="$TMP_SITEURL/pendencia.txt"
  saida="$(cd "$TMP_SITEURL/kit" && PATH="$TMP_SITEURL/bin:$PATH" \
    TMPDIR_STUB="$TMP_SITEURL" PENDENCIA_ARQUIVO="$PEND" \
    SUPABASE_ACCESS_TOKEN=sbp_de_teste \
    NEXT_PUBLIC_SUPABASE_URL=https://abcdefghijklm.supabase.co \
    NEXT_PUBLIC_APP_URL=https://crm.exemplo.com.br \
    APP_NAME='Loja Teste' bash ./marca-emails.sh --env /dev/null 2>&1)"; rc=$?

  # CONTROLE POSITIVO: se o dublê não levou o script até o caminho VERDE, a
  # ausência de pendência abaixo não mede nada — mediria um script que morreu.
  if ! grep -q 'CONFERIDOS' <<<"$saida"; then
    printf '  ✗ o dublê não levou o script ao caminho verde — cenário inconclusivo, não verde\n'
    printf '     (rc=%s, última linha: %s)\n' "$rc" \
      "$(printf '%s' "$saida" | sed -E 's/\x1b\[[0-9;]*m//g' | grep -v '^$' | tail -1)"
    exit 1
  fi
  if [ "$rc" -ne 0 ]; then
    printf '  ✗ o script saiu %s — ele NÃO pode derrubar o install.sh\n' "$rc"; exit 1
  fi
  if [ ! -s "$PEND" ]; then
    printf '  ✗ o Site URL ficou em outro domínio e NENHUMA pendência foi escrita\n'
    printf '     (o ✓ verde provou só os modelos; a tela final da instalação fica muda\n'
    printf '      e ninguém consegue redefinir a própria senha)\n'
    exit 1
  fi
  if ! grep -q 'outro-dominio.exemplo.com' "$PEND"; then
    printf '  ✗ a pendência não diz ONDE o Site URL está — quem lê não sabe o que conferir\n'; exit 1
  fi
  printf '  ✓ modelos no ar mas Site URL em outro domínio: o script anota a pendência (não some no verde)\n'
) || fail=1
rm -rf "$TMP_SITEURL"

# E a tela final da instalação REPETE o motivo, em vez de descartá-lo: o arquivo
# de pendência já era escrito e nunca lido.
if ! grep -q 'PENDENCIA_EMAIL"$' ./install.sh && ! grep -q 'sed .*PENDENCIA_EMAIL' ./install.sh; then
  printf '  ✗ a tela final não mostra o motivo gravado pelo marca-emails.sh\n'; fail=1
else
  printf '  ✓ a tela final repete o motivo que o passo automático encontrou\n'
fi

# —— ...e também não o guarda no RASCUNHO de retomada ——
#
# A guarda acima é um `grep` por `envq SUPABASE_ACCESS_TOKEN`, e `.env` é OUTRO
# ARQUIVO: ela é cega para esta categoria inteira. O `ask_one` chama
# `save_partial` para toda resposta aceita, e `save_partial` escreve em
# `.env.partial` — então o token de CONTA ficava no disco desde a pergunta até o
# `rm -f` que só roda depois de o `.env` ser escrito, e qualquer aborto no meio o
# deixava lá (a tentativa seguinte ainda o recarregava, com "✓ retomando").
# Isso desmentia a promessa escrita em três lugares — README, o comentário do
# campo, e o fragmento em `.changes/`.
#
# Este cenário mede COMPORTAMENTO, não texto: roda o `ask_one` de verdade e
# procura o valor no disco. Ele tem controle positivo (uma chave que DEVE ser
# guardada, respondida na mesma sessão) — sem ele, um `save_partial` quebrado de
# qualquer outro jeito deixaria o arquivo vazio e o teste ficaria verde pelo
# motivo errado.
TMP_RASCUNHO="$(mktemp -d)"
(
  KIT_AQUI="$PWD"
  cd "$TMP_RASCUNHO" || exit 1
  cp "$KIT_AQUI/install.sh" "$KIT_AQUI/_common.sh" "$KIT_AQUI/_manifestos.sh" "$KIT_AQUI/_i18n.sh" . || exit 1
  INSTALL_SH_LIB=1 . ./install.sh >/dev/null 2>&1
  set +e   # o install.sh liga `set -e`; aqui as sondas precisam poder sair != 0

  # Controle positivo primeiro: se ESTA não for guardada, a ausência do token
  # abaixo não prova nada.
  printf 'sr_CHAVE_DE_SERVICO_DE_TESTE\n' \
    | ask_one SUPABASE_SERVICE_ROLE_KEY 'SR' '' '' secret '' >/dev/null 2>&1
  printf 'sbp_TOKEN_DE_CONTA_DE_TESTE\n' \
    | ask_one SUPABASE_ACCESS_TOKEN 'Token' '' '' secret opcional >/dev/null 2>&1

  if ! grep -q 'sr_CHAVE_DE_SERVICO_DE_TESTE' .env.partial 2>/dev/null; then
    printf '  ✗ sonda cega: nem a chave que DEVE ser guardada apareceu no rascunho\n'
    printf '     (cenário inconclusivo, não verde — sem controle positivo a ausência do token não mede nada)\n'
    exit 1
  fi

  # O valor, em QUALQUER arquivo do diretório — não só no `.env.partial`, e não
  # o nome da variável: um `.tmp.$$` deixado para trás vaza o mesmo segredo.
  vazou="$(grep -rl 'sbp_TOKEN_DE_CONTA_DE_TESTE' . 2>/dev/null | tr '\n' ' ')"
  if [ -n "$vazou" ]; then
    printf '  ✗ o SUPABASE_ACCESS_TOKEN foi para o disco:%s\n' " $vazou"
    printf '     (é token de CONTA — abre a Management API, que cria e apaga projetos.\n'
    printf '      O README promete que ele "não fica salvo"; um aborto antes do fim o deixava lá)\n'
    exit 1
  fi

  # E o efeito colateral do conserto não pode ser perder a retomada: o que o
  # rascunho existe para guardar continua guardado.
  if [ "$(valor_no_env .env.partial SUPABASE_SERVICE_ROLE_KEY)" != 'sr_CHAVE_DE_SERVICO_DE_TESTE' ]; then
    printf '  ✗ pular o token levou junto o resto do rascunho — a retomada quebrou\n'; exit 1
  fi
  printf '  ✓ o token de conta não entra no rascunho, e a retomada das outras respostas segue de pé\n'
) || fail=1
rm -rf "$TMP_RASCUNHO"

# E a tela DIZ que o token vai ser perguntado de novo. Sem isso, quem retoma vê
# "N respostas guardadas" e em seguida a mesma pergunta — que lê como defeito.
if ! grep -q 'nunca entra no rascunho' ./install.sh; then
  printf '  ✗ a tela de retomada não avisa que o token será perguntado de novo\n'; fail=1
else
  printf '  ✓ a tela de retomada avisa que o token de conta é perguntado de novo\n'
fi

echo "bootstrap do dono: o heredoc do SQL não pode conter crase"
# O `<<SQL` da etapa 8 NÃO é citado — de propósito, porque o bloco interpola
# OWNER_EMAIL, APP_LOCALE e AI_PROVIDER. O preço é que o bash também executa
# substituição de comando lá dentro, comentário incluído. Medido numa instalação
# real: um comentário escrito `-- \`locale\` aqui` fez o bash rodar o comando
# `locale` e injetar a saída dele no meio do bloco, e o psql morreu com
#   ERROR:  "language" is not a known variable
#   LINE 11: LANGUAGE=
# com o banco já provisionado e o .env já escrito — a instalação parava no passo
# mais tarde de todos. O próprio install.sh avisa sobre isso 60 linhas abaixo do
# ponto onde a crase entrou; o aviso não impediu, o teste impede.
crases_no_sql="$(awk '/<<SQL/{dentro=1; next} /^SQL$/{dentro=0} dentro' ./install.sh | grep -n '`' || true)"
if [ -n "$crases_no_sql" ]; then
  printf '  ✗ crase dentro do heredoc <<SQL — o bash vai EXECUTAR isso e quebrar a criação do dono:\n'
  printf '%s\n' "$crases_no_sql" | sed 's/^/       /'; fail=1
else
  printf '  ✓ o heredoc do bootstrap do dono está livre de crase\n'
fi

echo "troca do e-mail de login (change-email.sh, issue #5073)"
# O caminho e o corpo do PUT são montados por duas funções PURAS de _common.sh
# (`url_admin_user`, `corpo_troca_de_email`) justamente para serem conferidos
# aqui, sem VPS e sem GoTrue. O que este bloco NÃO prova: que o GoTrue aceita o
# pedido — isso foi medido com um servidor de mentira no PR da #5073, e é
# declarado como não medido contra um GoTrue real.
#
# O corpo é comparado BYTE A BYTE: `email_confirm` ausente faria o GoTrue
# mandar a confirmação para o endereço novo e a troca ficaria pendente para
# sempre numa instalação sem SMTP — um "campo a mais" aqui é a diferença entre
# o dono entrar e o dono não entrar.
url_supabase_antes="${NEXT_PUBLIC_SUPABASE_URL:-}"
NEXT_PUBLIC_SUPABASE_URL="https://abcdefghijklmnop.supabase.co"
uid_teste="11111111-2222-3333-4444-555555555555"

corpo_esperado='{"email":"dono@empresa.com.br","email_confirm":true}'
corpo_obtido="$(corpo_troca_de_email dono@empresa.com.br 2>/dev/null)"
if [ "$corpo_obtido" = "$corpo_esperado" ]; then
  printf '  ✓ o corpo é exatamente %s\n' "$corpo_esperado"
else
  printf '  ✗ o corpo saiu %s (esperado %s)\n' "$corpo_obtido" "$corpo_esperado"; fail=1
fi

url_esperada="https://abcdefghijklmnop.supabase.co/auth/v1/admin/users/${uid_teste}"
url_obtida="$(url_admin_user "$uid_teste")"
if [ "$url_obtida" = "$url_esperada" ]; then
  printf '  ✓ o caminho é /auth/v1/admin/users/<uid>\n'
else
  printf '  ✗ o caminho saiu %s\n' "$url_obtida"; fail=1
fi

# Barra final no .env (quem edita à mão deixa) não pode virar `//auth/v1`.
NEXT_PUBLIC_SUPABASE_URL="https://abcdefghijklmnop.supabase.co/"
if [ "$(url_admin_user "$uid_teste")" = "$url_esperada" ]; then
  printf '  ✓ a barra final do NEXT_PUBLIC_SUPABASE_URL não vira barra dupla\n'
else
  printf '  ✗ barra final no NEXT_PUBLIC_SUPABASE_URL quebrou o caminho: %s\n' "$(url_admin_user "$uid_teste")"; fail=1
fi

# Guarda do corpo: aspa ou barra invertida no endereço quebrariam o JSON, e um
# corpo quebrado o GoTrue recusaria com uma mensagem que não fala do endereço.
if corpo_troca_de_email 'dono"x@empresa.com.br' >/dev/null 2>&1; then
  printf '  ✗ aspa no endereço passou pela guarda do corpo — o JSON sairia quebrado\n'; fail=1
else
  printf '  ✓ aspa no endereço é recusada antes de virar corpo JSON\n'
fi
if corpo_troca_de_email 'dono\x@empresa.com.br' >/dev/null 2>&1; then
  printf '  ✗ barra invertida no endereço passou pela guarda do corpo\n'; fail=1
else
  printf '  ✓ barra invertida no endereço é recusada antes de virar corpo JSON\n'
fi

NEXT_PUBLIC_SUPABASE_URL="$url_supabase_antes"

echo
if [ "$fail" = 0 ]; then echo "todos os validadores passaram"; else echo "FALHOU"; fi
exit "$fail"
