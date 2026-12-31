#!/usr/bin/env bash
#
# Sobe os e-mails de ACESSO (criar conta e recuperar senha) com a marca da
# instalação — assunto, corpo, cor do botão — e configura Site URL / Redirect
# URLs, que são pré-requisito do link funcionar.
#
#   bash marca-emails.sh                      # lê ../.env e sobe
#   bash marca-emails.sh --render-em /tmp/x   # só renderiza, não sobe nada
#
# ── POR QUE ISTO É UM SCRIPT, E NÃO UMA FUNÇÃO DO APP ───────────────────────
#
# Estes dois e-mails são renderizados pelo GoTrue, um TERCEIRO PROCESSO que
# roda na infraestrutura do Supabase. Nenhum TypeScript nosso executa ali: não
# existe `marcaDaSaida()` a chamar, não existe resolvedor a plugar. O único
# canal é texto empurrado por API. Por isso o artefato entregável não é o HTML
# — é o mecanismo que o sobe.
#
# E ele importa mais que os outros e-mails: o de confirmação de conta é o
# PRIMEIRO artefato que qualquer usuário de um revendedor recebe. Sem este
# script, ele chega dizendo "Confirm Your Signup" em inglês, no modelo padrão
# do Supabase, sem marca nenhuma.
#
# ── O QUE FOI MEDIDO (2026-08-14) ──────────────────────────────────────────
#
# O comentário de `app/auth/confirm/route.ts` afirmava que editar o corpo do
# e-mail exige SMTP customizado. Medido contra a Management API real:
#
#   PATCH /v1/projects/{ref}/config/auth  {"mailer_templates_confirmation_content": …}
#     → HTTP 200 num projeto com `smtp_host: null`
#     → GET seguinte devolve o conteúdo BYTE A BYTE
#
# Ou seja: o corpo do e-mail é editável sem SMTP próprio. O que o SMTP próprio
# resolve é o VOLUME (o remetente embutido do Supabase tem limite baixo).
#
# Também medido: projeto pausado responde `400 {"message":"Project is paused."}`.
# Por isso o passo de RELEITURA abaixo não é zelo — é a diferença entre "subiu"
# e "a API respondeu alguma coisa". Um script que confia no 2xx reporta sucesso
# num projeto pausado.
#
# ── NUNCA DERRUBA QUEM O CHAMA ─────────────────────────────────────────────
#
# `install.sh` e `update.sh` chamam este script. Falta de token, Supabase
# próprio (sem Management API), projeto pausado, rede fora: tudo imprime o que
# fazer e sai 0. Uma instalação não pode morrer porque o e-mail de boas-vindas
# ficou em inglês.
#
# Dependências: as mesmas do kit (bash + curl + awk). Sem jq, sem python.

set -uo pipefail

KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
PROJ_DIR="$(cd "$KIT_DIR/.." && pwd)"
API="https://api.supabase.com/v1"

# shellcheck source=_common.sh
. "$KIT_DIR/_common.sh"

# Vazio até o fim do laço: assim `--projeto` e `--env` não dependem da ordem
# em que forem passados.
ENV_FILE=""
RENDER_EM=""
while [ $# -gt 0 ]; do
  case "$1" in
    --render-em) RENDER_EM="${2:-}"; shift 2 || shift;;
    --env)       ENV_FILE="${2:-}";  shift 2 || shift;;
    # O `install.sh` pode ter sido chamado de FORA do repositório (ele clona e
    # entra), e aí `KIT_DIR/..` não é a raiz do projeto — nem o `.env` nem
    # `supabase/templates/` estariam lá. Quem sabe onde o projeto está é quem
    # chama; por isso a origem é um parâmetro, não uma adivinhação.
    --projeto)   PROJ_DIR="${2:-}"; shift 2 || shift;;
    -h|--help)   sed -n '2,8p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0;;
    *)           c_ylw "opção desconhecida: $1"; exit 0;;
  esac
