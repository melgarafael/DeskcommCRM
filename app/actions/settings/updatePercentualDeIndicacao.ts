"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { escritaDeAdminOuRecusa } from "@/lib/auth/escritaDeAdminOuRecusa";
import {
  gravarPercentualDeIndicacao,
  lerPercentualDeIndicacao,
  PERCENTUAL_DE_INDICACAO_MAXIMO,
  PERCENTUAL_DE_INDICACAO_MINIMO,
} from "@/lib/cobranca/percentual-de-comissao";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";

export type UpdatePercentualDeIndicacaoResult =
  | { ok: true }
  | { ok: false; error: string };

/**
 * Muda a comissão de indicação da INSTALAÇÃO (#6442, saída 1): o percentual
 * inteiro de 0 a 100 aplicado sobre o preço do plano pago nas duas leituras
 * (`relatorioDoIndicador` e `relatorioDasIndicacoes`).
 *
 * ── Por que o gate é `is_platform_admin`, e não `admin` do tenant ────────────
 *
 * O objeto é a instalação inteira, não uma organização. Num revendedor que
 * hospeda várias empresas, deixar o admin de um tenant mudar a comissão
 * mudaria o relatório de TODOS os clientes daquele servidor. Mesmo argumento de
 * `updateSignupMode.ts` e `updateComportamento.ts`, que este arquivo espelha.
 *
 * ── Por que auditar ─────────────────────────────────────────────────────────
 *
 * "Por que a comissão passou a ser 15%?" só tem resposta aqui: a troca não
 * deixa rastro em nenhuma outra tabela, e não há event_log que cubra o tipo.
 * A trilha tem consumidor real, que é `/admin/audit`; a linha leva o valor
 * anterior e o novo.
 */
const entradaSchema = z.object({
  percentual: z
    .number()
    .int()
    .min(PERCENTUAL_DE_INDICACAO_MINIMO)
    .max(PERCENTUAL_DE_INDICACAO_MAXIMO),
});

export async function updatePercentualDeIndicacao(
  input: z.infer<typeof entradaSchema>,
): Promise<UpdatePercentualDeIndicacaoResult> {
  const escrita = await escritaDeAdminOuRecusa();
  if (!escrita.ok) return escrita;
  const { user } = escrita.ctx;

  const parsed = entradaSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid_input" };

  const anterior = await lerPercentualDeIndicacao();

  if (!(await gravarPercentualDeIndicacao(parsed.data.percentual, user.id))) {
    return { ok: false, error: "write_failed" };
  }

  const hdrs = await headers();
  await audit({
    action: "platform.indicacao_comissao_updated",
    actorUserId: user.id,
    resourceType: "platform_settings",
    metadata: { de: anterior.percentual, para: parsed.data.percentual },
    requestId: hdrs.get("x-request-id"),
    ip: ipDoCliente(hdrs),
    userAgent: hdrs.get("user-agent"),
  });

  revalidatePath("/admin/cobranca");
  return { ok: true };
}
