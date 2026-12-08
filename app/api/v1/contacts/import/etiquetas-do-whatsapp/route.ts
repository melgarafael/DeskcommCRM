/**
 * POST /api/v1/contacts/import/etiquetas-do-whatsapp — as etiquetas do
 * WhatsApp Business viram etiquetas do CRM (#5296, saída 3).
 *
 * Body: `{ channel_session_id: uuid }` — o número pareado por QR que tem as
 * etiquetas. A organização vem da sessão autenticada, nunca do body.
 *
 * ─── Uma passada, não uma sincronização ─────────────────────────────────────
 *
 * A saída 4 da issue (sincronização contínua nos dois sentidos) é decisão de
 * produto — qual lado manda quando divergem — e NÃO está aqui: esta rota lê o
 * estado do aplicativo no clique e SOMA o que ele tem aos contatos que já
 * existem. Nada é escrito no WhatsApp, nenhum contato é criado, e rodar de
 * novo é seguro: a união não repete etiqueta.
 *
 * A escrita reusa a saída 2 (`uniaoDeEtiquetas` + `acrescentarEtiquetasAoContato`):
 * a MESMA régua de normalização, o mesmo teto de 20 preservando as antigas e o
 * mesmo evento `contact.tag_added` pelo client de serviço.
 *
 * ─── O que é recusado ANTES de falar com o aparelho ────────────────────────
 *
 * Canal de outro tenant (404), canal que não expõe etiqueta (409), número
 * desconectado (409). Falha do transporte depois disso é 502 com frase de
 * tentar de novo — o status técnico fica no log, não na tela.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { audit } from "@/lib/audit";
import { ok, fail } from "@/lib/api/wrappers";
import {
  CHANNEL_SESSION_REF_COLUMNS,
  DEFAULT_CHANNEL_PROVIDER,
  getAdapter,
  resolveSessionRef,
  type ChannelProvider,
  type ChannelSessionRef,
} from "@/lib/channels";
import { contatosDonosDosExtras } from "@/lib/channels/contato-por-telefone";
import { phoneLookupVariants } from "@/lib/channels/phone-variants";
import { etiquetasImportaveis, planoDeEtiquetas } from "@/lib/contacts/etiquetas-do-whatsapp";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { BYTES_DE_VALORES_POR_LOTE, buscaEmLotes } from "@/lib/supabase/em-lotes";
import { acrescentarEtiquetasAoContato } from "../etiquetas-do-existente";

export const dynamic = "force-dynamic";

const corpoSchema = z.object({
  channel_session_id: z.string().uuid(),
});

/** O que a tela lê depois do clique. */
interface ResumoDeEtiquetas {
  /** Quantas etiquetas o aplicativo devolveu (listas embutidas inclusas). */
  etiquetas_lidas: number;
  /** Quantas dessas são etiqueta de negócio e foram lidas conversa a conversa. */
  etiquetas_importadas: number;
  /** Conversas 1:1 devolvidas pelas etiquetas importadas (repetição conta uma). */
  conversas_lidas: number;
  /** Contatos do CRM que ganharam ao menos uma etiqueta nova. */
  contatos_com_etiqueta: number;
  /** Etiquetas somadas, somando todos os contatos. */
  etiquetas_acrescentadas: number;
  /** Conversas 1:1 sem contato no CRM — não viram ficha nesta passada. */
  sem_contato: number;
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  // Escrita agent+ — a mesma régua do import de planilha e do sync de agenda:
  // etiquetar contato em bloco é escrita em bloco.
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "contacts",
    role: "agent",
    scope: "mcp:write",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "contacts", requestId);
  if (teto) return teto;
  // Só sessão: a rota aciona o número conectado e fica fora das portas de token
  // (`lib/auth/portas-de-token/`) até existir um escopo de canal para ela. Token
  // que chegue mesmo assim leva 403, como em `prospecting/importar`.
  if (authz.via === "token")
    return fail("forbidden", "Importar as etiquetas do WhatsApp exige a tela.", 403, { requestId });
  const supabase = authz.supabase;
  const orgId = authz.organizationId;

  const corpo = corpoSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) {
    return fail("validation_failed", "Informe o número conectado (channel_session_id).", 422, { requestId });
  }

  const admin = createAdminClient();
  const { data: sessao, error } = await admin
    .from("channel_sessions")
    .select(`${CHANNEL_SESSION_REF_COLUMNS}, status`)
    .eq("id", corpo.data.channel_session_id)
    .eq("organization_id", orgId)
    .maybeSingle();
  // Ausência (outro tenant, id inexistente) e erro de banco têm o MESMO
  // desfecho visível: não se vaza que o id existe em outra organização.
  if (error) {
    logger.warn("etiquetas-do-whatsapp: não consegui ler o número", { requestId, detail: error.message });
    return fail("internal_error", "Não foi possível ler o número conectado.", 500, { requestId });
  }
  const canal = sessao as (ChannelSessionRef & { status: string | null }) | null;
  if (!canal) {
    return fail("session_not_found", "Número não encontrado nesta organização.", 404, { requestId });
  }

  // Quem expõe etiqueta é quem tem o MÉTODO no adapter — a pergunta é de
  // capability, nunca de provider (invariante 1 da doutrina de canal).
  const adapter = (() => {
    try {
      return getAdapter((canal.provider ?? DEFAULT_CHANNEL_PROVIDER) as ChannelProvider);
    } catch {
      return null;
    }
  })();
  const listarEtiquetas = adapter?.listLabels ?? null;
  const listarConversas = adapter?.listLabelChats ?? null;
  if (!listarEtiquetas || !listarConversas) {
    return fail(
      "channel_without_labels",
      "As etiquetas do WhatsApp Business só existem para números pareados com o aplicativo do WhatsApp.",
      409,
      { requestId },
    );
  }
  if (canal.status !== "WORKING") {
    return fail(
      "channel_not_working",
      "Este número não está conectado. Reconecte-o em Conexões e tente de novo.",
      409,
      { requestId },
    );
  }

  const sessionRef = resolveSessionRef(canal);

  // ─── Leitura no aparelho: etiquetas e as conversas de cada uma ───────────
  let etiquetasLidas: number;
  let lidas: Array<{ nome: string; chatIds: string[] }>;
  try {
    const etiquetas = await listarEtiquetas({ organizationId: orgId, sessionRef });
    etiquetasLidas = etiquetas.length;
    const importaveis = etiquetasImportaveis(etiquetas);
    lidas = [];
    for (const etiqueta of importaveis) {
      const chatIds = await listarConversas({ organizationId: orgId, sessionRef, labelId: etiqueta.id });
      lidas.push({ nome: etiqueta.nome, chatIds });
    }
  } catch (err) {
    // A causa técnica fica no log; a tela recebe o que a pessoa pode fazer.
    const causa = err instanceof Error ? err.message : String(err);
    logger.warn("etiquetas-do-whatsapp: a leitura falhou", { requestId, causa: causa.slice(0, 160) });
    return fail(
      "channel_unavailable",
      "Não foi possível ler as etiquetas deste número agora. Confira se ele está conectado e tente de novo.",
      502,
      { requestId },
    );
  }

  const plano = planoDeEtiquetas(lidas);
  const resumo: ResumoDeEtiquetas = {
    etiquetas_lidas: etiquetasLidas,
    etiquetas_importadas: lidas.length,
    conversas_lidas: plano.conversas,
    contatos_com_etiqueta: 0,
    etiquetas_acrescentadas: 0,
    // Conversa sem telefone (ex.: @lid) não casa com contato nenhum: já
    // nasce aqui, e o laço abaixo soma os telefones que não têm ficha.
    sem_contato: plano.semTelefone,
  };

  // ─── Quem já existe: principal e telefones EXTRAS, na mesma passada ──────
  const lookup = [...new Set(plano.porTelefone.flatMap((p) => phoneLookupVariants(p.telefone)))];
  const idPorTelefone = new Map<string, string>();
  if (lookup.length > 0) {
    const { data } = await buscaEmLotes(
      lookup,
      (lote) =>
        supabase
          .from("contacts")
          .select("id, phone_number")
          .eq("organization_id", orgId)
          .eq("is_anonymized", false)
          .is("is_merged_into", null)
          .not("phone_number", "is", null)
          .in("phone_number", lote),
      { bytesPorLote: BYTES_DE_VALORES_POR_LOTE },
    );
    for (const r of data) {
      const achado = r as { id: string; phone_number: string };
      for (const v of phoneLookupVariants(achado.phone_number)) idPorTelefone.set(v, achado.id);
    }
    const donosDosExtras = await contatosDonosDosExtras(supabase, orgId, lookup);
    for (const [numero, contatoId] of donosDosExtras) {
      for (const v of phoneLookupVariants(numero)) idPorTelefone.set(v, contatoId);
    }
  }

  // As tags atuais vêm numa consulta só, por id: somar sem ler a ficha
  // sobrescreveria o que o operador já tinha. Ficha sem tags lidas não é
  // tocada — nunca se grava no escuro (mesma regra da saída 2).
  const tagsPorContato = new Map<string, string[]>();
  const ids = [...new Set(idPorTelefone.values())];
  if (ids.length > 0) {
    const { data } = await buscaEmLotes(
      ids,
      (lote) =>
        supabase
          .from("contacts")
          .select("id, tags")
          .eq("organization_id", orgId)
          .eq("is_anonymized", false)
          .is("is_merged_into", null)
          .in("id", lote),
      { bytesPorLote: BYTES_DE_VALORES_POR_LOTE },
    );
    for (const achado of data as Array<{ id: string; tags: string[] | null }>) {
      tagsPorContato.set(achado.id, achado.tags ?? []);
    }
  }

  // ─── Soma por contato (um UPDATE por ficha, com a união inteira) ─────────
  for (const { telefone, etiquetas } of plano.porTelefone) {
    const contatoId = phoneLookupVariants(telefone)
      .map((v) => idPorTelefone.get(v))
      .find((id): id is string => typeof id === "string");
    const tagsAtuais = contatoId === undefined ? undefined : tagsPorContato.get(contatoId);
    if (contatoId === undefined || tagsAtuais === undefined) {
      resumo.sem_contato += 1;
      continue;
    }
    const resultado = await acrescentarEtiquetasAoContato(supabase, {
      organizationId: orgId,
      contatoId,
      tagsAtuais,
      etiquetas,
      requestId,
    });
    if (resultado.tipo === "acrescentado") {
      resumo.contatos_com_etiqueta += 1;
      resumo.etiquetas_acrescentadas += resultado.adicionadas;
      // Duas etiquetas do WhatsApp que caem na MESMA ficha não podem sobrescrever
      // uma à outra: a segunda lê a união da primeira.
      tagsPorContato.set(contatoId, [...new Set([...tagsAtuais, ...etiquetas])]);
    }
    if (resultado.tipo === "falhou") {
      logger.warn("etiquetas-do-whatsapp: falha ao gravar etiqueta", {
        requestId,
        contatoId,
        motivo: resultado.motivo.slice(0, 160),
      });
    }
  }

  // A mesma ação da importação de planilha: "quem trouxe esta base, e quando".
  await audit({
    action: "contacts.imported",
    actorUserId: authz.actor.type === "user" ? authz.actor.id : null,
    actorApiTokenId: authz.apiTokenId ?? null,
    organizationId: orgId,
    resourceType: "contact",
    resourceId: null,
    requestId,
    metadata: { origem: "etiquetas_do_whatsapp", channel_session_id: corpo.data.channel_session_id, ...resumo },
  });

  return ok(resumo, { requestId });
}
