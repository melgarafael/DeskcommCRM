/**
 * A gravação de `settings.memoria_da_ia.aprovar_anotacoes_do_agente`: só o
 * administrador da empresa com sessão grava, o resto do jsonb fica, a escrita que
 * chegou no meio é preservada e a troca audita com o anterior e o novo.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { aprovarAnotacoesDoAgente } from "@/lib/schemas/settings";
import { criarClienteAdminFalso } from "@/tests/unit/helpers/cliente-admin-falso";

const mocks = vi.hoisted(() => ({
  audit: vi.fn(),
  loadAuthUser: vi.fn(),
  resolveActiveOrg: vi.fn(),
  mfaEmDivida: vi.fn(),
  createAdminClient: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: mocks.loadAuthUser,
  resolveActiveOrg: mocks.resolveActiveOrg,
  mfaEmDivida: mocks.mfaEmDivida,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdminClient }));

import { definirAprovacaoDasAnotacoes } from "./definirAprovacaoDasAnotacoes";

const USER = { id: "00000000-0000-4000-8000-000000000001", support: null };
const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA = "22222222-2222-4222-8222-222222222222";
const BASE = { security: { mfa_required: true }, memoria_da_ia: { limite_do_aviso_tokens: 800 } };

type Linha = { id: string; settings: Record<string, unknown>; updated_at: string };
let banco: ReturnType<typeof criarClienteAdminFalso>;
const linha = (id = ORG) => banco.linhas.organizations!.find((l) => l.id === id) as unknown as Linha;

/** `entre` roda logo depois de cada leitura: é a outra gravação que chega no meio. */
function montar(settings: Record<string, unknown> = BASE, entre?: () => void) {
  banco = criarClienteAdminFalso({
    orgDona: ORG,
    linhas: {
      organizations: [
        { id: ORG, settings: structuredClone(settings), updated_at: "t0" },
        { id: OUTRA, settings: structuredClone(settings), updated_at: "t0" },
      ],
    },
  });
  const real = banco.cliente as unknown as { from: (t: string) => Record<string, unknown> };
  mocks.createAdminClient.mockReturnValue({
    from(tabela: string) {
      const cadeia = real.from(tabela) as { maybeSingle: () => PromiseLike<unknown> };
      const original = cadeia.maybeSingle.bind(cadeia);
      cadeia.maybeSingle = () =>
        Promise.resolve(original()).then((r) => {
          const foto = structuredClone(r);
          entre?.();
          return foto;
        });
      return cadeia;
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  montar();
  mocks.loadAuthUser.mockResolvedValue(USER);
  mocks.resolveActiveOrg.mockResolvedValue({ orgId: ORG, role: "admin" });
  mocks.mfaEmDivida.mockResolvedValue(false);
});

describe("aprovarAnotacoesDoAgente — a leitura", () => {
  it("ausente ou de outro tipo é ligada; só o booleano false desliga", () => {
    for (const settings of [
      null,
      undefined,
      "x",
      {},
      { memoria_da_ia: null },
      { memoria_da_ia: "x" },
      { memoria_da_ia: { aprovar_anotacoes_do_agente: "false" } },
      { memoria_da_ia: { aprovar_anotacoes_do_agente: 0 } },
      { memoria_da_ia: { aprovar_anotacoes_do_agente: null } },
      { memoria_da_ia: { aprovar_anotacoes_do_agente: true } },
    ]) {
      expect(aprovarAnotacoesDoAgente(settings)).toBe(true);
    }
    expect(aprovarAnotacoesDoAgente({ memoria_da_ia: { aprovar_anotacoes_do_agente: false } })).toBe(false);
  });
});

describe("definirAprovacaoDasAnotacoes", () => {
  it("desligar grava só na empresa da sessão, preserva o resto e audita", async () => {
    expect(await definirAprovacaoDasAnotacoes(false)).toEqual({ ok: true, ligada: false, mudou: true });
    expect(linha().settings).toEqual({
      security: { mfa_required: true },
      memoria_da_ia: { limite_do_aviso_tokens: 800, aprovar_anotacoes_do_agente: false },
    });
    expect(linha(OUTRA).settings).toEqual(BASE);
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.audit).toHaveBeenCalledWith({
      action: "ai.org_memory_note_approval_updated",
      actorUserId: USER.id,
      organizationId: ORG,
      resourceType: "organization",
      resourceId: ORG,
      metadata: { anterior: true, novo: false },
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/app/ai/memory");
  });

  it("religar grava e audita; regravar o estado em vigor não escreve nem audita", async () => {
    expect(await definirAprovacaoDasAnotacoes(true)).toEqual({ ok: true, ligada: true, mudou: false });
    expect(linha().settings).toEqual(BASE);
    expect(mocks.audit).not.toHaveBeenCalled();

    montar({ memoria_da_ia: { aprovar_anotacoes_do_agente: false } });
    expect(await definirAprovacaoDasAnotacoes(true)).toEqual({ ok: true, ligada: true, mudou: true });
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { anterior: false, novo: true } }),
    );
  });

  it("outra opção gravada no meio é preservada", async () => {
    let vezes = 0;
    montar(BASE, () => {
      if (vezes++ > 0) return;
      linha().settings = { ...BASE, crm: { cliente_pela_venda: true } };
      linha().updated_at = "t1";
    });
    expect(await definirAprovacaoDasAnotacoes(false)).toEqual({ ok: true, ligada: false, mudou: true });
    expect(linha().settings).toMatchObject({
      crm: { cliente_pela_venda: true },
      memoria_da_ia: { aprovar_anotacoes_do_agente: false },
    });
  });

  it("sem conseguir gravar sobre a linha lida, diz que falhou e não audita", async () => {
    let n = 0;
    montar(BASE, () => {
      linha().updated_at = `mudou-${n++}`;
    });
    expect(await definirAprovacaoDasAnotacoes(false)).toEqual({ ok: false, erro: "falha" });
    expect(linha().settings).toEqual(BASE);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it.each(["viewer", "agent", "manager"])("%s é recusado", async (role) => {
    mocks.resolveActiveOrg.mockResolvedValue({ orgId: ORG, role });
    expect(await definirAprovacaoDasAnotacoes(false)).toEqual({ ok: false, erro: "sem_permissao" });
    expect(mocks.createAdminClient).not.toHaveBeenCalled();
  });

  it("sem sessão, sem empresa, sem o segundo fator ou com valor de outro tipo é recusado", async () => {
    mocks.loadAuthUser.mockResolvedValueOnce(null);
    expect(await definirAprovacaoDasAnotacoes(false)).toEqual({ ok: false, erro: "sessao" });
    mocks.resolveActiveOrg.mockResolvedValueOnce(null);
    expect(await definirAprovacaoDasAnotacoes(false)).toEqual({ ok: false, erro: "sem_empresa" });
    mocks.mfaEmDivida.mockResolvedValueOnce(true);
    expect(await definirAprovacaoDasAnotacoes(false)).toEqual({ ok: false, erro: "mfa" });
    expect(await definirAprovacaoDasAnotacoes("false" as never)).toEqual({ ok: false, erro: "invalido" });
    expect(mocks.createAdminClient).not.toHaveBeenCalled();
  });

  it("acompanhamento somente leitura é recusado", async () => {
    mocks.loadAuthUser.mockResolvedValue({
      ...USER,
      support: { status: "active", access_mode: "support_readonly", organization_id: ORG },
    });
    expect(await definirAprovacaoDasAnotacoes(false)).toEqual({ ok: false, erro: "somente_leitura" });
    expect(mocks.createAdminClient).not.toHaveBeenCalled();
  });
});
