import { redirect } from "next/navigation";

import { CabecalhoDaSubTela } from "@/components/settings/CabecalhoDaSubTela";
import { RamaisDaEquipe } from "@/components/voice/ramal/RamaisDaEquipe";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { createClient } from "@/lib/supabase/server";
import { ramaisDisponiveis } from "@/lib/voip/ramais/modulo";
import { TrunkSettingsClient, type TrunkSettingsRow } from "./_client";

export const dynamic = "force-dynamic";

const SAFE_COLUMNS =
  "organization_id, host, port, username, password_last4, from_domain, endpoint_name, is_active, updated_by, created_at, updated_at";

export default async function TrunkSettingsPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (ROLE_RANK[activeOrg.role] < ROLE_RANK.manager) {
    redirect("/403");
  }
  const idioma = user.idioma;

  const supabase = await createClient();
  const { data } = await supabase
    .from("voip_trunk_settings_safe")
    .select(SAFE_COLUMNS)
    .eq("organization_id", activeOrg.orgId)
    .maybeSingle();

  const canWrite = ROLE_RANK[activeOrg.role] >= ROLE_RANK.admin;

  const comRamais = await ramaisDisponiveis(activeOrg.orgId);

  return (
    <div className="flex h-full flex-col gap-6 p-6">
      <CabecalhoDaSubTela titulo={traduzir("Trunk SIP", idioma)} idioma={idioma}>
        <p className="text-sm text-muted-foreground">
          {traduzir(
            "Credenciais de registro do seu provedor SIP (Asterisk/AudioSocket). Depois de salvar, aplique o bloco abaixo em",
            idioma,
          )}{" "}
          <code>asterisk/pjsip.conf</code>{" "}
          {traduzir("na VPS — a aplicação ainda é manual.", idioma)}
        </p>
      </CabecalhoDaSubTela>
      <TrunkSettingsClient initialData={(data as TrunkSettingsRow | null) ?? null} canWrite={canWrite} />
      {comRamais ? <RamaisDaEquipe podeEditar={canWrite} /> : null}
    </div>
  );
}
