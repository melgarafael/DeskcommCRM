/**
 * Zod schemas do roteamento de atendimento (G5-01 — spec 13 §3.4/§3.5/§5).
 *
 * - routingConfigSchema: organizations.settings.routing (mode + knobs). Os knobs
 *   (max_retries, backoff_seconds) são CONFIG lida pelo worker de G5-02 — NUNCA
 *   constantes hardcoded no worker (doutrina do repo).
 * - availabilitySchedule: janela tz-aware por atendente ({timezone, windows}).
 * - availabilityPatchSchema: PATCH parcial de attendant_availability.
 */
import { z } from "zod";

import { VISIBILITY_MODES as MODOS_DE_VISIBILIDADE } from "@/lib/auth/types";
import { PRAZO_MAX_MINUTOS, PRAZO_MAX_MINUTOS_DEVOLUCAO, PRAZO_MIN_MINUTOS } from "@/lib/escalacao/devolucao-automatica";
import {
  ARVORE_DO_DESTINO_DO_HANDOFF,
  CHAVE_DO_DESTINO_DO_HANDOFF,
} from "@/lib/escalacao/destino-do-handoff";
import { fusoValido } from "@/lib/tempo/fusos";

import { DESTINOS_DO_ATRIBUTO } from "./webhooks";

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Modos de roteamento. `manual` e `round_robin` são o MVP (decisão G1-06b);
 * `load` — o de menor carga, com desempate pelo rodízio — era o "pós-MVP"
 * prometido ali e entrou pela issue #1539. O worker (lib/routing/decide.ts) e
 * as DUAS telas que oferecem o modo (settings/atendimento e team) derivam desta
 * lista, então acrescentar um modo aqui os atualiza sem tocar em mais nada.
 */
export const ROUTING_MODES = ["manual", "round_robin", "load"] as const;
export type RoutingMode = (typeof ROUTING_MODES)[number];

/**
 * organizations.settings.routing. Default mode = "manual" (round_robin é opt-in,
 * derivado de G1-06b). Defaults dos knobs = spec 13 §3.5.
 */
