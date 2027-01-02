/**
 * `gatilhoSemNegocio` decide se a tela oferece "Dono do negócio" (#7581), e
 * quem sabe se há negócio é o `buildContext` do motor. Aqui os dois são
 * comparados em TODOS os gatilhos, com um banco que sempre tem o que devolver:
 * gatilho novo, ou gatilho que passe a trazer negócio, reprova aqui.
 */
import { describe, expect, it } from "vitest";

import { buildContext } from "@/lib/automation/engine";
import type { EventRow } from "@/lib/event-log/dispatcher";
import { ENTIDADE_ESPERADA_POR_GATILHO, TRIGGER_EVENTS, gatilhoSemNegocio } from "@/lib/schemas/webhooks";

const LINHA = { id: "linha-1", contact_id: "contato-1", lead_id: "negocio-1", organization_id: "org-1" };

/** Toda leitura de uma linha acha; toda leitura de lista vem vazia. */
function bancoQueSempreAcha() {
  const cadeia: unknown = new Proxy(
    {},
    {
      get(_alvo, prop) {
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: { ...LINHA }, error: null });
        if (prop === "then") return (ok: (v: unknown) => unknown) => ok({ data: [], error: null });
        return () => cadeia;
      },
    },
  );
  return { from: () => cadeia, rpc: async () => ({ data: null, error: null }) } as never;
}

describe("gatilho sem negócio: a tela e o motor concordam", () => {
  it.each(TRIGGER_EVENTS.map((g) => [g] as const))("%s", async (gatilho) => {
    const contexto = await buildContext(bancoQueSempreAcha(), {
      id: "evento-1",
      organization_id: "org-1",
      event_type: gatilho,
      entity_kind: ENTIDADE_ESPERADA_POR_GATILHO[gatilho],
      entity_id: "linha-1",
      payload: { contact_id: "contato-1", lead_id: "negocio-1", recebimento_id: "cobranca-1" },
    } as unknown as EventRow);
    expect(gatilhoSemNegocio(gatilho)).toBe(contexto.lead === undefined);
  });

  it("gatilho ainda não escolhido ou desconhecido não conta como sem negócio", () => {
    expect(gatilhoSemNegocio("")).toBe(false);
    expect(gatilhoSemNegocio(undefined)).toBe(false);
    expect(gatilhoSemNegocio("nao.existe")).toBe(false);
  });
});
