import { hashEmail } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export async function contaTrancada(email: string): Promise<boolean> {
  return (await contasTrancadas([email])).has(hashEmail(email));
}

export async function contasTrancadas(emails: string[]): Promise<Set<string>> {
  if (emails.length === 0) return new Set();
  try {
    const { data, error } = await createAdminClient()
      .from("auth_falhas_de_login")
      .select("email_hash")
      .in("email_hash", emails.map(hashEmail))
      .not("trancada_em", "is", null);
    if (error) throw error;
    return new Set((data ?? []).map((l) => l.email_hash as string));
  } catch (e) {
    registrarErro("conta_trancada_nao_lida", e);
    return new Set();
  }
}

export async function contarFalhaDaConta(email: string): Promise<boolean> {
  try {
    const { data, error } = await createAdminClient().rpc("fn_registrar_falha_de_login", {
      p_email: email,
      p_origem: "tela",
    });
    if (error) throw error;
    return data === true;
  } catch (e) {
    registrarErro("falha_de_login_nao_contada", e);
    return false;
  }
}

export async function destrancarConta(email: string): Promise<boolean> {
  try {
    const { error } = await createAdminClient()
      .from("auth_falhas_de_login")
      .delete()
      .eq("email_hash", hashEmail(email));
    if (error) throw error;
    return true;
  } catch (e) {
    registrarErro("conta_nao_destrancada", e);
    return false;
  }
}

function registrarErro(evento: string, e: unknown): void {
  logger.error(evento, {
    message: e instanceof Error ? e.message : String((e as { message?: unknown })?.message ?? e),
  });
}
