# Protocolo DeskLabs: o que o CRM entende e o que devolve

> Para quem escreve outro sistema que age no CRM pelo servidor MCP (`/api/mcp`) e precisa saber,
> quando a resposta se perde, se o compromisso foi marcado. Versão do protocolo: `0.1.0`.
> Código: `lib/mcp/protocolo/`. Contrato preso em `tests/unit/mcp-protocolo-desklabs.test.ts`.

É opcional. Cliente que não manda contexto recebe a mesma resposta de sempre. Com contexto, o corpo
(`content` e `structuredContent`) também não muda: o que o protocolo acrescenta vem em `_meta`.

## O token

Menor papel que serve a quem marca horário, em **Configurações → Chaves de API**: `mcp:read`,
`mcp:write` e `role:ai_operator`. Não é preciso papel de gerente. A organização vem do token; não há
argumento que a troque.

## O pedido

O contexto vai em `params._meta`, ao lado de `arguments`:

```json
{
  "name": "crm_find_and_book_appointment",
  "arguments": { "event_type_slug": "consulta", "dia": "2027-03-01", "horario": "14:00", "contact_id": "…" },
  "_meta": {
    "desklabs.protocol/context": {
      "protocol_version": "0.1.0",
      "idempotency_key": "0b6f6c1e-6f0a-4d0e-9f0a-2f6f0f0f9a01",
      "correlation_id": "5a0d3c1c-0f6e-4a39-8d5e-6f1f3a1b2c03",
      "causation_id": "9d3b1b7e-1a52-4a57-8c39-0a4b5c6d7e05",
      "hop": 1,
      "expires_at": "2027-03-01T12:05:00Z",
      "actor": { "product": "deskvoice", "installation_id": "…", "agent": "recepcao", "execution_id": "…" }
    }
  }
}
```

- `idempotency_key` é da operação, não da tentativa: a repetição leva a mesma chave e o mesmo pedido.
  Se o cabeçalho `Idempotency-Key` ou o argumento `idempotency_key` também vier, tem de ser igual.
- UUID em minúsculas. A chave é comparada como texto.
- `causation_id`, `expires_at`, `budget`, `actor.agent` e `actor.execution_id` são opcionais. `budget` é
  validado e não tem efeito aqui. Campo desconhecido é ignorado.
- `actor` é informação para a auditoria e não autoriza nada. `agent` é um identificador, como `recepcao`:
  valor com espaço, `@` ou número de telefone não é gravado, e a chamada segue.

O contexto é conferido antes de qualquer efeito, em toda ferramenta:

| Situação | `code` |
|---|---|
| Malformado, ou chave diferente da do cabeçalho ou do argumento | `invalid_request` |
| `protocol_version` fora da linha `0.1` | `unsupported_version` |
| `hop` acima de 8 | `hop_limit_exceeded` |
| `expires_at` no passado, e a chave ainda sem resposta | `expired` |
| `expires_at` no passado, e a primeira tentativa em curso | `idempotency_in_progress` |

Vencida, a repetição do que já teve resposta recebe a mesma resposta, com o recibo.

A recusa volta com `isError: true`, o erro em `_meta["desklabs.protocol/error"]` e o mesmo objeto, em
JSON, no texto. Ela conta no limite de chamadas e fica na auditoria. **Não tem recibo e não gasta a
chave.** O mesmo vale para argumento inválido, papel insuficiente, limite de chamadas e
`idempotency_conflict` (chave usada com outro pedido, ou na outra ação: marcar e remarcar não dividem
chave). Se já houve uma tentativa com a chave, o `outcome` do erro é `unknown`, e não `not_applied`; no
conflito ele fala só deste pedido, e o que houve com o anterior se pergunta com a chave.

## O recibo

Três ferramentas honram a chave do contexto e devolvem recibo: `crm_book_appointment`,
`crm_find_and_book_appointment` e `crm_reschedule_appointment`. O recibo vem em
`result._meta["desklabs.protocol/receipt"]`. Decida por `outcome`, e não por `isError`:

| `outcome` | `state` | O que significa | O que fazer |
|---|---|---|---|
| `applied` | `completed` | Está gravado. `resource.id` é o compromisso | Nada. `deduplicated: true` diz que foi uma repetição |
| `not_applied` | `rejected` | Recusado, nada foi gravado, e a recusa encerrou a chave: repetir com ela devolve a mesma recusa | Corrigir o pedido e mandar com chave **nova** |
| `unknown` | `working` | Pode ter sido gravado | Consultar o recibo, conferir a agenda e só então repetir, com a **mesma** chave. Nunca com outra |

`unknown` nunca vem com `isError: true`. Ele aparece quando o sistema de agenda externo não confirmou;
quando a ferramenta falhou no meio, inclusive por prazo, trava ou queda do banco; quando a chave não pôde ser reservada (aí nada roda); quando a
primeira tentativa ainda está em curso (`idempotency_in_progress`); e quando a chamada foi recusada, mas uma tentativa anterior com a mesma chave
acabou sem dizer o fim. Neste último, a recusa pode ser justamente "horário ocupado", ocupado por ela.