export const routingConfigSchema = z.object({
  mode: z.enum(ROUTING_MODES).default("manual"),
  max_retries: z.number().int().min(0).max(20).default(5),
  backoff_seconds: z.number().int().min(1).max(3600).default(60),
  /**
   * Prazo, em minutos, para devolver ao agente de IA uma conversa que ficou
   * com uma pessoa e não teve mais nenhum sinal dela. `null` = nunca — a regra
   * IA-06 de sempre (o bot não reassume até alguém clicar "Devolver"), que é o
   * padrão para não mudar o comportamento de quem já instalou. Quem devolve é
   * o cron `handoff-devolucao`; a regra pura está em
   * `lib/escalacao/devolucao-automatica.ts`, e a faixa (5 min – 30 dias)
   * também.
   *
   * SEM teto de 24 h (#3313): o teto antigo recusava, na borda, o prazo que a
   * operação pediu (dias de cotação com fornecedor). O teto largo vive em
   * `PRAZO_MAX_MINUTOS_DEVOLUCAO` e NÃO é o mesmo do silêncio do celular nem
   * o da devolução ao rodízio.
   */
  handoff_return_after_minutes: z
    .number()
    .int()
    .min(PRAZO_MIN_MINUTOS)
    .max(PRAZO_MAX_MINUTOS_DEVOLUCAO)
    .nullable()
    .default(null),
  /**
   * Quantos minutos a IA fica calada numa conversa depois que alguém da equipe
   * responde por FORA do CRM (pelo celular, no próprio aplicativo do canal).
   * `null` = o padrão de 60 min. Cada nova resposta à mão renova o prazo. Quem
   * lê é `lerPrazoDoSilencioManualMinutos` (`lib/escalacao/atendimento-manual.ts`),
   * que trata ausente/fora da faixa como 60. Nasceu do diagnóstico de
   * @gaberaldo-svg (#2005): a clínica que atende o dia inteiro pelo celular
   * renovava os 60 min a cada fala, e a IA não respondia ninguém o dia todo.
   */
  manual_reply_silence_minutes: z
    .number()
    .int()
    .min(PRAZO_MIN_MINUTOS)
    .max(PRAZO_MAX_MINUTOS)
    .nullable()
    .default(null),
  /**
   * Prazo, em minutos, para DEVOLVER AO RODÍZIO a conversa que o rodízio
   * entregou e ninguém respondeu (issue #2985, fatia 1). `null` = desligado — o
   * padrão, para quem já instalou não ver o comportamento mudar. Ligado, o cron
   * `rodizio-devolucao` solta o dono da conversa entregue por `routing` sem
   * nenhuma mensagem humana (`sent_via` `user` ou `external_device`) e devolve a
   * conversa à distribuição; a pessoa devolvida fica fora DESTA conversa por
   * 24 h. A regra pura está em `lib/escalacao/devolucao-ao-rodizio.ts`, e a
   * faixa (5 min – 24 h) é a MESMA da devolução ao agente.
   *
   * A string nova de i18n não existe de propósito: esta fatia não tem tela (é a
   * fatia 2) nem aviso (fatia 3) — nenhum texto novo chega ao usuário.
   */
  unanswered_return_minutes: z
    .number()
    .int()
    .min(PRAZO_MIN_MINUTOS)
    .max(PRAZO_MAX_MINUTOS)
    .nullable()
    .default(null),
  /**
   * "A conversa fica com quem atendeu" (ideia de @gustavorodcruz96, #1527).
   * Desligado = o comportamento de sempre: a resposta humana cala a IA por
   * alguns minutos e a conversa encerrada que recebe mensagem nova volta para a
   * fila e para o roteamento. Ligado: responder pelo Inbox numa conversa sem
   * dono a assume (a IA fica calada até alguém devolver), e a conversa
   * encerrada volta direto para o último atendente, se ele ainda é da equipe.
   *
   * ⚠️ O BANCO LÊ ESTE CAMINHO EXATO: `fn_service_inbound` (migration 0396)
   * compara `settings->'routing'->'conversation_stays_with_attendant'` com o
   * booleano `true`. Renomear ou mover a chave desliga a reabertura em silêncio.
   * No TypeScript, quem lê é `conversaFicaComQuemAtendeu()`, com a mesma régua.
   */
  conversation_stays_with_attendant: z.boolean().default(false),
  /**
   * "Quem assume a conversa de um cliente sem carteira vira o dono dele"
   * (#5599). Desligado = o comportamento de sempre: assumir grava o responsável
   * da conversa e a carteira do cliente continua com quem o gerente definir.
   * Ligado: o Assumir (e o "assumir ao responder") também dá a carteira ao
   * cliente que não tinha dono. Vale por empresa porque a carteira nasceu como
   * escolha de quem gerencia (#2591); quem atende em equipe ou com recepção não
   * quer que o primeiro Assumir vire dono. No TypeScript, quem lê é
   * `assumirPreencheCarteira()`; o banco não lê esta chave.
   */
  claim_fills_empty_carteira: z.boolean().default(false),
  /**
   * "Conversa de fornecedor entra no rodízio?" (#3937, o RESTO da issue).
   * Desligado = o comportamento de sempre: o contato de `contact_type`
   * `fornecedor` (promoção de operadora, comunicado de companhia aérea, recado
   * de grupo comercial — issue #3005) não recebe dono automático e a conversa
   * fica na fila da Central, com o pedido fechado em
   * `skipped_contato_fornecedor`.
   *
   * Ligado: o fornecedor é distribuído como qualquer cliente. A recusa era
   * INCONDICIONAL até esta chave existir; o padrão é `false` justamente para
   * que quem já está em produção não mude de comportamento sem pedir.
   *
   * Quem lê é o worker (`lib/routing/worker.ts`), no MESMO ponto do filtro do
   * contato — depois do pessoal, que continua fora nas duas posições. O banco
   * não lê esta chave: quem decide a distribuição é o worker.
   */
  distribuir_contato_fornecedor: z.boolean().default(false),
});
export type RoutingConfig = z.infer<typeof routingConfigSchema>;

