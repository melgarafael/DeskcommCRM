# Trocar o texto de base antigo ("assistente virtual")

Para quem **instalou o Deskcomm antes da v1.22.0** e tem um agente que se
apresenta como "assistente virtual" mesmo com outra instrução na tela.

## O que acontece

Antes das instruções do agente, todo atendimento recebe um **texto de base**. Até
a v1.21 ele mandava: "Na primeira interação de uma conversa, apresente-se como
assistente virtual". A v1.22.0 tirou essa ordem, mas atualizar não troca o texto
que já está gravado no banco: isso é uma decisão de quem opera a instalação.
Este guia é o passo a passo dessa troca.

> **⚠️ O texto de base vale para TODAS as organizações da instalação.** Trocá-lo
> muda o atendimento de todos os agentes, já na próxima mensagem, sem reiniciar
> nada. Se alguém personalizou esse texto, **não substitua sem comparar**: as
> regras que a pessoa escreveu deixariam de valer. O passo 1 diz qual é o seu caso.

A troca não apaga nada. O texto antigo continua no banco, e voltar atrás é apontar
para ele de novo (passo 4).

## Preparação

Atualize a instalação para a v1.22.0 ou mais nova antes de começar: o texto novo
vem no código dela. Depois entre na VPS por SSH e cole:

```bash
P="$(find /root /opt /home /var/www -maxdepth 4 -name docker-compose.prod.yml 2>/dev/null | head -1)"
if [ -n "$P" ]; then cd "$(dirname "$P")" && pwd; else echo "instalação não encontrada"; fi
psql_vps() { bash -c 'source hostgator-setup-kit/_common.sh && load_env .env && psql_run "$@"' _ "$@"; }
psql_vps -c 'select 1'
```

Tem de aparecer a pasta da instalação e o número `1`. Se não aparecer, veja
[`rodar-sql-na-vps.md`](./rodar-sql-na-vps.md). Faça os passos seguintes na
**mesma sessão**; se o SSH cair, cole a preparação de novo.

