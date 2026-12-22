import { notFound } from "next/navigation";

import { CabecalhoDaSubTela } from "@/components/settings/CabecalhoDaSubTela";
import { exigirProvaDeMfa, loadAuthUser, mfaEmDividaEstrita, resolveActiveOrg } from "@/lib/auth/server";
import { enderecoDaEstrelaPara } from "@/lib/branding/saida";
import { UpdatePanel } from "./_components/UpdatePanel";

export const metadata = { title: "Atualização do sistema" };
export const dynamic = "force-dynamic";

/**
 * Só o dono do servidor. Um `notFound()` em vez de uma tela de "sem permissão"
 * porque, para quem não é dono, esta página simplesmente não faz parte do
 * produto.
 */
export default async function Page() {
  const user = await loadAuthUser();
  if (!user?.is_platform_admin) notFound();
  // Os botões batem em `POST /api/v1/system/update`, que exige o código provado
  // nesta sessão (`requirePlatformAdminEscrita`); quem entrou pelo dispositivo
  // confiável vai a ele antes, como em Extensões e no Servidor MCP externo.
  if (!user.support) await exigirProvaDeMfa(mfaEmDividaEstrita);
  const activeOrg = await resolveActiveOrg(user);
  const enderecoDaEstrela = await enderecoDaEstrelaPara(true, activeOrg?.orgId ?? null);
  return (
    <>
      <div className="mx-auto w-full max-w-2xl px-6 pt-6">
        <CabecalhoDaSubTela idioma={user.idioma} />
      </div>
      <UpdatePanel enderecoDaEstrela={enderecoDaEstrela} />
    </>
  );
}
