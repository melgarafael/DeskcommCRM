import { redirect } from "next/navigation";

import { loadOnboardingState } from "@/app/actions/onboarding/_shared";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { escolherBlueprintPorTexto } from "@/lib/onboarding/blueprint-de-configuracao";
import { BlueprintClient } from "./_client";

export const dynamic = "force-dynamic";

/**
 * O passo OPCIONAL "configuração pronta" (issue #1941, primeira fatia).
 *
 * Fica FORA de `PASSOS` de propósito: quem não clicar não ganha etapa nova,
 * nem no indicador nem no resumo final. A página só LÊ o estado e escolhe o
 * catálogo pelo que o dono contou no primeiro passo; a gravação acontece
 * apenas na action, depois do clique de aplicar.
 */
export default async function ConfiguracaoPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/login");
  const idioma = user.idioma;

  const { state } = await loadOnboardingState(activeOrg.orgId);
  const negocio = `${state.welcome?.display_name ?? activeOrg.name} ${state.welcome?.o_que_faz ?? ""}`;
  const sugerido = escolherBlueprintPorTexto(negocio);

  return (
    <div className="space-y-6">
      <header>
        <h2 className="text-2xl font-semibold tracking-tight">
          {traduzir("Uma configuração pronta para o seu negócio", idioma)}
        </h2>
        <p className="text-sm text-muted-foreground">
          {traduzir(
            "Separamos algumas respostas rápidas para o WhatsApp de acordo com o seu negócio. Revise, ajuste e só aplique o que fizer sentido.",
            idioma,
          )}
        </p>
      </header>
      <BlueprintClient
        inicial={{
          id: sugerido.id,
          comoSeApresenta: sugerido.comoSeApresenta,
          respostas: sugerido.respostas.map((r) => ({ ...r })),
        }}
      />
    </div>
  );
}
