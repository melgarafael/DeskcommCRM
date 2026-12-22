/**
 * PATCH /api/v1/system/recados/preferencias — as três chaves do canal (desenho:
 * C6). Grava sempre as TRÊS linhas: o que o pedido não toca fica como está no
 * estado efetivo. Com `origem: "configuracoes"` e alguma chave passando a ligada,
 * conta também como pedido para ver (C5, a) — quem decide é `aplicarEscolha`.
 *
 * Ligar uma chave que o `.env` desligou responde 409
 * `recados_travado_pelo_servidor`, com `details.interruptor`. Audita
 * `recados.preferencias_alteradas` só quando o estado efetivo mudou.
 */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { alterarPreferencias } from "@/lib/recados/acoes";
import { INTERRUPTORES } from "@/lib/recados/preferencias";

import { auditarRecados, corpoInvalido, escritaDosRecados, falhaInterna, requestIdDe } from "../_acesso";

export const dynamic = "force-dynamic";

const corpoDasPreferencias = z
  .object({
    geral: z.boolean().optional(),
    avisos: z.boolean().optional(),
    oportunidades: z.boolean().optional(),
    origem: z.enum(["configuracoes", "estreia", "recado"]),
  })
  .strict()
  // Pedido sem chave nenhuma não é escolha: gravaria o padrão como se alguém o tivesse escolhido.
  .refine((c) => INTERRUPTORES.some((i) => c[i] !== undefined), { message: "Informe ao menos uma chave." });

export async function PATCH(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const acesso = await escritaDosRecados(requestIdDe(req));
  if ("recusa" in acesso) return acesso.recusa;

  const corpo = corpoDasPreferencias.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return corpoInvalido(corpo.error.flatten(), acesso.requestId);

  const resultado = await alterarPreferencias(corpo.data, acesso.userId);
  if (!resultado.ok) {
    if (resultado.motivo === "travado") {
      return fail("recados_travado_pelo_servidor", "Desligado por quem administra o servidor.", 409, {
        requestId: acesso.requestId,
        details: { interruptor: resultado.interruptor },
      });
    }
    return falhaInterna("preferencias", acesso.requestId);
  }

  const { de, para, pediuParaVer } = resultado;
  if (INTERRUPTORES.some((i) => de[i] !== para[i])) {
    await auditarRecados("recados.preferencias_alteradas", acesso, { de, para, origem: corpo.data.origem });
  }
  return ok({ de, para, pediu_para_ver: pediuParaVer }, { requestId: acesso.requestId });
}
