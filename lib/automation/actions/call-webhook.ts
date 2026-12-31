/**
 * Ação `call_webhook` — POST outbound com envelope
 * {event, occurred_at, happened_at, delivery_id, data}, assinatura HMAC-sha256 opcional
 * (config.secret) e retry 3x (1s/5s) em falha de rede ou status não-2xx.
 * Anti-SSRF via assertSafeOutboundUrl antes de qualquer fetch (pulável só via
 * opts.skipUrlCheck, usado nos testes).
 *
 * Cabeçalhos de toda entrega (#1529) — o guia de quem recebe é
 * docs/integracao/webhooks-de-saida.md:
 *  - X-Deskcomm-Event: o tipo do evento;
 *  - X-Webhook-Delivery: id da ENTREGA (uuid v5 de evento + regra + posição da ação +
 *    lista de ações). É o mesmo nas retentativas e no botão Reenviar — é a
 *    chave de deduplicação;
 *  - X-Webhook-Attempt: número da tentativa (1..n), que continua contando no Reenviar;
 *  - X-Webhook-Timestamp: hora do envio em segundos unix, recalculada a cada tentativa;
 *  - X-Webhook-Signature (só com segredo): `t=<ts>,v1=<hex>`, HMAC de
 *    "<ts>.<delivery>.<corpo>" — cobre a hora e o id, então uma requisição
 *    capturada e repetida fora da janela do receptor é recusável;
 *  - X-Deskcomm-Signature (só com segredo): o HMAC só do corpo, LEGADO. Continua saindo
 *    byte a byte igual durante a convivência (contrato de fio, white-label.md);
 *    a saída dele vai ser anunciada com `exige_acao`.
 */
import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import { registerAction } from "@/lib/automation/actions";
import type { ActionCtx, ActionResultDetail } from "@/lib/automation/types";
import { fetchNoEnderecoConferido } from "@/lib/automation/outbound-fetch";
import { assertDestinoResolvidoSeguro } from "@/lib/automation/outbound-ip";
import { assertSafeOutboundUrl } from "@/lib/automation/outbound-url";
import { itensDoNegocio } from "@/lib/automation/itens-do-negocio";
import { mensagemDeErro } from "@/lib/automation/actions/erro-legivel";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";
import { nomesDosAtendentesCom } from "@/lib/users/nome-do-atendente";

const TIMEOUT_MS = 10_000;
const RETRY_DELAYS_MS = [1_000, 5_000]; // total 3 tentativas

/**
 * Nomes dos cabeçalhos num lugar só: o receptor casa cada um por igualdade.
 * Os de #1529 nascem com nome neutro (X-Webhook-*): nome de protocolo não se
 * renomeia depois do release, e a instalação de marca própria não pode mandar a
 * marca de origem ao sistema do cliente. Event e a assinatura legada já eram
 * contrato publicado e ficam — são as entradas PROTOCOLO de
 * tests/unit/branding.test.ts, lista que só encolhe.
 */
const CABECALHOS = {
  evento: "X-Deskcomm-Event",
  entrega: "X-Webhook-Delivery",
  tentativa: "X-Webhook-Attempt",
  carimbo: "X-Webhook-Timestamp",
  assinaturaComCarimbo: "X-Webhook-Signature",
  assinaturaLegada: "X-Deskcomm-Signature",
} as const;

/**
 * Namespace do uuid v5 da entrega. NUNCA TROCAR: ele entra no id de toda
 * entrega, e trocá-lo muda o id das entregas futuras de um evento que já saiu —
 * o receptor que guardou o id para deduplicar passaria a processar o reenvio
 * como coisa nova.
 */
const NAMESPACE_DA_ENTREGA = "ce410f0a-ca5e-4a06-89a0-bfe57222d74f";

/**
 * uuid v5 (RFC 9562 §5.5): SHA-1 de namespace + nome, com os bits de versão e
 * de variante. Sem dependência nova — o projeto não tem `uuid` instalado, e o
 * algoritmo cabe aqui (o teste confere contra o vetor do próprio RFC).
 */
export function uuidV5(nome: string, namespace: string): string {
  const bytes = createHash("sha1")
    .update(Buffer.from(namespace.replace(/-/g, ""), "hex"))
    .update(nome, "utf8")
    .digest()
    .subarray(0, 16);
  bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x50, 6);
  bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8);
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Uma ação como está gravada em `rule.actions`. */
export type AcaoDaRegra = { type: string; config?: Record<string, unknown> };

