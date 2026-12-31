#!/usr/bin/env bash
# MÓDULO SUSPENSO DIZ O MOTIVO (#5537) — prova de `relatar_modulos_suspensos`
# (hostgator-setup-kit/_common.sh) e do desfecho do `update.sh`, com `docker`
# substituído por um dublê. Nada aqui sobe contêiner nem toca banco nenhum.
#
#   bash tests/shell/modulo-suspenso-diz-o-motivo.test.sh
#
# ## O defeito, medido no relato do #5537
#
# Numa instalação com Supabase próprio, o banco nasceu pela conexão `postgres`;
# depois a pessoa declarou `SUPABASE_DB_ADMIN_URL` (dono `supabase_admin`), como o
# kit orienta. As tabelas novas passaram a nascer de `supabase_admin` e as funções
# antigas ficaram de `postgres` (`create or replace` preserva o dono). A
# provisionadora do financeiro (`security definer` de `postgres`) faz `drop`/
# `create policy` e estourou `must be owner of table contact_identities`; o módulo
# ficou `suspenso` em `modulos_instalados` e a atualização terminou como
# "concluída". Da 1.123 em diante a conferência barra a atualização — e o que o
# operador via era só isto:
#
#   ERROR:  modulo suspenso na atualizacao: financeiro — o motivo esta em
#           modulos_instalados.motivo_suspensao
#   O resto dos erros acima repetir não cura: guarde a mensagem e peça ajuda.
#
# O motivo existe, o dono da tabela existe, e nenhum dos dois chegava à tela. A
# mensagem do baseline NÃO pode carregar o motivo (um `already exists` ali casaria
# com `BASELINE_ERROS_BENIGNOS` e a linha seria engolida — é o que
# `tests/invariants/modulo-suspenso-o-kit-reporta.test.ts` mede). Por isso a
# leitura vai num SELECT separado: aqui está a prova de que ela chega inteira.
set -uo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

FAILS=0
check() {  # check <descrição> <comando de verificação...>
  if "${@:2}"; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s\n' "$1"; FAILS=$((FAILS + 1)); fi
}
contem()     { grep -qiE -- "$2" <<<"$1"; }
nao_contem() { ! grep -qiE -- "$2" <<<"$1"; }
e_igual()    { [ "$1" = "$2" ]; }

# ── Dublê de `docker` ────────────────────────────────────────────────────────
# Só a leitura dos módulos suspensos é respondida; qualquer outra chamada sai 0 e
# muda. `$ROTEIRO/modulos` é o que o psql imprimiria (uma linha por módulo,
# campos separados por `|`), `$ROTEIRO/rc` o código com que ele sai.
mkdir -p "$WORK/bin"
cat > "$WORK/bin/docker" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case " $* " in
  *modulos_instalados*)
    [ -f "$ROTEIRO/modulos" ] && cat "$ROTEIRO/modulos"
    exit "$(cat "$ROTEIRO/rc" 2>/dev/null || echo 0)" ;;
esac
exit 0
STUB
chmod +x "$WORK/bin/docker"

novo_caso() {
  ROTEIRO="$WORK/$1"
  mkdir -p "$ROTEIRO"
  : > "$WORK/docker.log"
}

# Roda a função num bash filho, com o `set -euo pipefail` que o _common.sh liga nos
# scripts de verdade, e guarda o que a prova lê: rc e tela.
rodar() {
  bash -c '
    export PATH="$1/bin:$PATH" DOCKER_LOG="$1/docker.log" ROTEIRO="$2"
    export SUPABASE_DB_URL="postgresql://postgres:***@db.exemplo:5432/postgres"
    source "$3/hostgator-setup-kit/_common.sh" >/dev/null 2>&1
    if relatar_modulos_suspensos "${4:-}"; then rc=0; else rc=1; fi
    printf "%s" "$rc" > "$1/rc"
  ' _ "$WORK" "$ROTEIRO" "$RAIZ" "${1:-}" > "$WORK/tela" 2>&1
}

rc()    { cat "$WORK/rc"; }
tela()  { cat "$WORK/tela"; }

echo "── 0. GUARDA DE VACUIDADE: a função existe"
# Sem este caso, os de baixo passariam medindo o nada: "a tela não tem dono de
# tabela" é verdade quando a tela está vazia, e "não acusa nada" também.
if bash -c 'source "$1/hostgator-setup-kit/_common.sh" >/dev/null 2>&1; declare -F relatar_modulos_suspensos >/dev/null' _ "$RAIZ"; then
  check "relatar_modulos_suspensos está declarada em _common.sh" true