done
[ -n "$ENV_FILE" ] || ENV_FILE="$PROJ_DIR/.env"

# Sai bem-sucedido depois de ensinar o passo manual. É o contrato deste script:
# ele informa, não interrompe.
# A pendência sai em ARQUIVO, quando quem chama pede. Sem isso, o aviso morre no
# meio de um log de 10 minutos e a instalação termina com uma tela verde de
# "concluído" — e o dono só descobre que o reset de senha aponta para localhost
# quando alguém tenta usá-lo. (issue #431/#426)
#
# Separada de `instrua_e_saia` porque nem toda pendência encerra o script: o
# passo dos e-mails tem um desfecho PARCIAL — os modelos sobem e o Site URL não
# —, e ali é preciso anotar sem abortar o que ainda vai dar certo.
anota_pendencia() {
  [ -n "${PENDENCIA_ARQUIVO:-}" ] || return 0
  printf '%s\n' "$1" > "$PENDENCIA_ARQUIVO" 2>/dev/null || true
}

instrua_e_saia() {
  anota_pendencia "$1"
  printf '\n' >&2
  c_ylw "⚠ $1"
  printf '\n' >&2
  # O passo manual DEPENDE DA TOPOLOGIA — "no painel do Supabase" só existe na
  # nuvem. A régua é a MESMA de `aviso_do_site_url` (_common.sh:585): o
  # `SINGLE_SERVER=1` é o Supabase do próprio kit, `NEXT_PUBLIC_SUPABASE_URL` em
  # `*.supabase.co` (ou vazia, topologia desconhecida) é a nuvem, e outra URL é
  # um Supabase próprio. Sem este corte, quem tem o Supabase na VPS era mandado
  # a um painel da nuvem onde o projeto dele não existe — e o caminho que vale
  # ali (o `.env` do Supabase, ou o `update.sh` do kit) nunca aparecia.
  local topologia
  if [ "${SINGLE_SERVER:-0}" = "1" ]; then
    topologia="kit"
  else
    case "${NEXT_PUBLIC_SUPABASE_URL:-}" in
      https://*.supabase.co*|"") topologia="nuvem";;
      *) topologia="proprio";;
    esac
  fi
  case "$topologia" in
  kit)
    # O Supabase é o do kit: os moldes moram no GoTrue desta VPS (gravados por
    # `gravar_modelos_do_gotrue`, _common.sh — #2109) e o Site URL sai do `.env`
    # do Supabase. Não há painel da nuvem a abrir.
    local dir_sb
    dir_sb="$(PROJECT_DIR="$PROJ_DIR" dir_do_supabase)"
    c_dim "  Este Supabase é o do kit (na VPS) — o caminho é o do kit, não um painel:"
    c_dim "    bash hostgator-setup-kit/update.sh   # grava os moldes no GoTrue e reinicia o auth"
    c_dim "    Site URL / Redirect URLs, no .env do Supabase desta VPS (${dir_sb}/.env):"
    c_dim "         SITE_URL:                 ${APP_URL:-https://SEU_DOMINIO}"
    c_dim "         ADDITIONAL_REDIRECT_URLS: ${APP_URL:-https://SEU_DOMINIO}/auth/confirm"
    c_dim "    (ao mudar o .env, recrie o auth; um restart não relê o .env: cd ${dir_sb} && docker compose up -d --no-deps auth)"
    ;;
  proprio)
    # Supabase próprio FORA do kit: também não há painel da nuvem — a
    # conferência é no `.env` DELE (mesmo texto de aviso_do_site_url).
    c_dim "  Seu Supabase é próprio (não é da nuvem) — o caminho é o .env DELE:"
    c_dim "    Site URL / Redirect URLs:"
    c_dim "         SITE_URL:                 ${APP_URL:-https://SEU_DOMINIO}"
    c_dim "         ADDITIONAL_REDIRECT_URLS: ${APP_URL:-https://SEU_DOMINIO}/auth/confirm"
    c_dim "    ao mudar, recrie o auth dele: docker compose up -d auth (na pasta do Supabase)"
    c_dim "    Modelos: aponte GOTRUE_MAILER_TEMPLATES_* para a rota do app, que resolve a marca pelo banco."
    ;;
  *)
    c_dim "  Para fazer à mão, no painel do Supabase:"
    c_dim "    1. Authentication → URL Configuration"
    c_dim "         Site URL:      ${APP_URL:-https://SEU_DOMINIO}"
    c_dim "         Redirect URLs: ${APP_URL:-https://SEU_DOMINIO}/auth/confirm"
    c_dim "    2. Authentication → Email Templates → Confirm signup / Reset password"
    c_dim "         <a href=\"{{ .RedirectTo }}&token_hash={{ .TokenHash }}\">Confirmar</a>"
    c_dim "         ⚠ o separador é & — um ? aqui quebra o link (vira ?type=x?token_hash=y)"
    ;;
  esac
  printf '\n' >&2
  exit 0
}