Sem acesso por SSH, use a seção [Pelo SQL Editor](#pelo-sql-editor).

## Passo 1 — Ver qual texto está gravado

Só consulta, não muda nada:

```bash
MD5_NOVO="$(md5sum < lib/agent-engine/playbooks/platform.md | cut -d' ' -f1)"
psql_vps -c "
select v.id, v.created_at,
       case md5(v.content)
         when 'd6ef7e6b5d3e40a2c3d81051ba60106f' then 'PADRAO ANTIGO'
         when '$MD5_NOVO' then 'JA E O TEXTO DESTA VERSAO'
         else 'DIFERENTE DOS DOIS: COMPARE'
       end as situacao
  from public.playbook_pointers p
  join public.playbook_versions v on v.id = p.version_id
 where p.organization_id is null and p.layer = 'platform';"
```

| `situacao` | O que significa | O que fazer |
|---|---|---|
| `PADRAO ANTIGO` | É, letra por letra, o texto que vinha até a v1.21. Ninguém o personalizou. | Passo 2 |
| `JA E O TEXTO DESTA VERSAO` | O texto de base já é o novo. A causa é outra. | [Se o agente continuar](#se-o-agente-continuar) |
| `DIFERENTE DOS DOIS: COMPARE` | Foi personalizado, ou é o padrão de outra versão. | Passo 3 |
| nenhuma linha | O worker ainda não gravou o texto de base. | Suba o worker: ele grava o texto novo |

## Passo 2 — Trocar o padrão antigo pelo novo

O primeiro bloco cria a função que publica um texto e passa a usá-lo. Colar o
bloco não muda nada ainda (nos blocos deste guia, `< /dev/null` impede que o
`psql` engula as linhas coladas depois dele; não o tire):

```bash
publicar_texto_base() {  # publicar_texto_base <arquivo> <id da versão em uso>
  if ! grep -q '^## ' "$1" || [ "$(wc -l < "$1")" -gt 200 ]; then
    echo "NADA MUDOU: $1 precisa ter ao menos um título '## ' e no máximo 200 linhas"; return 1
  fi
  if [ -z "$2" ]; then echo "NADA MUDOU: faltou o id da versão em uso"; return 1; fi
  local id_novo
  id_novo="$({
    printf '%s' "with nova as (
      insert into public.playbook_versions (organization_id, layer, content)
      select null, 'platform', \$texto_de_base\$"
    cat "$1"
    printf '%s\n' "\$texto_de_base\$
       where exists (select 1 from public.playbook_pointers
                      where organization_id is null and layer = 'platform' and version_id = '$2')
      returning id)
    update public.playbook_pointers p set version_id = nova.id, updated_at = now()
      from nova
     where p.organization_id is null and p.layer = 'platform' and p.version_id = '$2'
    returning p.version_id;"
  } | psql_vps -qAt)" || { echo "NADA MUDOU: o banco recusou"; return 1; }
  if [ -z "$id_novo" ]; then echo "NADA MUDOU: a versão em uso não é $2"; return 1; fi
  echo "TROCADO. Versão nova: $id_novo"
  echo "Versão anterior, para voltar atrás: $2"
}
```

O segundo faz a troca. Ele só age se o texto gravado for o padrão antigo, e guarda
o id da versão anterior em `~/texto-de-base-anterior.txt`:

```bash
ANTERIOR="$(psql_vps -qAt -c "
select v.id
  from public.playbook_pointers p
  join public.playbook_versions v on v.id = p.version_id
 where p.organization_id is null and p.layer = 'platform'
   and md5(v.content) = 'd6ef7e6b5d3e40a2c3d81051ba60106f';" < /dev/null)"
if [ -z "$ANTERIOR" ]; then
  echo "NADA MUDOU: o texto gravado não é o padrão antigo. Volte ao passo 1."
elif grep -q 'apresente-se como assistente virtual' lib/agent-engine/playbooks/platform.md; then
  echo "NADA MUDOU: esta instalação ainda é anterior à v1.22.0. Atualize primeiro."
else
  echo "$ANTERIOR" > ~/texto-de-base-anterior.txt
  publicar_texto_base lib/agent-engine/playbooks/platform.md "$ANTERIOR"
fi
```

**Anote o id da versão anterior** que aparece na tela. Rode o passo 1 de novo: a
situação agora é `JA E O TEXTO DESTA VERSAO`. Depois, abra o agente, vá à aba de
teste e pergunte "Oi, quem fala?".

## Passo 3 — Se o texto é diferente: comparar antes

Salve o texto em uso e veja o que muda em relação ao novo:

```bash
psql_vps -qAt -c "
select v.content
  from public.playbook_pointers p
  join public.playbook_versions v on v.id = p.version_id
 where p.organization_id is null and p.layer = 'platform';" < /dev/null > ~/texto-de-base-em-uso.md
diff ~/texto-de-base-em-uso.md lib/agent-engine/playbooks/platform.md
```

Linhas com `<` só existem no texto em uso; com `>`, só no novo. Uma linha vazia a
mais no fim é do `psql`, ignore.

Se há regra sua entre as linhas `<`, **não use o texto novo puro**. Faça uma cópia
do seu texto e edite só o que obriga a apresentação:

```bash
cp ~/texto-de-base-em-uso.md ~/texto-de-base-novo.md
```

Abra a cópia com `nano ~/texto-de-base-novo.md`, ajuste e salve. As frases do padrão antigo que
causam o problema são "Você é um assistente virtual de vendas", "apresente-se
como assistente virtual" e "confirme que é um assistente virtual". Mantenha uma
regra de **nunca afirmar ser humano**: o texto novo traz a redação dela na seção
"Transparência".

Com o arquivo pronto, cole a função do primeiro bloco do passo 2 e publique:

```bash
ANTERIOR="$(psql_vps -qAt -c "select version_id from public.playbook_pointers where organization_id is null and layer = 'platform';" < /dev/null)"
[ -n "$ANTERIOR" ] && echo "$ANTERIOR" > ~/texto-de-base-anterior.txt
publicar_texto_base ~/texto-de-base-novo.md "$ANTERIOR"
```

## Passo 4 — Voltar atrás

Aponta de novo para a versão anterior. Também vale já na próxima mensagem:

```bash
ANTERIOR="$(cat ~/texto-de-base-anterior.txt)"
psql_vps -c "
update public.playbook_pointers p set version_id = v.id, updated_at = now()
  from public.playbook_versions v
 where p.organization_id is null and p.layer = 'platform'
   and v.organization_id is null and v.layer = 'platform'
   and v.id = '$ANTERIOR'
returning p.version_id as versao_em_uso;"
```

Tem de aparecer uma linha com o id anterior. Perdeu o id? Esta consulta lista
todas as versões já gravadas, da mais nova para a mais antiga:

```bash
psql_vps -c "
select v.id, v.created_at, p.version_id is not null as em_uso, md5(v.content) as md5
  from public.playbook_versions v
  left join public.playbook_pointers p on p.version_id = v.id
 where v.organization_id is null and v.layer = 'platform'
 order by v.created_at desc;"
```

O padrão antigo é o de md5 `d6ef7e6b5d3e40a2c3d81051ba60106f`.

## Pelo SQL Editor

Sem SSH, os mesmos passos rodam no painel do Supabase → **SQL Editor** → **New
query**. O aviso do começo vale igual.

**1. Ver.** Anote o `id`: é ele que volta atrás.

```sql
select v.id, v.created_at,
       md5(v.content) = 'd6ef7e6b5d3e40a2c3d81051ba60106f' as e_o_padrao_antigo,
       v.content
  from public.playbook_pointers p
  join public.playbook_versions v on v.id = p.version_id
 where p.organization_id is null and p.layer = 'platform';
```

Só siga se `e_o_padrao_antigo` for `true`. Se for `false`, leia o `content` e
compare com o texto novo antes de decidir (passo 3).

**2. Publicar e apontar.** Abra
[`lib/agent-engine/playbooks/platform.md`](../../lib/agent-engine/playbooks/platform.md),
copie o texto puro (botão **Raw** no GitHub) e cole no lugar de `COLE_O_TEXTO_AQUI`.
Troque `ID_ANTERIOR` nos **dois** lugares pelo id que você anotou:

```sql
with nova as (
  insert into public.playbook_versions (organization_id, layer, content)
  select null, 'platform', $texto_de_base$COLE_O_TEXTO_AQUI$texto_de_base$
   where exists (select 1 from public.playbook_pointers
                  where organization_id is null and layer = 'platform' and version_id = 'ID_ANTERIOR')
  returning id)
update public.playbook_pointers p set version_id = nova.id, updated_at = now()
  from nova
 where p.organization_id is null and p.layer = 'platform' and p.version_id = 'ID_ANTERIOR'
returning p.version_id;
```

Uma linha de resposta: trocado. Nenhuma linha: nada mudou, o id não é o da versão
em uso.

**3. Voltar atrás**, com o mesmo id:

```sql
update public.playbook_pointers p set version_id = v.id, updated_at = now()
  from public.playbook_versions v
 where p.organization_id is null and p.layer = 'platform'
   and v.organization_id is null and v.layer = 'platform'
   and v.id = 'ID_ANTERIOR'
returning p.version_id;
```

## Se o agente continuar

- **Teste numa conversa nova.** Numa conversa antiga, o agente lê as próprias
  mensagens anteriores e pode repetir a forma como já se apresentou.
- **Procure "assistente virtual" nas instruções do agente** e nos textos que a
  organização escreveu. O texto de base novo não manda usar o termo, mas também
  não impede uma instrução que mande.
- **O modelo pode errar.** O texto orienta, não garante. E, se o cliente
  perguntar se está falando com um robô, o agente responde com honestidade: isso
  é de propósito.

As próximas atualizações também não trocam o texto de base sozinhas.
