"use server";

/**
 * O PASSO "ONDE ELE ORGANIZA": pedir o quadro à IA e gravá-lo.
 *
 * Duas metades, e a separação é deliberada: `dadosDoPasso` só LÊ (chama a IA no
 * render e devolve a proposta para a tela mostrar) e `aplicarQuadro` só ESCREVE
 * (grava o que a pessoa aprovou). Fazer as duas num clique economizaria uma tela
 * e trocaria o quadro do dono por um texto que ele nunca viu.
 */
import { redirect } from "next/navigation";

import { rascunhoDeQuadro } from "@/lib/assistente-gerencial/configurar-funil";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { slugDeNome } from "@/lib/leads/stage-editing";
import {
  etapasParaGravar,
  normalizarProposta,
  validarProposta,
  type PropostaDeFunil,
} from "@/lib/onboarding/proposta-de-funil";
import { carregarQuadroAtual } from "@/lib/onboarding/quadro-do-passo";
import { requireOnboardingCtx, loadOnboardingState, patchOnboardingState, recusaEmTexto, OnboardingError } from "./_shared";

/**
 * ⚠️ O lado da LEITURA deste passo NÃO mora aqui. Todo export de módulo
 * `"use server"` é endpoint, e `dadosDoPasso` recebe o `orgId` do chamador e usa
 * service-role — função assim não mora aqui. Ela vive em
 * `lib/onboarding/quadro-do-passo.ts`, chamada pelo SERVIDOR no render com a
 * organização da sessão. Aqui fica só o que ESCREVE.
 */
export type { DadosDoPasso, QuadroAtual } from "@/lib/onboarding/quadro-do-passo";

export type ResultadoDoQuadro =
  | { ok: true }
  | {
      ok: false;
      /**
       * Em português e já explicado — as recusas da função do banco são estados
       * NORMAIS do produto (funil com negócio, etapa usada por webhook), não
       * erros, e a pessoa precisa entender o que fazer.
       */
      erro: string;
    };

/**
 * Grava o quadro que a pessoa aprovou na tela.
 *
 * A proposta viaja da tela de volta para cá porque ela é EDITÁVEL: o que se
 * grava é o que a pessoa está vendo, não o que a IA propôs. Regerar aqui
 * entregaria um quadro diferente do aprovado — e num modelo com temperatura,
 * diferente a cada clique.
 */