# ── 1. A marca, lida do .env da instalação ─────────────────────────────────
[ -f "$ENV_FILE" ] && load_env "$ENV_FILE"

APP_NOME="${APP_NAME:-}"
[ -n "${APP_NOME//[[:space:]]/}" ] || APP_NOME="DeskcommCRM"
APP_URL="${NEXT_PUBLIC_APP_URL:-}"

# `#506d48` é o accent do tema claro do produto (grau 600 da rampa em
# lib/branding/regua-do-produto.ts) — o mesmo piso que `lib/branding/saida.ts`
# usa nos e-mails. Não é uma cor inventada aqui.
#
# A cor sai do `.env`, e desde 2026-08-14 o `install.sh` PERGUNTA e grava
# `APP_ACCENT_HEX` (campo em `FIELDS`, validado por `v_hex`, escrito pelo `envq`
# do bloco `} > .env`). Antes disso ele não gravava a chave — medido em
# `c8fc877d`: `grep -c APP_ACCENT_HEX install.sh` → 0 —, e a consequência não era
# teórica: o revendedor punha o nome dele na instalação e recebia o VERDE DO
# PRODUTO no primeiro e-mail que o cliente dele abria, em ~100% das instalações.
#
# ⚠️ LIMITE QUE PERMANECE: quem trocar a cor DEPOIS, pela tela `/admin/marca`,
# NÃO vê os e-mails de acesso acompanharem — eles são texto estático dentro do
# GoTrue e só mudam quando este script roda de novo. O que a entrevista conserta
# é o ponto de partida (a cor da instalação nasce certa); a defasagem posterior
# continua de pé.
#
# Esta defasagem é INERENTE ao mecanismo, não a esta escolha de fonte: o GoTrue
# guarda o texto do e-mail, não uma referência ao nosso resolvedor. Trocar o
# `.env` pelo banco como origem mudaria QUAL valor velho fica gravado, não o
# fato de ele ficar. Quem mexer aqui esperando "ler do banco resolve" precisa
# saber disso antes de escrever a primeira linha.
ACCENT="${APP_ACCENT_HEX:-}"
case "$ACCENT" in
  \#[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]) ;;
  *) ACCENT="#506d48";;
esac

# O IDIOMA do assunto (#4302). O corpo do e-mail é o molde que o app serve, e
# esse já sai em `APP_LOCALE`; o assunto viaja neste PATCH, como texto. Fixo em
# português, uma instalação em espanhol recebia corpo « Confirma tu correo » na
# caixa com « Confirme seu e-mail » por cima. A frase literal por idioma mora
# em `assunto_do_email_de_acesso` (_common.sh), a mesma dos dois lados do kit.
IDIOMA_EMAIL="$(idioma_da_instalacao "$ENV_FILE")"
ASSUNTO_CONFIRMACAO="$(assunto_do_email_de_acesso confirmation "$IDIOMA_EMAIL" "$APP_NOME")"
ASSUNTO_RECOVERY="$(assunto_do_email_de_acesso recovery "$IDIOMA_EMAIL" "$APP_NOME")"

