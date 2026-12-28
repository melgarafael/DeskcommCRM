import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { PROVEDOR } from "@/lib/loja-integrada/config";
import { YAMPI_PROVIDER } from "@/lib/yampi/config";
import { type Sessao, telasDaSessao } from "./acesso";
const lojas = { nuvemshop: "nuvemshop", loja_integrada: PROVEDOR, yampi: YAMPI_PROVIDER };
export async function situacaoDaLoja(c: Sessao, area: keyof typeof lojas) {
  const tela = "/app/integrations/" + area.replace("_", "-");
  try {
    const telas = await telasDaSessao(c, true);
    if (!telas.has(tela)) return { area, estado: "sem_acesso_ou_modulo" };
    const { data, error } = await createAdminClient()
      .from("tenant_integrations")
      .select("status,last_sync_at")
      .eq("organization_id", c.org)
      .eq("provider", lojas[area])
      .maybeSingle();
    if (error) return { area, estado: "consulta_indisponivel" };
    return {
      area,
      tela,
      estado: "consultado",
      cadastrada: !!data,
      status:
        data &&
        [
          "active",
          "connected",
          "disconnected",
          "pending",
          "inactive",
          "error",
          "revoked",
          "paused",
        ].includes(data.status)
          ? data.status
          : null,
      sincronizacao_registrada: !!data?.last_sync_at,
    };
  } catch {
    return { area, estado: "consulta_indisponivel" };
  }
}
