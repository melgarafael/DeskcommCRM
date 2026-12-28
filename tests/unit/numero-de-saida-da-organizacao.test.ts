// @vitest-environment node
/**
 * A LIGAÇÃO SAI PELO NÚMERO (DID) DA ORGANIZAÇÃO — issue #6028, fatia 2.
 *
 * Defeito medido na `main`: o caller ID da ligação SIP é um só por INSTALAÇÃO
 * (`VOIP_DEFAULT_CALLER_ID`, `app/api/v1/calls/route.ts`), embora a organização
 * cadastre os próprios números em `phone_numbers`. Com dois DIDs, a ligação sai
 * sempre pelo número da instalação — e o número do corpo nunca pode ser aceito
 * como caller ID (seria spoofing): o id vem do corpo, o número sai do banco,
 * filtrado pela organização.
 *
 * ─── SABOTAGEM (prova no CI) ───────────────────────────────────────────────
 * - Tirar `&& n.is_active` de `numeroElegivel` (`lib/voip/numero-de-saida.ts`):
 *   "número inativo não vale" e "o inativo é recusado" caem.
 * - Ignorar a régua e usar `input.fromNumberId` direto como caller ID: "número
 *   de outra organização é recusado" cai (a ligação sai com número que não é
 *   dela) e a auditoria passa a registrar número alheio.
 * - Trocar o `if (!escolhido)` por cair no env: os dois casos de recusa caem
 *   para 201 e a linha em `voice_calls` é criada.
 * - Tirar a comparação com `troncoSalvoDaOrganizacao` na rota: "no tronco da
 *   instalação o pedido de número é recusado" cai para 201.
 * - Voltar `numerosDaOrganizacao` a devolver `[]` no erro: "falha ao ler os
 *   números é 500" cai para 422.
 * - Voltar `troncoSalvoDaOrganizacao` a devolver o texto de `endpoint_name`:
 *   "o nome do tronco é derivado da própria organização" cai (a ligação sai
 *   pelo tronco escrito na linha, não pelo da organização).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { originateCall } from "@/lib/voip/ariClient";
import { numeroElegivel, type NumeroDaOrganizacao } from "@/lib/voip/numero-de-saida";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn(), orgAtivaDaApi: vi.fn() }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  isServiceRoleConfigured: vi.fn(() => true),
}));
vi.mock("@/lib/voip/ariClient", () => ({ originateCall: vi.fn() }));

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OUTRA_ORG = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const USER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CHAMADA = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

/** Número ATIVO da organização — o escolhido dos casos felizes. */
const NUMERO_ATIVO = "11111111-1111-4111-8111-111111111111";
/** Mesma organização, DESLIGADO: aparece na lista, não pode ser caller ID. */
const NUMERO_INATIVO = "22222222-2222-4222-8222-222222222222";
/** Número que existe, mas é de OUTRA organização (não vem na lista filtrada). */
const NUMERO_DE_OUTRA_ORG = "33333333-3333-4333-8333-333333333333";

const AGENTE_DE_VOZ = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const AGENTES_DE_VOZ: Linha[] = [
  {
    id: AGENTE_DE_VOZ,
    organization_id: ORG,
    channel: "voice",
    is_active: true,
    paused_at: null,
    archived_at: null,
  },
];

const ENV_CALLER_ID = "+15550000123";

type Linha = Record<string, unknown>;

const NUMEROS: Linha[] = [
  {
    id: NUMERO_ATIVO,
    number: "+15550001111",
    label: "Comercial",
    is_active: true,
    organization_id: ORG,
  },
  {
    id: NUMERO_INATIVO,
    number: "+15550002222",
    label: "Antigo",
    is_active: false,
    organization_id: ORG,
  },
  {
    id: NUMERO_DE_OUTRA_ORG,
    number: "+15550003333",
    label: null,
    is_active: true,
    organization_id: OUTRA_ORG,
  },
];

