import { resultadoSimples } from "@/lib/assistente-gerencial/resultado-do-pedido";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { editarTarefaHandler } from "@/app/api/v1/tasks/_handler";
import { createClient } from "@/lib/supabase/server";
import { ok } from "@/lib/api/wrappers";
import { ApiError } from "@/lib/api/types";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { POST as criarTarefa } from "@/app/api/v1/tasks/route";
import { requireRole } from "@/lib/auth/require-role";
import { falhaDoAssistente } from "@/lib/assistente-gerencial/falha";
import { assistenteHabilitado } from "@/lib/assistente-gerencial/habilitado";
import { requireSupportWrite } from "@/lib/impersonate/support";

import { vinculoDaTarefa } from "@/lib/assistente-gerencial/rascunho-de-tarefa";
import { consultarVinculos } from "@/lib/assistente-gerencial/vinculos-da-tarefa";

const revisao = z.object({
  contact_id: z.uuid().nullish(),
  lead_id: z.uuid().nullish(),
  demanda_id: z.null().optional(),
  vinculo: vinculoDaTarefa.optional(),
});

export async function POST(req: NextRequest) {
  const requestId = randomUUID();
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const auth = await requireRole("manager", { requestId, resource: "metrics" });
  if (!auth.ok) return auth.response;
  const fail = falhaDoAssistente(auth.user.idioma);
  if (
    req.headers.has("Authorization") ||
    auth.org.orgId !== req.headers.get("x-assistente-empresa") ||
    auth.user.id !== req.headers.get("x-assistente-usuario")
  )
    return fail("conflict", "A organização mudou. Reabra a tela.", 409, { requestId });
  if (!(await assistenteHabilitado(auth.org.orgId)))
    return fail("not_found", "O assistente está desligado nesta empresa.", 404, { requestId });
  if (!z.uuid().safeParse(req.headers.get("Idempotency-Key")).success)
    return fail("validation_failed", "Dados inválidos.", 422, { requestId });
  const dados = revisao.safeParse(
    await req
      .clone()
      .json()
      .catch(() => null),
  );
  if (!dados.success) return fail("validation_failed", "Dados inválidos.", 422, { requestId });
  const { vinculo, contact_id, lead_id } = dados.data;
  if (
    (contact_id ?? null) !== (vinculo?.contact_id ?? null) ||
    (lead_id ?? null) !== (vinculo?.lead_id ?? null)
  )
    return fail("validation_failed", "Dados inválidos.", 422, { requestId });
  if (vinculo) {
    const resultado = await consultarVinculos(auth.org.orgId, auth.user.id, requestId, {
      escolha: vinculo,
    });
    const atual = "opcoes" in resultado ? resultado.opcoes[0] : undefined;
    if (
      !atual ||
      atual.contact_id !== contact_id ||
      atual.lead_id !== (lead_id ?? null) ||
      atual.contato !== vinculo.contato ||
      atual.negocio !== vinculo.negocio
    )
      return fail(
        "conflict",
        "O vínculo mudou ou está indisponível. Feche o formulário e peça uma nova busca.",
        409,
        { requestId },
      );
  }
  // A rota nativa valida os campos, exige crm_tasks, grava com idempotência e audita.
  const resposta = await criarTarefa(req);
  if (resposta.status !== 201 || !resposta.body) return resposta;
  const { data, meta } = await resposta.json();
  return ok(data, {
    requestId: resposta.headers.get("X-Request-Id") ?? requestId,
    status: 201,
    meta: { ...meta, ...resultadoSimples("aceito") },
  });
}

const novoPrazo = z.strictObject({
  id: z.uuid(),
  anterior: z.iso.datetime({ offset: true }),
  versao: z.iso.datetime({ offset: true }),
  novo: z.iso.datetime(),
});

export async function PATCH(req: NextRequest) {
  const requestId = randomUUID();
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const auth = await requireRole("manager", { requestId, resource: "metrics" });
  if (!auth.ok) return auth.response;
  const org = auth.org.orgId,
    usuario = auth.user.id;
  const fail = falhaDoAssistente(auth.user.idioma);
  if (
    req.headers.has("Authorization") ||
    org !== req.headers.get("x-assistente-empresa") ||
    usuario !== req.headers.get("x-assistente-usuario")
  )
    return fail("conflict", "A organização mudou. Reabra a tela.", 409, { requestId });
  if (!(await assistenteHabilitado(org)))
    return fail("not_found", "O assistente está desligado nesta empresa.", 404, { requestId });
  const acesso = await requireRole("agent", { resource: "crm_tasks", requestId });
  if (!acesso.ok) return acesso.response;
  if (acesso.org.orgId !== org || acesso.user.id !== usuario)
    return fail("conflict", "A organização mudou. Reabra a tela.", 409, { requestId });
  const corpo = await lerCorpoComTeto(req, 1600, { requestId, idioma: auth.user.idioma });
  if (!corpo.ok) return corpo.response;
  const parsed = novoPrazo.safeParse(await corpo.corpo.json().catch(() => null));
  if (!parsed.success) return fail("validation_failed", "Dados inválidos.", 422, { requestId });
  const { id, anterior, versao, novo } = parsed.data;
  if (!(Date.parse(novo) > Date.now()) || Date.parse(novo) === Date.parse(anterior))
    return fail("validation_failed", "Escolha outro prazo no futuro.", 422, { requestId });
  try {
    const { task } = await editarTarefaHandler(
      await createClient(),
      {
        organization_id: org,
        requestId,
        actor: { type: "user", id: usuario },
      },
      { id, due_date: novo },
      { anterior, versao },
    );
    return ok(
      { id: task.id, versao: task.updated_at },
      { requestId, meta: resultadoSimples("aceito") },
    );
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 404)
        return fail(
          "conflict",
          "A tarefa mudou ou está indisponível. Peça uma nova revisão.",
          409,
          { requestId },
        );
      return fail(err.code, err.message, err.status, { requestId });
    }
    return fail("internal_error", "Não consegui confirmar a alteração. Confira em Tarefas.", 500, {
      requestId,
    });
  }
}
