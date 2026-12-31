import { contasCompartilhadas } from "@/lib/auth/conta-compartilhada";
import { mfaEmDividaEstrita } from "@/lib/auth/server";
import { escreveComoPlatformAdmin, type AuthUser } from "@/lib/auth/types";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const RECUSA_DE_DESTRANCAR =
  "Esta conta também vale fora desta empresa. Quem destranca é o administrador da instalação, ou a própria pessoa, redefinindo a senha pelo e-mail.";
export const RECUSA_DE_VER_ACESSOS =
  "Esta conta também vale fora desta empresa. Só a própria pessoa e o administrador da instalação veem os acessos dela.";

export type Alcance = "permitido" | "fora_do_alcance" | "falhou";

export async function alcanceDoLogin(ator: AuthUser, orgId: string, alvo: string): Promise<Alcance> {
  try {
    return (await foraDoAlcance(ator, orgId, [alvo])).has(alvo) ? "fora_do_alcance" : "permitido";
  } catch (e) {
    registrarErro(e);
    return "falhou";
  }
}

export async function loginsForaDoAlcance(ator: AuthUser, orgId: string, alvos: string[]): Promise<Set<string>> {
  try {
    return await foraDoAlcance(ator, orgId, alvos);
  } catch (e) {
    registrarErro(e);
    return new Set(alvos.filter((id) => id !== ator.id));
  }
}

async function foraDoAlcance(ator: AuthUser, orgId: string, alvos: string[]): Promise<Set<string>> {
  const outros = alvos.filter((id) => id !== ator.id);
  if (outros.length === 0) return new Set();
  if (escreveComoPlatformAdmin(ator) && !ator.support && !(await mfaEmDividaEstrita())) return new Set();
  return contasCompartilhadas(createAdminClient(), orgId, outros);
}

function registrarErro(e: unknown): void {
  logger.error("alcance_do_login_nao_lido", { message: e instanceof Error ? e.message : String(e) });
}
