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
| `expires_at` no passado | `expired` |

A recusa volta com `isError: true`, o erro em `_meta["desklabs.protocol/error"]` e o mesmo objeto, em
JSON, no texto. Ela conta no limite de chamadas e fica na auditoria.

## O recibo

Três ferramentas honram a chave do contexto e devolvem recibo: `crm_book_appointment`,
`crm_find_and_book_appointment` e `crm_reschedule_appointment`. O recibo vem em
`result._meta["desklabs.protocol/receipt"]`. Decida por `outcome`, e não por `isError`:

| `outcome` | `state` | O que significa | O que fazer |
|---|---|---|---|
| `applied` | `completed` | Está gravado. `resource.id` é o compromisso | Nada. `deduplicated: true` diz que foi uma repetição |
| `not_applied` | `rejected` | Recusado, e não há sinal de tentativa anterior com esta chave | Seguir `error.retry`: `after_fix` pede correção, `same_key` pede só esperar |
| `unknown` | `working` | Pode ter sido gravado | Consultar o recibo, conferir a agenda e só então repetir, com a **mesma** chave. Nunca com outra |

`unknown` aparece em quatro casos: o sistema de agenda externo não confirmou; a ferramenta falhou no
meio; a primeira tentativa ainda está em curso (`idempotency_in_progress`); e a chamada foi recusada,
mas existe uma tentativa anterior com a mesma chave cujo fim não se conhece. Neste último, a recusa pode
ser justamente "horário ocupado", ocupado por ela.

`approval: { "required": true, "state": "pending" }` diz que o compromisso nasceu aguardando a
confirmação da equipe. É o retrato do momento da marcação e não se atualiza no recibo.

O motivo de negócio da recusa vem em `error.detail`, como código (`horario_indisponivel`).

## Quando a resposta se perde

`desklabs_get_receipt({ "idempotency_key": "…" })` devolve `{ found, receipt?, absence_is_proof }`, sem o
corpo do pedido e sem dado do contato. O recibo é guardado por 24 horas.

`absence_is_proof` é sempre `false`: quando a marcação falha no meio, a chave é liberada para nova
tentativa e o recibo some, tenha havido efeito ou não. `found: false` não quer dizer "não marcou". Confira
a agenda com `crm_list_appointments` antes de repetir, e repita com a mesma chave.

## O manifesto

`desklabs_get_manifest()` descreve o que **este token** alcança: versão, validade do token (`link`), cada
ferramenta com `effect` e `idempotency`, e o teto de saltos. Responde a qualquer `protocol_version`, para
que o outro lado descubra a nossa. `effect` é `irreversible` em toda escrita fora as três da agenda: o CRM
ainda não classificou uma a uma, e o valor declarado é o que pede mais cuidado.

## Limites desta versão

O manifesto declara só o perfil `core`. O que falta para declarar `actions-receiver`:

- **O recibo é da organização, e não do token.** Outro token da mesma organização com a chave em mãos lê
  o recibo.
- **Efeito incerto não fica guardado.** A chave é liberada; a repetição executa de novo, e quem impede o
  compromisso em dobro é a regra da agenda contra horário ocupado.
- **O efeito e o recibo não são gravados na mesma transação.**

E mais três:

- `correlation_id` do recibo de uma repetição ou consulta é o de quem está chamando; em
  `desklabs_get_receipt` sem contexto, é a própria chave. A correlação original está na auditoria.
- `installation_id` é derivado do endereço público da instalação: trocar o domínio troca o id.
- Só as três ferramentas de agenda honram a chave do contexto. As de envio de mensagem continuam com o
  argumento `idempotency_key` próprio, e o manifesto diz `honored: false` para elas.
