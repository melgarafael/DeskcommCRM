# Grupos vazios em Conexões › Grupos: `ignore.groups` ligado na sessão (#5365)

## O sintoma

A aba **Conexões › Grupos** mostra *"0 de 0 ligados"* e não lista grupo nenhum,
mas o número participa de grupos (conferido no aparelho). "Atualizar lista" não
muda nada.

## A causa (medida no WAHA)

O CRM está fiel ao WAHA; o vazio nasce lá:

- `GET /api/v1/channel-sessions/{id}/groups` (a rota da tela) → `{"data":[]}`.
- `GET /api/{sessão}/groups/count` no WAHA → `{"count":0}` — mesmo depois de
  `POST /api/{sessão}/groups/refresh` responder `200`.
- `GET /api/sessions/{sessão}` mostra
  `config.ignore.groups = true`. Com `engine: NOWEB` e
  `noweb.store.enabled = true` ("Guardar o histórico anterior à vinculação"),
  a lista de grupos sai do store, que é alimentado por eventos **filtrados por
  `ignore.groups`**.

Ou seja: com `ignore.groups` ligado, o WAHA não lê os grupos e responde lista
vazia. O número não "não está em grupo nenhum" — o CRM é que não tem como saber
isso a partir de uma lista vazia.

O CRM só desliga `ignore.groups` quando o **primeiro** grupo é ligado; e o
primeiro grupo só pode ser ligado se aparecer na lista. Com o acervo ligado,
esse ciclo trava. Por isso a tela agora **declara a causa** em vez de concluir
ausência.

## Conserto (ação no WAHA, feita pelo cliente)

O CRM não muda `ignore.groups` por conta própria: esse filtro decide se o
número recebe mensagem de grupo, e mexer nele sem ninguém pedir mudaria o fluxo
de mensagens do cliente.

### Pela interface do WAHA

1. Abra o painel do WAHA e a sessão deste número.
2. Em **Configuração**, desligue **ignorar grupos** (`ignore.groups = false`).
3. Salve/reinicie a sessão para o WAHA reler a configuração.
4. Volte ao CRM, em **Conexões › Grupos**, e clique em **Atualizar lista**.

### Pela API do WAHA

`PUT /api/sessions/{sessão}` grava a config **INTEIRA** — não mande só o bloco
`ignore`, senão os `webhooks` e o `noweb.store` somem. Leia primeiro e altere
apenas `ignore.groups`:

```bash
SESSAO='<nome-da-sessao>'
BASE='http://<host-do-waha>:3000'
KEY='<WAHA_API_KEY>'

# 1) Leia a config atual (guarde a resposta)
curl -s -H "X-Api-Key: $KEY" "$BASE/api/sessions/$SESSAO" > sessao.json

# 2) Confira o que está ligado
jq '.config.ignore, .config.noweb' sessao.json

# 3) Grave a config inteira com ignore.groups=false
jq '.config.ignore.groups = false | {name: .name, config: .config}' sessao.json \
  | curl -s -X PUT "$BASE/api/sessions/$SESSAO" \
      -H "X-Api-Key: $KEY" -H 'Content-Type: application/json' -d @- >/dev/null

# 4) Espere voltar a WORKING e confirme
sleep 5
curl -s -H "X-Api-Key: $KEY" "$BASE/api/sessions/$SESSAO" \
  | jq '{status, ignore_groups: .config.ignore.groups}'
curl -s -H "X-Api-Key: $KEY" "$BASE/api/$SESSAO/groups/count"
```

O `PUT` reinicia a sessão sozinho (status passa por `STARTING`); não precisa de
QR novo — as credenciais ficam em disco.

### Depois do conserto

Com a lista visível, ligue o grupo desejado no CRM. O CRM então mantém
`ignore.groups = false` enquanto houver grupo ligado, e o volta a `true` quando
o último for desligado.

## O que a tela mostra agora

- Lista vazia **com** `ignore.groups` ligado: a mensagem diz que a sessão está
  com `ignore.groups` ligado, os grupos não são lidos, e traz o passo a passo
  acima (rota devolve `meta.causa`, código `ignore_groups_ligado`).
- Lista vazia **sem** causa confirmada (filtro desligado ou leitura do WAHA
  falhou): continua "Nenhum grupo encontrado" — a tela não inventa causa nem
  lista.

## O que NÃO foi medido

- Se desligar `ignore.groups` + refresh faz os grupos aparecerem nesta versão do
  WAHA (2026.7.2): a issue registrou a hipótese, não a prova. A medição exige
  mexer na sessão de produção; o passo 4 acima é a verificação.
- Se a 2026.10.1 do WAHA muda o comportamento (#5146).