/**
 * Lê o ajuste "a conversa fica com quem atendeu" sem nunca lançar.
 *
 * A régua é a MESMA do banco: só o booleano `true` liga. Qualquer outra coisa
 * (chave ausente, `"true"` em texto, outra chave de `routing` inválida ao lado)
 * é desligado — o padrão de toda empresa que nunca abriu a tela.
 */
export function conversaFicaComQuemAtendeu(settings: unknown): boolean {
  if (!settings || typeof settings !== "object") return false;
  const routing = (settings as Record<string, unknown>).routing;
  if (!routing || typeof routing !== "object") return false;
  return (routing as Record<string, unknown>).conversation_stays_with_attendant === true;
}

/**
 * Lê o ajuste "assumir preenche a carteira" sem nunca lançar. Só o booleano
 * `true` liga; chave ausente, texto ou `routing` inválido é desligado.
 */
export function assumirPreencheCarteira(settings: unknown): boolean {
  if (!settings || typeof settings !== "object") return false;
  const routing = (settings as Record<string, unknown>).routing;
  if (!routing || typeof routing !== "object") return false;
  return (routing as Record<string, unknown>).claim_fills_empty_carteira === true;
}

/**
 * `organizations.settings.visibility_mode` — o escopo de leitura do role
 * `agent` em conversas, mensagens e leads (spec 13 §3.5, decisão G1-06a).
 *
 * Mora em `settings.visibility_mode`, IRMÃO de `settings.routing` e não dentro
 * dele: as funções de RLS (`fn_can_view_lead`, `fn_can_view_conversation`) leem
 * esse caminho exato. Aninhar aqui por arrumação quebraria a RLS em silêncio.
 *
 * O tipo canônico é o de `lib/auth/types.ts` (usado pelo layout e pelo inbox);
 * aqui só se declara a VALIDAÇÃO do input externo, a partir da MESMA lista — a
 * lista literal morava nos dois arquivos e um teste comparava array com array
 * para impedir que divergissem. Agora não há o que divergir.
 */
export const VISIBILITY_MODES = MODOS_DE_VISIBILIDADE;
export type VisibilityModeInput = (typeof VISIBILITY_MODES)[number];

/**
 * O DESTINO do handoff da IA (#3804, item 3) — a chave que a TELA grava.
 *
 * ─── Por que esta chave existe aqui, e não em `settings.routing` ──────────
 *
 * Quem lê é `configDoDestinoDoHandoff` (`lib/escalacao/destino-do-handoff`),
 * que procura `settings.atendimento.destino_do_handoff` — e o nome da árvore
 * vem da MESMA constante exportada por lá, importada acima. A rota de
 * atendimento grava, então, no lugar exato que o handoff lê: sem isso a
 * configuração existia no código e não existia no produto (num self-host,
 * `UPDATE` à mão no jsonb — o mesmo defeito que a #144 registrou sobre
 * `visibility_mode`).
 *
 * ─── O vocabulário é o do resolvedor, não um novo ────────────────────────
 *
 * `destinos` usa `DESTINOS_DO_ATRIBUTO` (`lib/schemas/webhooks`), que é o mesmo
 * `CandidatoDoDestino` de `lib/automation/destino-do-atribuir`. Uma lista
 * própria aqui seria a segunda declaração do vocabulário — e divergiria na
 * primeira vez que alguém acrescentasse um elo.
 */