# A frente do botão: preto ou branco, pela luminância relativa da cor de fundo.
#
# Isto DUPLICA a decisão de `melhorFrenteSobre` (lib/branding/contraste.ts) —
# de propósito, porque bash não importa TypeScript e a alternativa seria
# `#ffffff` fixo. E `#ffffff` fixo é o defeito concreto: uma marca amarela
# colada pelo revendedor produz texto branco sobre amarelo, ilegível, no
# PRIMEIRO e-mail que o cliente dele recebe. As duas implementações decidem a
# mesma coisa binária; divergir só é possível num intervalo estreito em torno
# do limiar, e nele as duas escolhas são legíveis.
frente_sobre() {
  local hex="${1#\#}"
  # `index()` numa tabela, e NÃO `strtonum("0x..")`: strtonum é extensão do
  # gawk. O Ubuntu de VPS traz mawk como `awk` por padrão e o macOS traz o awk
  # do BSD — em nenhum dos dois strtonum existe, e o erro ("calling undefined
  # function") derrubaria a função no cliente e não aqui.
  awk -v h="$hex" '
    function hexv(c) { return index("0123456789abcdef", tolower(c)) - 1 }
    function par(s)  { return hexv(substr(s,1,1))*16 + hexv(substr(s,2,1)) }
    BEGIN{
      r=par(substr(h,1,2)); g=par(substr(h,3,2)); b=par(substr(h,5,2));
      # Luminância perceptual (Rec. 601). Suficiente para escolher entre preto e
      # branco; não é o cálculo WCAG completo, e o comentário acima diz por quê.
      y=(0.299*r + 0.587*g + 0.114*b)/255;
      print (y > 0.6 ? "#171f15" : "#ffffff");
    }'
}
ACCENT_FG="$(frente_sobre "$ACCENT")"

# ── 2. Renderiza os modelos ────────────────────────────────────────────────
MARCADOR="marca-emails $(date +%s)"

# Substituição LITERAL, não `sed s|…|…|`. O nome da marca é texto que o
# operador digita: "Vendas & Cia" faria o `&` do lado direito de um `sed` valer
# como "o trecho casado" e o e-mail sairia dizendo "Vendas __APP_NAME__ Cia".
# `|`, `\` e `/` no nome têm famílias de estrago parecidas. `index`/`substr` não
# interpretam caractere nenhum.
trocar() {  # trocar <chave> <valor>   (texto em stdin, resultado em stdout)
  awk -v k="$1" -v v="$2" '{
    out=""; s=$0;
    while ((p=index(s,k))>0) { out = out substr(s,1,p-1) v; s = substr(s,p+length(k)) }
    print out s
  }'
}

# O nome da marca entra em TEXTO HTML. Sem escape, uma marca chamada
# `Loja <b>Top</b>` injeta markup no corpo do e-mail, e `&` cru já é HTML
# inválido. Só o corpo é escapado — o ASSUNTO é cabeçalho de e-mail, texto
# puro, e `&amp;` ali apareceria literalmente na caixa de entrada.
#
# Feito com `trocar` (index/substr do awk) e NÃO com `${s//&/&amp;}`: o bash
# 5.2 passou a expandir `&` no lado direito de `${x//p/r}` para o trecho
# CASADO, como o sed sempre fez. Medido aqui: `Loja <b>Top</b> & Cia` saía
# `Loja <lt;b>gt;Top...` — o `&` de `&lt;` virava o próprio `<`. Escapar com
# `\&` consertaria no 5.2 e quebraria no bash 4 de uma VPS antiga, que é
# exatamente o público do kit.
escapar_html() {
  printf '%s' "$1" \
    | trocar '&' '&amp;' \
    | trocar '<' '&lt;' \
    | trocar '>' '&gt;' \
    | trocar '"' '&quot;'
}

