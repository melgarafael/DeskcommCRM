"use server";

/**
 * Grava as regras de conversão da Meta por etapa (migration 0524).
 *
 * O par de `salvarRegrasDeConversaoGoogle.ts`, com a mesma regra de ouro: a
 * tela manda a lista INTEIRA das etapas abertas, e a regra que some da lista é
 * DESLIGADA, nunca apagada — a linha guarda o `event_name` que o livro-razão já
 * usa para aquela etapa.
 */
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { supportWriteError } from "@/lib/impersonate/support";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { loadAuthUser, mfaEmDivida, resolveActiveOrg } from "@/lib/auth/server";
import { podeAdministrarEmpresa } from "@/lib/auth/pode-administrar-empresa";
import { createAdminClient } from "@/lib/supabase/admin";
import { eventoDaEtapaMeta, VALORES_DE_EVENTO_DA_META } from "@/lib/conversoes/regras-meta";
import {
  ERRO_IDENTIFICADOR_DESCONHECIDO,
  ERRO_IDENTIFICADORES_NAO_E_LISTA,
  identificadoresDaColuna,
  normalizarIdentificadores,
} from "@/lib/conversoes/identificadores-da-conversao";

export type SalvarRegrasMetaResult =
  | { ok: true }
  | {
      ok: false;
      error:
        | "validation_failed"
        | "unauthenticated"
        | "forbidden_tenant"
        | "forbidden_role"
        | "mfa_required"
        | "etapa_invalida"
        | "identificador_invalido"
        | "erro_ao_gravar";
      details?: unknown;
    };

const regraSchema = z.object({
  stage_id: z.uuid(),
  enabled: z.boolean(),
  meta_event: z.enum(VALORES_DE_EVENTO_DA_META),
  // #5391 — quais identificadores do contato esta etapa pede. Ausente é o
  // padrão (`["ph"]`), que é exatamente o payload de antes da issue.
  identificadores: z.unknown().optional(),
});

const entradaSchema = z
  .array(regraSchema)
  .max(200)
  .refine((lista) => new Set(lista.map((r) => r.stage_id)).size === lista.length, {
    message: "Etapa repetida.",
  });

export type RegraDeConversaoMetaInput = z.input<typeof regraSchema>;

