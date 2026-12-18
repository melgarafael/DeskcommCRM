"use server";

/**
 * O PASSO OPCIONAL "CONFIGURAÇÃO PRONTA" — aplicar o blueprint que a pessoa
 * aprovou na tela, reusando o mesmo padrão de `montarQuadro`.
 *
 * Duas metades, e a separação é deliberada: a leitura mora em
 * `lib/onboarding/blueprint-de-configuracao.ts` (catálogo + escolha pelo texto),
 * chamada pelo servidor no render; aqui só ESCREVE, e só depois que a pessoa
 * aprovou o que estava vendo.
 *
 * ─── O que grava ────────────────────────────────────────────────────────────
 *
 * As respostas rápidas vão pela RPC existente
 * `fn_importar_blueprint_de_respostas_rapidas` (migration 9091, #1995) — a
 * mesma usada pela rota de importação. Ela é aditiva e só aplica quando a
 * organização ainda não tem resposta compartilhada; por isso o blueprint nunca
 * sobrescreve uma configuração já em uso. O cliente é o da SESSÃO (não o de
 * serviço): a RLS continua sendo a autoridade sobre quem grava o quê, e
 * `created_by_user_id` registra quem aplicou.
 *
 * ─── O que fica auditado ────────────────────────────────────────────────────
 *
 * `onboarding.blueprint_aplicado` com ator, organização, id do blueprint,
 * quantidade e títulos aplicados. É a resposta a "quem aplicou o quê" e quando.
 * Pular também é decisão e também deixa rastro (`onboarding.blueprint_pulado`),
 * como `pularQuadro`.
 */

import { redirect } from "next/navigation";

import { audit } from "@/lib/audit";
import {
  normalizarBlueprint,
  paraItensDaImportacao,
  validarBlueprint,
} from "@/lib/onboarding/blueprint-de-configuracao";
import { createClient } from "@/lib/supabase/server";
import { requireOnboardingCtx, patchOnboardingState, recusaEmTexto, OnboardingError } from "./_shared";

export type ResultadoDoBlueprint =
  | { ok: true; aplicadas: number }
  | { ok: false; erro: string };

/**
 * Grava o blueprint que a pessoa aprovou na tela.
 *
 * A proposta viaja da tela de volta para cá porque ela é EDITÁVEL: o que se
 * grava é o que a pessoa está vendo, não uma nova escolha do catálogo.
 */
export async function aplicarBlueprintDeConfiguracao(
  formData: FormData,
): Promise<ResultadoDoBlueprint> {
  let ctx;
  try {
    ctx = await requireOnboardingCtx();
  } catch (err) {
    if (err instanceof OnboardingError) {
      return { ok: false, erro: recusaEmTexto(err, "Sua sessão expirou. Entre de novo.") };
    }
    throw err;
  }

  let bruta: unknown;
  try {
    bruta = JSON.parse(String(formData.get("blueprint") ?? "null"));
  } catch {
    return {
      ok: false,
      erro: "Não consegui ler a configuração. Recarregue a página e tente de novo.",
    };
  }

  // Revalida do lado de cá: o que chega de um formulário é entrada externa,
  // mesmo tendo saído daqui há dois minutos.
  const proposta = normalizarBlueprint(bruta);
  const veredito = validarBlueprint(proposta);
  if (!veredito.ok) return { ok: false, erro: veredito.erros.join(" ") };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("fn_importar_blueprint_de_respostas_rapidas", {
    p_org: ctx.orgId,
    p_itens: paraItensDaImportacao(proposta),
  });

  if (error) {
    return { ok: false, erro: `Não consegui aplicar a configuração: ${error.message}` };
  }

  const resultado = (data ?? {}) as { aplicado?: boolean; importadas?: number };
  if (!resultado.aplicado) {
    return {
      ok: false,
      erro:
        "Esta empresa já tem respostas rápidas compartilhadas. A configuração pronta só é aplicada quando não há nenhuma, para não substituir o que já existe.",
    };
  }

  const aplicadas = resultado.importadas ?? 0;
  if (aplicadas === 0) {
    return {
      ok: false,
      erro: "Nada foi aplicado — confira se as respostas têm texto e tente de novo.",
    };
  }

  try {
    await patchOnboardingState(ctx.orgId, {
      blueprint: { aplicado: true, itens: aplicadas, origem: proposta.id },
    });
  } catch (err) {
    if (err instanceof OnboardingError) {
      return {
        ok: false,
        erro: "Apliquei a configuração, mas não consegui registrar o passo. Tente continuar de novo.",
      };
    }
    throw err;
  }

  await audit({
    action: "onboarding.blueprint_aplicado",
    actorUserId: ctx.userId,
    organizationId: ctx.orgId,
    resourceType: "message_template",
    resourceId: null,
    metadata: {
      blueprint: proposta.id,
      itens: aplicadas,
      titulos: proposta.respostas.map((r) => r.titulo),
    },
  });

  // Termina no roteador, não num passo fixo (regra de
  // `wizard-nao-tem-destino-fixo.test.ts`): com todos os passos resolvidos ele
  // devolve `/onboarding/done`, e se faltar algum manda para o que falta.
  redirect("/onboarding");
}

/** Pular o passo também é decisão — e fica registrado, como no funil. */
export async function pularBlueprintDeConfiguracao(): Promise<void> {
  const ctx = await requireOnboardingCtx();
  await patchOnboardingState(ctx.orgId, {
    blueprint: { aplicado: false, itens: 0, skipped: true },
  });
  await audit({
    action: "onboarding.blueprint_pulado",
    actorUserId: ctx.userId,
    organizationId: ctx.orgId,
    resourceType: "organization",
    resourceId: ctx.orgId,
  });
  redirect("/onboarding");
}