export const destinoDoHandoffSchema = z.object({
  modo: z.literal("destino"),
  /** A cadeia, na ordem em que é tentada: responsável do negócio, carteira. */
  destinos: z
    .array(z.enum(DESTINOS_DO_ATRIBUTO))
    .min(1)
    .max(DESTINOS_DO_ATRIBUTO.length)
    .superRefine((destinos, ctx) => {
      if (new Set(destinos).size !== destinos.length) {
        ctx.addIssue({
          code: "custom",
          message: "Cada destino entra uma vez só: a ordem deles é a ordem em que são tentados.",
        });
      }
    }),
  /**
   * `null` = sem fallback, e isso é um comportamento DECLARADO: a conversa fica
   * na fila da Central, como hoje. Nunca uma pessoa escolhida no escuro.
   *
   * No handoff não há `fila` de rodízio: quem enfileira é o roteamento do canal
   * (`fn_request_channel_routing`), que já decide disponibilidade e horário —
   * carregar uma fila aqui seria uma segunda régua de distribuição.
   */
  fallback: z
    .discriminatedUnion("modo", [
      z.object({ modo: z.literal("fixo"), user_id: z.string().uuid() }),
      z.object({ modo: z.literal("rodizio") }),
    ])
    .nullable()
    .default(null),
});
export type DestinoDoHandoffConfig = z.infer<typeof destinoDoHandoffSchema>;

/**
 * A configuração de destino do handoff da organização, ou `null` (desligada).
 *
 * Lê PELA MESMA árvore e chave de `configDoDestinoDoHandoff`, e devolve o valor
 * VALIDADO — é o que a tela e o GET mostram. jsonb torto de outra versão vira
 * `null` (handoff de hoje) em vez de derrubar a tela que serve para consertá-lo.
 */
export function destinoDoHandoffDaOrg(settings: unknown): DestinoDoHandoffConfig | null {
  const registro =
    settings !== null && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>)
      : null;
  const arvore = registro?.[ARVORE_DO_DESTINO_DO_HANDOFF];
  const bruto =
    arvore !== null && typeof arvore === "object" && !Array.isArray(arvore)
      ? (arvore as Record<string, unknown>)[CHAVE_DO_DESTINO_DO_HANDOFF]
      : undefined;
  const lido = destinoDoHandoffSchema.safeParse(bruto);
  return lido.success ? lido.data : null;
}

/**
 * Corpo do PATCH de `/api/v1/settings/routing`.
 *
 * `visibility_mode` é OPCIONAL de propósito: um cliente que só quer mudar o modo
 * de roteamento continua mandando o mesmo corpo de antes, e a visibilidade fica
 * como está. Mandar `visibility_mode` sem querer mudá-la é o erro que faria uma
 * org perder a restrição por descuido de um cliente antigo.
 */
