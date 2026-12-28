import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Zera o contador que o serviço de login mantém no banco (`auth_tentativas`,
 * migration 9791), o par do contador de `lib/auth/rate-limit.ts`.
 *
 * Nunca lança: quem chama já trocou a senha ou já removeu o fator, e uma falha
 * aqui só faz o bloqueio esperar o próprio prazo.
 */
export async function zerarTentativasNoServico(
  userId: string,
  tipo: "senha" | "mfa",
): Promise<void> {
  try {
    const { error } = await createAdminClient()
      .from("auth_tentativas")
      .delete()
      .eq("user_id", userId)
      .eq("tipo", tipo);
    if (error) throw error;
  } catch (e) {
    logger.error("tentativas_no_servico_nao_zeradas", {
      user_id: userId,
      tipo,
      message: e instanceof Error ? e.message : String((e as { message?: unknown })?.message ?? e),
    });
  }
}
