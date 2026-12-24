# Hotelaria — guia de adaptadores de PMS

Para quem quer ligar um sistema de hotel (PMS: Cloudbeds, HBook, Omnibees…) ao módulo **Hotelaria** do
Deskcomm. Há dois caminhos:

- **Sem código** — a conexão universal: o PMS (ou o n8n, o Make, o Zapier) manda a reserva para uma URL, e a
  aba **Tradutor** da tela do hotel diz onde está cada campo. Serve para quase todo PMS que manda webhook.
  Veja a seção 5.
- **Com código** — um **adaptador**: um arquivo TypeScript que fala a língua de um PMS específico (buscar a
  reserva pelo id, sincronizar de tempos em tempos, consultar quartos livres). Seções 1 a 4.

O módulo em si (banco, ingestão, telas, gatilhos, IA) não muda quando nasce um adaptador. Ele é igual para
todos; o adaptador só traduz.

---

## 1. O que é um adaptador, e o que ele NÃO faz

Um adaptador implementa `AdaptadorDePms` (`lib/hotelaria/adaptadores/porta.ts`):

```ts
interface AdaptadorDePms {
  id: string;            // slug gravado em hotelaria_propriedades.adaptador: ^[a-z][a-z0-9_]{1,40}$
  nome: string;
  descricao: string;
  credenciais?: z.ZodTypeAny;   // o que a tela pede (ex.: a chave de API)
  receber?(ctx, entrega): Promise<ResultadoDoRecebimento>;           // webhook → reservas
  sincronizar?(ctx, desde: Date): AsyncIterable<ReservaCanonica>;    // cron a cada 10 min
  disponibilidade?(ctx, consulta): Promise<OfertaDeQuarto[]>;        // a IA pergunta por quartos livres
  testarConexao?(ctx): Promise<{ ok: true } | { ok: false; motivo: string }>;
}
```

Tudo é opcional, menos `id`, `nome` e `descricao`. Implemente só o que o PMS oferece.

O que o adaptador **recebe** em `ctx` (`ContextoDoAdaptador`):

| Campo | O que é |
|---|---|
| `credenciais` | As credenciais da propriedade, já decifradas e validadas pelo seu schema `credenciais`. |
| `fetch` | O **único** caminho para a rede: o `fetch` com proteção anti-SSRF de quem chama. Não importe `fetch` global, `axios` nem `node:http`. |
| `agora()` | O relógio. Nunca leia `Date.now()` direto: o kit de conformidade testa com relógio fixo. |
| `propriedadeId` | O hotel desta chamada. |
| `mapeamento` | O tradutor da propriedade. Só o adaptador universal usa. |

O que o adaptador **não** faz:

- **Não toca no banco.** Não recebe cliente Supabase, não grava, não emite evento (doutrina de extensões nº 2).
  Quem grava é a ingestão (`lib/hotelaria/ingestao.ts`), igual para todos: contato, reserva, negócio no funil,
  linha do tempo, gatilhos, recibo.
- **Não lança.** Entrega inválida vira `{ ok: false, erros }` (campo e motivo) ou `{ ignorar: "motivo" }` (um
  ping, um evento de tarifa: recibo nenhum, resposta 200).
- **Não repete o valor recebido no erro.** O motivo vai para a resposta 422 **e** para
  `hotelaria_recebimentos.erro`, que a tela mostra e a anonimização não apaga. "Telefone `+55…` inválido" seria
  dado do hóspede fora do alcance da LGPD. Diga o campo e a regra: `hospede.telefone: telefone fora do padrão
  internacional`.
- **Não autentica a entrega.** A borda (`app/api/v1/hotelaria/entrada/[token]`) já conferiu assinatura ou segredo
  antes de chamar `receber`, e tira esses cabeçalhos do que o adaptador vê.

## 2. Passo a passo

1. Crie `lib/hotelaria/adaptadores/<id>.ts` exportando o adaptador:

   ```ts
   import { z } from "zod";
   import type { AdaptadorDePms } from "@/lib/hotelaria/adaptadores/porta";

   export const adaptadorMeuPms: AdaptadorDePms = {
     id: "meu_pms",
     nome: "Meu PMS",
     descricao: "Recebe as reservas do Meu PMS e consulta quartos livres.",
     credenciais: z.object({ chave_de_api: z.string().min(10) }),
     async receber(ctx, entrega) { /* … */ },
   };
   ```

2. Registre em `lib/hotelaria/adaptadores/index.ts`, numa linha:

   ```ts
   export const ADAPTADORES = Object.freeze({
     universal: adaptadorUniversal,
     meu_pms: adaptadorMeuPms,
   });
   ```