function num(id: string, ativo = true): NumeroDaOrganizacao {
  return { id, number: `+1555000${id.slice(0, 4)}`, label: null, is_active: ativo };
}

/**
 * Cadeia de leitura que aplica os `eq` como o PostgREST aplica — inclusive o
 * `organization_id`, que é a única barreira contra ligar com número alheio
 * (a tela lê por RLS; aqui a régua é o filtro explícito).
 */
function cadeiaDeLeitura(dados: Linha[], filtros: Array<[string, unknown]>, falha = false) {
  let atuais = [...dados];
  const q: Record<string, unknown> = {
    select: () => q,
    eq: (col: string, val: unknown) => {
      filtros.push([col, val]);
      atuais = atuais.filter((r) => r[col] === val);
      return q;
    },
    order: () => q,
    then: (resolve: (v: unknown) => unknown) =>
      Promise.resolve(
        falha ? { data: null, error: { message: "falha simulada" } } : { data: atuais, error: null },
      ).then(resolve),
  };
  return q;
}

function clienteFalso(opcoes: {
  trunk: Linha | null;
  numeros: Linha[];
  falhaNaLeitura?: boolean;
  agentes?: Linha[];
  falhaNaLeituraDeAgente?: boolean;
}) {
  const inseridos: Linha[] = [];
  const atualizados: Linha[] = [];
  const filtrosDeNumero: Array<[string, unknown]> = [];
  const filtrosDeAgente: Array<[string, unknown]> = [];

  const from = (tabela: string) => {
    if (tabela === "voip_trunk_settings") {
      const q: Record<string, unknown> = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({ data: opcoes.trunk, error: null }),
      };
      return q;
    }
    if (tabela === "ai_agents") {
      let atuais = [...(opcoes.agentes ?? AGENTES_DE_VOZ)];
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (col: string, val: unknown) => {
          filtrosDeAgente.push([col, val]);
          atuais = atuais.filter((r) => r[col] === val);
          return q;
        },
        is: (col: string, val: unknown) => {
          filtrosDeAgente.push([col, val]);
          atuais = atuais.filter((r) => (r[col] ?? null) === val);
          return q;
        },
        limit: () => q,
        maybeSingle: async () =>
          opcoes.falhaNaLeituraDeAgente
            ? { data: null, error: { message: "falha simulada ao ler ai_agents" } }
            : { data: atuais[0] ?? null, error: null },
      };
      return q;
    }
    if (tabela === "phone_numbers") {
      return cadeiaDeLeitura(opcoes.numeros, filtrosDeNumero, opcoes.falhaNaLeitura);
    }
    if (tabela === "voice_calls") {
      return {
        insert: (linha: Linha) => {
          inseridos.push(linha);
          const q: Record<string, unknown> = {
            select: () => q,
            single: async () => ({ data: { id: CHAMADA, ...linha }, error: null }),
          };
          return q;
        },
        update: (patch: Linha) => {
          atualizados.push(patch);
          return { eq: async () => ({ error: null }) };
        },
      };
    }
    throw new Error(`tabela inesperada: ${tabela}`);
  };

  return { cliente: { from } as never, inseridos, atualizados, filtrosDeNumero, filtrosDeAgente };
}

function pedido(corpo: Linha) {
  return new Request("http://localhost/api/v1/calls", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(corpo),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("VOIP_DEFAULT_CALLER_ID", ENV_CALLER_ID);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: USER, idioma: "pt-BR" },
    org: { orgId: ORG, role: "manager" },
  } as never);
  vi.mocked(originateCall).mockResolvedValue({ id: "canal-ari" } as never);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("numeroElegivel", () => {
  it("sem pedido não escolhe número sozinho (quem decide é quem chama)", () => {
    expect(numeroElegivel([num(NUMERO_ATIVO)], undefined)).toBeNull();
    expect(numeroElegivel([num(NUMERO_ATIVO)], null)).toBeNull();
    expect(numeroElegivel([num(NUMERO_ATIVO)], "")).toBeNull();
  });

  it("número ativo da organização é o elegível", () => {
    expect(numeroElegivel([num(NUMERO_ATIVO)], NUMERO_ATIVO)?.id).toBe(NUMERO_ATIVO);
  });

  it("número desligado não vale, mesmo sendo da organização", () => {
    expect(numeroElegivel([num(NUMERO_INATIVO, false)], NUMERO_INATIVO)).toBeNull();
  });

  it("número fora da lista (de outra organização) não vale", () => {
    expect(numeroElegivel([num(NUMERO_ATIVO)], NUMERO_DE_OUTRA_ORG)).toBeNull();
  });
});

