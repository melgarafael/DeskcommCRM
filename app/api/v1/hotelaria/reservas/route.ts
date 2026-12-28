/**
 * /api/v1/hotelaria/reservas — a API REST de reservas do módulo opcional
 * `hotelaria` (T4 de docs/superpowers/plans/2026-12-03-hotelaria.md).
 *
 * POST: uma reserva já no contrato (`ReservaCanonica`) mais o `propriedade_id`.
 *   Sessão de gerente ou Bearer com `mcp:write` e papel de gerente. A
 *   organização vem da autenticação, NUNCA do corpo: `organization_id` no corpo
 *   é descartado, e `propriedade_id` de outra empresa é o mesmo 404 de um id que
 *   não existe. `Idempotency-Key` (UUID) devolve o recibo da primeira chamada
 *   sem reprocessar. Audita `hotelaria.reservation_received` quando alguma
 *   reserva foi de fato gravada (`processado`); repetida e desatualizada não são
 *   mutação.
 *
 * GET: lista as reservas da organização, com filtros e cursor opaco
 *   (`chegada`, `id`) — `limit` até 100; `ordem=-chegada` inverte (T7). Cada
 *   linha traz `propriedade_nome`, o nome do hotel.
 *
 * Hotelaria desligada na instalação ou na empresa: 404 nos dois.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { chaveDaRequisicao, comIdempotencia, type DesfechoIdempotente } from "@/lib/api/idempotency";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireSupportWrite } from "@/lib/impersonate/support";
import type { ErroDeCampo } from "@/lib/hotelaria/contrato";
import { processarEntrega, type ReciboDaEntrega } from "@/lib/hotelaria/ingestao";
import { hotelariaLigada } from "@/lib/hotelaria/modulo";
import { propriedadeDaOrganizacao } from "@/lib/hotelaria/propriedade";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";
import { pessoaisEntre, semLinhasPessoais } from "@/lib/inbox/contato-e-pessoal";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

import {
  codificarCursor,
  COLUNAS_DA_RESERVA,
  consultaDeReservasSchema,
  corpoDaReservaSchema,
  decodificarCursor,
} from "./_schema";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const ENDPOINT = "POST /api/v1/hotelaria/reservas";
const TETO_DO_CORPO = 256 * 1024;

type RespostaDoPost = { recibos: ReciboDaEntrega[]; erros?: ErroDeCampo[] };

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "hotelaria_reservas",
    role: "manager",
    scope: "mcp:write",
    tokenRole: "manager",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "hotelaria_reservas", requestId);
  if (teto) return teto;
  const { organizationId, actor } = authz;
  const t = (texto: string) => traduzir(texto, authz.idioma ?? IDIOMA_PADRAO);

  const admin = createAdminClient();
  if (!(await hotelariaLigada(admin, organizationId))) {
    return fail("not_found", t("Hotelaria não está ligada nesta empresa."), 404, { requestId });
  }

  const lido = await lerCorpoComTeto(req, TETO_DO_CORPO, { requestId, idioma: authz.idioma });
  if (!lido.ok) return lido.response;
  let bruto: unknown;
  try {
    bruto = JSON.parse(await lido.corpo.text());
  } catch {
    return fail("body_malformed", t("O corpo precisa ser um JSON válido."), 400, { requestId });
  }
  const corpo = corpoDaReservaSchema.safeParse(bruto);
  if (!corpo.success) {
    return fail("validation_error", t("Informe o propriedade_id da reserva."), 422, {
      requestId,
      details: { fieldErrors: z.flattenError(corpo.error).fieldErrors },
    });
  }

  const chave = chaveDaRequisicao(req);
  if (chave !== null && !z.uuid().safeParse(chave).success) {
    return fail("validation_error", t("Idempotency-Key deve ser UUID."), 400, { requestId });
  }

  const { propriedade_id: propriedadeId, organization_id: _ignorado, ...reserva } = corpo.data;
  let propriedade;
  try {
    propriedade = await propriedadeDaOrganizacao(admin, organizationId, propriedadeId);
  } catch (err) {
    logger.error("[hotelaria.reservas] leitura da propriedade falhou", {
      requestId,
      organization_id: organizationId,
      erro: err instanceof Error ? err.message : String(err),
    });
    return fail("internal_error", t("Falha ao receber a reserva."), 500, { requestId });
  }
  if (!propriedade) {
    return fail("hotelaria_property_unknown", t("Propriedade não encontrada nesta empresa."), 404, { requestId });
  }

  const receber = async (): Promise<{ resposta: RespostaDoPost; status: number }> => {
    const r = await processarEntrega(admin, {
      propriedade,
      origem: "api",
      canonico: true,
      payload: reserva,
      requestId,
    });
    return { resposta: { recibos: r.recibos, ...(r.erros ? { erros: r.erros } : {}) }, status: r.http };
  };

  let desfecho: DesfechoIdempotente<RespostaDoPost>;
  try {
    desfecho =
      chave === null
        ? { tipo: "executou", ...(await receber()) }
        : await comIdempotencia({
            db: authz.supabase,
            organizationId,
            endpoint: ENDPOINT,
            chave,
            corpo: corpo.data,
            executar: receber,
          });
  } catch (err) {
    logger.error("[hotelaria.reservas] a reserva falhou no meio da gravação", {
      requestId,
      organization_id: organizationId,
      propriedade_id: propriedade.id,
      erro: err instanceof Error ? err.message : String(err),
    });
    return fail("internal_error", t("Falha ao receber a reserva."), 500, { requestId });
  }

  if (desfecho.tipo === "conflito") {
    return fail("idempotency_conflict", t("Esta chave de idempotência já foi usada com outro conteúdo."), 409, {
      requestId,
    });
  }
  if (desfecho.tipo === "em_curso") {
    return fail("idempotency_in_progress", t("A mesma requisição ainda está em curso. Tente de novo em instantes."), 409, {
      requestId,
    });
  }

  const { resposta, status } = desfecho;
  if (status === 422) {
    return fail("validation_error", t("A reserva não segue o contrato. Confira os campos listados."), 422, {
      requestId,
      details: { erros: resposta.erros ?? [] },
    });
  }

  const gravadas = resposta.recibos.filter((r) => r.estado === "processado");
  if (desfecho.tipo === "executou" && gravadas.length > 0) {
    void audit({
      action: "hotelaria.reservation_received",
      actorUserId: actor.type === "user" ? actor.id : null,
      actorApiTokenId: authz.apiTokenId ?? null,
      organizationId,
      resourceType: "hotelaria_reserva",
      resourceId: gravadas[0]!.reserva_id,
      requestId,
      // Ids e estados, nunca dado do hóspede.
      metadata: {
        propriedade_id: propriedade.id,
        origem: "api",
        reservas: gravadas.map((r) => r.reserva_id),
      },
    });
  }
  return ok({ recibos: resposta.recibos }, { requestId });
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "hotelaria_reservas",
    role: "viewer",
    scope: "mcp:read",
  });
  if (!authz.ok) return authz.response;
  const { organizationId } = authz;
  const t = (texto: string) => traduzir(texto, authz.idioma ?? IDIOMA_PADRAO);

  const admin = createAdminClient();
  if (!(await hotelariaLigada(admin, organizationId))) {
    return fail("not_found", t("Hotelaria não está ligada nesta empresa."), 404, { requestId });
  }

  const q = consultaDeReservasSchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!q.success) {
    return fail("validation_error", t("Filtro de reservas inválido."), 422, {
      requestId,
      details: { fieldErrors: z.flattenError(q.error).fieldErrors },
    });
  }
  const f = q.data;
  const cursor = f.cursor ? decodificarCursor(f.cursor) : null;
  if (f.cursor && !cursor) return fail("invalid_cursor", t("Cursor inválido."), 400, { requestId });

  // Pedir pelo contato pessoal responde ao token como contato sem reserva, sem cursor.
  if (authz.via === "token" && (await pessoaisEntre(organizationId, "contacts", [f.contato_id])).size > 0) {
    return ok([], { requestId, meta: { cursor: null, has_more: false } });
  }

  // Service role: a organização é a PRIMEIRA cláusula, sempre.
  const crescente = f.ordem === "chegada";
  let consulta = admin
    .from("hotelaria_reservas")
    .select(COLUNAS_DA_RESERVA)
    .eq("organization_id", organizationId)
    .order("chegada", { ascending: crescente })
    .order("id", { ascending: crescente })
    .limit(f.limit + 1);
  if (f.propriedade_id) consulta = consulta.eq("propriedade_id", f.propriedade_id);
  if (f.status) consulta = consulta.eq("status", f.status);
  if (f.contato_id) consulta = consulta.eq("contact_id", f.contato_id);
  if (f.chegada_de) consulta = consulta.gte("chegada", f.chegada_de);
  if (f.chegada_ate) consulta = consulta.lte("chegada", f.chegada_ate);
  // Os dois valores do cursor já passaram por regex de data e por uuid: nada
  // de texto livre chega ao filtro do PostgREST.
  const depois = crescente ? "gt" : "lt";
  if (cursor) {
    consulta = consulta.or(`chegada.${depois}.${cursor.c},and(chegada.eq.${cursor.c},id.${depois}.${cursor.i})`);
  }

  const { data, error } = await consulta;
  if (error) {
    logger.error("[hotelaria.reservas] listagem falhou", { requestId, organization_id: organizationId, erro: error.message });
    return fail("internal_error", t("Falha ao listar as reservas."), 500, { requestId });
  }
  const linhas = (data ?? []) as unknown as Array<{
    id: string;
    chegada: string;
    propriedade_id: string;
    contact_id: string | null;
  }>;
  const temMais = linhas.length > f.limit;
  const pagina = temMais ? linhas.slice(0, f.limit) : linhas;
  const ultima = pagina[pagina.length - 1];

  // O nome do hotel de cada reserva (T7: o bloco "Hospedagem" da conversa é lido
  // por quem atende, que não tem acesso à lista de hotéis). Só id e nome, e só
  // da própria organização: nada de segredo ou credencial passa por aqui.
  const nomes = new Map<string, string>();
  const propriedades = [...new Set(pagina.map((r) => r.propriedade_id))];
  if (propriedades.length > 0) {
    const { data: dadosDasPropriedades, error: erroDasPropriedades } = await admin
      .from("hotelaria_propriedades")
      .select("id, nome")
      .eq("organization_id", organizationId)
      .in("id", propriedades);
    if (erroDasPropriedades) {
      logger.error("[hotelaria.reservas] leitura dos nomes dos hotéis falhou", {
        requestId,
        organization_id: organizationId,
        erro: erroDasPropriedades.message,
      });
      return fail("internal_error", t("Falha ao listar as reservas."), 500, { requestId });
    }
    for (const p of (dadosDasPropriedades ?? []) as Array<{ id: string; nome: string }>) nomes.set(p.id, p.nome);
  }
  // Token não lê reserva de contato pessoal. O cursor sai da página lida, para a próxima não pular linha.
  const visiveis =
    authz.via === "token"
      ? await semLinhasPessoais(organizationId, pagina, { contact_id: "contacts", lead_id: "crm_leads" })
      : pagina;
  const comNome = visiveis.map((r) => ({
    ...r,
    // Texto livre sobre o hóspede: sem contato ligado, não dá para saber de quem é.
    ...(authz.via === "token" && !r.contact_id ? { observacoes: null } : {}),
    propriedade_nome: nomes.get(r.propriedade_id) ?? null,
  }));
  return ok(comNome, {
    requestId,
    meta: { cursor: temMais && ultima ? codificarCursor({ c: ultima.chegada, i: ultima.id }) : null, has_more: temMais },
  });
}
