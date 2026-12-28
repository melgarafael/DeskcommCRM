/**
 * O dono já assumiu a empresa, e ela aceitaria o convite dele hoje? (#7208)
 *
 * Mora na cobrança, e não ao lado do convite (`lib/team/convite-do-dono.ts`),
 * porque a resposta depende do primeiro pagamento, e o núcleo não importa módulo
 * opcional. Recebe o client service-role e filtra `organization_id`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { primeiroPagamentoPendente } from "@/lib/cobranca/contratacao";
import { ehOperante, tipoDaSuspensao } from "@/lib/organizacao/operante";

export interface SituacaoDoDono {
  nome: string;
  /** O vínculo provisório ainda existe: ninguém assumiu a empresa. */
  donoPendente: boolean;
  /** `fn_accept_team_invite` aceitaria hoje um convite de `admin` nesta empresa. */
  aceitaConvite: boolean;
}

/** `null` = a empresa não existe. Leitura que falha lança. */
export async function lerSituacaoDoDono(
  admin: SupabaseClient,
  orgId: string,
): Promise<SituacaoDoDono | null> {
  const [org, provisorio, assinatura] = await Promise.all([
    admin
      .from("organizations")
      .select("display_name, status, suspended_kind")
      .eq("id", orgId)
      .maybeSingle(),
    admin
      .from("user_organizations")
      .select("user_id")
      .eq("organization_id", orgId)
      .eq("provisional_until_handover", true)
      .limit(1),
    admin
      .from("cobranca_assinaturas")
      .select("estado, pagamento_inicial_pendente, periodo_pago_desde")
      .eq("organization_id", orgId)
      .maybeSingle(),
  ]);
  const erro = org.error ?? provisorio.error ?? assinatura.error;
  if (erro) throw new Error(`convite do dono: leitura falhou (${erro.code})`);
  if (!org.data) return null;
  return {
    nome: org.data.display_name as string,
    donoPendente: (provisorio.data ?? []).length > 0,
    aceitaConvite:
      ehOperante(org.data.status) ||
      (tipoDaSuspensao(org.data.status, org.data.suspended_kind) === "cobranca" &&
        primeiroPagamentoPendente(assinatura.data)),
  };
}
