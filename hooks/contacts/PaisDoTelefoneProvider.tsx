"use client";
/**
 * O país padrão dos telefones da organização, com contexto PRÓPRIO.
 *
 * É o que o campo de telefone (`PhoneInput`) abre escolhido e com que lê um
 * número SEM DDI (`organizations.default_phone_country`). NÃO é o país legal da
 * organização (`organizations.country`, o do documento e da lei).
 *
 * ─── Por que não mora no `AuthProvider` ────────────────────────────────────
 *
 * Mesma razão do idioma (`lib/i18n/IdiomaProvider.tsx`): dezenas de testes fazem
 * `vi.mock("@/hooks/auth/AuthProvider", …)` com a lista de exports que a tela
 * usa, e um hook novo ali quebraria todos eles por causa de um ROTULO de país.
 * Aqui, quem renderiza fora do provider — num teste, no onboarding — lê o
 * Brasil, que é o comportamento de antes desta coluna existir. O `AuthProvider`
 * só ALIMENTA este contexto, com o que o servidor já trouxe junto da
 * organização ativa.
 */
import { createContext, useContext, type ReactNode } from "react";

import { type CodigoDoPais, resolverPaisPadraoDoTelefone } from "@/lib/channels/phone-variants";

const Ctx = createContext<CodigoDoPais>(resolverPaisPadraoDoTelefone());

export function PaisDoTelefoneProvider({
  pais,
  children,
}: {
  /** `organizations.default_phone_country`; nulo, vazio ou desconhecido = Brasil. */
  pais: string | null | undefined;
  children: ReactNode;
}) {
  return <Ctx.Provider value={resolverPaisPadraoDoTelefone(pais)}>{children}</Ctx.Provider>;
}

/** O país padrão do telefone da organização ativa. Já RESOLVIDO: nunca `null`. */
export function usePaisPadraoDoTelefone(): CodigoDoPais {
  return useContext(Ctx);
}