# Tira o bloco de comentário de manutenção do topo do modelo — ele fala de
# placeholder, de `--render-em` e do porquê do `&`, tudo endereçado a quem edita
# o repositório. Empurrar isso para dentro do e-mail de todo cliente do
# revendedor seria vazar nota interna (e o próprio texto do comentário sairia
# com os placeholders já substituídos, o que confunde ainda mais).
sem_nota_interna() {
  awk 'BEGIN{ pulando=0 }
       NR==1 && $0 ~ /^[[:space:]]*<!--/ { pulando=1 }
       pulando==1 { if ($0 ~ /-->/) { pulando=0 }; next }
       { print }'
}

renderizar() {  # renderizar <arquivo>
  local arq="$1"
  [ -f "$arq" ] || return 1
  # O marcador é a PROVA de releitura (passo 6): ASCII puro e sem `<`, `>` nem
  # `&` no texto que será procurado, porque o JSON que a API devolve escapa
  # esses três (`<`, `>`, `&`) e um grep pelo original falharia
  # num conteúdo que subiu perfeitamente.
  printf '<!-- %s -->\n' "$MARCADOR"
  sem_nota_interna < "$arq" \
    | trocar "__APP_NAME__" "$(escapar_html "$APP_NOME")" \
    | trocar "__ACCENT_FG__" "$ACCENT_FG" \
    | trocar "__ACCENT__" "$ACCENT"
}

HTML_CONFIRM="$(renderizar "$PROJ_DIR/supabase/templates/confirmation.html")" || instrua_e_saia "não achei supabase/templates/ — rode de dentro do repositório."
HTML_RECOVERY="$(renderizar "$PROJ_DIR/supabase/templates/recovery.html")" || instrua_e_saia "não achei supabase/templates/ — rode de dentro do repositório."

if [ -n "$RENDER_EM" ]; then
  # Renderiza os modelos com a marca do .env e para por aqui.
  #
  # ATENCAO -- ISTO NAO E O CAMINHO SELF-HOSTED. `GOTRUE_MAILER_TEMPLATES_*`
  # NAO aceita caminho de arquivo: o que nao comeca com `http` o GoTrue COLA no
  # fim do SITE_URL e busca por HTTP (supabase/auth v2.196.0,
  # internal/mailer/templatemailer/template.go:456). Apontar para um arquivo faz
  # ele buscar `https://SEU_DOMINIO/caminho/do/arquivo`, receber a tela de login
  # e mandar ISSO por e-mail -- medido em 2026-09-09, e o Gmail marcou como
  # phishing.
  #
  # Quem roda self-hosted aponta para a ROTA DO APP (ver abaixo). Este ramo
  # serve para inspecionar o HTML antes, ou para quem prefere servir por conta
  # propria num caminho HTTP seu.
  mkdir -p "$RENDER_EM" || instrua_e_saia "não consegui escrever em $RENDER_EM"
  printf '%s\n' "$HTML_CONFIRM"  > "$RENDER_EM/confirmation.html"
  printf '%s\n' "$HTML_RECOVERY" > "$RENDER_EM/recovery.html"
  c_grn "✓ modelos renderizados em $RENDER_EM (marca: $APP_NOME, accent: $ACCENT)"
  c_dim "  Isto e so o HTML renderizado -- NAO aponte GOTRUE_MAILER_TEMPLATES_* para estes arquivos."
  c_dim "  Num Supabase proprio, aponte para a rota do app, que resolve a marca pelo BANCO:"
  # No single-server o auth alcanca o app pela rede privada, nao pelo dominio
  # publico (#2587) -- e quem grava e o update.sh.
  if [ "${SINGLE_SERVER:-0}" = "1" ]; then
    c_dim "    GOTRUE_MAILER_TEMPLATES_CONFIRMATION=${BASE_INTERNA_DO_APP:-http://app:3000}/email-templates/confirmation"
    c_dim "    GOTRUE_MAILER_TEMPLATES_RECOVERY=${BASE_INTERNA_DO_APP:-http://app:3000}/email-templates/recovery"
  else
    c_dim "    GOTRUE_MAILER_TEMPLATES_CONFIRMATION=${NEXT_PUBLIC_APP_URL:-https://SEU_DOMINIO}/email-templates/confirmation"
    c_dim "    GOTRUE_MAILER_TEMPLATES_RECOVERY=${NEXT_PUBLIC_APP_URL:-https://SEU_DOMINIO}/email-templates/recovery"
  fi
  exit 0
