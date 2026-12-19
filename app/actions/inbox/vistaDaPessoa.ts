"use server";

/**
 * A VISTA SIMPLES / COMPLETA DE CADA PESSOA (fork) — a mesma casa e a mesma
 * régua das abas (`abasDaInbox.ts`): `raw_user_meta_data`, gravada com a sessão
 * da própria pessoa. Sem migration, sem RLS nova.
 */

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { invalidarUsuario } from "@/lib/auth/cache-curto";
import { loadAuthUser } from "@/lib/auth/server";
import { supportWriteError } from "@/lib/impersonate/support";
import {
  CHAVE_DA_VISTA_DA_PESSOA,
  VISTAS,
  lerVistaDaEmpresa,
  vistaDaPessoa,
  type Vista,
  type VistaDaEmpresa,
} from "@/lib/inbox/vista";
import { logger } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";

export type RespostaDaVista = { ok: true; vista: Vista } | { ok: false; erro: "sessao" | "somente_leitura" | "validacao" | "falha" };

export async function salvarVistaDaPessoa(input: Vista): Promise<RespostaDaVista> {
  // Server Action é endpoint público: o tipo do parâmetro não chega ao servidor.
  const parsed = z.enum(VISTAS).safeParse(input);
  if (!parsed.success) return { ok: false, erro: "validacao" };

  const authUser = await loadAuthUser();
  if (!authUser) return { ok: false, erro: "sessao" };
  if (supportWriteError(authUser.support)) return { ok: false, erro: "somente_leitura" };

  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({
    data: { [CHAVE_DA_VISTA_DA_PESSOA]: parsed.data },
  });
  invalidarUsuario(authUser.id);
  if (error) {
    logger.error("[inbox-vista] updateUser falhou", { user_id: authUser.id, error: error.message });
    return { ok: false, erro: "falha" };
  }
  revalidatePath("/app/inbox");
  revalidatePath("/app/mi-dia");
  return { ok: true, vista: parsed.data };
}

/**
 * O que a tela desenha ao abrir: a escolha da pessoa, ou o padrão da empresa.
 * `interfaceDaEmpresa` é o `interface_settings` que a página já tem na mão.
 * Falha de leitura devolve o padrão da empresa — a tela nunca fica sem vista.
 */
export async function carregarVistaDoInbox(
  interfaceDaEmpresa: unknown,
): Promise<{ vista: Vista; empresa: VistaDaEmpresa }> {
  const empresa = lerVistaDaEmpresa(
    (interfaceDaEmpresa as { vistaDoInbox?: unknown } | null)?.vistaDoInbox,
  );
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error) {
    logger.warn("[inbox-vista] getUser falhou — usando o padrão da empresa", { error: error.message });
    return { vista: empresa.padrao, empresa };
  }
  return { vista: vistaDaPessoa(data.user?.user_metadata, empresa), empresa };
}