export const atendimentoConfigPatchSchema = routingConfigSchema.extend({
  visibility_mode: z.enum(VISIBILITY_MODES).optional(),
  /**
   * Opcional pela mesma razão de `visibility_mode`: um cliente antigo que só
   * conhece o modo de roteamento não pode LIGAR (nem desligar) por omissão a
   * opção que esconde os contatos de outros vendedores (#4381). Omitido
   * preserva o que já valia.
   */
  esconder_contatos_de_outros_vendedores: z.boolean().optional(),
  /**
   * Opcional pela MESMA razão de `visibility_mode`: a rota preserva o prazo em
   * vigor quando a chave não vem — um cliente antigo, que só conhece o modo de
   * roteamento, não pode desligar a devolução automática por omissão. O teto é
   * o LARGO (`PRAZO_MAX_MINUTOS_DEVOLUCAO`, 30 dias), o mesmo do leitor do cron
   * (#3313): schema e leitor divergindo fariam a tela salvar um prazo que o cron
   * descartaria em silêncio.
   */
  handoff_return_after_minutes: z
    .number()
    .int()
    .min(PRAZO_MIN_MINUTOS)
    .max(PRAZO_MAX_MINUTOS_DEVOLUCAO)
    .nullable()
    .optional(),
  /** Opcional pela mesma razão: cliente antigo não desliga o ajuste por omissão. */
  conversation_stays_with_attendant: z.boolean().optional(),
  /** Opcional pela mesma razão: cliente antigo não desliga nem liga o ajuste por omissão. */
  claim_fills_empty_carteira: z.boolean().optional(),
  /**
   * Opcional pela mesma razão das outras chaves, e aqui a omissão pesa MAIS:
   * um cliente antigo da API que só conhece o modo de roteamento não pode
   * começar a distribuir fornecedor por descuido — nem parar de distribuir, se
   * a organização ligou o interruptor de propósito.
   */
  distribuir_contato_fornecedor: z.boolean().optional(),
  /** Opcional pela mesma razão: cliente antigo não volta o prazo para 60 por omissão. */
  manual_reply_silence_minutes: z
    .number()
    .int()
    .min(PRAZO_MIN_MINUTOS)
    .max(PRAZO_MAX_MINUTOS)
    .nullable()
    .optional(),
  /**
   * Opcional pela mesma razão: cliente antigo que só conhece o modo de
   * roteamento não pode LIGAR a devolução ao rodízio por omissão. Omitido
   * preserva o que já valia (o padrão é `null`, desligado).
   */
  unanswered_return_minutes: z
    .number()
    .int()
    .min(PRAZO_MIN_MINUTOS)
    .max(PRAZO_MAX_MINUTOS)
    .nullable()
    .optional(),
  /**
   * Opcional pela mesma razão das outras chaves: cliente antigo, que só conhece
   * o modo de roteamento, não pode DESLIGAR a entrega ao dono por omissão.
   * Omitido preserva o que já valia; `null` desliga de propósito (a tela manda
   * `null` quando a caixa é desmarcada).
   */
  destino_do_handoff: destinoDoHandoffSchema.nullable().optional(),
});
export type AtendimentoConfigPatch = z.infer<typeof atendimentoConfigPatchSchema>;

/**
 * O `settings` da organização depois de um PATCH — a regra num lugar só, para
 * a rota e o teste lerem a MESMA mescla (o teste era uma cópia da rota, e cópia
 * diverge sem avisar).
 *
 * Merge não-destrutivo em DOIS níveis: preserva as demais chaves de `settings`
 * (o provedor de IA mora nele) e, para o que veio OMITIDO do corpo —
 * `visibility_mode`, `esconder_contatos_de_outros_vendedores`,
 * `handoff_return_after_minutes`, `conversation_stays_with_attendant`,
 * `claim_fills_empty_carteira`, `distribuir_contato_fornecedor`,
 * `manual_reply_silence_minutes` e `unanswered_return_minutes` —, preserva o que já
 * valia. Um cliente antigo, que só conhece o modo de roteamento, não pode
 * desligar a restrição de visibilidade nem a devolução automática por omissão.
 */