fi

# ── 3. Dá para subir? ──────────────────────────────────────────────────────
# A TOPOLOGIA vem antes do token. O token (`sbp_...`) é da Management API da
# NUVEM; perguntar por ele primeiro mandava quem tem o Supabase na própria VPS
# buscar uma chave de outra conta, para um passo que ali não existe (medido
# numa instalação single-server em 2026-10-07).
#
# Single-server: o Supabase é do kit, e o install-single-server.sh / update.sh
# gravam os moldes direto no GoTrue (gravar_modelos_do_gotrue, _common.sh —
# #2109). Aqui só conferimos que estão lá.
if [ "${SINGLE_SERVER:-0}" = "1" ]; then
  env_sb="$(PROJECT_DIR="$PROJ_DIR" dir_do_supabase)/.env"
  if [ -n "$(valor_do_env "$env_sb" GOTRUE_MAILER_TEMPLATES_CONFIRMATION)" ] \
     && [ -n "$(valor_do_env "$env_sb" GOTRUE_MAILER_TEMPLATES_RECOVERY)" ]; then
    c_grn "✓ Supabase desta VPS: os e-mails de acesso já usam os moldes do app (gravados no GoTrue)."
  else
    anota_pendencia "o GoTrue do Supabase desta VPS ainda não aponta para os moldes do app — rode: bash hostgator-setup-kit/update.sh"
    c_ylw "⚠ o GoTrue do Supabase desta VPS ainda não aponta para os moldes do app."
    c_dim "  Rode: bash hostgator-setup-kit/update.sh  (ele grava os moldes e reinicia o auth)"
  fi
  exit 0