3. Escreva `lib/hotelaria/adaptadores/<id>.test.ts` chamando o kit de conformidade com entregas de verdade
   (copiadas da documentação do PMS, **com dados fictícios**):

   ```ts
   import { descreverConformidade } from "@/lib/hotelaria/adaptadores/conformidade";
   import { adaptadorMeuPms } from "@/lib/hotelaria/adaptadores/meu_pms";

   descreverConformidade(adaptadorMeuPms, {
     ctx: { credenciais: { chave_de_api: "ficticia-123456" }, fetch: fetchDeMentira, agora: () => new Date("2026-12-10T12:00:00Z"), propriedadeId: "p-1", mapeamento: {} },
     entregasValidas: [{ corpo: { /* evento real, dados fictícios */ }, cabecalhos: {} }],
     entregasInvalidas: [{ corpo: { /* sem o id da reserva */ }, cabecalhos: {} }],
     consulta: { chegada: "2026-12-20", saida: "2026-12-23", adultos: 2, criancas: 0 },
   });
   ```

   O kit cobra, para cada capacidade que o adaptador tem:
   - o `id` no formato do banco, nome e descrição, e o adaptador no registro com esse id;
   - **(a)** toda reserva de uma entrega válida passa no contrato;
   - **(b)** a mesma entrega duas vezes dá a mesma saída (determinismo: o PMS reenvia);
   - **(c)** entrega inválida devolve erro por campo ou `{ ignorar }`, sem lançar e sem repetir o valor recebido;
   - **(d)** `disponibilidade` devolve ofertas no formato `{ tipo_de_quarto, disponiveis, preco_total_cents?, moeda? }`;
   - **(e)** `sincronizar` termina em até 1000 reservas por rodada, todas no contrato;
   - `testarConexao` responde `ok` ou `motivo`, sem lançar.

4. Rode só o que é seu:

   ```bash
   pnpm exec vitest run lib/hotelaria/adaptadores --maxWorkers=2
   ```

5. Abra o PR com um fragmento em `.changes/` (`impacto: capacidade_nova`) dizendo, em português simples, qual PMS
   passa a conectar e o que o hotel precisa fazer no PMS.

A tela do hotel (aba **Conexão**) lista os adaptadores do registro. O cron `hotelaria-sincronizar` (a cada 10
minutos) só chama as propriedades cujo adaptador tem `sincronizar`.

## 3. O contrato `ReservaCanonica`

Toda entrada (webhook com tradutor, API, adaptador) termina nesta forma (`lib/hotelaria/contrato.ts`). Campos
com `null`, `""` ou só espaços contam como ausentes.

| Campo | Obrigatório | Regra |
|---|---|---|
| `id_externo` | sim | O id da reserva no PMS, 1 a 200 caracteres. É o que identifica a reserva entre entregas. |
| `status` | sim | Um dos status canônicos (tabela abaixo). |
| `chegada` | sim | `AAAA-MM-DD`, data que existe no calendário. |
| `saida` | sim | `AAAA-MM-DD`, igual ou depois da chegada. |
| `hospede.nome` | sim | 1 a 200 caracteres. |
| `hospede.telefone` | não | E.164 (`+5511987654321`). Inválido é **descartado com aviso**, e a reserva segue. |
| `hospede.email` | não | E-mail válido, até 320. Inválido é descartado com aviso. |
| `quarto`, `tipo_de_quarto`, `canal` | não | Texto, até 200. |
| `adultos`, `criancas` | não | Inteiro de 0 a 999. |
| `valor_total_cents` | não | Inteiro em centavos, sem sinal negativo. |
| `valor_em_aberto_cents` | não | Inteiro em centavos. **Pode ser negativo**: é crédito do hóspede. |
| `moeda` | não | Três letras maiúsculas (`BRL`). |
| `observacoes` | não | Até 5000 caracteres. A anonimização do contato apaga; a IA não lê. |
| `atualizado_em` | não, mas **mande** | ISO-8601 com fuso (`2026-12-01T10:00:00-03:00`). Veja a regra abaixo. |

**Sem telefone nem e-mail** o hóspede não vira contato (seria um contato que ninguém alcança, duplicado a cada
reserva). A reserva é gravada sem contato, sem evento, e a Central de avisos avisa a equipe.

### Status

| Canônico | Quer dizer | Evento emitido na transição |
|---|---|---|
| `pendente` | Reservada, ainda não confirmada. | — |
| `confirmada` | Confirmada pelo hotel. | `hotelaria.reserva_confirmada` |
| `hospedada` | Fez check-in. | `hotelaria.checkin` |
| `finalizada` | Fez check-out. | `hotelaria.checkout` |
| `cancelada` | Cancelada. | `hotelaria.reserva_cancelada` |
| `nao_compareceu` | No-show. | `hotelaria.nao_compareceu` |