describe("POST /api/v1/calls — número de saída", () => {
  it("número ativo escolhido sai como caller ID e fica na auditoria", async () => {
    const f = clienteFalso({
      trunk: { endpoint_name: "PJSIP/trunk-da-org", is_active: true },
      numeros: NUMEROS,
    });
    vi.mocked(createClient).mockResolvedValue(f.cliente);
    const { POST } = await import("@/app/api/v1/calls/route");

    const res = await POST(
      pedido({ toNumber: "+15550009999", contactId: undefined, fromNumberId: NUMERO_ATIVO }) as never,
    );

    expect(res.status).toBe(201);
    expect(vi.mocked(originateCall)).toHaveBeenCalledWith(
      expect.objectContaining({ fromNumber: "+15550001111" }),
    );
    expect(vi.mocked(audit)).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "call.created",
        metadata: expect.objectContaining({ from_number_id: NUMERO_ATIVO }),
      }),
    );
    // A lista foi lida com o escopo da organização (nunca a instalação inteira).
    expect(f.filtrosDeNumero).toContainEqual(["organization_id", ORG]);
  });

  it("número desligado é recusado antes de criar a linha", async () => {
    const f = clienteFalso({
      trunk: { endpoint_name: "PJSIP/trunk-da-org", is_active: true },
      numeros: NUMEROS,
    });
    vi.mocked(createClient).mockResolvedValue(f.cliente);
    const { POST } = await import("@/app/api/v1/calls/route");

    const res = await POST(pedido({ toNumber: "+15550009999", fromNumberId: NUMERO_INATIVO }) as never);
    const corpo = (await res.json()) as { error: { code: string } };

    expect(res.status).toBe(422);
    expect(corpo.error.code).toBe("from_number_invalid");
    expect(f.inseridos).toHaveLength(0);
    expect(vi.mocked(originateCall)).not.toHaveBeenCalled();
  });

  it("número de outra organização é recusado e nada é originado", async () => {
    const f = clienteFalso({
      trunk: { endpoint_name: "PJSIP/trunk-da-org", is_active: true },
      numeros: NUMEROS,
    });
    vi.mocked(createClient).mockResolvedValue(f.cliente);
    const { POST } = await import("@/app/api/v1/calls/route");

    const res = await POST(
      pedido({ toNumber: "+15550009999", fromNumberId: NUMERO_DE_OUTRA_ORG }) as never,
    );
    const corpo = (await res.json()) as { error: { code: string } };

    expect(res.status).toBe(422);
    expect(corpo.error.code).toBe("from_number_invalid");
    expect(f.inseridos).toHaveLength(0);
    expect(vi.mocked(originateCall)).not.toHaveBeenCalled();
  });

  it("no tronco da instalação o pedido de número é recusado antes de criar a linha", async () => {
    vi.stubEnv("VOIP_TRUNK_ENDPOINT", "PJSIP/trunk-da-instalacao");
    const f = clienteFalso({ trunk: null, numeros: NUMEROS });
    vi.mocked(createClient).mockResolvedValue(f.cliente);
    const { POST } = await import("@/app/api/v1/calls/route");

    const res = await POST(pedido({ toNumber: "+15550009999", fromNumberId: NUMERO_ATIVO }) as never);
    const corpo = (await res.json()) as { error: { code: string } };

    expect(res.status).toBe(422);
    expect(corpo.error.code).toBe("from_number_requires_org_trunk");
    expect(f.inseridos).toHaveLength(0);
    expect(vi.mocked(originateCall)).not.toHaveBeenCalled();
  });

  it("controle: no tronco da instalação, sem pedido, sai pelo env como antes", async () => {
    vi.stubEnv("VOIP_TRUNK_ENDPOINT", "PJSIP/trunk-da-instalacao");
    const f = clienteFalso({ trunk: null, numeros: NUMEROS });
    vi.mocked(createClient).mockResolvedValue(f.cliente);
    const { POST } = await import("@/app/api/v1/calls/route");

    const res = await POST(pedido({ toNumber: "+15550009999" }) as never);

    expect(res.status).toBe(201);
    expect(vi.mocked(originateCall)).toHaveBeenCalledWith(
      expect.objectContaining({ fromNumber: ENV_CALLER_ID, trunkEndpoint: "PJSIP/trunk-da-instalacao" }),
    );
  });

  it("falha ao ler os números é 500, não 'número inválido', e nada é originado", async () => {
    const f = clienteFalso({
      trunk: { endpoint_name: "PJSIP/trunk-da-org", is_active: true },
      numeros: NUMEROS,
      falhaNaLeitura: true,
    });
    vi.mocked(createClient).mockResolvedValue(f.cliente);
    const { POST } = await import("@/app/api/v1/calls/route");

    const res = await POST(pedido({ toNumber: "+15550009999", fromNumberId: NUMERO_ATIVO }) as never);
    const corpo = (await res.json()) as { error: { code: string } };

    expect(res.status).toBe(500);
    expect(corpo.error.code).toBe("internal_error");
    expect(f.inseridos).toHaveLength(0);
    expect(vi.mocked(originateCall)).not.toHaveBeenCalled();
  });

  it("controle: sem escolha, continua saindo pelo env da instalação", async () => {
    const f = clienteFalso({
      trunk: { endpoint_name: "PJSIP/trunk-da-org", is_active: true },
      numeros: NUMEROS,
    });
    vi.mocked(createClient).mockResolvedValue(f.cliente);
    const { POST } = await import("@/app/api/v1/calls/route");

    const res = await POST(pedido({ toNumber: "+15550009999" }) as never);

    expect(res.status).toBe(201);
    expect(vi.mocked(originateCall)).toHaveBeenCalledWith(
      expect.objectContaining({ fromNumber: ENV_CALLER_ID }),
    );
    const chamada = vi.mocked(audit).mock.calls[0]?.[0] as { metadata: Linha } | undefined;
    expect(chamada?.metadata).not.toHaveProperty("from_number_id");
    // Sem pedido não se lê a tabela de números: o caminho de hoje não paga consulta nova.
    expect(f.filtrosDeNumero).toHaveLength(0);
  });
});