fi
# Supabase próprio fora do kit: sem URL da nuvem, o token não serve para nada —
# o passo abaixo (REF vazio) ensina a env do GoTrue. URL vazia segue pedindo o
# token: ali não dá para saber a topologia.
case "${NEXT_PUBLIC_SUPABASE_URL:-}" in
  https://*.supabase.co*|"")
    [ -n "${SUPABASE_ACCESS_TOKEN:-}" ] || instrua_e_saia \
      "sem SUPABASE_ACCESS_TOKEN — não dá para configurar os e-mails de acesso sozinho.
    Pegue um token em https://supabase.com/dashboard/account/tokens, rode
    \`export SUPABASE_ACCESS_TOKEN=sbp_...\` e chame este script de novo."
    ;;
esac

# O ref do projeto sai da URL: https://<ref>.supabase.co. Supabase PRÓPRIO
# (self-hosted) não tem Management API nenhuma — e nesse caso o passo é por env
# do GoTrue, não por API.
REF=""
case "${NEXT_PUBLIC_SUPABASE_URL:-}" in
  https://*.supabase.co*) REF="${NEXT_PUBLIC_SUPABASE_URL#https://}"; REF="${REF%%.supabase.co*}";;
esac
[ -n "$REF" ] || instrua_e_saia \
  "NEXT_PUBLIC_SUPABASE_URL não é um projeto da nuvem do Supabase (${NEXT_PUBLIC_SUPABASE_URL:-vazio}).
    Num Supabase próprio não há Management API — o caminho é apontar o GoTrue
    para a rota do app, que serve o modelo já com a marca do banco:
      GOTRUE_MAILER_TEMPLATES_CONFIRMATION=${NEXT_PUBLIC_APP_URL:-https://SEU_DOMINIO}/email-templates/confirmation
      GOTRUE_MAILER_TEMPLATES_RECOVERY=${NEXT_PUBLIC_APP_URL:-https://SEU_DOMINIO}/email-templates/recovery
    Tem de ser URL http(s): caminho de arquivo o GoTrue cola no fim do SITE_URL
    e busca, e o cliente recebe a tela de login dentro do e-mail."

api() {  # api <método> <caminho> [corpo]
  local method="$1" path="$2" body="${3:-}"
  if [ -n "$body" ]; then
    curl -sS -X "$method" "$API$path" \
      -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" \
      -H "Content-Type: application/json" -d "$body"
  else
    curl -sS -X "$method" "$API$path" -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN"
  fi
}

# Mesmo extrator plano do supabase-provision.sh:123, e pelo mesmo motivo — o
# kit promete depender só de bash+curl. O `|| true` mantém a mensagem de erro
# ALCANÇÁVEL: campo ausente faria o grep sair 1 e, com pipefail, derrubaria a
# atribuição antes da linha que explica o problema.
json_str() { grep -o "\"$2\"[[:space:]]*:[[:space:]]*\"[^\"]*\"" <<<"$1" | head -1 | sed 's/.*"\([^"]*\)"$/\1/' || true; }

# Escapa uma string para dentro de um JSON. Não escapa acento nem `&`: JSON
# aceita UTF-8 cru, e o que precisa sair são barra, aspas, tab e quebra de linha.
json_escape() {
  awk 'BEGIN{ORS=""}
       { gsub(/\\/,"\\\\"); gsub(/"/,"\\\""); gsub(/\t/,"\\t"); gsub(/\r/,"");
         printf "%s%s", (NR>1 ? "\\n" : ""), $0 }' <<<"$1"
}

step "Configurando os e-mails de acesso (marca: $APP_NOME)"

atual="$(api GET "/projects/$REF/config/auth")"
case "$atual" in
  *'"message"'*) instrua_e_saia "a API do Supabase recusou a leitura: $(json_str "$atual" message)";;
esac

# ── 4. Site URL e Redirect URLs: acrescentar, nunca substituir ─────────────
#
# Sobrescrever a lista apagaria domínios que o operador acrescentou (staging,
# app antigo, deep link do celular) e o sintoma seria "o login parou de voltar"
# — longe daqui e sem relação óbvia com "eu mexi nos e-mails".
SITE_ATUAL="$(json_str "$atual" site_url)"
ALLOW_ATUAL="$(json_str "$atual" uri_allow_list)"

SITE_NOVO="$SITE_ATUAL"
if [ -n "$APP_URL" ]; then
  # Troca só quando está vazio ou no default de projeto novo do Supabase.
  # Um Site URL que o operador escolheu fica como está — com aviso.
  case "$SITE_ATUAL" in
    ""|"http://localhost:3000"|"http://localhost:3000/") SITE_NOVO="$APP_URL";;
    *)
      if [ "${SITE_ATUAL%/}" != "${APP_URL%/}" ]; then
        c_ylw "  • Site URL já está em $SITE_ATUAL (deixei como está; o app usa $APP_URL)"
      fi;;
  esac
fi

ALLOW_NOVO="$ALLOW_ATUAL"
if [ -n "$APP_URL" ]; then
  for entrada in "${APP_URL%/}/auth/confirm" "${APP_URL%/}/**"; do
    case ",$ALLOW_NOVO," in
      *",$entrada,"*) ;;
      *) [ -n "$ALLOW_NOVO" ] && ALLOW_NOVO="$ALLOW_NOVO,$entrada" || ALLOW_NOVO="$entrada";;
    esac
  done
fi

# ── 5. Sobe ────────────────────────────────────────────────────────────────
corpo="{
  \"mailer_subjects_confirmation\": \"$(json_escape "$ASSUNTO_CONFIRMACAO")\",
  \"mailer_subjects_recovery\": \"$(json_escape "$ASSUNTO_RECOVERY")\",
  \"mailer_templates_confirmation_content\": \"$(json_escape "$HTML_CONFIRM")\",
  \"mailer_templates_recovery_content\": \"$(json_escape "$HTML_RECOVERY")\",
  \"site_url\": \"$(json_escape "$SITE_NOVO")\",
  \"uri_allow_list\": \"$(json_escape "$ALLOW_NOVO")\"
}"

resposta="$(api PATCH "/projects/$REF/config/auth" "$corpo")"

# ── 6. RELEITURA — a única prova que vale ──────────────────────────────────
#
# Não confie no 2xx. Medido: projeto pausado devolve 400 com
# {"message":"Project is paused."} e um script que só olhasse o código de saída
# do curl reportaria sucesso. E o modo de falha pior é o oposto — API que
# ACEITA e IGNORA — que nenhum código de status denuncia.
depois="$(api GET "/projects/$REF/config/auth")"
if grep -qF "$MARCADOR" <<<"$depois"; then
  c_grn "✓ e-mails de acesso configurados e CONFERIDOS (reli o que gravei)"
  c_dim "    assunto:  $ASSUNTO_CONFIRMACAO"
  c_dim "    botão:    $ACCENT sobre texto $ACCENT_FG"
  [ "$SITE_NOVO" = "$SITE_ATUAL" ] || c_dim "    site url: $SITE_NOVO"
  [ "$ALLOW_NOVO" = "$ALLOW_ATUAL" ] || c_dim "    redirect: $ALLOW_NOVO"

  # O MARCADOR prova os MODELOS, e só. O que faz o link do e-mail levar a algum
  # lugar é o `site_url` — outro campo, do mesmo PATCH, que pode não ter pegado.
  # Declarar sucesso relendo só o marcador é a mesma classe de erro que o
  # cabeçalho deste script adverte contra ("API que ACEITA e IGNORA"), aplicada
  # meio campo depois. E o desfecho era pior que um erro: ✓ verde, exit 0,
  # nenhuma pendência escrita — a tela final da instalação ficava MUDA e os
  # e-mails seguiam apontando para outro lugar.
  #
  # Dois caminhos chegam aqui, e o remédio é o mesmo: (a) a API aceitou e
  # ignorou; (b) o passo 4 acima preservou de propósito um Site URL que o
  # operador escolheu. Em ambos, o fato observado é este, e é ele que se anota.
  SITE_DEPOIS="$(json_str "$depois" site_url)"
  if [ -n "$APP_URL" ] && [ "${SITE_DEPOIS%/}" != "${APP_URL%/}" ]; then
    c_ylw "  ⚠ o Site URL do projeto está em '${SITE_DEPOIS:-vazio}', não em $APP_URL"
    c_ylw "    — os modelos subiram, mas o LINK dos e-mails ainda não leva a este app."
    anota_pendencia "o Site URL do projeto Supabase está em '${SITE_DEPOIS:-vazio}', e este app roda em $APP_URL.
    Os modelos de e-mail subiram; o que falta é o endereço para onde o link leva.
    (Se o valor atual é um domínio SEU, escolhido de propósito, eu não o
    sobrescrevo — trocar exige a sua decisão.)"
  fi
  exit 0
fi

motivo="$(json_str "$resposta" message)"
[ -n "$motivo" ] || motivo="$(json_str "$depois" message)"
instrua_e_saia "os e-mails de acesso NÃO foram configurados${motivo:+ — $motivo}.
    Reli a configuração depois de gravar e o conteúdo que mandei não estava lá.
    A instalação continua funcionando; só os e-mails ficam no modelo padrão."
