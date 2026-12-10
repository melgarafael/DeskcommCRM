# Grupos vazios em Conexões › Grupos: `ignore.groups` ligado na sessão (#5365)

## O sintoma

A aba **Conexões › Grupos** mostra *"0 de 0 ligados"* e não lista grupo nenhum,
mas o número participa de grupos (conferido no aparelho). "Atualizar lista" não
muda nada.

## A hipótese — e o que dela está medido

O CRM está fiel ao WAHA; o vazio nasce lá. O que se **mediu** (issue #5365):

- `GET /api/v1/channel-sessions/{id}/groups` (a rota da tela) → `{"data":[]}`.
- `GET /api/{sessão}/groups/count` no WAHA → `{"count":0}` — mesmo depois de
  `POST /api/{sessão}/groups/refresh` responder `200`.
- `GET /api/sessions/{sessão}` mostra
  `config.ignore.groups = true` **e** `noweb.store.enabled = true`
  ("Guardar o histórico anterior à vinculação").
- A mesma sessão, com o **acervo desligado** e `ignore.groups = true` nas duas
  medições, lista **69 grupos**; ligando só o acervo, a lista volta a 0. O fator
  isolado é o acervo — `ignore.groups` sozinho é o estado padrão de toda sessão
  e não esconde grupo nenhum.

O que **não** está medido é o mecanismo dentro do WAHA: a hipótese (da issue) é
que, com `engine: NOWEB` e o store ligado, a lista de grupos sai do store, que é
alimentado por eventos **filtrados por `ignore.groups`** — e um grupo ignorado
nunca entra nesse store. Por isso a tela diz *"pode estar escondendo os grupos"*,
e não "os grupos estão escondidos por causa disto".

O CRM só desliga `ignore.groups` quando um grupo é ligado; e o primeiro grupo só
pode ser ligado se aparecer na lista. Com o acervo ligado, esse ciclo trava.
Por isso a tela **declara a hipótese** (com os DOIS fatores) em vez de concluir
ausência — e oferece a ação que abre o filtro sem sair do CRM.

## Conserto pela própria aba (o caminho normal)

Na faixa que explica o vazio há o botão **Liberar a leitura de grupos**:

1. Clique nele e confirme — o aviso de volume é o mesmo de ligar o primeiro
   grupo: a partir daí o número **recebe** mensagem de todos os grupos (os não
   escolhidos são descartados na entrada, como sempre).
2. O CRM abre `ignore.groups` nesta conexão e **registra a decisão** em
   `channel_sessions.metadata` (`leitura_de_grupos_liberada: true`). É esse
   registro que a (re)conexão respeita: reconectar ou reativar o número **não**
   fecha o filtro de novo.
3. A lista é recarregada. Se ainda vier vazia, "Atualizar lista"; se continuar
   vazia, ver a seção do acervo abaixo.

**Como desfazer:** desligar o último grupo ligado devolve o número a "ignorar
grupos" e apaga o registro — é a única porta de volta, e ela existe para a
liberação não virar chave de mão única.

## Conserto pelo painel do WAHA (alternativa)

Quem preferir mexer no painel do canal — ou precisar fazer isso com o CRM fora
do ar — tem o mesmo efeito por fora:

### Pela interface do WAHA

1. Abra o painel do WAHA e a sessão deste número.
2. Em **Configuração**, desligue **ignorar grupos** (`ignore.groups = false`).
3. Salve/reinicie a sessão para o WAHA reler a configuração.
4. Volte ao CRM, em **Conexões › Grupos**, e clique em **Atualizar lista**.

> Sem o registro da aba, esse caminho **não sobrevive** a uma (re)conexão feita
> pelo CRM enquanto não houver grupo ligado: a ressincronização volta o filtro
> para `true`. Ligue o grupo desejado logo depois de listar.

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

### Se o filtro aberto não bastar

A variável que a issue isolou é o acervo: desligar **"Guardar o histórico
anterior à vinculação"** fez a lista aparecer nos relatos da comunidade. A tela
do canal avisa que desligar pode **apagar o acervo já guardado** — é decisão do
cliente.

## O que a tela mostra agora

- Lista vazia com `ignore.groups` **e** acervo ligados: a faixa diz que essa
  combinação *pode* estar escondendo os grupos (sem concluir que o número não
  está em grupo nenhum), traz o botão **Liberar a leitura de grupos** e o caminho
  deste doc (rota devolve `meta.causa`, código `ignore_groups_ligado`).
- Lista vazia com o filtro desligado, com o acervo desligado ou com a leitura do
  canal falhando: continua "Nenhum grupo encontrado" — a tela não inventa causa
  nem lista. É também o caso de um número que realmente não está em grupo
  nenhum, e ele **não** recebe a frase invertida.

## O que NÃO foi medido

- O mecanismo dentro do WAHA (store alimentado só por eventos não ignorados):
  é a hipótese da issue, não a prova.
- Se desligar `ignore.groups` + refresh faz os grupos aparecerem nesta versão do
  WAHA (2026.7.2) partindo de um store já vazio: a verificação é a ação da aba
  seguida de "Atualizar lista".
- Se a 2026.10.1 do WAHA muda o comportamento (#5146).