/** Fora da impressão da lista: trocar o segredo não muda qual entrega é qual. */
const CHAVES_DE_SEGREDO = new Set(["secret", "secret_enc"]);

/**
 * Impressão digital da lista de ações: tipo e config de cada uma, sem os
 * segredos, com as chaves da config em ordem. A lista vem do jsonb nos dois
 * caminhos (motor e Reenviar), então a ordem do que está aninhado já é estável.
 */
function impressaoDasAcoes(acoes: ReadonlyArray<AcaoDaRegra>): string {
  return JSON.stringify(
    acoes.map((acao) => [
      acao.type,
      Object.entries(acao.config ?? {})
        .filter(([chave]) => !CHAVES_DE_SEGREDO.has(chave))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ]),
  );
}

/**
 * O id da entrega: um por (evento, regra, posição da ação em `rule.actions`,
 * lista de ações da regra). Determinístico de propósito — retentativa e
 * Reenviar recalculam o mesmo id sem precisar guardá-lo antes de enviar.
 *
 * A posição é a da lista INTEIRA de ações da regra (a mesma do motor e de
 * `actions_result`), nunca a de uma lista filtrada. A lista entra no id porque
 * a posição sozinha não identifica a ação: se o operador remover ou reordenar
 * ações entre o disparo e o Reenviar, outra ação passaria a ocupar a posição e
 * sairia com o id de uma entrega que o receptor JÁ processou — e ele a
 * descartaria como duplicata, em silêncio. Com a lista no id, qualquer mudança
 * nas ações (fora o segredo) dá um id novo: na dúvida, o receptor recebe de
 * novo, nunca deixa de receber.
 */
export function idDaEntrega(
  eventId: string,
  ruleId: string,
  indiceDaAcao: number,
  acoesDaRegra: ReadonlyArray<AcaoDaRegra>,
): string {
  return uuidV5(`${eventId}:${ruleId}:${indiceDaAcao}:${impressaoDasAcoes(acoesDaRegra)}`, NAMESPACE_DA_ENTREGA);
}

/** `t=<ts>,v1=<hex HMAC-SHA256(segredo, "<ts>.<entrega>.<corpo>")>`. */
export function assinaturaComCarimbo(segredo: string, carimbo: number, entrega: string, corpo: string): string {
  const v1 = createHmac("sha256", segredo).update(`${carimbo}.${entrega}.${corpo}`).digest("hex");
  return `t=${carimbo},v1=${v1}`;
}

/**
 * A forma que este arquivo grava em `actions_result[]` — o schema central da
 * leitura do jsonb, para o Reenviar não interpretar a coluna "de olho".
 */
const resultadoGravado = z.object({
  type: z.string(),
  detail: z
    .object({
      acao_alvo: z.string().optional(),
      delivery_id: z.string().optional(),
      attempt: z.number().int().optional(),
      attempts: z.number().int().optional(),
    })
    .optional(),
});

/**
 * Maior número de tentativa já registrado para uma entrega, somando todos os
 * runs recebidos (o original e os Reenviar anteriores). O Reenviar começa no
 * seguinte, para o Attempt nunca repetir numeração dentro da mesma entrega.
 *
 * `attempt` é o número absoluto da última tentativa; resultado de falha antigo
 * só tinha `attempts` (quantas nesta execução), que vale o mesmo quando a
 * execução começou em 1.
 *
 * ponytail: resultado gravado antes do #1529 não tem `delivery_id`, então não
 * dá para saber de qual ação ele era — conta para QUALQUER entrega da regra.
 * O teto é a numeração poder pular números (nunca repetir), o que é inofensivo:
 * Attempt é informativo e a chave de deduplicação é o Delivery. Some sozinho
 * quando não houver mais run legado a reenviar.
 */