export async function aplicarQuadro(formData: FormData): Promise<ResultadoDoQuadro> {
  const quadroDaAba = formData.get("quadro_da_aba");
  let ctx;
  try {
    ctx = await requireOnboardingCtx();
    const orgDaAba = formData.get("organizacao_da_aba");
    const usuarioDaAba = formData.get("usuario_da_aba");
    if (quadroDaAba !== null || orgDaAba !== null || usuarioDaAba !== null) {
      if (orgDaAba !== ctx.orgId || usuarioDaAba !== ctx.userId || typeof quadroDaAba !== "string")
        return { ok: false, erro: "A organização mudou. Reabra a tela." };
      if ((await loadOnboardingState(ctx.orgId)).onboardedAt)
        return { ok: false, erro: "O primeiro acesso já foi concluído. Abra o funil no CRM." };
    }
  } catch (err) {
    if (err instanceof OnboardingError) return { ok: false, erro: recusaEmTexto(err, "Sua sessão expirou. Entre de novo.") };
    throw err;
  }

  let bruta: unknown;
  try {
    bruta = JSON.parse(String(formData.get("quadro") ?? "null"));
  } catch {
    return { ok: false, erro: "Não consegui ler o quadro. Recarregue a página e tente de novo." };
  }

  // Revalida do lado de cá: o que chega de um formulário é entrada externa,
  // mesmo tendo saído daqui há dois minutos.
  const proposta: PropostaDeFunil = normalizarProposta(
    (bruta ?? {}) as { nome?: unknown; etapas?: unknown },
  );
  if (quadroDaAba !== null) {
    const enviado = rascunhoDeQuadro.safeParse(bruta);
    if (!enviado.success || proposta.etapas.length !== enviado.data.etapas.length)
      return { ok: false, erro: "Dê a cada coluna um nome diferente." };
  }
  const veredito = validarProposta(proposta);
  if (!veredito.ok) return { ok: false, erro: veredito.erros.join(" ") };

  const admin = createAdminClient();
  const atual = await carregarQuadroAtual(admin, ctx.orgId);
  if (!atual) return { ok: false, erro: "Não encontrei o quadro desta empresa." };

  // O alvo vem da sessão. A cópia da aba serve apenas para recusar um quadro que mudou.
  if (quadroDaAba !== null && quadroDaAba !== JSON.stringify(atual))
    return { ok: false, erro: "O quadro mudou. Reabra o passo antes de confirmar." };

  // O slug do funil não pode colidir com o de outro funil da organização
  // (`uniq_crm_pipelines_org_slug`). O do próprio funil sai da lista: renomear
  // "Pedidos" para "Pedidos" não pode virar "pedidos_2".
  const { data: outros } = await admin
    .from("crm_pipelines")
    .select("slug")
    .eq("organization_id", ctx.orgId)
    .neq("id", atual.pipelineId);
  const slug = slugDeNome(
    proposta.nome,
    (outros ?? []).map((p) => String(p.slug ?? "")),
    "funil",
  );

  const { data: resposta, error } = await admin.rpc("fn_aplicar_quadro_do_onboarding", {
    p_organization_id: ctx.orgId,
    p_pipeline_id: atual.pipelineId,
    p_nome: proposta.nome,
    p_slug: slug,
    p_etapas: etapasParaGravar(proposta, slugDeNome).map((e) => ({
      nome: e.nome,
      slug: e.slug,
      position: e.position,
      is_won: e.is_won,
      is_lost: e.is_lost,
      agent_stage_hint: e.agent_stage_hint,
    })),
  });

  if (error) return { ok: false, erro: `Não consegui salvar o quadro: ${error.message}` };

  const r = (resposta ?? {}) as { ok?: boolean; motivo?: string; quantos?: number };
  if (!r.ok) {
    return { ok: false, erro: explicarRecusa(r.motivo, r.quantos) };
  }

  const origem = String(formData.get("origem") ?? "pacote") === "ia" ? "ia" : "pacote";
  try {
    await patchOnboardingState(ctx.orgId, {
      funil: { pipeline_id: atual.pipelineId, origem, etapas: proposta.etapas.length },
    });
  } catch (err) {
    if (err instanceof OnboardingError) return { ok: false, erro: "Salvei o quadro, mas não consegui registrar o passo. Tente continuar de novo." };
    throw err;
  }

  await audit({
    action: "onboarding.quadro_montado",
    actorUserId: ctx.userId,
    organizationId: ctx.orgId,
    resourceType: "crm_pipeline",
    resourceId: atual.pipelineId,
    metadata: { origem, etapas: proposta.etapas.length, nome: proposta.nome },
  });

  redirect("/onboarding");
}

/** As recusas da função do banco, ditas para quem não sabe o que é uma FK. */
function explicarRecusa(motivo: string | undefined, quantos: number | undefined): string {
  switch (motivo) {
    case "funil_com_negocios":
      return (
        `Este quadro já tem ${quantos ?? "alguns"} cliente(s) dentro, então trocar as colunas agora ` +
        `deixaria eles sem lugar. Você pode ajustar as colunas depois, em CRM › Ver tudo em CRM › Etapas do funil.`
      );
    case "etapa_em_uso_por_webhook":
      return (
        "Uma das colunas atuais está sendo usada por uma integração que traz clientes de fora. " +
        "Trocar o quadro desligaria essa integração, então preferi não mexer — ajuste em CRM › Ver tudo em CRM › Etapas do funil."
      );
    case "funil_nao_encontrado":
      return "Não encontrei o quadro desta empresa. Recarregue a página.";
    default:
      return "Não consegui montar o quadro agora. Você pode fazer isso depois em CRM › Ver tudo em CRM › Etapas do funil.";
  }
}

export async function pularQuadro(): Promise<void> {
  const ctx = await requireOnboardingCtx();
  await patchOnboardingState(ctx.orgId, { funil: { skipped: true } });
  // Pular também é decisão, e é a que deixa o quadro de e-commerce de pé numa
  // clínica: sem registro, ninguém consegue explicar depois por que aquele
  // tenant tem "Carrinho abandonado" no quadro.
  await audit({
    action: "onboarding.quadro_pulado",
    actorUserId: ctx.userId,
    organizationId: ctx.orgId,
    resourceType: "organization",
    resourceId: ctx.orgId,
  });
  redirect("/onboarding");
}