`approval: { "required": true, "state": "pending" }` diz que o compromisso, marcado ou remarcado, aguarda a
confirmação da equipe: a reserva existe (`applied`), e quem falta dizer sim é uma pessoa. É o retrato do
momento da ação e não se atualiza no recibo.

O motivo de negócio da recusa vem em `error.detail`, como código (`horario_indisponivel`).

## Quando a resposta se perde

`desklabs_get_receipt({ "idempotency_key": "…" })` devolve `{ found, receipt?, absence_is_proof }`, sem o
corpo do pedido e sem dado do contato. O recibo é guardado por 24 horas.

`absence_is_proof` é sempre `false`: o recibo vence em 24 horas, e o que um sistema de agenda externo não
confirmou não deixa recibo. `found: false` não quer dizer "não marcou". Confira
a agenda com `crm_list_appointments` antes de repetir, e repita com a mesma chave.

Se a mesma chave foi usada por engano em duas ações e só uma foi feita, o recibo é o dela. Se não dá para
dizer de qual se fala, a resposta é `idempotency_conflict` com `outcome: "unknown"`: confira a agenda.

As duas ferramentas `desklabs_*` devolvem todo erro também em `_meta["desklabs.protocol/error"]`, com ou
sem contexto. Falha de leitura é `internal`, com o `request_id` no texto, e nunca `found: false`.

## O manifesto

`desklabs_get_manifest()` descreve o que **este token** alcança: versão, validade do token (`link`), cada
ferramenta com `effect`, `idempotency` e `requires_approval`, e o teto de saltos. Responde a qualquer `protocol_version`, para
que o outro lado descubra a nossa. `effect` é `irreversible` em toda escrita fora as três da agenda: o CRM
ainda não classificou uma a uma, e o valor declarado é o que pede mais cuidado.

`name` é o nome da capacidade no protocolo; `tool`, o da ferramenta a chamar:

| `name` | `tool` |
|---|---|
| `appointments.book` | `crm_book_appointment` |
| `appointments.check_and_book` | `crm_find_and_book_appointment` |
| `appointments.reschedule` | `crm_reschedule_appointment` |

As demais usam o nome da ferramenta nos dois. `requires_approval: true` nas duas que marcam diz que há, nesta
organização, ao menos um tipo de atendimento ativo que nasce aguardando a equipe. Qual deles, diz o recibo.

## A ressalva da agenda externa

`crm_find_and_book_appointment` devolve `agenda_externa_nunca_lida`, `true` ou `false`, com o que valia na
hora de marcar, e a repetição traz o mesmo valor e a mesma `mensagem`. **Campo ausente quer dizer que o CRM
não sabe** (recibo gravado por uma versão anterior), e nunca `false`: trate como "a equipe ainda confirma".

## Voltar de versão

A versão mínima para voltar é a **1.179.0** (a 1.180.0 se comporta igual), com o banco já atualizado. Dentro das 24 horas da chave:

- a repetição de um pedido feito na outra versão devolve a mesma marcação ou é recusada
  (`idempotency_conflict` ou `horario_indisponivel`, porque a 1.179.0 olha a vaga antes da chave). Não
  marca duas vezes nem vira sucesso do que foi recusado. Confira a agenda antes de usar outra chave;
- a 1.179.0 não conhece a recusa guardada: a repetição de um pedido recusado é executada de novo.

## Limites desta versão

O manifesto não declara perfil nenhum (`profiles: []`): perfil é afirmação provada, e o verificador do
protocolo ainda não roda no CI deste repositório. O que se sabe que falta para `actions-receiver`:

- **O recibo é da organização, e não do token.** Outro token da mesma organização com a chave em mãos lê
  o recibo.
- **O vínculo é só o token.** O CRM não registra com qual instalação ele foi combinado, e por isso não
  confere `actor.installation_id`: o valor é o que o outro lado disse.
- **A agenda em sistema externo (Amigo) fica fora da transação.** Na agenda do CRM, o compromisso e o
  recibo entram no mesmo commit, e uma chave vale para uma ação só, mesmo com duas ao mesmo tempo. O que
  outro sistema grava não dá para prender a essa transação: sem confirmação dele, o recibo é `unknown`, e a
  repetição com a mesma chave não manda marcar outra vez. Ali também não vale "uma ação só por chave": se
  marcar e remarcar chegam no mesmo instante com a mesma chave, as duas podem acontecer.

E mais três:

- `correlation_id` do recibo de uma repetição ou consulta é o de quem está chamando; em
  `desklabs_get_receipt` sem contexto, é a própria chave. A correlação original está na auditoria,
  achável pela chave (`metadata.idempotency_key`), junto do compromisso (`metadata.resource`).
- `installation_id` é derivado do endereço público da instalação: trocar o domínio troca o id.
- Só as três ferramentas de agenda honram a chave do contexto. As de envio de mensagem continuam com o
  argumento `idempotency_key` próprio, e o manifesto diz `honored: false` para elas.
