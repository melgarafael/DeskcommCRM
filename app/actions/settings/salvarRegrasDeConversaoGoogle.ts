"use server";

/**
 * Grava as regras de conversão do Google Ads por etapa (migration 0436).
 *
 * A tela manda a lista INTEIRA das etapas abertas, cada uma ligada ou não.
 * Regra que some da lista é DESLIGADA, nunca apagada: a linha guarda o
 * `event_name` que o livro-razão já usa para aquela etapa, e apagar faria uma
 * religação futura nascer com outro nome — e reenviar negócios que já foram.
 *
 * O `event_name` de uma etapa nasce uma vez (`Etapa:<uuid>`) e não muda; a
 * qualificação migrada da 0402 mantém `QualifiedLead`.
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
import { eventoDaEtapa, VALORES_DE_CATEGORIA } from "@/lib/conversoes/regras-google";
import {
  ERRO_EXIGIDO_NAO_ENVIADO,
  ERRO_IDENTIFICADOR_DESCONHECIDO,
  ERRO_IDENTIFICADORES_NAO_E_LISTA,
  identificadoresDaColuna,
  identificadoresExigidosDaColuna,
  normalizarIdentificadores,
  normalizarIdentificadoresExigidos,
  valoresDosIdentificadores,
} from "@/lib/conversoes/identificadores-da-conversao";
import { idDaContaGoogle } from "@/lib/plataformas-de-anuncio/google/metadados-da-campanha";
import {
  avisoDeConta,
  contaAlcancadaPelaAutorizacao,
  lerAutorizacaoDeConversao,
  type AutorizacaoDeConversao,
  type AvisoDeConta,
} from "@/lib/plataformas-de-anuncio/google/contas-de-conversao";

const idOpcional = z
  .union([idDaContaGoogle, z.literal("")])
  .nullish()
  .transform((v) => v || null);
const chaveDaRegra = (r: { stage_id: string; google_customer_id?: string | null }) =>
  `${r.stage_id}:${r.google_customer_id ?? "global"}`;

export type SalvarRegrasResult =
  | { ok: true; avisos?: AvisoDeConta[] }
  | {
      ok: false;
      error:
        | "validation_failed"
        | "unauthenticated"
        | "forbidden_tenant"
        | "forbidden_role"
        | "mfa_required"
        | "etapa_invalida"
        | "sem_autorizacao_de_envio"
        | "identificador_invalido"
        | "identificador_exigido_invalido"
        | "erro_ao_gravar";
      details?: unknown;
    };

const regraSchema = z
  .object({
    stage_id: z.uuid(),
    enabled: z.boolean(),
    label: z.string().trim().max(100),
    google_action_id: z.string().trim().max(32).regex(/^\d*$/, "só dígitos"),
    google_customer_id: idOpcional,
    google_login_customer_id: idOpcional,
    category: z.enum(VALORES_DE_CATEGORIA),
    included_in_conversions: z.boolean(),
    channel: z.enum(["todos", "whatsapp", "outros"]),
    // #5391 — ausente é o padrão (`[]`): o envio ao Google não muda.
    identificadores: z.unknown().optional(),
    // O MÍNIMO para o evento sair: subconjunto de `identificadores`; `[]` = hoje.
    identificadores_exigidos: z.unknown().optional(),
  })
  .refine((r) => !r.enabled || (r.label.length > 0 && r.google_action_id.length > 0), {
    message: "Regra ligada precisa de nome e de ação de conversão.",
  })
  .refine((r) => r.google_customer_id !== null || r.google_login_customer_id === null, {
    message: "A conta gerente só pode acompanhar um destino explícito.",
  });

const entradaSchema = z
  .array(regraSchema)
  .max(200)
  .refine((lista) => new Set(lista.map(chaveDaRegra)).size === lista.length, {
    message: "Destino repetido para a mesma etapa.",
  });

export type RegraDeConversaoInput = z.input<typeof regraSchema>;

export async function salvarRegrasDeConversaoGoogle(
  input: RegraDeConversaoInput[],
): Promise<SalvarRegrasResult> {
  const parsed = entradaSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: "validation_failed", details: parsed.error.flatten() };
  }

  // Nome fora do vocabulário do Google é recusado antes de qualquer escrita, e
  // com o valor à vista: `fbc`/`fbp`/`db` não existem lá (#5391).
  const identificadoresPorChave = new Map<string, string[]>();
  for (const regra of parsed.data) {
    const pedido = normalizarIdentificadores("google", regra.identificadores);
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
    identificadoresPorChave.set(chaveDaRegra(regra), pedido.identificadores);
  }

  // O MÍNIMO da etapa (#5391): vocabulário aqui; o SUBCONJUNTO depois de saber
  // o que a linha grava (a lista herdada da regra existente também vale).
  const exigidosPorChave = new Map<string, string[]>();
  for (const regra of parsed.data) {
    const exigidos = normalizarIdentificadoresExigidos(
      "google",
      regra.identificadores_exigidos,
      valoresDosIdentificadores("google"),
    );
    if (!exigidos.ok) {
      return {
        ok: false,
        error: "identificador_exigido_invalido",
        details: {
          stage_id: regra.stage_id,
          motivo: exigidos.motivo,
          invalidos: exigidos.invalidos,
          message:
            exigidos.motivo === "valor_desconhecido"
              ? ERRO_IDENTIFICADOR_DESCONHECIDO
              : ERRO_IDENTIFICADORES_NAO_E_LISTA,
        },
      };
    }
    exigidosPorChave.set(chaveDaRegra(regra), exigidos.exigidos);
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

  // A conta de destino é conferida contra a autorização de ENVIO — a mesma
  // que a tela usa para montar a lista. A conferência AVISA e não recusa: sem
  // MCC, o token do usuário OAuth também chega às contas de acesso direto
  // dele, e isso só o Google sabe (#5359). O aviso aparece na hora de gravar,
  // e não no primeiro envio, longe da tela. Sem autorização de envio, porém,
  // não há token nenhum para chegar à conta: aí a gravação recusa. Token sem
  // conta padrão não é falta de autorização: o envio usa a conta da regra.
  const explicitasLigadas = regras.filter((r) => r.enabled && r.google_customer_id !== null);
  let autorizacao: AutorizacaoDeConversao | null = null;
  const avisos: AvisoDeConta[] = [];
  // O que o aviso disse fica no audit, com o MCC que a REGRA informou.
  const naoConfirmados: Array<{ customer_id: string; login_customer_id: string | null }> = [];
  if (explicitasLigadas.length > 0) {
    const leitura = await lerAutorizacaoDeConversao(admin, orgId);
    if (!leitura.ok) {
      return { ok: false, error: "erro_ao_gravar", details: { message: leitura.detalhe } };
    }
    if (!leitura.conectada) return { ok: false, error: "sem_autorizacao_de_envio" };
    const daConexao = leitura.autorizacao;
    autorizacao = daConexao;
    for (const r of explicitasLigadas) {
      const confirmada = contaAlcancadaPelaAutorizacao(daConexao, {
        customerId: r.google_customer_id,
        loginCustomerId: r.google_login_customer_id,
      });
      if (!confirmada && r.google_customer_id) {
        avisos.push(avisoDeConta(r.google_customer_id, daConexao));
        naoConfirmados.push({
          customer_id: r.google_customer_id,
          login_customer_id: r.google_login_customer_id,
        });
      }
    }
  }

  // A chave física distingue null (global) de uma conta explícita. Só nesta
  // combinação precisamos resolver o ID global para impedir dois destinos
  // efetivamente iguais, sem ler token ou exigir acesso à API do Google.
  const etapasComGlobal = new Set(
    regras.filter((r) => r.enabled && r.google_customer_id === null).map((r) => r.stage_id),
  );
  const explicitasComGlobal = regras.filter(
    (r) => r.enabled && r.google_customer_id !== null && etapasComGlobal.has(r.stage_id),
  );
  if (explicitasComGlobal.length > 0) {
    // Mesma leitura da conferência acima: a conta padrão do envio é a que a
    // credencial usa quando a regra não nomeia destino.
    const padrao = autorizacao?.customerId ?? null;
    if (padrao && explicitasComGlobal.some((r) => r.google_customer_id === padrao)) {
      return {
        ok: false,
        error: "validation_failed",
        details: {
          message: "A conta padrão e um destino explícito apontam para a mesma conta nesta etapa.",
        },
      };
    }
  }

  const { data: existentes, error: erroLeitura } = await admin
    .from("google_ads_conversion_rules")
    .select(
      "id, stage_id, event_name, label, google_action_id, google_customer_id, identificadores, identificadores_exigidos",
    )
    .eq("organization_id", orgId);
  if (erroLeitura) return { ok: false, error: "erro_ao_gravar" };
  type Existente = {
    id: string;
    stage_id: string;
    event_name: string;
    label: string;
    google_action_id: string;
    google_customer_id: string | null;
    identificadores: unknown;
    identificadores_exigidos: unknown;
  };
  const regrasExistentes = (existentes ?? []) as Existente[];
  const existentePorDestino = new Map(regrasExistentes.map((r) => [chaveDaRegra(r), r]));
  const eventoPorEtapa = new Map(regrasExistentes.map((r) => [r.stage_id, r.event_name]));

  // Regra desligada que nunca existiu não vira linha: não há nome a preservar.
  const linhas = regras
    .filter((r) => r.enabled || existentePorDestino.has(chaveDaRegra(r)))
    .map((r) => {
      // Desligada com campos vazios preserva o que já estava gravado: as
      // colunas são NOT NULL, e todas as linhas do upsert levam as mesmas.
      const antes = existentePorDestino.get(chaveDaRegra(r));
      const identificadores =
        r.identificadores === null || r.identificadores === undefined
          ? identificadoresDaColuna("google", antes?.identificadores)
          : identificadoresPorChave.get(chaveDaRegra(r));
      return {
        organization_id: orgId,
        stage_id: r.stage_id,
        event_name: eventoPorEtapa.get(r.stage_id) ?? eventoDaEtapa(r.stage_id),
        label: r.label || antes?.label || "Etapa do funil",
        google_action_id: r.google_action_id || antes?.google_action_id || "0",
        google_customer_id: r.google_customer_id,
        google_login_customer_id: r.google_login_customer_id,
        category: r.category,
        included_in_conversions: r.included_in_conversions,
        channel: r.channel,
        enabled: r.enabled,
        identificadores,
        identificadores_exigidos:
          r.identificadores_exigidos === null || r.identificadores_exigidos === undefined
            ? identificadoresExigidosDaColuna(
                "google",
                antes?.identificadores_exigidos,
                identificadores ?? [],
              )
            : exigidosPorChave.get(chaveDaRegra(r)),
        updated_by: authUser.id,
      };
    });

  // Não dá para exigir o que a etapa não envia (mesma trava do CHECK no banco).
  const exigidoNaoEnviado = linhas.find((l) =>
    (l.identificadores_exigidos ?? []).some(
      (valor) => !(l.identificadores ?? []).includes(valor),
    ),
  );
  if (exigidoNaoEnviado) {
    return {
      ok: false,
      error: "identificador_exigido_invalido",
      details: {
        stage_id: exigidoNaoEnviado.stage_id,
        motivo: "exigido_nao_enviado",
        invalidos: (exigidoNaoEnviado.identificadores_exigidos ?? []).filter(
          (valor) => !(exigidoNaoEnviado.identificadores ?? []).includes(valor),
        ),
        message: ERRO_EXIGIDO_NAO_ENVIADO,
      },
    };
  }

  if (linhas.length > 0) {
    const { error } = await admin
      .from("google_ads_conversion_rules")
      .upsert(linhas, { onConflict: "organization_id,stage_id,google_customer_id" });
    if (error) return { ok: false, error: "erro_ao_gravar", details: error.message };
  }

  // O que sumiu da lista é desligado — nunca apagado (ver o cabeçalho).
  const enviadas = new Set(regras.map(chaveDaRegra));
  const sumidas = regrasExistentes.filter((r) => !enviadas.has(chaveDaRegra(r))).map((r) => r.id);
  if (sumidas.length > 0) {
    const { error } = await admin
      .from("google_ads_conversion_rules")
      .update({ enabled: false, updated_by: authUser.id })
      .eq("organization_id", orgId)
      .in("id", sumidas);
    if (error) return { ok: false, error: "erro_ao_gravar", details: error.message };
  }

  const hdrs = await headers();
  await audit({
    action: "google_ads_conversion_rules.updated",
    actorUserId: authUser.id,
    organizationId: orgId,
    resourceType: "google_ads_conversion_rules",
    resourceId: null,
    requestId: hdrs.get("x-request-id") ?? undefined,
    ip: ipDoCliente(hdrs) ?? undefined,
    userAgent: hdrs.get("user-agent") ?? undefined,
    metadata: {
      ligadas: ligadas.length,
      desligadas: regras.length - ligadas.length + sumidas.length,
      ...(naoConfirmados.length > 0 ? { destinos_nao_confirmados: naoConfirmados } : {}),
    },
  });

  revalidatePath("/app/settings/conversoes");
  return avisos.length > 0 ? { ok: true, avisos } : { ok: true };
}
