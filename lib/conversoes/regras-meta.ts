/**
 * As regras de conversão da Meta por ETAPA do funil (migration 0524).
 *
 * Uma regra diz: "quando um negócio entrar nesta etapa, mande este evento padrão
 * da Meta". É o par das regras do Google (`regras-google.ts`), com duas
 * diferenças que vêm da plataforma: não há "ação de conversão" a criar na conta
 * — o evento é um NOME da lista padrão — e a chave no livro-razão tem prefixo
 * próprio (`MetaEtapa:`), para a mesma etapa poder avisar as duas plataformas.
 *
 * O vocabulário mora aqui, uma vez; o CHECK da tabela repete a lista como
 * segunda linha de defesa.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ChannelConversionInput } from "@/lib/channels/types";
import {
  identificadoresDaColuna,
  identificadoresExigidosDaColuna,
} from "@/lib/conversoes/identificadores-da-conversao";

/**
 * Os eventos padrão que a Meta aceita também em conversão de conversa
 * (`action_source = business_messaging`), que é por onde sai quem veio do
 * anúncio clique-para-WhatsApp. Lista fechada: um nome fora dela seria aceito
 * como evento personalizado e não alimentaria a otimização padrão.
 */
export const EVENTOS_DA_META = [
  { valor: "LeadSubmitted", rotulo: "Lead enviado" },
  { valor: "QualifiedLead", rotulo: "Lead qualificado" },
  { valor: "InitiateCheckout", rotulo: "Início de compra (orçamento)" },
  { valor: "AddToCart", rotulo: "Adicionou ao carrinho" },
  { valor: "ViewContent", rotulo: "Viu o conteúdo" },
] as const;

export type EventoDaMeta = (typeof EVENTOS_DA_META)[number]["valor"];

export const VALORES_DE_EVENTO_DA_META = EVENTOS_DA_META.map((e) => e.valor) as [
  EventoDaMeta,
  ...EventoDaMeta[],
];

/**
 * Eventos padrão da Meta permitidos na regra de etapa SOMENTE para quem veio
 * pela página do anúncio (`action_source = system_generated`, #5190).
 *
 * Ficam fora de `EVENTOS_DA_META`, que é a lista do evento PRINCIPAL da regra
 * (`meta_event`) e a do CHECK dele (`meta_ads_conversion_rules_evento_conhecido`).
 * É ESSE CHECK, que a #5190 não tocou, que recusa `Lead` em `meta_event`. A
 * coluna da página tem o CHECK dela
 * (`meta_ads_conversion_rules_evento_da_pagina_conhecido`), que só admite vazio
 * ou `Lead` nela. Nenhum dos dois garante que o clique-para-WhatsApp nunca
 * receba `Lead`: isso depende de três camadas, e cada uma cobre o que as outras
 * não cobrem:
 *   1. o banco — `Lead` não entra em `meta_event` (CHECK principal) e a coluna
 *      da página só guarda vazio ou `Lead` (CHECK dela);
 *   2. a seleção pela origem do contato (`eventoMetaParaOrigem`, usada pelo
 *      `envio.handler.ts`) — o campo da página só vale para quem veio pela página;
 *   3. a trava do transporte (`lib/plataformas-de-anuncio/meta/conversions.ts`) —
 *      recusa `Lead` quando o envio carrega o clique do anúncio, mesmo que um
 *      registro antigo tenha ficado com esse nome.
 */
export const EVENTOS_DA_PAGINA = [{ valor: "Lead", rotulo: "Lead (cadastro)" }] as const;

export type EventoDaPagina = (typeof EVENTOS_DA_PAGINA)[number]["valor"];

export const VALORES_DE_EVENTO_DA_PAGINA = EVENTOS_DA_PAGINA.map((e) => e.valor) as [
  EventoDaPagina,
  ...EventoDaPagina[],
];

