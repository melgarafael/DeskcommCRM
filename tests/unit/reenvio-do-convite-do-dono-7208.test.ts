/**
 * O convite do dono é reenviado pela página da empresa em `/admin`, sem reativar
 * a empresa (#7208). O token e `aplicarConvite` são os REAIS: "o link anterior
 * deixa de valer" é medido tentando aceitar com ele, e não olhando uma coluna.
 * O dublê guarda as tabelas como linhas e aplica os filtros de cada consulta.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Linha = Record<string, unknown>;
const h = vi.hoisted(() => ({
  tabelas: {} as Record<string, Record<string, unknown>[]>,
  escritas: [] as string[],
  falhaAoRevogar: false,
  emailSai: false,
  emails: [] as string[],
  audit: vi.fn(),
  escrita: vi.fn(),
  suporte: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies: async () => ({ set: () => undefined }) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: h.suporte }));
vi.mock("@/lib/auth/server", () => ({ mfaEmDividaEstrita: async () => false, loadAuthUser: async () => null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/cookie-secure", () => ({ cookieSecure: () => false }));
vi.mock("@/lib/auth/cache-curto", () => ({ invalidarUsuario: () => undefined }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => false }));
vi.mock("@/lib/auth/requirePlatformAdmin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/requirePlatformAdmin")>()),
  requirePlatformAdminEscrita: h.escrita,
  requirePlatformAdmin: h.escrita,
}));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/branding/saida", () => ({ marcaDaSaida: async () => ({ nome: "Marca" }) }));
vi.mock("@/lib/email/idioma-da-organizacao", () => ({ idiomaDoEmailDaOrganizacao: async () => "pt-BR" }));
vi.mock("@/lib/email/templates/invite", () => ({ buildInviteEmail: () => ({ subject: "s", html: "h", text: "t" }) }));
vi.mock("@/lib/email/roteador", () => ({
  sendEmail: async ({ to }: { to: string }) => {
    h.emails.push(to);
    return h.emailSai ? { ok: true, via: "smtp" } : { ok: false, error: "not_configured" };
  },
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: consulta, rpc: h.rpc }) }));

function valor(l: Linha, coluna: string): unknown {
  const [campo, chave] = coluna.split("->>");
  return chave ? (l[campo!] as Linha | null)?.[chave] : (l[campo!] ?? null);
}

function consulta(tabela: string) {
  const linhas = (h.tabelas[tabela] ??= []);
  const filtros: Array<(l: Linha) => boolean> = [];
  let op: "select" | "insert" | "update" = "select";
  let dados: Linha = {};
  let ordem: { coluna: string; crescente: boolean } | null = null;
  const rodar = (): { data: Linha[] | null; error: { code: string; message: string } | null } => {
    if (op === "insert") {
      h.escritas.push(tabela);
      const aberto = (l: Linha) => !l.accepted_at && !l.revoked_at;
      if (
        linhas.some(
          (l) =>
            l.id === dados.id ||
            (aberto(l) && aberto(dados) && l.organization_id === dados.organization_id && l.email === dados.email),
        )
      )
        return { data: null, error: { code: "23505", message: "duplicada" } };
      const nova = { created_at: new Date().toISOString(), resend_count: 0, accepted_at: null, revoked_at: null, ...dados };
      linhas.push(nova);
      return { data: [nova], error: null };
    }
    const achadas = linhas.filter((l) => filtros.every((f) => f(l)));
    if (op === "update") {
      if (h.falhaAoRevogar && "revoked_at" in dados) return { data: null, error: { code: "XX000", message: "boom" } };
      h.escritas.push(tabela);
      for (const l of achadas) Object.assign(l, dados);
    }
    if (ordem) {
      const { coluna, crescente } = ordem;
      achadas.sort((a, b) => String(a[coluna]).localeCompare(String(b[coluna])) * (crescente ? 1 : -1));
    }
    return { data: achadas, error: null };
  };
  const um = async () => {
    const r = rodar();
    return { data: r.data?.[0] ?? null, error: r.error };
  };
  const b = {
    select: () => b,
    insert: (d: Linha) => ((op = "insert"), (dados = d), b),
    update: (d: Linha) => ((op = "update"), (dados = d), b),
    eq: (c: string, v: unknown) => (filtros.push((l) => valor(l, c) === v), b),
    neq: (c: string, v: unknown) => (filtros.push((l) => valor(l, c) !== v), b),
    is: (c: string, v: unknown) => (filtros.push((l) => valor(l, c) === v), b),
    in: (c: string, v: unknown[]) => (filtros.push((l) => v.includes(valor(l, c))), b),
    order: (coluna: string, o: { ascending: boolean }) => ((ordem = { coluna, crescente: o.ascending }), b),
    limit: () => b,
    maybeSingle: um,
    single: um,
    then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve(rodar()).then(ok, no),
  };
  return b;
}

import TenantDetailPage from "@/app/admin/(protected)/tenants/[id]/page";
import { CardDoConviteDoDono } from "@/components/admin/tenants/CardDoConviteDoDono";
import { POST as criarEmpresa } from "@/app/api/v1/admin/tenants/route";
import { POST } from "@/app/api/v1/admin/tenants/[id]/owner-invite/route";
import { aplicarConvite } from "@/lib/auth/aplicar-convite";
import { signInviteToken, verifyInviteToken } from "@/lib/auth/invite-token";
import { EscritaDePlatformAdminNegada } from "@/lib/auth/requirePlatformAdmin";
import { lerConviteDoDono } from "@/lib/team/convite-do-dono";
import { createAdminClient } from "@/lib/supabase/admin";

const ORG = "a7208000-0000-4000-8000-000000000001";
const OUTRA = "a7208000-0000-4000-8000-000000000002";
const ATOR = "a7208000-0000-4000-8000-000000000003";
const CRIACAO = "a7208000-0000-4000-8000-000000000004";
const DONO = "a7208000-0000-4000-8000-000000000005";
const EMAIL = "dono@empresa.test";
const AREAS = { preset: "simplificada" };
const agora = () => Math.floor(Date.now() / 1000);

const reenviar = (corpo: unknown, id = ORG) =>
  POST(
    new NextRequest(`http://localhost/api/v1/admin/tenants/${id}/owner-invite`, { method: "POST", body: JSON.stringify(corpo) }),
    { params: Promise.resolve({ id }) },
  );
const tokenDe = (url: string) => verifyInviteToken(url.split("/team/accept-invite/")[1]!)!;
const aceitar = (payload: ReturnType<typeof tokenDe>) => aplicarConvite({ userId: DONO, payload });
const convites = () => h.tabelas.team_invites!;
const linkDaCriacao = () =>
  verifyInviteToken(
    signInviteToken({ invite_id: CRIACAO, email: EMAIL, organization_id: ORG, role: "admin", iat: agora(), exp: agora() + 86400 }),
  )!;
const linhaDaCriacao = (extra: Linha = {}): Linha => ({
  id: CRIACAO, organization_id: ORG, email: EMAIL, role: "admin", interface_settings: AREAS, resend_count: 0,
  created_at: "2026-12-27T10:00:00.000Z", expires_at: "2026-12-28T10:00:00.000Z", accepted_at: null, revoked_at: null, ...extra,
});
/** Empresa criada antes deste conserto: só o recibo e a auditoria sabem do convite. */
function empresaSemLinha() {
  h.tabelas.team_invites = [];
  h.tabelas.idempotency_keys = [
    { organization_id: ORG, tenant_creation_trusted: false, response_body: { invite_id: OUTRA } },
    { organization_id: ORG, tenant_creation_trusted: true, response_body: { invite_id: CRIACAO } },
  ];
  h.tabelas.api_audit_log = [
    { organization_id: ORG, action: "member.invited", resource_id: CRIACAO, created_at: "2026-12-27T10:00:00.000Z", metadata: { email: EMAIL, role: "admin", email_dispatched: true } },
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  h.escritas = [];
  h.emails = [];
  h.emailSai = false;
  h.falhaAoRevogar = false;
  h.suporte.mockResolvedValue(null);
  h.escrita.mockResolvedValue({ user: { id: ATOR, email: "plataforma@casa.test", user_metadata: {} }, platformAdmin: { scope: "full" } });
  h.rpc.mockResolvedValue({ data: { id: "vinculo", changed: true }, error: null });
  h.tabelas = {
    organizations: [{ id: ORG, display_name: "Empresa", status: "suspended", suspended_kind: "cobranca" }],
    user_organizations: [{ organization_id: ORG, user_id: ATOR, provisional_until_handover: true }],
    cobranca_assinaturas: [{ organization_id: ORG, estado: "trial", pagamento_inicial_pendente: true, periodo_pago_desde: null }],
    team_invites: [linhaDaCriacao()],
  };
});