Mudar `chegada` ou `saida` de uma reserva já gravada emite `hotelaria.datas_alteradas`. Esses eventos são os
gatilhos de automação que o operador vê em `/app/webhooks`.

### A regra de `atualizado_em` (entrega fora de ordem)

PMS reenviam e não garantem ordem. Para o hóspede não receber mensagem em dobro nem ver uma cancelada "voltar":

- **A mesma entrega de novo** (mesma reserva canônica) → recibo `repetido`, 200, nada muda e nenhum evento sai.
- **Com `atualizado_em`:** vale o mais novo, sempre, inclusive reativar uma cancelada (PMS reais fazem isso).
  Uma entrega com `atualizado_em` mais antigo que o gravado vira recibo `desatualizado`, 200, nada muda.
- **Sem `atualizado_em`:** os status só andam para frente (`pendente → confirmada → hospedada → finalizada`;
  `cancelada` e `nao_compareceu` são finais). O retrocesso vira `desatualizado`, e a aba Tradutor avisa "mapeie a
  data de atualização para permitir reativação".

Se o PMS tem a data de última alteração, mapeie. É o que permite reativar uma reserva cancelada por engano.

## 4. Exemplo trabalhado — Cloudbeds

> Só documentação: **não há código da Cloudbeds no repositório.** Os dados abaixo foram levantados na
> documentação pública da Cloudbeds em 03/12/2026 (fontes no fim). Confira antes de construir.

**Credencial.** A chave de API da propriedade, em *Account › Apps & Marketplace › API Credentials*, enviada no
cabeçalho `x-api-key`. O schema `credenciais` do adaptador pede essa chave, e a tela a guarda cifrada.

**Assinar os eventos.** `POST /postWebhook` com `{ object, action, endpointUrl, authHeaderName, authHeaderValue }`:

- `endpointUrl` = a URL do hotel no Deskcomm (aba Conexão);
- `authHeaderName = "x-deskcomm-segredo"` e `authHeaderValue = <o segredo do hotel>`.

A Cloudbeds **não assina o corpo**, então ela usa o caminho do segredo em cabeçalho fixo, não o
`x-deskcomm-signature`.

**Eventos e status.** `reservation/created`, `reservation/status_changed`, `reservation/dates_changed`,
`reservation/accommodation_changed`, `reservation/deleted`. Os status da Cloudbeds são `in_progress`,
`confirmed`, `not_confirmed`, `canceled`, `checked_in`, `checked_out` e `no_show`. Mapa sugerido:

| Cloudbeds | Canônico |
|---|---|
| `not_confirmed` | `pendente` |
| `confirmed` | `confirmada` |
| `in_progress`, `checked_in` | `hospedada` |
| `checked_out` | `finalizada` |
| `canceled` | `cancelada` |
| `no_show` | `nao_compareceu` |

**O corpo traz só IDs.** `receber` precisa buscar a reserva com `getReservation` (pelo `ctx.fetch`, com a chave
em `x-api-key`) antes de traduzir. Atenção ao prazo: a Cloudbeds espera resposta em **menos de 2 s**, reenvia
1 vez por minuto até 5 vezes e **não garante ordem**.

> **Limite conhecido (lacuna L1 do plano).** A entrada processa a entrega dentro do próprio pedido, porque é
> isso que devolve o 422 legível a quem usa o tradutor. Um adaptador que busca no PMS dentro do pedido pode
> estourar os 2 s. Se o primeiro adaptador real esbarrar nisso, a saída é aceitar rápido e processar depois
> (pelo `event_log`). É uma mudança na entrada, a ser discutida no PR do adaptador. Enquanto isso, a
> idempotência por `repetido` torna o reenvio inofensivo.

**`sincronizar`.** `getReservations` com `pageSize` ≤ 100 e `modifiedFrom = desde`, página a página, parando em
1000 reservas por rodada (o kit cobra).

**`disponibilidade`.** `getAvailableRoomTypes(startDate, endDate, rooms, adults, children)`, convertido em
`OfertaDeQuarto[]`. Sem isso, a IA responde ao hóspede que a recepção confirma a disponibilidade e passa a
conversa à equipe.

**Sandbox.** Peça em `integrations@cloudbeds.com`.

**Fontes.**
- https://developers.cloudbeds.com/docs/webhooks-1
- https://developers.cloudbeds.com/reference/get_getreservation-2
- https://developers.cloudbeds.com/reference/get_getavailableroomtypes-2

## 5. Ligar qualquer PMS sem código — a conexão universal