/**
 * Os eventos de etapa que o canal sabe repassar (`ChannelConversionInput`) — um
 * recorte de `EVENTOS_DA_META`. Mora aqui, e não no envio, para o texto da
 * pendência (`MOTIVO_LEGIVEL.evento_fora_do_canal`) listar a MESMA coisa que o
 * envio aceita, com os rótulos da tela.
 *
 * `QualifiedLead` e `ViewContent` ficaram de fora até 27/10/2026, e eram
 * justamente o que a tela sugere para etapa de qualificação. O provedor passou
 * a aceitá-los em `POST /v1/whatsapp/conversions` (changelog de 23/10/2026; a
 * lista do OpenAPI v1.370.0 é `LeadSubmitted, QualifiedLead, Purchase,
 * AddToCart, InitiateCheckout, ViewContent, OrderCreated, OrderCanceled,
 * OrderReturned`). Hoje o recorte é a lista inteira da tela; ele continua
 * existindo porque um evento novo em `EVENTOS_DA_META` não sai pelo canal só
 * por estar ali — e a tela tem de avisar no ato quando não sair.
 */
export const EVENTOS_DE_ETAPA_NO_CANAL = [
  "InitiateCheckout",
  "LeadSubmitted",
  "AddToCart",
  "QualifiedLead",
  "ViewContent",
] as const satisfies readonly (ChannelConversionInput["event"] & EventoDaMeta)[];

/**
 * O evento escolhido para a etapa tem para onde sair?
 *
 * `false` = não está em `EVENTOS_DE_ETAPA_NO_CANAL` (o canal não o repassa) E
 * não há conexão direta configurada. Gravada assim, a regra vira a pendência
 * `evento_fora_do_canal` e quem opera só descobre no Histórico, dias depois —
 * por isso a tela avisa no ato (#2457).
 *
 * Mora aqui, e não no componente, porque a lista é a MESMA que o envio usa: com
 * uma segunda cópia, a tela avisaria de um evento que o envio aceita, ou ficaria
 * calada sobre um que ele recusa. Pura, para o teste julgar a regra sem DOM.
 */
export function eventoDaEtapaTemSaida(
  metaEvent: string,
  conexaoDiretaConfigurada: boolean,
): boolean {
  return (
    conexaoDiretaConfigurada ||
    (EVENTOS_DE_ETAPA_NO_CANAL as readonly string[]).includes(metaEvent)
  );
}

export function ehEventoDaMeta(valor: unknown): valor is EventoDaMeta {
  return (
    typeof valor === "string" && (VALORES_DE_EVENTO_DA_META as readonly string[]).includes(valor)
  );
}

export function ehEventoDaPagina(valor: unknown): valor is EventoDaPagina {
  return (
    typeof valor === "string" && (VALORES_DE_EVENTO_DA_PAGINA as readonly string[]).includes(valor)
  );
}

/**
 * Escolhe o nome do evento padrão da Meta conforme a origem do contato (#5190):
 * usa `metaEventDaPagina` apenas quando o contato veio pela página E a etapa
 * definiu esse campo; em qualquer outro caso, mantém `metaEvent`.
 */
export function eventoMetaParaOrigem(
  regra: { metaEvent: string; metaEventDaPagina?: EventoDaPagina | null },
  origemDaPagina: boolean,
): string {
  return origemDaPagina && regra.metaEventDaPagina ? regra.metaEventDaPagina : regra.metaEvent;
}

export function rotuloDoEventoDaMeta(valor: string): string {
  return (
    EVENTOS_DA_META.find((e) => e.valor === valor)?.rotulo ??
    EVENTOS_DA_PAGINA.find((e) => e.valor === valor)?.rotulo ??
    valor
  );
}

/**
 * A sugestão para uma etapa, pelo nome — o "Usar o recomendado" da tela. Só
 * sugere; quem liga e salva é a pessoa. Etapa sem nome reconhecível fica sem
 * sugestão, e nunca se sugere evento para etapa de ganho (a compra já vai).
 *
 * Leva o CANAL em conta (#2890): sem conexão direta da Meta, o único caminho
 * de saída do evento é o canal da conversa. Enquanto o canal não repassava
 * `QualifiedLead`, sugeri-lo ali era a tela recomendar e, no mesmo instante, o
 * aviso do #2839 dizer que a recomendação não tem saída — por isso a regra
 * pergunta `eventoDaEtapaTemSaida`, e não uma lista própria. Desde que o canal
 * repassa `QualifiedLead` (27/10/2026), etapa de qualificação o recebe também
 * sem conexão direta.
 */
