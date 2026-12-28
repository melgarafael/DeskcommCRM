import { resultadoSimples } from "@/lib/assistente-gerencial/resultado-do-pedido";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ok } from "@/lib/api/wrappers";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { loadOnboardingState } from "@/app/actions/onboarding/_shared";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { assistenteHabilitado } from "@/lib/assistente-gerencial/habilitado";
import { limiteDeMensagens } from "@/lib/assistente-gerencial/limite";
import { responderComIaDaEmpresa } from "@/lib/assistente-gerencial/modelo";
import { mensagensDoAssistenteSchema } from "@/lib/assistente-gerencial/mensagens";
import { instrucaoDeIdioma } from "@/lib/assistente-gerencial/textos";
import { falhaDoAssistente } from "@/lib/assistente-gerencial/falha";
import { tratarErroDoModelo } from "@/lib/assistente-gerencial/erro-modelo";

import {
  instrucaoDeConfiguracao,
  lerRespostaDeConfiguracao,
  rascunhoDeQuadro,
} from "@/lib/assistente-gerencial/configurar-funil";
const entrada = z.strictObject({
  organizacao_da_aba: z.uuid(),
  usuario_da_aba: z.uuid(),
  quadro: rascunhoDeQuadro,
  mensagens: mensagensDoAssistenteSchema,
});

export async function POST(req: Request) {
  const requestId = randomUUID();
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const auth = await requireRole("admin", {
    requestId,
    resource: "crm_pipelines",
    allowPlatformAdmin: false,
  });
  if (!auth.ok) return auth.response;
  const org = auth.org.orgId;
  const idioma = auth.user.idioma;
  const fail = falhaDoAssistente(idioma);
  if (auth.user.support || req.headers.has("authorization") || !(await assistenteHabilitado(org)))
    return fail("not_found", "O assistente está desligado nesta empresa.", 404, { requestId });
  const corpo = await lerCorpoComTeto(req, 120_000, { requestId, idioma });
  if (!corpo.ok) return corpo.response;
  const parsed = entrada.safeParse(await corpo.corpo.json().catch(() => null));
  if (!parsed.success || parsed.data.mensagens.at(-1)?.role !== "user")
    return fail("validation_failed", "Dados inválidos.", 422, { requestId });
  const { organizacao_da_aba, usuario_da_aba, quadro, mensagens } = parsed.data;
  if (organizacao_da_aba !== org || usuario_da_aba !== auth.user.id)
    return fail("conflict", "A organização mudou. Reabra a tela.", 409, { requestId });
  if ((await loadOnboardingState(org)).onboardedAt)
    return fail("conflict", "O primeiro acesso já foi concluído. Abra o funil no CRM.", 409, {
      requestId,
    });
  if (!(await limiteDeMensagens(org, auth.user.id, "conversa")).allowed)
    return fail("rate_limited", "Muitas solicitações. Tente novamente em instantes.", 429, {
      requestId,
    });

  try {
    const { result } = await responderComIaDaEmpresa({
      organizationId: org,
      conversa: "conversa",
      system: [instrucaoDeIdioma(idioma), instrucaoDeConfiguracao].join("\n"),
      messages: [{ role: "user", content: JSON.stringify({ quadro_atual: quadro }) }, ...mensagens],
      maxOutputTokens: 1200,
    });
    const proposta = lerRespostaDeConfiguracao(result.text ?? "");
    if (!proposta)
      return fail(
        "ai_invalid_response",
        "A IA devolveu um quadro inválido. Tente novamente.",
        422,
        { requestId },
      );
    return ok(proposta, { requestId, meta: resultadoSimples("revisao") });
  } catch (erro) {
    return tratarErroDoModelo(erro, { requestId, idioma });
  }
}