export async function salvarRegrasDeConversaoMeta(
  input: RegraDeConversaoMetaInput[],
): Promise<SalvarRegrasMetaResult> {
  const parsed = entradaSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: "validation_failed", details: parsed.error.flatten() };
  }

  // Nome fora do vocabulário é RECUSADO aqui, antes de qualquer escrita: deixar
  // passar gravaria uma regra que o transporte não sabe montar e o evento
  // sairia sem o dado, sem erro nenhum (#5391).
  const identificadoresPorEtapa = new Map<string, string[]>();
  for (const regra of parsed.data) {
    const pedido = normalizarIdentificadores("meta", regra.identificadores);
    if (!pedido.ok) {
      return {
        ok: false,
        error: "identificador_invalido",
        details: {
          stage_id: regra.stage_id,
          motivo: pedido.motivo,
          invalidos: pedido.invalidos,
          message:
            pedido.motivo === "valor_desconhecido"
              ? ERRO_IDENTIFICADOR_DESCONHECIDO
              : ERRO_IDENTIFICADORES_NAO_E_LISTA,
        },
      };
    }
    identificadoresPorEtapa.set(regra.stage_id, pedido.identificadores);
  }

  const authUser = await loadAuthUser();
  if (!authUser) return { ok: false, error: "unauthenticated" };
  if (supportWriteError(authUser.support)) return { ok: false, error: "forbidden_role" };
  const activeOrg = await resolveActiveOrg(authUser);
  if (!activeOrg) return { ok: false, error: "forbidden_tenant" };
  if (!podeAdministrarEmpresa(authUser, activeOrg)) {
    return { ok: false, error: "forbidden_role" };
  }
  if (await mfaEmDivida()) return { ok: false, error: "mfa_required" };

  const admin = createAdminClient();
  const orgId = activeOrg.orgId;
  const regras = parsed.data;

  // Toda etapa ligada precisa ser DESTA organização e estar aberta: ganho é a
  // compra (outro consumidor) e perda não é conversão.
  const ligadas = regras.filter((r) => r.enabled).map((r) => r.stage_id);
  if (ligadas.length > 0) {
    const { data: etapas, error } = await admin
      .from("crm_stages")
      .select("id")
      .eq("organization_id", orgId)
      .eq("is_won", false)
      .eq("is_lost", false)
      .in("id", ligadas);
    if (error) return { ok: false, error: "erro_ao_gravar" };
    const validas = new Set(((etapas ?? []) as Array<{ id: string }>).map((e) => e.id));
    if (ligadas.some((id) => !validas.has(id))) return { ok: false, error: "etapa_invalida" };
  }

  const { data: existentes, error: erroLeitura } = await admin
    .from("meta_ads_conversion_rules")
    .select("stage_id, event_name, identificadores")
    .eq("organization_id", orgId);
  if (erroLeitura) return { ok: false, error: "erro_ao_gravar" };
  const existentePorEtapa = new Map(
    (
      (existentes ?? []) as Array<{
        stage_id: string;
        event_name: string;
        identificadores: unknown;
      }>
    ).map((r) => [r.stage_id, r]),
  );

  // Regra desligada que nunca existiu não vira linha: não há nome a preservar.
  const linhas = regras
    .filter((r) => r.enabled || existentePorEtapa.has(r.stage_id))
    .map((r) => ({
      organization_id: orgId,
      stage_id: r.stage_id,
      event_name: existentePorEtapa.get(r.stage_id)?.event_name ?? eventoDaEtapaMeta(r.stage_id),
      meta_event: r.meta_event,
      enabled: r.enabled,
      // Ausente na chamada = o que já estava gravado (regra desligada preserva),
      // senão o padrão de hoje. `identificadoresPorEtapa` já normalizou.
      identificadores:
        r.identificadores === null || r.identificadores === undefined
          ? identificadoresDaColuna("meta", existentePorEtapa.get(r.stage_id)?.identificadores)
          : identificadoresPorEtapa.get(r.stage_id),
      updated_by: authUser.id,
    }));

  if (linhas.length > 0) {
    const { error } = await admin
      .from("meta_ads_conversion_rules")
      .upsert(linhas, { onConflict: "organization_id,stage_id" });
    if (error) return { ok: false, error: "erro_ao_gravar", details: error.message };
  }

  // O que sumiu da lista é desligado — nunca apagado (ver o cabeçalho).
  const enviadas = new Set(regras.map((r) => r.stage_id));
  const sumidas = [...existentePorEtapa.keys()].filter((id) => !enviadas.has(id));
  if (sumidas.length > 0) {
    const { error } = await admin
      .from("meta_ads_conversion_rules")
      .update({ enabled: false, updated_by: authUser.id })
      .eq("organization_id", orgId)
      .in("stage_id", sumidas);
    if (error) return { ok: false, error: "erro_ao_gravar", details: error.message };
  }

  const hdrs = await headers();
  await audit({
    action: "meta_ads_conversion_rules.updated",
    actorUserId: authUser.id,
    organizationId: orgId,
    resourceType: "meta_ads_conversion_rules",
    resourceId: null,
    requestId: hdrs.get("x-request-id") ?? undefined,
    ip: ipDoCliente(hdrs) ?? undefined,
    userAgent: hdrs.get("user-agent") ?? undefined,
    metadata: {
      ligadas: ligadas.length,
      desligadas: regras.length - ligadas.length + sumidas.length,
    },
  });

  revalidatePath("/app/settings/conversoes");
  return { ok: true };
}
