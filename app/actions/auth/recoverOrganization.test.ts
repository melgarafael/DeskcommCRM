/**
 * O PRIMEIRO ACESSO QUE FALHOU GANHA SAÍDA — E SÓ ELE.
 *
 * ─── O beco, medido em 2005aea6 ─────────────────────────────────────────────
 *
 * `app/auth/confirm/route.ts` firma a SESSÃO e só depois provisiona. Quando o
 * provisionamento levanta, ele auditava e mandava para `/login` — com a pessoa
 * já logada e sem organização. Daí para frente todo caminho fechava:
 *
 *     /login      → `signInWithPassword.ts:110` → /app/inbox
 *     /app/inbox  → "Aceite um convite ou contate o admin"
 *     /onboarding → `layout.tsx` sem org → redirect("/login")   ← o laço
 *
 * As duas saídas oferecidas não existem para quem INSTALOU o sistema: não há
 * convite e o admin é ele. O desbloqueio pedia SQL na mão.
 *
 * ─── Por que a metade "e só ele" pesa igual ─────────────────────────────────
 *
 * Uma tela que CRIA organização a partir de uma sessão qualquer é uma porta
 * nova. Três casos existem só para prová-la fechada: quem já tem organização
 * não cria outra, quem tem convite pendente não vira dono de empresa própria, e
 * o teto por identidade entra antes da escrita. Sem eles o arquivo provaria
 * apenas que a saída existe — que é a metade fácil.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ensureTenantForUser } from "@/lib/auth/provision";
import { modoDeCadastro } from "@/lib/auth/politica-de-cadastro";
import { createRegistrationRequest, estadoDoPedido } from "@/lib/auth/registration-requests";

vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  // O `redirect()` do Next LANÇA. Reproduzir isso é o que permite distinguir
  // "saiu pela porta" de "seguiu adiante e provisionou assim mesmo".
  redirect: vi.fn((destino: string) => {
    throw new Error(`NEXT_REDIRECT:${destino}`);
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ requireAuth: vi.fn(), resolveActiveOrg: vi.fn() }));
vi.mock("@/lib/auth/provision", () => ({ ensureTenantForUser: vi.fn() }));
vi.mock("@/lib/auth/politica-de-cadastro", () => ({
  modoDeCadastro: vi.fn(async () => "aberto"),
}));
vi.mock("@/lib/auth/registration-requests", () => ({
  createRegistrationRequest: vi.fn(async () => ({ created: true, id: "pedido-1" })),
  estadoDoPedido: vi.fn(async () => null),
}));
vi.mock("@/lib/audit", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  audit: vi.fn(async () => undefined),
}));

const USUARIO = { id: "11111111-1111-4111-8111-111111111111", email: "dono@exemplo.com.br" };

const atualizarConta = vi.fn(async (_: unknown) => ({ error: null }));
function comUsuario(user_metadata: Record<string, unknown> = {}) {
  vi.mocked(createClient).mockResolvedValue({
    auth: { getUser: vi.fn(async () => ({ data: { user: { ...USUARIO, user_metadata } } })), updateUser: atualizarConta },
  } as never);
}
const PLANO = "33333333-3333-4333-8333-333333333333";

describe("recoverOrganization", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.mocked(headers).mockResolvedValue({
      // IP diferente por caso não é possível aqui, então o teto por IP (5) é
      // maior que o número de escritas de qualquer caso isolado.
      get: (k: string) => (k === "x-forwarded-for" ? "203.0.113.42" : null),
    } as never);
    vi.mocked(requireAuth).mockResolvedValue({ id: USUARIO.id } as never);
    vi.mocked(resolveActiveOrg).mockResolvedValue(null);
    vi.mocked(modoDeCadastro).mockResolvedValue("aberto");
    vi.mocked(ensureTenantForUser).mockResolvedValue({
      provisioned: true,
      organizationId: "22222222-2222-4222-8222-222222222222",
    } as never);
    comUsuario();
  });

  it("⭐ conta sem organização: provisiona e sai para o onboarding", async () => {
    const { recoverOrganization } = await import("./recoverOrganization");

    await expect(recoverOrganization("Clínica Boa Vista")).rejects.toThrow(
      "NEXT_REDIRECT:/onboarding/welcome",
    );
    expect(ensureTenantForUser).toHaveBeenCalledTimes(1);

    // O NOME é o único dado do cliente que atravessa — e chega pelo mesmo campo
    // que o signup usa. `organization_id` e papel nunca vêm de fora.
    const [usuario, opcoes] = vi.mocked(ensureTenantForUser).mock.calls[0]!;
    expect(usuario.user_metadata?.org_name).toBe("Clínica Boa Vista");
    expect(opcoes?.source).toBe("recovery");
  });

  it("⭐ quem JÁ tem organização não ganha uma segunda", async () => {
    // Sem esta guarda, a tela viraria "abra quantas empresas quiser" para
    // qualquer sessão válida que digitasse a URL.
    vi.mocked(resolveActiveOrg).mockResolvedValue({ orgId: "existente" } as never);
    const { recoverOrganization } = await import("./recoverOrganization");

    await expect(recoverOrganization("Empresa Nova")).rejects.toThrow("NEXT_REDIRECT:/app");
    expect(ensureTenantForUser).not.toHaveBeenCalled();
  });

  it("⭐ quem tem convite pendente não vira dono de empresa própria", async () => {
    // A mesma bifurcação de `app/auth/confirm/route.ts`: convidado entra na
    // organização de quem convidou. Um token que não decodifica cai em
    // `recusar`, que também não provisiona — falha FECHADA.
    comUsuario({ invite_token: "token-que-nao-decodifica" });
    const { recoverOrganization } = await import("./recoverOrganization");

    await expect(recoverOrganization("Empresa Nova")).resolves.toEqual({
      ok: false,
      error: "invite_pending",
    });
    expect(ensureTenantForUser).not.toHaveBeenCalled();
  });

  it("o nome passa por Zod antes de qualquer coisa", async () => {
    const { recoverOrganization } = await import("./recoverOrganization");

    await expect(recoverOrganization("x")).resolves.toEqual({
      ok: false,
      error: "validation_error",
    });
    await expect(recoverOrganization("n".repeat(121))).resolves.toEqual({
      ok: false,
      error: "validation_error",
    });
    expect(requireAuth, "o Zod ficou DEPOIS da sessão — inverta").not.toHaveBeenCalled();
    expect(ensureTenantForUser).not.toHaveBeenCalled();
  });

  it("⭐ o teto por identidade entra ANTES da escrita", async () => {
    // `AUTH_LIMITS.org_recovery.id = 3`. Cada acerto CRIA uma organização, e o
    // caminho legítimo é usado uma vez na vida de uma conta.
    const { recoverOrganization } = await import("./recoverOrganization");

    const desfechos: string[] = [];
    for (let i = 0; i < 4; i++) {
      try {
        await recoverOrganization(`Empresa ${i}`);
        desfechos.push("ok");
      } catch (e) {
        desfechos.push(e instanceof Error && e.message.includes("NEXT_REDIRECT") ? "ok" : "erro");
      }
    }
    // A 4ª volta como valor (não redireciona), então o loop acima a registra
    // via o `resolves` do próprio retorno — conferido aqui pela contagem.
    expect(
      vi.mocked(ensureTenantForUser).mock.calls.length,
      "o teto não segurou: houve mais escritas que o limite por identidade",
    ).toBeLessThanOrEqual(3);
  });

  it("⭐ #2846 o plano escolhido nesta tela vence o que a conta trazia, e chega ao provisionamento", async () => {
    comUsuario({ org_name: "Velho", cobranca_plan_id: "44444444-4444-4444-8444-444444444444" });
    const { recoverOrganization } = await import("./recoverOrganization");

    await expect(recoverOrganization("Clínica Boa Vista", PLANO)).rejects.toThrow("NEXT_REDIRECT:/onboarding/welcome");
    expect(vi.mocked(ensureTenantForUser).mock.calls[0]![0].user_metadata).toMatchObject({
      org_name: "Clínica Boa Vista", cobranca_plan_id: PLANO,
    });
  });

  it("⭐ #2846 o gatilho recusa por falta de plano: a tela diz para escolher um, em vez de 'tente de novo'", async () => {
    vi.mocked(ensureTenantForUser).mockRejectedValue(new Error("signup provisioning: org insert failed: plano_obrigatorio"));
    const { recoverOrganization } = await import("./recoverOrganization");

    await expect(recoverOrganization("Clínica Boa Vista")).resolves.toEqual({ ok: false, error: "plano_obrigatorio" });
  });

  it("plano que não é uuid para antes de qualquer escrita", async () => {
    const { recoverOrganization } = await import("./recoverOrganization");

    await expect(recoverOrganization("Clínica Boa Vista", "1 or 1=1")).resolves.toEqual({ ok: false, error: "validation_error" });
    expect(ensureTenantForUser).not.toHaveBeenCalled();
  });

  it("provisionamento que levanta vira erro tratado, não tela branca", async () => {
    vi.mocked(ensureTenantForUser).mockRejectedValue(new Error("banco fora do ar"));
    const { recoverOrganization } = await import("./recoverOrganization");

    await expect(recoverOrganization("Clínica Boa Vista")).resolves.toEqual({
      ok: false,
      error: "provision_failed",
    });
  });
});

describe("o laço está cortado nos três pontos que o formavam", () => {
  /**
   * Guarda de CLASSE. Os casos acima provam que a SAÍDA funciona; estes provam
   * que ela é ALCANÇÁVEL — e é a alcançabilidade que o defeito quebrava. Um
   * conserto que devolvesse qualquer um destes três para `/login` recriaria o
   * laço inteiro com a action nova intacta e todos os casos acima verdes.
   */
  const PONTOS: Array<[string, string]> = [
    ["app/onboarding/layout.tsx", 'if (!activeOrg) redirect("/get-started")'],
    ["app/onboarding/page.tsx", 'if (!activeOrg) redirect("/get-started")'],
    // ── O DESTINO NÃO MUDOU; O VEÍCULO MUDOU (#4335) ──────────────────────
    // Esta entrada exigia o literal `return redirectTo("/get-started")`. Depois
    // da #4335 o confirm não responde mais 3xx para tela que exige sessão: a
    // volta que chega de FORA (o GET com `code`, que vem do `/auth/v1/verify`
    // do GoTrue, iniciado num cliente de e-mail) sai pela PONTE, e quem decide
    // isso é `sair()` — `paraTelaAutenticada` quando `pelaPonte`, `redirectTo`
    // no POST de `/login/continuar`, que parte de um documento nosso.
    //
    // O que esta cerca protege continua sendo o CORTE DO LAÇO: o confirm manda
    // para a SAÍDA (`/get-started`), nunca de volta para `/login`. Trocar o
    // veículo não move o destino — e é por isso que a expectativa passa a ser o
    // literal do veículo novo, e não um `toContain("/get-started")` frouxo, que
    // aceitaria um comentário citando a rota enquanto o código fosse para outro
    // lugar. Um `redirectTo("/get-started")` de volta aqui reprova esta entrada
    // E `tests/unit/volta-de-fora-nao-sai-por-302.test.ts`.
    ["app/auth/confirm/route.ts", 'return await sair("/get-started")'],
  ];

  it.each(PONTOS)("%s manda para a saída, não de volta para o login", async (arquivo, esperado) => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const fonte = readFileSync(join(process.cwd(), arquivo), "utf8");
    expect(fonte).toContain(esperado);
  });

  it("o estado vazio do Inbox oferece a porta, e não só a frase", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const fonte = readFileSync(join(process.cwd(), "app/app/inbox/page.tsx"), "utf8");
    // O aviso virou componente compartilhado com os hubs (#6449): a Inbox o
    // renderiza, e é nele que mora a porta.
    expect(fonte).toContain("<AvisoSemOrganizacao");
    const aviso = readFileSync(
      join(process.cwd(), "components/shell/AvisoSemOrganizacao.tsx"),
      "utf8",
    );
    expect(aviso).toContain('href="/get-started"');
  });
});