else
  check "relatar_modulos_suspensos está declarada em _common.sh" false
fi

echo "── 1. O CASO DO RELATO: módulo suspenso por 'must be owner' nomeia o motivo E o dono"
novo_caso must-be-owner
printf '%s\n' 'financeiro|must be owner of table contact_identities|contact_identities|supabase_admin|postgres' > "$ROTEIRO/modulos"
rodar 1.129.0
check "devolve 1 — há módulo suspenso" e_igual "$(rc)" 1
check "a tela nomeia o módulo" contem "$(tela)" "módulo opcional SUSPENSO: financeiro"
check "  e repete o MOTIVO do banco" contem "$(tela)" "must be owner of table contact_identities"
check "  e diz de QUEM é a tabela" contem "$(tela)" "a tabela contact_identities é de supabase_admin"
check "  e quem aplica o schema agora" contem "$(tela)" "a conexão que aplica o schema é postgres"
check "  e aponta a ADMIN_URL no .env" contem "$(tela)" "declare SUPABASE_DB_ADMIN_URL no .env"
check "  e o comando de repetir, com a versão desta rodada" contem "$(tela)" "update.sh --to 1\.129\.0 --force"

echo "── 2. CONTROLE: sem módulo suspenso, silêncio absoluto"
# O par do caso 1: sem ele, uma função que imprimisse o aviso sempre passaria lá.
novo_caso sem-suspenso
: > "$ROTEIRO/modulos"
rodar 1.129.0
check "devolve 0" e_igual "$(rc)" 0
check "a tela não diz nada" e_igual "$(tela)" ""
check "  e a leitura foi de fato tentada (o dublê registrou a chamada)" grep -q "modulos_instalados" "$WORK/docker.log"

echo "── 3. Motivo que NÃO é de posse: mostra o motivo, sem inventar dono"
novo_caso outro-motivo
printf '%s\n' 'financeiro|relation "sonda" already exists|||postgres' > "$ROTEIRO/modulos"
rodar
check "devolve 1" e_igual "$(rc)" 1
check "a tela mostra o motivo original" contem "$(tela)" 'relation "sonda" already exists'
check "  e NÃO afirma dono de tabela nenhuma" nao_contem "$(tela)" "é de"
check "  e NÃO manda declarar ADMIN_URL" nao_contem "$(tela)" "SUPABASE_DB_ADMIN_URL"
check "  nem afirma que é dono de objeto" nao_contem "$(tela)" "dono de OBJETO"
check "  e orienta a pedir ajuda" contem "$(tela)" "peça ajuda"

echo "── 3b. 'must be owner' com o dono IGUAL a quem aplica o schema: a ADMIN_URL não cura"
# O cenário do próprio relato do #5537: quem falhou foi a função provisionadora, de
# outro dono, e a tabela já é da conta que aplica o schema.
novo_caso dono-igual-ao-papel
printf '%s\n' 'financeiro|must be owner of table contact_identities|contact_identities|supabase_admin|supabase_admin' > "$ROTEIRO/modulos"
rodar 1.129.0
check "devolve 1" e_igual "$(rc)" 1
check "a tela diz de quem é a tabela" contem "$(tela)" "a tabela contact_identities é de supabase_admin"
check "  e NÃO manda declarar ADMIN_URL" nao_contem "$(tela)" "SUPABASE_DB_ADMIN_URL"

echo "── 4. Motivo VAZIO não vira linha muda"
novo_caso motivo-vazio
printf '%s\n' 'financeiro||||postgres' > "$ROTEIRO/modulos"
rodar
check "devolve 1" e_igual "$(rc)" 1
check "diz que a provisionadora falhou sem mensagem registrada" contem "$(tela)" "falhou sem mensagem registrada"

echo "── 5. Dois módulos: os dois na tela, na ordem do banco"
novo_caso dois-modulos
printf '%s\n%s\n' \
  'estoque|must be owner of table produtos|produtos|supabase_admin|postgres' \
  'financeiro|must be owner of table contact_identities|contact_identities|supabase_admin|postgres' > "$ROTEIRO/modulos"