export function eventoRecomendadoParaMeta(
  nomeDaEtapa: string,
  conexaoDiretaConfigurada: boolean,
): EventoDaMeta | null {
  const nome = nomeDaEtapa.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (/orcament|proposta|cotac/.test(nome)) return "InitiateCheckout";
  if (/agend|consulta|visita|reuniao/.test(nome)) return "LeadSubmitted";
  if (/qualific|interess|diagnost/.test(nome)) {
    return eventoDaEtapaTemSaida("QualifiedLead", conexaoDiretaConfigurada) ? "QualifiedLead" : null;
  }
  return null;
}

const PADRAO_DO_EVENTO_DE_ETAPA_META = /^MetaEtapa:[0-9a-f-]{36}$/;

/** A chave do livro-razão para a regra da Meta numa etapa. */
export function eventoDaEtapaMeta(stageId: string): `MetaEtapa:${string}` {
  return `MetaEtapa:${stageId}`;
}

/** É um evento que o consumidor de etapa da Meta atende? */
export function ehEventoDeEtapaMeta(nome: unknown): nome is `MetaEtapa:${string}` {
  return typeof nome === "string" && PADRAO_DO_EVENTO_DE_ETAPA_META.test(nome);
}

export interface RegraDeConversaoMeta {
  id: string;
  stageId: string;
  eventName: string;
  metaEvent: EventoDaMeta;
  /** Evento opcional desta etapa apenas para quem veio pela página do anúncio (#5190). */
  metaEventDaPagina: EventoDaPagina | null;
  enabled: boolean;
  /** O que esta etapa pede do contato (#5391); nunca vazio por acidente: cai no padrão. */
  identificadores: string[];
  /**
   * O MÍNIMO para o evento sair (#5391): subconjunto de `identificadores`.
   * Vazio = sem mínimo, que é o comportamento de antes desta coluna.
   */
  identificadoresExigidos: string[];
  configuredAt: string;
}

interface LinhaDaRegra {
  id: string;
  stage_id: string;
  event_name: string;
  meta_event: string;
  meta_event_da_pagina?: unknown;
  enabled: boolean;
  identificadores: unknown;
  identificadores_exigidos: unknown;
  configured_at: string;
}

const COLUNAS =
  "id, stage_id, event_name, meta_event, meta_event_da_pagina, enabled, identificadores, identificadores_exigidos, configured_at";

/** Linha com evento fora da lista (versão futura, dado corrompido) não vira regra. */
function paraRegra(l: LinhaDaRegra): RegraDeConversaoMeta | null {
  if (!ehEventoDaMeta(l.meta_event)) return null;
  const identificadores = identificadoresDaColuna("meta", l.identificadores);
  return {
    id: l.id,
    stageId: l.stage_id,
    eventName: l.event_name,
    metaEvent: l.meta_event,
    // Valor desconhecido em `meta_event_da_pagina` cai para `null` (mantém o
    // envio de hoje), sem descartar a regra inteira.
    metaEventDaPagina: ehEventoDaPagina(l.meta_event_da_pagina) ? l.meta_event_da_pagina : null,
    enabled: l.enabled,
    identificadores,
    identificadoresExigidos: identificadoresExigidosDaColuna(
      "meta",
      l.identificadores_exigidos,
      identificadores,
    ),
    configuredAt: l.configured_at,
  };
}

/** Todas as regras da organização, para a tela. Lança em falha de leitura. */
export async function listarRegrasMeta(
  admin: SupabaseClient,
  organizationId: string,
): Promise<RegraDeConversaoMeta[]> {
  const { data, error } = await admin
    .from("meta_ads_conversion_rules")
    .select(COLUNAS)
    .eq("organization_id", organizationId);
  if (error) throw new Error("Não foi possível ler as regras de conversão da Meta.");
  return ((data ?? []) as LinhaDaRegra[])
    .map(paraRegra)
    .filter((r): r is RegraDeConversaoMeta => r !== null);
}

/** A regra da etapa, ou null. Lança em falha de leitura (o consumidor reagenda). */
export async function lerRegraMetaDaEtapa(
  admin: SupabaseClient,
  organizationId: string,
  stageId: string,
): Promise<RegraDeConversaoMeta | null> {
  const { data, error } = await admin
    .from("meta_ads_conversion_rules")
    .select(COLUNAS)
    .eq("organization_id", organizationId)
    .eq("stage_id", stageId)
    .maybeSingle();
  if (error) throw new Error("Não foi possível ler a regra de conversão da etapa.");
  return data ? paraRegra(data as LinhaDaRegra) : null;
}