1. **Administração › Módulos**: instalar "Hotelaria" (dono do servidor).
2. **Configurações › Hotelaria**: ligar para esta empresa (a mesa *Configurações › Módulos desta empresa* mostra
   o estado e leva a essa tela).
3. **Hotelaria › Hotéis › Cadastrar hotel**: nome, fuso e o número de WhatsApp do hotel. Na aba **Conexão**
   aparecem o endereço que o sistema do hotel chama e o segredo. O segredo aparece **uma vez**: copie. Se perder, use "Gerar novo segredo".
4. Aponte o PMS (ou o n8n) para a URL. Exemplo com `curl`, já no formato do contrato:

   ```bash
   curl -X POST "https://SEU-DESKCOMM/api/v1/hotelaria/entrada/<token-do-hotel>" \
     -H "Content-Type: application/json" \
     -H "x-deskcomm-segredo: <segredo-do-hotel>" \
     -d '{"id_externo":"R-1001","status":"confirmada","chegada":"2026-12-20","saida":"2026-12-23",
          "hospede":{"nome":"Maria Exemplo","telefone":"+5511987654321"}}'
   ```

   Quem sabe assinar pode mandar `x-deskcomm-signature` = HMAC SHA-256 em hexadecimal do corpo cru, com o
   segredo, no lugar do cabeçalho do segredo.

   No **n8n**: um nó *HTTP Request* depois do gatilho do PMS, método `POST`, a URL do hotel, o cabeçalho
   `x-deskcomm-segredo` e o corpo do evento como veio.

5. **Formato diferente do contrato?** Na aba **Tradutor**: *Capturar uma reserva de exemplo*, mande uma reserva de teste pelo PMS,
   aponte onde está cada campo (`guest.phones[0]`), escolha o formato (`data_br`, `dinheiro_decimal`,
   `telefone_br`…) e o mapa de status, confira em **Pré-visualizar** e clique em **Salvar tradutor**.

### O que o PMS recebe de volta

| Resposta | Quando |
|---|---|
| `200` `{ data: { recibos: [{ external_id, estado, reserva_id }], avisos } }` | Processada. `estado` é `processado`, `repetido` ou `desatualizado`. `avisos` lista campo descartado (ex.: telefone sujo). |
| `422` `{ error: { code: "hotelaria_translation_failed", details: { erros: [{ indice, campo, motivo }] } } }` | Não traduziu. A aba Conexão mostra o recibo **recusado** com o campo (ex.: `chegada: obrigatório`). |
| `401` | Assinatura ou segredo errados. Nada é gravado. |
| `404` | Token desconhecido, hotel desativado ou hotelaria desligada (a mesma resposta para os três). |
| `413` | Corpo acima de 256 KB. |
| `429` | Mais de 120 entregas por minuto neste hotel (`Retry-After: 60`). |

Três recusas seguidas abrem um aviso na Central. A primeira entrega boa zera a contagem e resolve o aviso.

Sistemas que preferem uma API com token usam `POST /api/v1/hotelaria/reservas` (Bearer `tok_…`), com o corpo
canônico, o `propriedade_id` do hotel e `Idempotency-Key`.

---

## Para quem mantém — pontos conhecidos

- **Jornada pronta e o nome do hotel.** O botão "Criar automações prontas (desligadas)", na aba Funil e jornada, reconhece as regras que já criou pelo
  nome (`<hotel> · <etapa>`) e pelo filtro do hotel gravado nas condições, então hotéis diferentes com o mesmo nome têm jornadas separadas.
  Se alguém renomeia o hotel e clica de novo, nasce uma segunda jornada inteira, **desligada**. Dois cliques simultâneos também podem duplicar,
  porque não há chave única. Nada sai para o hóspede (as regras nascem desligadas), mas a lista de regras fica com cópias para apagar.
- **Quem vê o nome do hotel.** `GET /api/v1/hotelaria/reservas` devolve `propriedade_nome` a partir do papel
  `viewer`, porque o bloco "Hospedagem" da conversa precisa dele. A lista completa de hotéis
  (`/propriedades`, com conexão e recibos) continua só para gerente. São só id e nome, da própria empresa.
- **Mesa "Módulos desta empresa".** A hotelaria aparece lá com o estado e um link, sem interruptor. Ela nasce
  desligada (só `settings.hotelaria.ativa = true` liga) e liga na tela dela, que grava a auditoria e prepara o
  funil. Um segundo interruptor seria uma segunda porta de escrita na mesma chave.
- **Contexto da IA.** Com a hotelaria ligada, o turno do agente ganha uma linha "Estadia em <hotel>, quarto …,
  de … a … (…)". As duas consultas desse bloco estão presas contra o Postgres em
  `tests/invariants/hotelaria-estadia-no-turno.test.ts`, porque um erro nelas apenas cala o bloco.