rodar
check "devolve 1" e_igual "$(rc)" 1
check "lista o primeiro" contem "$(tela)" "SUSPENSO: estoque"
check "lista o segundo" contem "$(tela)" "SUSPENSO: financeiro"
check "  cada um com o seu próprio dono" e_igual "$(grep -c 'é de supabase_admin' "$WORK/tela")" 2
check "  sem versão na chamada, o comando de repetir não inventa --to" contem "$(tela)" "update.sh --force"
check "  e não carrega um --to vazio" nao_contem "$(tela)" "to[[:space:]]+--force"

echo "── 6. Leitura que falha NÃO derruba nem inventa causa"
# Instalação anterior à migration 0340 (a tabela não existe), banco fora do ar ou
# conta sem privilégio: o erro que interessa já está na tela, vindo do baseline.
novo_caso leitura-falha
: > "$ROTEIRO/modulos"
printf '2' > "$ROTEIRO/rc"
rodar 1.129.0
check "devolve 0 (não há o que relatar)" e_igual "$(rc)" 0
check "  e a tela fica limpa" e_igual "$(tela)" ""

echo "── 7. O motivo não carrega o separador para dentro dos campos"
# O motivo é texto vindo do banco (sqlerrm). Se ele trouxesse um `|`, o dono da
# tabela seria lido como se fosse o papel que aplica o schema — e a tela mentiria
# sobre quem é o dono. O `replace` no SELECT é o que impede isso; a forma real da
# consulta é medida contra Postgres de verdade na reprodução do PR.
SQL="$(bash -c 'source "$1/hostgator-setup-kit/_common.sh" >/dev/null 2>&1; printf "%s" "$MODULOS_SUSPENSOS_SQL"' _ "$RAIZ")"
check "o SELECT troca o '|' do motivo por '/'" contem "$SQL" "replace\(replace\(coalesce\(m\.motivo_suspensao"
check "  e lê só o que está em estado suspenso" contem "$SQL" "where m\.estado = 'suspenso'"
check "  e busca o dono da tabela no catálogo" contem "$SQL" "pg_get_userbyid\(k\.relowner\)"

echo "── 8. O update.sh usa a leitura e tem desfecho para a linha da conferência"
UPDATE="$RAIZ/hostgator-setup-kit/update.sh"
check "o passo do banco chama relatar_modulos_suspensos" grep -q 'relatar_modulos_suspensos "\$TARGET_TAG"' "$UPDATE"
check "  antes de orientar_banco_incompleto" e_igual \
  "$(awk '/relatar_modulos_suspensos "\$TARGET_TAG"/{r=NR} /orientar_banco_incompleto$/{if(!o)o=NR} END{print (r && o && r < o) ? "sim" : "nao"}' "$UPDATE")" "sim"
# O desfecho, medido rodando a função de verdade (extraída do update.sh): a linha
# da conferência do baseline tem de cair no ramo do módulo, não em "peça ajuda".
ORIENTAR="$WORK/orientar.sh"
awk '/^orientar_banco_incompleto\(\) \{/,/^\}/' "$UPDATE" > "$ORIENTAR"
if [ -s "$ORIENTAR" ]; then
  saida="$(bash -c '
    source "$1/hostgator-setup-kit/_common.sh" >/dev/null 2>&1; set +e
    . "$2"
    TARGET_TAG=1.129.0; BASELINE_PASSADAS=1
    BANCO_INCOMPLETO="psql:/b.sql:92140: ERROR:  modulo suspenso na atualizacao: financeiro — o motivo esta em modulos_instalados.motivo_suspensao"
    BANCO_RESTANTE="$BANCO_INCOMPLETO"
    orientar_banco_incompleto
  ' _ "$RAIZ" "$ORIENTAR" 2>&1)"
  check "a linha 'modulo suspenso na atualizacao' tem desfecho próprio" contem "$saida" "módulo opcional SUSPENSO"
  check "  e não cai mais em 'guarde a mensagem e peça ajuda'" nao_contem "$saida" "guarde a mensagem e peça ajuda"
  check "  e não afirma a causa ('não é erro de código')" nao_contem "$saida" "não é erro de código"
else
  check "a função orientar_banco_incompleto foi extraída do update.sh" false
fi

if [ "$FAILS" -gt 0 ]; then printf '\n%d falha(s)\n' "$FAILS"; exit 1; fi
printf '\ntudo verde\n'