describe("POST /api/v1/admin/tenants/[id]/owner-invite", () => {
  it("⭐ renova o convite vencido, com as áreas da criação, e a empresa continua suspensa", async () => {
    const antes = structuredClone(h.tabelas.organizations);
    const res = await reenviar({ email: EMAIL });
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data).toMatchObject({ email: EMAIL, email_dispatched: false });
    expect(Date.parse(data.expires_at)).toBeGreaterThan(Date.now());
    expect(tokenDe(data.accept_url)).toMatchObject({ invite_id: CRIACAO, organization_id: ORG, role: "admin", interface_settings: AREAS });
    expect(convites()).toHaveLength(1);
    expect(h.tabelas.organizations).toEqual(antes);
    expect(new Set(h.escritas)).toEqual(new Set(["team_invites"]));
    expect(h.rpc).not.toHaveBeenCalled();
    expect(await aceitar(tokenDe(data.accept_url))).toMatchObject({ ok: true });
  });

  it("⭐ o dono já assumiu → 409, nada sai", async () => {
    h.tabelas.user_organizations = [{ organization_id: ORG, user_id: DONO, provisional_until_handover: false }];
    const res = await reenviar({ email: EMAIL });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("state_conflict");
    expect(h.emails).toEqual([]);
    expect(h.escritas).toEqual([]);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("quem não tem escrita de plataforma, ou está em acompanhamento, é recusado antes de qualquer leitura", async () => {
    h.escrita.mockRejectedValueOnce(new EscritaDePlatformAdminNegada("forbidden_scope"));
    const readonly = await reenviar({ email: EMAIL });
    expect(readonly.status).toBe(403);
    expect((await readonly.json()).error.code).toBe("forbidden_scope");
    h.escrita.mockRejectedValueOnce(new Error("NEXT_REDIRECT"));
    expect((await reenviar({ email: EMAIL })).status).toBe(403);
    h.suporte.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect((await reenviar({ email: EMAIL })).status).toBe(403);
    expect(h.suporte).toHaveBeenCalledWith(ORG);
    expect(h.escritas).toEqual([]);
    expect(h.emails).toEqual([]);
  });

  it("papel e empresa do corpo são ignorados: sai `admin`, na empresa do caminho", async () => {
    const { data } = await (await reenviar({ email: EMAIL, role: "viewer", organization_id: OUTRA })).json();
    expect(tokenDe(data.accept_url)).toMatchObject({ role: "admin", organization_id: ORG });
    expect(convites()[0]).toMatchObject({ role: "admin", organization_id: ORG });
  });

  it("audita quem clicou, sem o link", async () => {
    await reenviar({ email: EMAIL });
    const entrada = h.audit.mock.calls.map(([e]) => e).find((e) => e.action === "tenant.owner_invite_resent");
    expect(entrada).toMatchObject({
      actorUserId: ATOR, actingAsPlatformAdmin: true, bypassedRls: true, organizationId: ORG,
      metadata: { invite_id: CRIACAO, email: EMAIL, email_dispatched: false, email_changed: false, revoked_invites: 0 },
    });
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain("accept-invite");
  });

  it("⭐ outro e-mail: o link anterior deixa de valer e as áreas escolhidas continuam", async () => {
    const outraEmpresa = linhaDaCriacao({ id: OUTRA, organization_id: OUTRA });
    convites().push(outraEmpresa);
    const { data } = await (await reenviar({ email: " Novo@Empresa.test " })).json();
    expect(data.email).toBe("novo@empresa.test");
    expect(tokenDe(data.accept_url)).toMatchObject({ email: "novo@empresa.test", interface_settings: AREAS });
    expect(await aceitar(linkDaCriacao())).toEqual({ ok: false, motivo: "invalid_or_expired" });
    expect(h.rpc).not.toHaveBeenCalled();
    expect(outraEmpresa.revoked_at).toBeNull();
    expect(await aceitar(tokenDe(data.accept_url))).toMatchObject({ ok: true });
  });

  it("⭐ outro e-mail numa empresa sem linha em `team_invites`: o link da criação também deixa de valer", async () => {
    empresaSemLinha();
    // Precondição: sem linha, nada recusa o link da criação.
    expect(await aceitar(linkDaCriacao())).toMatchObject({ ok: true });
    const { data } = await (await reenviar({ email: "novo@empresa.test" })).json();
    expect(await aceitar(linkDaCriacao())).toEqual({ ok: false, motivo: "invalid_or_expired" });
    expect(await aceitar(tokenDe(data.accept_url))).toMatchObject({ ok: true });
    expect(convites().find((l) => l.id === CRIACAO)).toMatchObject({ email: EMAIL, role: "admin", revoked_by: ATOR });
  });

  it("sem a auditoria da criação, o recibo ainda basta para invalidar o link", async () => {
    empresaSemLinha();
    h.tabelas.api_audit_log = [];
    expect((await reenviar({ email: "novo@empresa.test" })).status).toBe(200);
    expect(await aceitar(linkDaCriacao())).toEqual({ ok: false, motivo: "invalid_or_expired" });
  });

  it("a revogação falhou → 500 e nenhum link novo sai", async () => {
    h.falhaAoRevogar = true;
    expect((await reenviar({ email: "novo@empresa.test" })).status).toBe(500);
    expect(h.emails).toEqual([]);
  });

  it("o mesmo e-mail não mexe no convite de outro administrador", async () => {
    convites().push(linhaDaCriacao({ id: OUTRA, email: "socio@empresa.test", created_at: "2026-12-27T12:00:00.000Z" }));
    await reenviar({ email: EMAIL });
    expect(convites().map((l) => l.revoked_at)).toEqual([null, null]);
  });

  it("empresa que recusaria o aceite → 409; ativa com o dono pendente → reenvia", async () => {
    const org = h.tabelas.organizations![0]!;
    org.suspended_kind = "administrativa";
    expect((await reenviar({ email: EMAIL })).status).toBe(409);
    org.suspended_kind = "cobranca";
    h.tabelas.cobranca_assinaturas![0]!.periodo_pago_desde = "2026-11-01";
    expect((await reenviar({ email: EMAIL })).status).toBe(409);
    expect(h.emails).toEqual([]);
    org.status = "active";
    expect((await reenviar({ email: EMAIL })).status).toBe(200);
  });

  it("e-mail ausente, inválido ou o de quem clica → 400; empresa inexistente → 404", async () => {
    expect((await reenviar({})).status).toBe(400);
    expect((await reenviar({ email: "x" })).status).toBe(400);
    expect((await reenviar({ email: "Plataforma@casa.test" })).status).toBe(400);
    expect((await reenviar({ email: EMAIL }, OUTRA)).status).toBe(404);
    expect((await reenviar({ email: EMAIL }, "nao-uuid")).status).toBe(404);
    expect(h.escritas).toEqual([]);
  });
});

describe("a linha do convite da criação existe, mas não está em aberto como `admin`", () => {
  const auditoria = (id: string, email: string, created_at: string): Linha => ({
    organization_id: ORG, action: "member.invited", resource_id: id, created_at, metadata: { email, role: "admin", email_dispatched: true },
  });
  const link = (id: string, email: string) =>
    verifyInviteToken(signInviteToken({ invite_id: id, email, organization_id: ORG, role: "admin", iat: agora(), exp: agora() + 86400 }))!;
  beforeEach(() => {
    h.tabelas.api_audit_log = [auditoria(CRIACAO, EMAIL, "2026-12-27T10:00:00.000Z")];
  });

  it("⭐ a Equipe reconvidou o dono com outro papel: o reenvio renova a mesma linha como `admin`", async () => {
    Object.assign(convites()[0]!, { role: "agent", interface_settings: { preset: "completa" } });
    const lido = await lerConviteDoDono(createAdminClient(), ORG);
    const res = await reenviar({ email: EMAIL });
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(tokenDe(data.accept_url)).toMatchObject({ invite_id: CRIACAO, role: "admin" });
    expect(convites()).toHaveLength(1);
    expect(convites()[0]).toMatchObject({ role: "admin", accepted_at: null, revoked_at: null });
    // As áreas da linha são as que a Equipe escolheu para o outro papel, e não as da criação.
    expect(lido).toEqual({ email: EMAIL, interfaceSettings: null, criacaoSemLinha: null, rebaixados: [CRIACAO] });
  });

  it("⭐ reconvidado com outro papel e o e-mail muda: o link de `admin` da criação deixa de valer", async () => {
    convites()[0]!.role = "agent";
    const daEquipe = linhaDaCriacao({ id: OUTRA, email: "atendente@empresa.test", role: "agent" });
    convites().push(daEquipe);
    const res = await reenviar({ email: "novo@empresa.test" });
    expect(res.status).toBe(200);
    expect(await aceitar(linkDaCriacao())).toEqual({ ok: false, motivo: "invalid_or_expired" });
    expect(await aceitar(tokenDe((await res.json()).data.accept_url))).toMatchObject({ ok: true });
    // Convite que nunca saiu como `admin` não assume a empresa: continua valendo.
    expect(daEquipe.revoked_at).toBeNull();
  });

  it("o convite JÁ reenviado e depois rebaixado pela Equipe também deixa de valer na troca de e-mail", async () => {
    convites()[0]!.revoked_at = "2026-12-27T11:00:00.000Z";
    convites().push(linhaDaCriacao({ id: OUTRA, email: "segundo@empresa.test", role: "agent", created_at: "2026-12-27T11:00:00.000Z" }));
    h.tabelas.api_audit_log!.push(auditoria(OUTRA, "segundo@empresa.test", "2026-12-27T11:00:00.000Z"));
    expect((await reenviar({ email: "novo@empresa.test" })).status).toBe(200);
    expect(await aceitar(link(OUTRA, "segundo@empresa.test"))).toEqual({ ok: false, motivo: "invalid_or_expired" });
  });

  it("a revogação do convite rebaixado falhou → 500 e nenhum link novo sai", async () => {
    convites()[0]!.role = "agent";
    h.falhaAoRevogar = true;
    expect((await reenviar({ email: "novo@empresa.test" })).status).toBe(500);
    expect(h.emails).toEqual([]);
  });

  it.each([EMAIL, "novo@empresa.test"])(
    "⭐ o dono já era membro com outro papel e clicou no link: reenviar para %s emite outro convite e preserva o aceite",
    async (email) => {
      // O aceite de quem já é membro devolve `changed: false`: a linha fecha e o vínculo provisório fica.
      h.rpc.mockResolvedValueOnce({ data: { id: "vinculo", changed: false }, error: null });
      expect(await aceitar(linkDaCriacao())).toMatchObject({ ok: true, mudou: false });
      const aceito = structuredClone(convites()[0]!);
      expect(aceito).toMatchObject({ accepted_by: DONO, revoked_at: null });

      const res = await reenviar({ email });
      expect(res.status).toBe(200);
      const payload = tokenDe((await res.json()).data.accept_url);
      expect(payload).toMatchObject({ email, role: "admin", interface_settings: AREAS });
      expect(payload.invite_id).not.toBe(CRIACAO);
      expect(convites()).toHaveLength(2);
      expect(convites()[0]).toEqual(aceito);
    },
  );
});

describe("o que a página mostra antes do clique", () => {
  const cartao = async () => {
    const pagina = await TenantDetailPage({ params: Promise.resolve({ id: ORG }) });
    const filhos = pagina.props.children as Array<{ type?: unknown; props?: unknown } | null>;
    return filhos.find((f) => f?.type === CardDoConviteDoDono);
  };
  it("⭐ o cartão só existe enquanto o vínculo provisório existe", async () => {
    expect((await cartao())?.props).toEqual({
      orgId: ORG, emailInicial: EMAIL, areasConhecidas: true, aceitaConvite: true, podeEditar: true,
    });
    h.tabelas.user_organizations = [{ organization_id: ORG, user_id: DONO, provisional_until_handover: false }];
    expect(await cartao()).toBeUndefined();
  });
  it("empresa sem linha: o e-mail vem da auditoria e as áreas voltam como desconhecidas", async () => {
    empresaSemLinha();
    expect(await lerConviteDoDono(createAdminClient(), ORG)).toMatchObject({
      email: EMAIL, interfaceSettings: null, criacaoSemLinha: { inviteId: CRIACAO },
    });
  });
  it("sem registro nenhum: e-mail nulo, para a pessoa digitar", async () => {
    h.tabelas.team_invites = [];
    expect(await lerConviteDoDono(createAdminClient(), ORG)).toEqual({ email: null, interfaceSettings: null, criacaoSemLinha: null, rebaixados: [] });
  });
});

describe("a criação grava o convite do dono", () => {
  const criar = () =>
    criarEmpresa(
      new NextRequest("http://localhost/api/v1/admin/tenants", {
        method: "POST",
        headers: { "Idempotency-Key": OUTRA },
        body: JSON.stringify({ display_name: "Empresa", slug: "empresa", owner_email: EMAIL, owner_interface_settings: AREAS }),
      }),
    );
  it("⭐ com o `invite_id` do link, o e-mail e as áreas; o replay não duplica nem ressuscita", async () => {
    h.tabelas.team_invites = [];
    h.rpc.mockResolvedValue({ data: { id: ORG, slug: "empresa", display_name: "Empresa", created: true, invite_id: CRIACAO, issued_at: agora() }, error: null });
    const { data } = await (await criar()).json();
    expect(tokenDe(data.owner_invitation.accept_url).invite_id).toBe(CRIACAO);
    expect(convites()).toHaveLength(1);
    expect(convites()[0]).toMatchObject({ id: CRIACAO, organization_id: ORG, email: EMAIL, role: "admin", interface_settings: AREAS, invited_by: ATOR });
    convites()[0]!.revoked_at = "2026-12-28T00:00:00.000Z";
    expect((await criar()).status).toBe(201);
    expect(convites()).toHaveLength(1);
    expect(convites()[0]!.revoked_at).not.toBeNull();
  });
});
