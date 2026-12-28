import { createAdminClient } from "@/lib/supabase/admin";

import {
  disposicaoDaTela,
  layoutAplicavel,
  linhaBrutaDeLayout,
  type LayoutDeExtensao,
  type TelaDeLayout,
} from "./layout";

/**
 * Lê a disposição de extensão ATIVA da organização para UMA tela.
 *
 * Fica separado de `layout.ts` de propósito: `layout.ts` é contrato puro (só
 * `zod`) e roda no projeto `cercas`; este arquivo toca o cliente admin do
 * servidor e só é importado por páginas do `/app` — hoje a Inbox.
 *
 * A consulta é a MESMA do tema em `app/app/layout.tsx`
 * (`organization_extensions` ativos + manifesto do artefato vigente). Qualquer
 * erro vira `null`: a tela cai no padrão do produto em vez de quebrar por causa
 * de uma extensão.
 */
export async function lerLayoutDaExtensaoDaOrganizacao(
  orgId: string,
  tela: TelaDeLayout,
): Promise<LayoutDeExtensao | null> {
  try {
    const admin = createAdminClient();
    const resposta = await admin
      .from("organization_extensions")
      .select(
        "configuration," +
          "extension_installations!organization_extensions_installation_id_fkey(" +
          "extension_artifacts!extension_installations_artifact_id_fkey(manifest))",
      )
      .eq("organization_id", orgId)
      .eq("enabled", true)
      .limit(50);
    if (resposta.error) return null;
    const linhas = (resposta.data ?? [])
      .map(linhaBrutaDeLayout)
      .filter((linha): linha is NonNullable<typeof linha> => linha !== null);
    return disposicaoDaTela(layoutAplicavel(linhas), tela);
  } catch {
    return null;
  }
}
