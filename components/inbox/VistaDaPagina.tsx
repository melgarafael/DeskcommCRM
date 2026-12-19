import type { ReactNode } from "react";

import { carregarVistaDoInbox } from "@/app/actions/inbox/vistaDaPessoa";
import { resolveActiveOrg, requireAuth } from "@/lib/auth/server";

import { VistaProvider } from "./vista-context";

/**
 * Entrega a vista (simples/completa) a uma página de servidor: lê a escolha da
 * pessoa e o padrão da empresa e monta o provider. Sem organização ativa, ou se
 * a leitura falhar, os filhos saem na vista completa — o comportamento de sempre.
 */
export async function VistaDaPagina({ children }: { children: ReactNode }) {
  let dados: Awaited<ReturnType<typeof carregarVistaDoInbox>> | null = null;
  try {
    const user = await requireAuth();
    const org = await resolveActiveOrg(user);
    dados = await carregarVistaDoInbox(org?.interface_settings);
  } catch (erro) {
    // `requireAuth` redireciona lançando: o redirect precisa seguir adiante.
    if (typeof erro === "object" && erro !== null && "digest" in erro) throw erro;
  }
  if (!dados) return <>{children}</>;
  return (
    <VistaProvider inicial={dados.vista} empresa={dados.empresa}>
      {children}
    </VistaProvider>
  );
}