/**
 * A QUARTA PORTA do modo `so_convite` (migration 0233), e a que não estava no
 * desenho — apareceu medindo quais caminhos provisionam organização.
 *
 * Esta action é a saída de emergência de quem ficou logado sem empresa. Numa
 * instalação fechada ela reabriria tudo o que as outras três fecham: bastaria
 * ter conta por qualquer via e pedir a recuperação.
 */
describe("recoverOrganization — instalação que só aceita convidados", () => {
  // Setup próprio: o `beforeEach` acima é do outro `describe`, e sem este as
  // contagens de chamada vazam do caso anterior — foi o que aconteceu na
  // primeira escrita deste bloco, e o teste passou a acusar uma chamada que era
  // de outro caso.
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.mocked(headers).mockResolvedValue({
      get: (k: string) => (k === "x-forwarded-for" ? "203.0.113.43" : null),
    } as never);
    vi.mocked(requireAuth).mockResolvedValue({ id: USUARIO.id } as never);
    vi.mocked(resolveActiveOrg).mockResolvedValue(null);
    vi.mocked(ensureTenantForUser).mockResolvedValue({
      provisioned: true,
      organizationId: "22222222-2222-4222-8222-222222222222",
    } as never);
    comUsuario();
  });

  it("recusa, e não chega a provisionar", async () => {
    vi.mocked(modoDeCadastro).mockResolvedValue("so_convite");

    const { recoverOrganization } = await import("./recoverOrganization");
    const res = await recoverOrganization("Plata Iphones");

    expect(res).toEqual({ ok: false, error: "somente_convite" });
    expect(ensureTenantForUser).not.toHaveBeenCalled();
  });

  it("CONTROLE — aberto, a recuperação continua funcionando", async () => {
    // Sem este caso, uma recusa incondicional passaria — e quem ficou logado
    // sem empresa numa instalação ABERTA perderia a única saída que tem.
    vi.mocked(modoDeCadastro).mockResolvedValue("aberto");

    const { recoverOrganization } = await import("./recoverOrganization");
    // O caminho de sucesso NÃO retorna: ele redireciona, e o stub do
    // `next/navigation` transforma isso em throw — é como os demais casos
    // verdes deste arquivo distinguem "saiu pela porta" de "seguiu adiante".
    await expect(recoverOrganization("Plata Iphones")).rejects.toThrow(
      "NEXT_REDIRECT:/onboarding/welcome",
    );

    expect(ensureTenantForUser).toHaveBeenCalled();
  });
});

