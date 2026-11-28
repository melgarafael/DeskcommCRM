import "server-only";

import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

/** Falha fechada: leitura indisponível equivale a módulo não instalado. */
export async function studioInstalado(): Promise<boolean> {
  return moduloLigado(createAdminClient(), "studio");
}
