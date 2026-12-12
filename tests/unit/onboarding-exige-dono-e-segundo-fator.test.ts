/**
 * O ONBOARDING É ESCRITA DE DONO: PAPEL E SEGUNDO FATOR ANTES DA PRIMEIRA GRAVAÇÃO.
 *
 * ─── O que este arquivo mede ───────────────────────────────────────────────
 * `requireOnboardingCtx` habilita tudo o que o wizard faz pelo CLIENT DE
 * SERVIÇO: convidar gente com papel, publicar o agente padrão, trocar o quadro
 * do funil, gravar a memória da empresa. O layout do onboarding decide o que a
 * TELA mostra — e Server Action é endpoint, então quem forja o POST não passa
 * por layout nenhum.
 *
 * Por isso o contexto passou a cobrar as três coisas que as outras actions de
 * administração já cobravam: `admin`, `mfaEmDivida()` e uma organização que
 * ainda ESTÁ no wizard (`onboarded_at` nulo). O caso que mais importa é o
 * primeiro: sem ele, um `viewer` emitia convite de `admin` e virava dono.
 *
 * O que NÃO é medido aqui: o layout real (mock de `redirect`), a emissão do
 * convite em si (coberta em `convites-*`) e a tela de MFA.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";

const mundo = vi.hoisted(() => ({
  user: null as unknown,
  /** O que `resolveActiveOrg` devolve para a org ativa. */
  ativa: null as unknown,
  mfaEmDivida: false as unknown as boolean,
  /** `onboarded_at` da organização que o banco devolver. */
  onboardedAt: null as string | null,
}));

vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => mundo.user,
  resolveActiveOrg: async () => mundo.ativa,
  mfaEmDivida: async () => mundo.mfaEmDivida,
}));
vi.mock("@/lib/organizacao/operante", () => ({ ehOperante: () => true }));
vi.mock("@/lib/auth/cache-curto", () => ({ invalidarOrg: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (destino: string) => {
    throw new Error(`NEXT_REDIRECT:${destino}`);
  },
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { onboarding_state: {}, onboarded_at: mundo.onboardedAt },
            error: null,
          }),
        }),
      }),
    }),
  }),
}));

function usuario(role: string, support: unknown = null) {
  return {
    id: USER,
    email: "dono@example.com",
    full_name: "Dono",
    support,
    organizations: [
      { organization_id: ORG, organization_name: "Org", role, org_status: "active" },
    ],
  };
}

beforeEach(() => {
  mundo.user = usuario("admin");
  mundo.ativa = { orgId: ORG, name: "Org", role: "admin", org_status: "active" };
  mundo.mfaEmDivida = false;
  mundo.onboardedAt = null;
});

describe("requireOnboardingCtx — quem pode seguir", () => {
  it("admin, sem fator pendente, com o wizard aberto → devolve o contexto", async () => {
    const { requireOnboardingCtx } = await import("@/app/actions/onboarding/_shared");
    const ctx = await requireOnboardingCtx();
    expect(ctx).toMatchObject({ orgId: ORG, role: "admin" });
  });

  it("⭐ viewer é RECUSADO — é o caminho do convite de admin para si mesmo", async () => {
    mundo.user = usuario("viewer");
    mundo.ativa = { orgId: ORG, name: "Org", role: "viewer", org_status: "active" };
    const { requireOnboardingCtx, OnboardingError } = await import("@/app/actions/onboarding/_shared");

    await expect(requireOnboardingCtx()).rejects.toBeInstanceOf(OnboardingError);
    await expect(requireOnboardingCtx()).rejects.toMatchObject({ code: "forbidden" });
  });

  it("manager também é recusado (o passo é do dono, não do time)", async () => {
    mundo.user = usuario("manager");
    mundo.ativa = { orgId: ORG, name: "Org", role: "manager", org_status: "active" };
    const { requireOnboardingCtx } = await import("@/app/actions/onboarding/_shared");
    await expect(requireOnboardingCtx()).rejects.toMatchObject({ code: "forbidden" });
  });

  it("⭐ admin com o segundo fator em dívida → mfa_required, nada é gravado", async () => {
    mundo.mfaEmDivida = true;
    const { requireOnboardingCtx } = await import("@/app/actions/onboarding/_shared");
    await expect(requireOnboardingCtx()).rejects.toMatchObject({ code: "mfa_required" });
  });

  it("admin com o segundo fator em dia segue — e o fator não é perguntado de novo à toa", async () => {
    const { requireOnboardingCtx } = await import("@/app/actions/onboarding/_shared");
    await expect(requireOnboardingCtx()).resolves.toMatchObject({ orgId: ORG });
  });
});

describe("requireOnboardingCtx — o caminho da ABA repete a mesma régua", () => {
  it("⭐ viewer numa aba cuja org é membership dele continua recusado", async () => {
    mundo.user = usuario("viewer");
    const { requireOnboardingCtx } = await import("@/app/actions/onboarding/_shared");
    await expect(requireOnboardingCtx(ORG)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("admin na aba da própria org passa", async () => {
    const { requireOnboardingCtx } = await import("@/app/actions/onboarding/_shared");
    const ctx = await requireOnboardingCtx(ORG);
    expect(ctx).toMatchObject({ orgId: ORG, role: "admin" });
  });
});