export function mesclarSettingsDeAtendimento(
  atual: Record<string, unknown>,
  input: AtendimentoConfigPatch,
): { settings: Record<string, unknown>; routing: RoutingConfig; destino_do_handoff: DestinoDoHandoffConfig | null } {
  const {
    visibility_mode,
    esconder_contatos_de_outros_vendedores,
    destino_do_handoff,
    handoff_return_after_minutes,
    conversation_stays_with_attendant,
    claim_fills_empty_carteira,
    distribuir_contato_fornecedor,
    manual_reply_silence_minutes,
    unanswered_return_minutes,
    ...routingInput
  } = input;
  const routingAtual = routingConfigSchema
    .catch(routingConfigSchema.parse({}))
    .parse(atual.routing ?? {});
  const routing: RoutingConfig = {
    ...routingInput,
    handoff_return_after_minutes:
      handoff_return_after_minutes !== undefined
        ? handoff_return_after_minutes
        : routingAtual.handoff_return_after_minutes,
    conversation_stays_with_attendant:
      conversation_stays_with_attendant ?? routingAtual.conversation_stays_with_attendant,
    claim_fills_empty_carteira:
      claim_fills_empty_carteira ?? routingAtual.claim_fills_empty_carteira,
    distribuir_contato_fornecedor:
      distribuir_contato_fornecedor ?? routingAtual.distribuir_contato_fornecedor,
    manual_reply_silence_minutes:
      manual_reply_silence_minutes !== undefined
        ? manual_reply_silence_minutes
        : routingAtual.manual_reply_silence_minutes,
    unanswered_return_minutes:
      unanswered_return_minutes !== undefined
        ? unanswered_return_minutes
        : routingAtual.unanswered_return_minutes,
  };
  const settings: Record<string, unknown> = { ...atual, routing };
  if (visibility_mode !== undefined) settings.visibility_mode = visibility_mode;
  /**
   * #4381 — a opção de esconder contatos mora em `settings.crm`, o MESMO bolso
   * das outras regras de contato. A mescla é DENTRO do objeto: as chaves que já
   * estavam lá (`telefone_de_ficha_vazia`, `cliente_pela_venda`, listas de
   * etiquetas) ficam intactas. Omitido do corpo = preserva o que valia; o
   * `false` EXPLÍCITO é uma decisão (desmarcar a caixa) e é gravado como tal.
   */
  if (esconder_contatos_de_outros_vendedores !== undefined) {
    const crmAtual = atual.crm;
    const crm =
      crmAtual !== null && typeof crmAtual === "object" && !Array.isArray(crmAtual)
        ? { ...(crmAtual as Record<string, unknown>) }
        : {};
    crm.esconder_contatos_de_outros_vendedores = esconder_contatos_de_outros_vendedores;
    settings.crm = crm;
  }
  /**
   * O destino do handoff mora em `settings.atendimento` (a árvore que o leitor
   * do handoff varre), e a mescla é DENTRO dela: outras folhas de `atendimento`
   * que não são desta tela ficam como estavam. `null` APAGA a chave em vez de
   * gravar `{ modo: null }` — desligado é a ausência, que é o que
   * `configDoDestinoDoHandoff` lê como "não configurado".
   */
  if (destino_do_handoff !== undefined) {
    const arvoreAtual = atual[ARVORE_DO_DESTINO_DO_HANDOFF];
    const arvore =
      arvoreAtual !== null && typeof arvoreAtual === "object" && !Array.isArray(arvoreAtual)
        ? { ...(arvoreAtual as Record<string, unknown>) }
        : {};
    if (destino_do_handoff === null) delete arvore[CHAVE_DO_DESTINO_DO_HANDOFF];
    else arvore[CHAVE_DO_DESTINO_DO_HANDOFF] = destino_do_handoff;
    settings[ARVORE_DO_DESTINO_DO_HANDOFF] = arvore;
  }
  return { settings, routing, destino_do_handoff: destinoDoHandoffDaOrg(settings) };
}

/**
 * O FIM de uma janela aceita também `24:00`: a meia-noite seguinte, que é como
 * se escreve "até o fim do dia" (#6584). Só o fim — uma janela não COMEÇA às
 * 24:00. Quem lê o fim é `minutoDoFimDaJanela` (lib/routing/eligibility.ts).
 */
const HHMM_FIM = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;

/** Uma janela de disponibilidade: dow 0=domingo … 6=sábado, "HH:MM"–"HH:MM" (fim até "24:00"). */
export const scheduleWindowSchema = z
  .object({
    dow: z.number().int().min(0).max(6),
    start: z.string().regex(HHMM, "start deve ser HH:MM"),
    end: z.string().regex(HHMM_FIM, "end deve ser HH:MM (ou 24:00, o fim do dia)"),
  })
  .refine((w) => w.start < w.end, { message: "start deve ser antes de end" });
export type ScheduleWindow = z.infer<typeof scheduleWindowSchema>;

/**
 * schedule tz-aware. `windows` vazio = sem restrição de horário (24/7) — o
 * default do DB é `{}`, então um atendente recém-criado não fica inelegível por
 * falta de janela; janelas EXISTEM para RESTRINGIR.
 */