export function tentativasRegistradas(runs: ReadonlyArray<{ actions_result?: unknown }>, entrega: string): number {
  let maior = 0;
  for (const run of runs) {
    if (!Array.isArray(run.actions_result)) continue;
    for (const bruto of run.actions_result) {
      const lido = resultadoGravado.safeParse(bruto);
      if (!lido.success || !lido.data.detail) continue;
      // O webhook escolhido por um "a IA decide" fica gravado com o tipo do passo.
      if (lido.data.type !== "call_webhook" && lido.data.detail.acao_alvo !== "call_webhook") continue;
      const { delivery_id: deQualEntrega, attempt, attempts } = lido.data.detail;
      if (deQualEntrega !== undefined && deQualEntrega !== entrega) continue;
      maior = Math.max(maior, attempt ?? attempts ?? 0);
    }
  }
  return maior;
}

/**
 * `happened_at` é a hora do FATO (`event_log.created_at`): o receptor passa a
 * saber quando a coisa aconteceu, e o valor é o mesmo no Reenviar. Normalizado
 * em ISO-8601 UTC com milissegundos, o formato do `occurred_at` (o Postgres
 * manda microssegundos e `+00:00`).
 *
 * O `occurred_at` NÃO mudou: segue sendo a hora em que esta execução montou a
 * entrega, como sempre foi. É contrato público — receptor que recusa
 * requisição velha por ele passaria a recusar o Reenviar e a automação adiada
 * se ele virasse a hora do fato (ajuste sobre o #1830).
 *
 * `created_at` é opcional no `EventRow` (fixtures); o motor e o Reenviar sempre
 * o trazem. Faltando ou inválido, volta para a hora do envio, o comportamento
 * antigo — melhor um carimbo impreciso que uma entrega a menos.
 */
function horaDoFato(criadoEm: string | undefined): string {
  const ms = criadoEm ? Date.parse(criadoEm) : Number.NaN;
  return new Date(Number.isFinite(ms) ? ms : Date.now()).toISOString();
}

// Projeções públicas do envelope — NUNCA repassar a row inteira do DB (vaza
// organization_id, cpf_*, consent, source_metadata, owner_user_id etc. pra
// endpoint externo do tenant). Só inclui as chaves presentes na row.
// A única leitura de `source_metadata` é a CURADA do `attribution` do contato
// (#5152), chave a chave em `atribuicaoPublica` — o jsonb em si não passa.
const LEAD_PUBLIC_FIELDS = [
  "id",
  "title",
  "status",
  "pipeline_id",
  "stage_id",
  "value_cents",
  "currency",
  "tags",
  "custom_fields",
  // O motivo de ganho (issue #1536) — o critério de aceite é ele aparecer no
  // envelope de webhook junto do resto do lead; `lost_reason` já saía por ser
  // dado antigo, e o ganho nasce com a mesma exposição para a métrica do lado
  // de fora não nascer vazia.
  "won_reason",
  // #1528 — o ENCAMENTO sai junto do lead: `lost_reason` (o motivo da perda) e
  // `closed_at` (quando fechou) são o que a integração de comissão e de
  // análise de perda precisa sem uma segunda consulta por token. O comentário
  // desta lista já afirmava que `lost_reason` saía — não saía: a projeção é a
  // lista, e ele não estava nela.
  "lost_reason",
  "closed_at",
  "source",
  "created_at",
] as const;

const CONTACT_PUBLIC_FIELDS = [
  "id",
  "name",
  "display_name",
  "email",
  "phone_number",
  "tags",
  "created_at",
] as const;

/**
 * O bloco `attribution` do contato (#5152): a origem do ANÚNCIO em lista
 * FECHADA de chaves, montada da PRÓPRIA row (`contacts.source_metadata`) —
 * sem consulta nova no caminho do webhook.
 *
 * O `source_metadata` cru NUNCA sai: é jsonb genérico e carrega `ad_raw` (o
 * payload inteiro do transporte), `fbc`/`fbp` e o que mais for gravado. O caso
 * de uso (ROAS por criativo) precisa cruzar anúncio/campanha, e para cada
 * chave pública existe uma chave de origem conhecida — a primeira presente e
 * não vazia vence. `click_id` é o clique (`ad_source_id`: `ctwa_clid` no
 * clique-pro-WhatsApp, `fbclid`/`gclid` no formulário).
 *
 * Nome de campanha é o TEXTO que a metadata já traz (`utm_campaign`), nunca
 * uma resolução por API: os nomes oficiais de campanha/conjunto/anúncio estão
 * em `GET /api/v1/contacts/{id}/hierarquia-do-anuncio`, fora do caminho quente.
 * Sem `source_metadata`, ou sem nenhuma destas chaves, o bloco nem nasce.
 */
