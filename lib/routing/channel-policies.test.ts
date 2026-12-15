import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadChannelRoutingSettings } from "./channel-policies";

vi.mock("@/lib/users/nome-do-atendente", () => ({ nomesDosAtendentes: vi.fn(async () => new Map()) }));

const org = "30000000-0000-4000-8000-000000000001";
const canal = "30000000-0000-4000-8000-000000000002";
const ana = "30000000-0000-4000-8000-00000000000a";

// O PostgREST devolve SÓ as colunas pedidas no select: o dublê faz o mesmo, para
// que uma coluna esquecida no select apareça aqui como ausente (#5381).
function banco(tabelas: Record<string, Record<string, unknown>[]>): SupabaseClient {
  return {
    from(tabela: string) {
      let colunas: string[] = [];
      const q = {
        select(lista: string) { colunas = lista.split(",").map((c) => c.trim()); return q; },
        eq: () => q, is: () => q, in: () => q, order: () => q,
        then(resolve: (r: { data: Record<string, unknown>[]; error: null }) => unknown) {
          const data = (tabelas[tabela] ?? []).map((linha) => Object.fromEntries(colunas.map((c) => [c, linha[c]])));
          return Promise.resolve({ data, error: null }).then(resolve);
        },
      };
      return q;
    },
  } as unknown as SupabaseClient;
}

const base = {
  channel_sessions: [{ id: canal, display_name: "Loja", phone_number: "5511999999999" }],
  user_organizations: [{ user_id: ana }],
};

describe("loadChannelRoutingSettings (#5381)", () => {
  it("linha que sobrou do reset do gestor não é regra: o número usa a organização", async () => {
    const r = await loadChannelRoutingSettings(banco({ ...base,
      channel_routing_policies: [{ id: "p1", channel_session_id: canal, distribution_mode: null, default_assignee_user_id: null,
        ai_wait_minutes: 60, sector_id: "s1", has_manager_rule: false }],
      channel_routing_responsibles: [] }), org);
    expect(r.channels[0]).toMatchObject({ mode: "legacy_unconfigured", ai_wait_minutes: 60, sector_id: "s1" });
  });

  it("linha com regra de gestor e lista vazia continua restricted_empty", async () => {
    const r = await loadChannelRoutingSettings(banco({ ...base,
      channel_routing_policies: [{ id: "p1", channel_session_id: canal, has_manager_rule: true }],
      channel_routing_responsibles: [] }), org);
    expect(r.channels[0]?.mode).toBe("restricted_empty");
  });

  it("sem linha é o estado de fábrica", async () => {
    const r = await loadChannelRoutingSettings(banco({ ...base, channel_routing_policies: [], channel_routing_responsibles: [] }), org);
    expect(r.channels[0]?.mode).toBe("legacy_unconfigured");
  });
});