export const availabilityScheduleSchema = z.object({
  /**
   * VALIDADO contra o runtime, e não só por tamanho.
   *
   * `localMoment` (lib/routing/eligibility) usa `Intl.DateTimeFormat` com este
   * valor, e o `Intl` LANÇA `RangeError` num fuso que não existe. Antes desta
   * checagem, `z.string().min(1).max(64)` aceitava qualquer coisa: digitar
   * `America/Asunción` — com o acento que um hispanofalante escreve natural —
   * salvava sem reclamar e derrubava a avaliação de disponibilidade de TODO
   * atendente com aquela agenda.
   *
   * O defeito não aparecia na tela que o causava: aparecia no roteamento, como
   * atendente que nunca fica elegível.
   */
  timezone: z
    .string()
    .min(1)
    .max(64)
    .refine(fusoValido, "fuso horário inválido (ex.: America/Asuncion)")
    .default("America/Sao_Paulo"),
  windows: z.array(scheduleWindowSchema).max(50).default([]),
});
export type AvailabilitySchedule = z.infer<typeof availabilityScheduleSchema>;

/** PATCH parcial de disponibilidade (o atendente muda a sua; manager, de todos). */
export const availabilityPatchSchema = z
  .object({
    is_available: z.boolean(),
    capacity: z.number().int().min(1).max(1000),
    /** true = sem limite de conversas abertas (A29); `capacity` fica guardada e volta a valer ao desligar. */
    capacity_unlimited: z.boolean(),
    /** true = recebe conversa online a qualquer hora (A29, parte 2); a `schedule` fica só para a Agenda. */
    online_any_time: z.boolean(),
    schedule: availabilityScheduleSchema,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, {
    message: "Informe ao menos um campo (is_available, capacity, capacity_unlimited, online_any_time ou schedule).",
  });
export type AvailabilityPatch = z.infer<typeof availabilityPatchSchema>;

/**
 * Setores de atendimento (migration 0801). Os limites são os CHECKs da tabela
 * `attendant_sectors` — o Zod recusa antes, com mensagem para a pessoa, o que o
 * banco recusaria com um erro de constraint.
 */
export const SETOR_NOME_MAX = 60;
export const SETOR_DESCRICAO_MAX = 280;

/**
 * A cor de identificação da FILA (#3876 F3, migration 9084): `#rrggbb` ou `null`.
 *
 * ─── Por que uma regex própria, e não `ehHexValido` ────────────────────────
 *
 * `ehHexValido` (`lib/branding/rampa.ts`) aceita `#abc` e também a forma SEM
 * cerquilha — três grafias que o CHECK da coluna recusa. Usá-la aqui daria duas
 * réguas para a mesma coluna: o Zod aceitaria, o banco recusaria, e o 500
 * apareceria primeiro em produção. A régua tem de ser a MESMA das duas pontas, e
 * `tests/invariants/setores-cor-da-fila.test.ts` compara as duas grafia por
 * grafia — a discordância reprova citando o texto recusado.
 *
 * A PERTINÊNCIA À PALETA não se valida, igual à cor de etiqueta (#1271): quem
 * oferece os tons é a tela (`PALETA_DE_ETIQUETAS`), e o banco não precisa saber
 * o que é decoração de tela. O que o banco precisa garantir é a FORMA.
 */
export const COR_DA_FILA = /^#[0-9a-fA-F]{6}$/;

export const corDaFilaSchema = z
  .string()
  .regex(COR_DA_FILA, "A cor da fila precisa ser um hexadecimal de seis dígitos, como #1a2b3c.")
  .nullable();

export const sectorCreateSchema = z
  .object({
    name: z.string().trim().min(1, "Dê um nome ao setor.").max(SETOR_NOME_MAX),
    description: z
      .string()
      .trim()
      .max(SETOR_DESCRICAO_MAX)
      .nullable()
      .optional()
      .transform((v) => (v ? v : null)),
    /**
     * Horário da FILA (migration 9062). O MESMO shape da jornada do atendente —
     * um formato por pergunta, não dois. Omitir = `{}` no banco = 24/7.
     */
    schedule: availabilityScheduleSchema.optional(),
  })
  .strict();
export type SectorCreate = z.infer<typeof sectorCreateSchema>;

export const sectorPatchSchema = z
  .object({
    name: z.string().trim().min(1, "Dê um nome ao setor.").max(SETOR_NOME_MAX),
    description: z
      .string()
      .trim()
      .max(SETOR_DESCRICAO_MAX)
      .nullable()
      .transform((v) => (v ? v : null)),
    /** Horário da fila (migration 9062): casa com `isWithinSchedule`. */
    schedule: availabilityScheduleSchema,
    /**
     * Cor da fila (migration 9084). `null` = sem cor, o visual de antes desta
     * fatia — apagar a cor é intenção explícita, não campo ausente.
     */
    color: corDaFilaSchema,
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, {
    message: "Informe ao menos um campo (name, description, schedule ou color).",
  });
export type SectorPatch = z.infer<typeof sectorPatchSchema>;

/**
 * PUT das filas de um atendente (migration 9062). Lista VAZIA = sem fila.
 *
 * Era `{ sector_id }` — um setor por pessoa, que era o que a PK de 0801
 * permitia. Com N:N, o corpo passa a ser o CONJUNTO: a rota substitui os
 * vínculos da pessoa pela lista recebida, numa transação só. Lista vazia é
 * intenção explícita ("esta pessoa não atende fila nenhuma"), não erro.
 */
export const sectorAssignmentSchema = z
  .object({ sector_ids: z.array(z.string().uuid()).max(50) })
  .strict();
export type SectorAssignment = z.infer<typeof sectorAssignmentSchema>;

/**
 * PUT da fila de uma conversa (migration 9062) — o DESTINO.
 *
 * `null` = tirar da fila (volta ao comportamento de sempre). A fila tem de ser
 * da mesma organização: a FK composta do banco recusa o contrário, e a rota
 * confere antes para devolver 422 em vez de 500.
 */
export const conversationSectorSchema = z
  .object({ sector_id: z.string().uuid().nullable() })
  .strict();
export type ConversationSector = z.infer<typeof conversationSectorSchema>;

/**
 * Corpo do PATCH de `/api/v1/settings/routing/channels` (regras POR NÚMERO,
 * issue #2331). `distribution_mode` e `default_assignee_user_id` são OPCIONAIS:
 * a tela que só mexe nos responsáveis continua mandando o mesmo corpo, e o
 * número fica sem regra própria (herda a organização). `null` explícito é
 * diferente de omitir na chamada da RPC — a tela manda sempre o que quer gravar.
 */
/**
 * Faixa do prazo máximo de "esperar a IA qualificar antes de distribuir"
 * (#3966, doc 311): 15 minutos a 7 dias — a mesma faixa que o #4064 de
 * @webtecnica propôs. O banco repete a faixa no CHECK de
 * `channel_routing_policies.ai_wait_minutes` e em `fn_set_channel_ai_wait`.
 */
export const ESPERA_PELA_IA_MIN_MINUTOS = 15;
export const ESPERA_PELA_IA_MAX_MINUTOS = 10_080;

export const channelRoutingPatchSchema = z.object({
  sector_id: z.string().uuid().nullable().optional(),
  channel_session_id: z.string().uuid(),
  user_ids: z.array(z.string().uuid()).max(1000),
  reset: z.boolean().default(false),
  distribution_mode: z.enum(ROUTING_MODES).nullable().optional(),
  default_assignee_user_id: z.string().uuid().nullable().optional(),
  /**
   * "Esperar a IA qualificar antes de distribuir" (#3966) — o prazo máximo da
   * espera, em minutos. Um campo só de propósito: não existe "esperar sem
   * prazo". `null` desliga (o padrão de fábrica); OMITIDO preserva o que o
   * número já tinha, para um cliente antigo da API não desligar por omissão.
   */
  ai_wait_minutes: z
    .number()
    .int()
    .min(ESPERA_PELA_IA_MIN_MINUTOS)
    .max(ESPERA_PELA_IA_MAX_MINUTOS)
    .nullable()
    .optional(),
}).strict();