/**
 * CADASTRO COM APROVAÇÃO (migration 0383, recorte do PR #714 de @betoarts).
 *
 * Esta action é a ÚNICA porta que cria o pedido: `/auth/confirm` e
 * `/auth/callback` mandam para `/get-started` em vez de provisionar. Então é
 * aqui que "a empresa nasce só na aprovação" se prova — e o controle do modo
 * `aberto` prova que, com a chave desligada, nada mudou.
 */
describe("recoverOrganization — instalação com aprovação", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.mocked(headers).mockResolvedValue({
      get: (k: string) => (k === "x-forwarded-for" ? "203.0.113.44" : null),
    } as never);
    vi.mocked(requireAuth).mockResolvedValue({ id: USUARIO.id } as never);
    vi.mocked(resolveActiveOrg).mockResolvedValue(null);
    vi.mocked(ensureTenantForUser).mockResolvedValue({
      provisioned: true,
      organizationId: "22222222-2222-4222-8222-222222222222",
    } as never);
    vi.mocked(createRegistrationRequest).mockResolvedValue({ created: true, id: "pedido-1" });
    vi.mocked(estadoDoPedido).mockResolvedValue(null);
    comUsuario();
  });

  it("⭐ o pedido entra PENDENTE e a empresa não nasce", async () => {
    vi.mocked(modoDeCadastro).mockResolvedValue("com_aprovacao");
    const { recoverOrganization } = await import("./recoverOrganization");

    // Volta para a própria tela, que passa a mostrar "Pedido enviado".
    await expect(recoverOrganization("Clínica Boa Vista")).rejects.toThrow(
      "NEXT_REDIRECT:/get-started",
    );
    expect(createRegistrationRequest).toHaveBeenCalledWith(USUARIO.id, "Clínica Boa Vista");
    expect(ensureTenantForUser, "a empresa nasceu sem aprovação").not.toHaveBeenCalled();
  });

  it("⭐ #2846 o plano escolhido fica na CONTA, que é de onde a aprovação o lê", async () => {
    vi.mocked(modoDeCadastro).mockResolvedValue("com_aprovacao");
    const { recoverOrganization } = await import("./recoverOrganization");

    await expect(recoverOrganization("Clínica Boa Vista", PLANO)).rejects.toThrow("NEXT_REDIRECT:/get-started");
    expect(atualizarConta).toHaveBeenCalledWith({ data: { cobranca_plan_id: PLANO } });
    expect(createRegistrationRequest).toHaveBeenCalled();
  });

  it("⭐ recusa é final: pedir de novo não enfileira outro pedido", async () => {
    vi.mocked(modoDeCadastro).mockResolvedValue("com_aprovacao");
    vi.mocked(estadoDoPedido).mockResolvedValue("rejected");
    const { recoverOrganization } = await import("./recoverOrganization");

    await expect(recoverOrganization("Clínica Boa Vista")).resolves.toEqual({
      ok: false,
      error: "pedido_recusado",
    });
    expect(createRegistrationRequest).not.toHaveBeenCalled();
    expect(ensureTenantForUser).not.toHaveBeenCalled();
  });

  it("quem tem convite continua sem poder pedir empresa própria", async () => {
    vi.mocked(modoDeCadastro).mockResolvedValue("com_aprovacao");
    comUsuario({ invite_token: "token-que-nao-decodifica" });
    const { recoverOrganization } = await import("./recoverOrganization");

    await expect(recoverOrganization("Empresa Nova")).resolves.toEqual({
      ok: false,
      error: "invite_pending",
    });
    expect(createRegistrationRequest).not.toHaveBeenCalled();
  });

  it("CONTROLE — chave desligada: provisiona como antes e não toca na fila", async () => {
    vi.mocked(modoDeCadastro).mockResolvedValue("aberto");
    const { recoverOrganization } = await import("./recoverOrganization");

    await expect(recoverOrganization("Clínica Boa Vista")).rejects.toThrow(
      "NEXT_REDIRECT:/onboarding/welcome",
    );
    expect(ensureTenantForUser).toHaveBeenCalledTimes(1);
    expect(createRegistrationRequest).not.toHaveBeenCalled();
    expect(estadoDoPedido).not.toHaveBeenCalled();
  });
});