describe("POST /api/v1/calls — agente de voz elegível", () => {
  it("sem agente de voz elegível recusa 422, sem criar linha e sem originar", async () => {
    const f = clienteFalso({
      trunk: { endpoint_name: "PJSIP/trunk-da-org", is_active: true },
      numeros: NUMEROS,
      agentes: [
        // pausado, desligado, arquivado, de outro canal e de outra organização não contam.
        {
          id: "pausado",
          organization_id: ORG,
          channel: "voice",
          is_active: true,
          paused_at: "2026-12-01T12:00:00.000Z",
          archived_at: null,
        },
        {
          id: "desligado",
          organization_id: ORG,
          channel: "voice",
          is_active: false,
          paused_at: null,
          archived_at: null,
        },
        {
          id: "arquivado",
          organization_id: ORG,
          channel: "voice",
          is_active: true,
          paused_at: null,
          archived_at: "2026-01-01",
        },
        {
          id: "whatsapp",
          organization_id: ORG,
          channel: "whatsapp",
          is_active: true,
          paused_at: null,
          archived_at: null,
        },
        {
          id: "outra-org",
          organization_id: OUTRA_ORG,
          channel: "voice",
          is_active: true,
          paused_at: null,
          archived_at: null,
        },
      ],
    });
    vi.mocked(createClient).mockResolvedValue(f.cliente);
    const { POST } = await import("@/app/api/v1/calls/route");

    const res = await POST(pedido({ toNumber: "+15550009999" }) as never);
    const corpo = (await res.json()) as { error: { code: string; message: string } };

    expect(res.status).toBe(422);
    expect(corpo.error.code).toBe("sem_agente_de_voz");
    expect(corpo.error.message).toMatch(/agente de voz/i);
    expect(f.inseridos).toHaveLength(0);
    expect(vi.mocked(originateCall)).not.toHaveBeenCalled();
    expect(f.filtrosDeAgente).toContainEqual(["organization_id", ORG]);
  });

  it("erro ao ler os agentes devolve 500, não 'sem agente', sem criar linha e sem originar", async () => {
    const f = clienteFalso({
      trunk: { endpoint_name: "PJSIP/trunk-da-org", is_active: true },
      numeros: NUMEROS,
      falhaNaLeituraDeAgente: true,
    });
    vi.mocked(createClient).mockResolvedValue(f.cliente);
    const { POST } = await import("@/app/api/v1/calls/route");

    const res = await POST(pedido({ toNumber: "+15550009999" }) as never);
    const corpo = (await res.json()) as { error: { code: string } };

    expect(res.status).toBe(500);
    expect(corpo.error.code).toBe("internal_error");
    expect(f.inseridos).toHaveLength(0);
    expect(vi.mocked(originateCall)).not.toHaveBeenCalled();
  });

  it("com agente de voz elegível segue 201 e origina como antes", async () => {
    const f = clienteFalso({
      trunk: { endpoint_name: "PJSIP/trunk-da-org", is_active: true },
      numeros: NUMEROS,
    });
    vi.mocked(createClient).mockResolvedValue(f.cliente);
    const { POST } = await import("@/app/api/v1/calls/route");

    const res = await POST(pedido({ toNumber: "+15550009999" }) as never);

    expect(res.status).toBe(201);
    expect(f.inseridos).toHaveLength(1);
    expect(vi.mocked(originateCall)).toHaveBeenCalledWith(
      expect.objectContaining({ toNumber: "+15550009999", fromNumber: ENV_CALLER_ID }),
    );
  });
});

