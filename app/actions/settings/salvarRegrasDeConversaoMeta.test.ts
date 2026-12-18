/**
 * #5391 — a ação que grava a regra da Meta ACEITA os identificadores do
 * contato e RECUSA o nome que a Meta não conhece.
 *
 * Os modos de falha que este arquivo vigia:
 *  - escolher e-mail ou IP na tela e o campo não chegar ao banco (o evento
 *    continuaria saindo só com o telefone, e ninguém saberia);
 *  - nome errado ser aceito calado (`email` em vez de `em`) — o evento sairia
 *    sem o dado, sem erro;
 *  - a regra que ninguém tocou perder campo: o padrão tem de continuar sendo
 *    o payload de hoje — `["ph","fbc","fbp"]` na Meta (CR do #5484);
 *  - a regra desligada apagar a escolha feita antes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  admin: vi.fn(),
  upsert: vi.fn(),
  update: vi.fn(),
  audit: vi.fn(),
  pode: vi.fn(),
}));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => ({ id: "ator" }),
  resolveActiveOrg: async () => ({ orgId: "org-sessao" }),
  mfaEmDivida: async () => false,
}));
vi.mock("@/lib/auth/pode-administrar-empresa", () => ({ podeAdministrarEmpresa: mocks.pode }));
vi.mock("@/lib/impersonate/support", () => ({ supportWriteError: () => null }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.admin }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/http/ip-do-cliente", () => ({ ipDoCliente: () => null }));

import {
  ERRO_IDENTIFICADOR_DESCONHECIDO,
  ERRO_IDENTIFICADORES_NAO_E_LISTA,
} from "@/lib/conversoes/identificadores-da-conversao";

import { salvarRegrasDeConversaoMeta } from "./salvarRegrasDeConversaoMeta";

const stage = "11111111-1111-4111-8111-111111111111";
const outra = "22222222-2222-4222-8222-222222222222";
const regra = { stage_id: stage, enabled: true, meta_event: "QualifiedLead" as const };

let existentes: Array<Record<string, unknown>>;

beforeEach(() => {
  vi.clearAllMocks();
  existentes = [
    {
      stage_id: stage,
      event_name: `MetaEtapa:${stage}`,
      identificadores: ["ph", "em"],
    },
  ];
  mocks.pode.mockReturnValue(true);
  mocks.upsert.mockResolvedValue({ error: null });
  mocks.update.mockResolvedValue({ error: null });
  mocks.admin.mockReturnValue({
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        in: () => Promise.resolve({ data: [{ id: stage }, { id: outra }], error: null }),
        then: (resolve: (v: unknown) => unknown) =>
          Promise.resolve({ data: existentes, error: null }).then(resolve),
        upsert: mocks.upsert,
        update: (v: unknown) => {
          mocks.update(v);
          return q;
        },
      };
      return q;
    },
  });
});

describe("identificadores da conversão da Meta na gravação da regra", () => {
  it("grava cada identificador escolhido para a etapa", async () => {
    expect(
      await salvarRegrasDeConversaoMeta([
        { ...regra, identificadores: ["ph", "em", "fn", "ln", "client_ip_address", "fbc"] },
        { ...regra, stage_id: outra, identificadores: ["em"] },
      ]),
    ).toEqual({ ok: true });
    expect(mocks.upsert).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          stage_id: stage,
          identificadores: ["ph", "em", "fn", "ln", "client_ip_address", "fbc"],
        }),
        expect.objectContaining({ stage_id: outra, identificadores: ["em"] }),
      ],
      { onConflict: "organization_id,stage_id" },
    );
  });

  it("sem escolha, grava o payload de hoje (telefone + cookies da página) e preserva o que já estava", async () => {
    await salvarRegrasDeConversaoMeta([regra, { ...regra, stage_id: outra }]);
    expect(mocks.upsert).toHaveBeenCalledWith(
      [
        // Já existia com ["ph","em"]: regra que ninguém tocou não perde a escolha.
        expect.objectContaining({ stage_id: stage, identificadores: ["ph", "em"] }),
        // Nunca existiu: nasce no padrão = o payload de hoje (telefone +
        // cookies da página). Default mais pobre que isso e a regra nova já
        // nasce pedindo menos do que o transporte manda (CR do #5484).
        expect.objectContaining({ stage_id: outra, identificadores: ["ph", "fbc", "fbp"] }),
      ],
      expect.anything(),
    );
  });

  it("recusa nome que a Meta não conhece, com o valor à vista e sem tocar no banco", async () => {
    const resultado = await salvarRegrasDeConversaoMeta([
      { ...regra, identificadores: ["ph", "email"] },
    ]);
    expect(resultado).toMatchObject({
      ok: false,
      error: "identificador_invalido",
      details: {
        stage_id: stage,
        motivo: "valor_desconhecido",
        invalidos: ["email"],
        message: ERRO_IDENTIFICADOR_DESCONHECIDO,
      },
    });
    expect(mocks.admin).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("recusa lista que não é lista, em vez de gravar vazio", async () => {
    const resultado = await salvarRegrasDeConversaoMeta([
      { ...regra, identificadores: "em" as unknown as string[] },
    ]);
    expect(resultado).toMatchObject({
      ok: false,
      error: "identificador_invalido",
      details: { motivo: "nao_e_lista", message: ERRO_IDENTIFICADORES_NAO_E_LISTA },
    });
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("desligar a regra não apaga a escolha: a linha preserva a lista gravada", async () => {
    await salvarRegrasDeConversaoMeta([{ ...regra, enabled: false }]);
    expect(mocks.upsert).toHaveBeenCalledWith(
      [expect.objectContaining({ enabled: false, identificadores: ["ph", "em"] })],
      expect.anything(),
    );
  });
});

describe("evento da página na gravação da regra da Meta (#5190, P8)", () => {
  it("grava meta_event_da_pagina='Lead' e registra o campo na auditoria", async () => {
    const resultado = await salvarRegrasDeConversaoMeta([
      { ...regra, meta_event_da_pagina: "Lead" },
    ]);
    expect(resultado).toEqual({ ok: true });
    expect(mocks.upsert).toHaveBeenCalledWith(
      [expect.objectContaining({ stage_id: stage, meta_event_da_pagina: "Lead" })],
      { onConflict: "organization_id,stage_id" },
    );
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "meta_ads_conversion_rules.updated",
        metadata: expect.objectContaining({
          meta_event_da_pagina: { [stage]: "Lead" },
        }),
      }),
    );
  });

  it("campo ausente preserva o valor gravado; null limpa explicitamente", async () => {
    existentes = [
      {
        stage_id: stage,
        event_name: `MetaEtapa:${stage}`,
        meta_event_da_pagina: "Lead",
        identificadores: ["ph", "em"],
      },
      {
        stage_id: outra,
        event_name: `MetaEtapa:${outra}`,
        meta_event_da_pagina: "Lead",
        identificadores: ["ph"],
      },
    ];

    const resultado = await salvarRegrasDeConversaoMeta([
      // Ausente em `stage` → preserva "Lead".
      regra,
      // `null` explícito em `outra` → limpa para null.
      { ...regra, stage_id: outra, meta_event_da_pagina: null },
    ]);

    expect(resultado).toEqual({ ok: true });
    expect(mocks.upsert).toHaveBeenCalledWith(
      [
        expect.objectContaining({ stage_id: stage, meta_event_da_pagina: "Lead" }),
        expect.objectContaining({ stage_id: outra, meta_event_da_pagina: null }),
      ],
      { onConflict: "organization_id,stage_id" },
    );
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          meta_event_da_pagina: { [stage]: "Lead", [outra]: null },
        }),
      }),
    );
  });

  it.each(["Purchase", "LeadSubmitted", "Comprou", ""])(
    "recusa meta_event_da_pagina=%s com validation_failed antes de qualquer escrita",
    async (invalido) => {
      const resultado = await salvarRegrasDeConversaoMeta([
        {
          ...regra,
          meta_event_da_pagina: invalido as unknown as "Lead",
        },
      ]);
      expect(resultado).toMatchObject({ ok: false, error: "validation_failed" });
      expect(mocks.admin).not.toHaveBeenCalled();
      expect(mocks.upsert).not.toHaveBeenCalled();
      expect(mocks.audit).not.toHaveBeenCalled();
    },
  );
});