const CAMPOS_DA_ATRIBUICAO = [
  ["platform", ["ad_platform"]],
  ["click_id", ["ad_source_id"]],
  ["click_source", ["ad_click_source"]],
  ["ad_id", ["ad_id", "google_ad_id"]],
  ["campaign_id", ["google_campaign_id", "campaign_id"]],
  ["campaign_name", ["utm_campaign", "campaign_name"]],
] as const;

function atribuicaoPublica(sourceMetadata: unknown): Record<string, string> | undefined {
  if (!sourceMetadata || typeof sourceMetadata !== "object") return undefined;
  const meta = sourceMetadata as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const [chavePublica, chavesDeOrigem] of CAMPOS_DA_ATRIBUICAO) {
    for (const chave of chavesDeOrigem) {
      const valor = meta[chave];
      if (typeof valor === "string" && valor.trim()) {
        out[chavePublica] = valor;
        break;
      }
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** O contato público + o `attribution`, quando o contato tem origem de anúncio. */
function contatoPublico(row: unknown): Record<string, unknown> | undefined {
  const contact = projectPublicFields(row, CONTACT_PUBLIC_FIELDS);
  if (!contact) return undefined;
  const linha = row as Record<string, unknown>;
  // A prospecção grava em `source_metadata.campaign_id` o id da campanha
  // INTERNA de abordagem (`lib/prospecting/store.ts`), não um anúncio: sair
  // como `attribution.campaign_id` seria id interno no envelope.
  const meta =
    linha.source === "prospecting" && linha.source_metadata && typeof linha.source_metadata === "object"
      ? { ...(linha.source_metadata as Record<string, unknown>), campaign_id: undefined }
      : linha.source_metadata;
  const atribuicao = atribuicaoPublica(meta);
  return atribuicao ? { ...contact, attribution: atribuicao } : contact;
}

/** A cobrança sem link, código, ids do meio de pagamento nem quem a criou. */
const PAGAMENTO_PUBLIC_FIELDS = ["id", "status", "valor_cents", "valor_pago_cents", "valor_devolvido_cents", "moeda", "descricao", "vence_em", "enviado_em", "pago_em", "prova", "origem"] as const;

function projectPublicFields(
  row: unknown,
  fields: readonly string[],
): Record<string, unknown> | undefined {
  if (!row || typeof row !== "object") return undefined;
  const source = row as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of fields) {
    if (key in source) out[key] = source[key];
  }
  return out;
}

/**
 * Os quatro IDs internos que o payload de `lead.assigned` traz (#1528).
 *
 * O envelope repassa `...event.payload` inteiro, e ESTE payload nasce no
 * trigger do banco com `from_user_id`/`to_user_id` (+ os do agente): UUID de
 * usuário é dado interno, da mesma família do `owner_user_id` que a lista
 * proibida em `call-webhook.test.ts` já testa. O FATO que interessa — a troca
 * aconteceu, e para qual `owner_kind` — continua saindo; quem passou a ser
 * dono só sai sob `include_owner`, na forma pública de `responsavelPublico`.
 */
const IDENTIDADES_DE_ATRIBUICAO = new Set([
  "from_user_id",
  "to_user_id",
  "from_agent_id",
  "to_agent_id",
]);

/** O payload do evento, sem as identidades internas da troca de responsável. */
function payloadPublico(
  eventType: string,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (eventType !== "lead.assigned") return payload;
  return Object.fromEntries(
    Object.entries(payload).filter(([chave]) => !IDENTIDADES_DE_ATRIBUICAO.has(chave)),
  );
}

/**
 * O negócio do evento para a leitura dos itens do ganho (#5726): o objeto
 * hidratado pelo motor é a fonte; o payload e o `entity_id` cobrem a fixture e
 * o Reenviar.
 */
function leadIdDoEvento(ctx: ActionCtx): string | null {
  const lead = ctx.context.lead as Record<string, unknown> | undefined;
  if (typeof lead?.id === "string" && lead.id) return lead.id;
  const doPayload = ctx.event.payload?.lead_id;
  if (typeof doPayload === "string" && doPayload) return doPayload;
  return typeof ctx.event.entity_id === "string" && ctx.event.entity_id ? ctx.event.entity_id : null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * O endereço escrito e o link da reunião do compromisso (#1612), lidos da
 * linha ATUAL (`context.appointment`, que o motor carrega filtrada por
 * organização) e nunca do payload do evento.
 *
 * Eles não moram no `event_log`: nenhuma anonimização nem retenção o alcança,
 * e o redact do contato anula justamente estas duas colunas no compromisso
 * (0184). Lidos daqui, uma regra adiada que dispare depois do redact ou do
 * cancelamento manda o que o banco tem agora — `null` inclusive.
 */
function localDoCompromisso(appointment: unknown): Record<string, unknown> | undefined {
  if (!appointment || typeof appointment !== "object") return undefined;
  const linha = appointment as Record<string, unknown>;
  const texto = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
  // Mesma régua de quem mostra o link (consulta.ts, a tool MCP, o agente): só
  // o link PRONTO sai — um Meet cancelado ou falho não vai para fora.
  const meetingUrl = linha.meeting_state === "ready" ? texto(linha.meeting_url) : null;
  return {
    local: { tipo: texto(linha.location_kind), descricao: texto(linha.location_details) },
    ...(meetingUrl ? { meeting_url: meetingUrl } : {}),
  };
}

/**
 * O RESPONSÁVEL no corpo, e só por opt-in (#1612, mesma régua de #1528).
 *
 * `config.include_owner !== true` → a chave nem nasce: "sem opt-in, o
 * responsável não aparece no corpo" é asserção de teste, não comentário, e a
 * forma segura de garanti-la é a de não construir o objeto.
 *
 * O id vem do COMPROMISSO já hidratado pelo motor (`context.appointment`) —
 * nenhuma consulta nova no caminho padrão. O NOME é que não viaja no payload:
 * ele mora em `auth.users.user_metadata`, então só é buscado aqui, por
 * `nomeDeUsuario`, que nunca lança e só nomeia quem tem ou teve vínculo com a
 * organização da regra. Sem nome, o corpo sai com o id, que já responde "de
 * quem era", em vez da entrega inteira falhar por causa de um apelido.
 */
async function responsavelPublico(
  ctx: ActionCtx,
  config: Record<string, unknown>,
): Promise<Record<string, unknown> | undefined> {
  if (config.include_owner !== true) return undefined;
  const compromisso = ctx.context.appointment as Record<string, unknown> | undefined;
  if (compromisso) {
    const ownerId =
      typeof compromisso.owner_user_id === "string" ? compromisso.owner_user_id : null;
    if (!ownerId) return undefined;
    return { id: ownerId, ...(await nomeDeUsuario(ctx, ownerId)) };
  }
  return responsavelDoNegocio(ctx);
}

/**
 * O nome do usuário, melhor esforço — nunca é motivo para a entrega falhar.
 * Só sai para quem tem ou teve vínculo com a organização da regra (a mesma
 * regra de `nomesDosAtendentes`, que nunca lança).
 */
async function nomeDeUsuario(
  ctx: ActionCtx,
  ownerId: string,
): Promise<{ name: string } | Record<string, never>> {
  const nome = (await nomesDosAtendentesCom(ctx.admin, ctx.organizationId, [ownerId])).get(ownerId);
  return typeof nome === "string" && nome ? { name: nome } : {};
}

/**
 * O responsável do NEGÓCIO no corpo (#1528), sob o MESMO opt-in do compromisso.
 *
 * Sem `include_owner: true` a chave nem nasce — e é por isso que a forma
 * pública é construída aqui, nunca repassada do payload: o payload do
 * `lead.assigned` traz os UUIDs internos, que `payloadPublico` remove.
 *
 * `{kind, id, name?}`: `kind` é o `owner_kind` GRAVADO no lead (`user`/`ai`),
 * sem tradução — é o vocabulário do banco, e inventar outro faria o integrador
 * casar um valor que o próprio sistema não produz. SEM email: a doutrina do
 * repo (cabeçalho de `lib/users/nome-do-atendente.ts`) é expor só o nome do usuário,
 * nunca o email — quem integra mapeia pelo id, como já faz no compromisso.
 * Nome vem melhor esforço: `full_name` do `auth.users` para dono humano,
 * `ai_agents.name` para dono IA; sem lookup o corpo sai com `kind` + `id` em
 * vez de a entrega inteira falhar por causa de um apelido.
 */
async function responsavelDoNegocio(
  ctx: ActionCtx,
): Promise<Record<string, unknown> | undefined> {
  const lead = ctx.context.lead as Record<string, unknown> | undefined;
  if (!lead) return undefined;
  const userId = typeof lead.owner_user_id === "string" ? lead.owner_user_id : null;
  const agentId = typeof lead.owner_agent_id === "string" ? lead.owner_agent_id : null;
  if (!userId && !agentId) return undefined;
  const kind = lead.owner_kind === "ai" || (!userId && agentId ? true : false) ? "ai" : "user";
  if (userId) return { kind, id: userId, ...(await nomeDeUsuario(ctx, userId)) };
  let nome: string | null = null;
  try {
    const { data } = await ctx.admin
      .from("ai_agents")
      .select("name")
      .eq("id", agentId as string)
      .eq("organization_id", ctx.organizationId)
      .maybeSingle();
    const nomeLido = (data as { name?: unknown } | null)?.name;
    nome = typeof nomeLido === "string" && nomeLido ? nomeLido : null;
  } catch {
    nome = null;
  }
  return nome ? { kind, id: agentId, name: nome } : { kind, id: agentId };
}

export async function executeCallWebhook(
  ctx: ActionCtx,
  config: Record<string, unknown>,
  opts: {
    skipUrlCheck?: boolean;
    retryDelaysMs?: number[];
    /**
     * Número da primeira tentativa desta execução. O motor começa em 1; o
     * Reenviar passa o seguinte ao maior já registrado para a mesma entrega.
     */
    primeiraTentativa?: number;
  } = {},
): Promise<ActionResultDetail> {
  const url = typeof config.url === "string" ? config.url : null;
  if (!url) return { type: "call_webhook", status: "failed", error: "missing_url" };
  // Os endereços que a guarda conferiu: é neles, e só neles, que a entrega
  // conecta. Sem a conferência (só nos testes) vale apenas IP literal.
  let enderecos: Awaited<ReturnType<typeof assertDestinoResolvidoSeguro>> = [];
  if (!opts.skipUrlCheck) {
    try {
      assertSafeOutboundUrl(url);
      // Guard textual não resolve nome: um hostname público apontando para
      // 169.254.169.254 (metadata da nuvem) ou para os serviços internos da rede do
      // compose passava por ele. Este segundo resolve e julga o IP.
      enderecos = await assertDestinoResolvidoSeguro(new URL(url).hostname);
    } catch (err) {
      return { type: "call_webhook", status: "failed", error: (err as Error).message };
    }
  }

  const leadPublic = projectPublicFields(ctx.context.lead, LEAD_PUBLIC_FIELDS);
  // O contato público + `attribution` (#5152): a origem sai curada, da própria
  // row, e `source_metadata` cru continua fora do envelope.
  const contactPublic = contatoPublico(ctx.context.contact);
  // Os itens do pedido só no negócio ganho (#5726): a venda ligada ao negócio
  // (`sale_items` via `crm_lead_links`) sai em `data.items`, com projeção
  // pública. Sem venda, sem item ou falha de leitura, a chave nem nasce.
  const items =
    ctx.event.event_type === "lead.won"
      ? await itensDoNegocio(ctx.admin, ctx.organizationId, leadIdDoEvento(ctx))
      : undefined;
  const pagamento = projectPublicFields(ctx.context.pagamento, PAGAMENTO_PUBLIC_FIELDS);
  const ownerPublic = await responsavelPublico(ctx, config);
  const compromissoPublic = localDoCompromisso(ctx.context.appointment);
  const entrega = idDaEntrega(ctx.event.id, ctx.ruleId, ctx.actionIndex ?? 0, ctx.ruleActions ?? []);
  const body = JSON.stringify({
    event: ctx.event.event_type,
    occurred_at: new Date().toISOString(),
    happened_at: horaDoFato(ctx.event.created_at),
    delivery_id: entrega,
    data: {
      ...payloadPublico(ctx.event.event_type, ctx.event.payload ?? {}),
      ...(leadPublic ? { lead: leadPublic } : {}),
      ...(contactPublic ? { contact: contactPublic } : {}),
      ...(items ? { items } : {}),
      ...(pagamento ? { pagamento } : {}),
      ...(compromissoPublic ?? {}),
      // Só com `include_owner: true` (#1612) — ver `responsavelPublico`.
      ...(ownerPublic ? { owner: ownerPublic } : {}),
    },
  });
  // Fixos dentro da execução: o corpo e o id da entrega não mudam entre as
  // tentativas. Tentativa, carimbo e assinatura com carimbo mudam — ver o laço.
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    [CABECALHOS.evento]: ctx.event.event_type,
    [CABECALHOS.entrega]: entrega,
  };
  // secret_enc (cifrado at-rest, migration 0041) tem precedência; config.secret
  // plaintext fica só como legado pré-retrofit. Segredo gravado que não abre
  // (chave da GUC ausente ou trocada, banco fora) → nada sai: o laço abaixo tenta de
  // novo, e a execução falha com motivo próprio se ele continuar fechado.
  const secretEnc = typeof config.secret_enc === "string" && config.secret_enc ? config.secret_enc : null;
  let secret: string | null =
    !secretEnc && typeof config.secret === "string" && config.secret ? config.secret : null;

  const retryDelaysMs = opts.retryDelaysMs ?? RETRY_DELAYS_MS;
  const primeiraTentativa = opts.primeiraTentativa ?? 1;
  const tentativasNestaExecucao = retryDelaysMs.length + 1;
  let lastError = "";
  let lastStatus: number | null = null;
  let tentativa = primeiraTentativa;
  for (let i = 0; i < tentativasNestaExecucao; i++) {
    tentativa = primeiraTentativa + i;
    if (secretEnc && !secret) {
      secret = await decryptWebhookSecret(ctx.admin, secretEnc);
      if (!secret) {
        lastError = "segredo_ilegivel";
        const espera = retryDelaysMs[i];
        if (espera !== undefined) await sleep(espera);
        continue;
      }
    }
    // Carimbo por TENTATIVA: uma retentativa 5 s depois leva a própria hora, e
    // a janela do receptor mede a idade desta requisição, não a da primeira.
    const carimbo = Math.floor(Date.now() / 1000);
    const headersDaTentativa: Record<string, string> = {
      ...headers,
      [CABECALHOS.tentativa]: String(tentativa),
      [CABECALHOS.carimbo]: String(carimbo),
    };
    if (secret) {
      headersDaTentativa[CABECALHOS.assinaturaLegada] = createHmac("sha256", secret).update(body).digest("hex");
      headersDaTentativa[CABECALHOS.assinaturaComCarimbo] = assinaturaComCarimbo(secret, carimbo, entrega, body);
    }
    try {
      // Nunca seguir 3xx: uma URL de tenant que passou no guard anti-SSRF pode
      // 302 pra um endpoint interno (ex.: http://169.254.169.254/...). Um 3xx
      // vira falha comum (conta pro retry), nunca é seguido —
      // `fetchNoEnderecoConferido` não segue redirecionamento.
      const res = await fetchNoEnderecoConferido(
        url,
        { method: "POST", headers: headersDaTentativa, body, signal: AbortSignal.timeout(TIMEOUT_MS) },
        enderecos,
      );
      lastStatus = res.status;
      if (res.ok) {
        return {
          type: "call_webhook",
          status: "success",
          detail: { response_status: res.status, attempt: tentativa, delivery_id: entrega },
        };
      }
      lastError = res.status >= 300 && res.status < 400 ? "redirect_not_followed" : `http_${res.status}`;
    } catch (err) {
      lastError = mensagemDeErro(err);
    }
    const delay = retryDelaysMs[i];
    if (delay !== undefined) await sleep(delay);
  }
  // `attempts` (quantas nesta execução) fica como sempre foi; `attempt` é o
  // número absoluto da última — é o que o próximo Reenviar lê para continuar.
  return {
    type: "call_webhook",
    status: "failed",
    error: lastError,
    detail: {
      response_status: lastStatus,
      attempts: tentativasNestaExecucao,
      attempt: tentativa,
      delivery_id: entrega,
    },
  };
}

registerAction({
  type: "call_webhook",
  execute: (ctx, config) => executeCallWebhook(ctx, config),
});