describe("POST /api/v1/calls — tronco da organização", () => {
  const TRONCO_DA_ORG = `org-${ORG}-trunk-endpoint`;

  it("o nome do tronco é derivado da própria organização, não do texto salvo na linha", async () => {
    const f = clienteFalso({
      trunk: { endpoint_name: `org-${OUTRA_ORG}-trunk-endpoint`, is_active: true },
      numeros: NUMEROS,
    });
    vi.mocked(createClient).mockResolvedValue(f.cliente);
    const { POST } = await import("@/app/api/v1/calls/route");

    const res = await POST(pedido({ toNumber: "+15550009999" }) as never);

    expect(res.status).toBe(201);
    expect(vi.mocked(originateCall)).toHaveBeenCalledWith(
      expect.objectContaining({ trunkEndpoint: TRONCO_DA_ORG }),
    );
  });

  it("controle: com o nome salvo pela tela, a ligação sai pelo mesmo tronco de sempre", async () => {
    const f = clienteFalso({
      trunk: { endpoint_name: TRONCO_DA_ORG, is_active: true },
      numeros: NUMEROS,
    });
    vi.mocked(createClient).mockResolvedValue(f.cliente);
    const { POST } = await import("@/app/api/v1/calls/route");

    const res = await POST(pedido({ toNumber: "+15550009999" }) as never);

    expect(res.status).toBe(201);
    expect(vi.mocked(originateCall)).toHaveBeenCalledWith(
      expect.objectContaining({ trunkEndpoint: TRONCO_DA_ORG }),
    );
  });
});
