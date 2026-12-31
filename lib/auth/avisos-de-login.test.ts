import { beforeEach, describe, expect, it, vi } from "vitest";

import { hashEmail } from "@/lib/audit";
import type { EventRow } from "@/lib/event-log/dispatcher";

const h = vi.hoisted(() => ({
  sendEmail: vi.fn(),
  audit: vi.fn(async () => undefined),
  cliente: null as unknown,
}));

vi.mock("@/lib/email/roteador", () => ({ sendEmail: h.sendEmail }));
vi.mock("@/lib/audit", async (orig) => ({ ...(await orig<object>()), audit: h.audit }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.cliente }));
vi.mock("@/lib/branding/saida", async (orig) => ({
  ...(await orig<object>()),
  marcaDaSaida: vi.fn(async () => ({
    nome: "Marca do Revendedor",
    logoUrl: null,
    accent: "#123456",
    accentFg: "#ffffff",
    origens: { nome: "organizacao", cor: "organizacao" },
  })),
}));

import { avisosDeLoginHandler } from "./avisos-de-login.handler";
import { avisarDispositivoNovo } from "./avisos-de-login";

const EMAIL = "ana@empresa.test";
type Linha = Record<string, unknown>;
let tabelas: Record<string, Linha[]>;

function banco() {
  return {
    auth: {
      admin: {
        getUserById: async (id: string) => ({
          data: { user: id === "ana" ? { email: EMAIL, user_metadata: { full_name: "Ana", locale: "es" } } : null },
          error: null,
        }),
      },
    },
    from(nome: string) {
      const linhas = (tabelas[nome] ??= []);
      const filtros: ((l: Linha) => boolean)[] = [];
      let mudar: Linha | null = null;
      const rodar = () => {
        const achadas = linhas.filter((l) => filtros.every((f) => f(l)));
        if (mudar) for (const l of achadas) Object.assign(l, mudar);
        return { data: achadas.map((l) => ({ ...l })), error: null };
      };
      const q = {
        select: () => q,
        order: () => q,
        limit: () => q,
        update: (v: Linha) => ((mudar = v), q),
        insert: async (novas: Linha[]) => (linhas.push(...novas), { error: null }),
        eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), q),
        neq: (c: string, v: unknown) => (filtros.push((l) => l[c] !== v), q),
        in: (c: string, v: unknown[]) => (filtros.push((l) => v.includes(l[c])), q),
        is: (c: string, v: unknown) => (filtros.push((l) => (l[c] ?? null) === v), q),
        not: (c: string, _o: string, v: unknown) => (filtros.push((l) => (l[c] ?? null) !== v), q),
        maybeSingle: async () => ({ data: rodar().data[0] ?? null, error: null }),
        then: (certo: (r: ReturnType<typeof rodar>) => unknown) => Promise.resolve(rodar()).then(certo),
      };
      return q;
    },
  };
}

const evento = (over: Partial<EventRow> = {}): EventRow => ({
  id: "e1",
  organization_id: "org-a",
  event_type: "auth.login_trancado",
  entity_kind: "user",
  entity_id: "ana",
  payload: {},
  metadata: {},
  consumed_by: [],
  attempts: 0,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  h.sendEmail.mockResolvedValue({ ok: true });
  tabelas = {
    auth_falhas_de_login: [{ email_hash: hashEmail(EMAIL), trancada_em: "2026-12-31T12:00:00.000Z", dono_avisado_em: null }],
    user_organizations: [
      { id: "v-ana", organization_id: "org-a", user_id: "ana", role: "agent", revoked_at: null },
      { id: "v-adm1", organization_id: "org-a", user_id: "adm1", role: "admin", revoked_at: null },
      { id: "v-adm2", organization_id: "org-a", user_id: "adm2", role: "admin", revoked_at: null },
      { id: "v-ex", organization_id: "org-a", user_id: "ex-admin", role: "admin", revoked_at: "2026-01-01" },
      { id: "v-b", organization_id: "org-b", user_id: "adm-b", role: "admin", revoked_at: null },
    ],
    organizations: [{ id: "org-a", locale: "pt-BR", timezone: "America/Sao_Paulo" }],
    agent_inbox_items: [],
  };
  h.cliente = banco();
});

describe("conta trancada", () => {
  it("abre um aviso para cada administrador ativo daquela empresa, sem e-mail no texto", async () => {
    expect(await avisosDeLoginHandler.handle(evento())).toMatchObject({ status: "ok" });
    const itens = tabelas.agent_inbox_items!;
    expect(itens.map((i) => i.para_user_id)).toEqual(["adm1", "adm2"]);
    expect(itens[0]).toMatchObject({
      organization_id: "org-a",
      kind: "conta_de_login_trancada",
      title: "O login de Ana foi trancado",
      ref_kind: "team_member",
      ref_id: "v-ana",
    });
    expect(JSON.stringify(itens)).not.toContain(EMAIL);
  });

  it.each([
    ["só desta empresa", {}, "você destranca em Equipe"],
    [
      "com acesso em outra empresa",
      { user_organizations: { id: "v-ana-b", organization_id: "org-b", user_id: "ana", role: "agent", revoked_at: null } },
      "o administrador da instalação destranca",
    ],
    [
      "que administra a instalação",
      { platform_admins: { user_id: "ana", revoked_at: null } },
      "o administrador da instalação destranca",
    ],
  ])("conta %s: o aviso diz quem destranca", async (_n, extra, trecho) => {
    for (const [tabela, linha] of Object.entries(extra)) (tabelas[tabela] ??= []).push(linha);
    await avisosDeLoginHandler.handle(evento());
    expect(tabelas.agent_inbox_items![0]!.body).toContain(trecho);
  });

  it("repetir o evento não repete o aviso nem o e-mail ao dono", async () => {
    await avisosDeLoginHandler.handle(evento());
    await avisosDeLoginHandler.handle(evento());
    expect(tabelas.agent_inbox_items).toHaveLength(2);
    expect(h.sendEmail).toHaveBeenCalledTimes(1);
  });

  it("o e-mail ao dono sai com a marca, no idioma dele e com o caminho para redefinir", async () => {
    await avisosDeLoginHandler.handle(evento());
    const [args] = h.sendEmail.mock.calls[0]!;
    expect(args).toMatchObject({ to: EMAIL, fromName: "Marca do Revendedor", subject: "Tu acceso fue bloqueado" });
    expect(args.text).toContain("/login/forgot");
    expect(args.html).toContain("#123456");
  });

  it("sem envio de e-mail configurado, o aviso ao administrador nasce do mesmo jeito", async () => {
    h.sendEmail.mockResolvedValue({ ok: false, error: "not_configured" });
    expect(await avisosDeLoginHandler.handle(evento())).toMatchObject({ status: "ok" });
    expect(tabelas.agent_inbox_items).toHaveLength(2);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "auth.aviso_de_conta_trancada", metadata: { email: "sem_envio_configurado" } }),
    );
  });

  it("conta já destrancada quando o evento chega: ninguém é avisado", async () => {
    tabelas.auth_falhas_de_login = [];
    expect(await avisosDeLoginHandler.handle(evento())).toMatchObject({ status: "skipped", detail: "conta_ja_destrancada" });
    expect(tabelas.agent_inbox_items).toHaveLength(0);
    expect(h.sendEmail).not.toHaveBeenCalled();
  });
});

describe("pico de senhas erradas", () => {
  it("avisa os administradores com os números, sem e-mail a ninguém", async () => {
    await avisosDeLoginHandler.handle(
      evento({ event_type: "auth.pico_de_falhas_de_login", entity_kind: "organization", payload: { falhas: 23, contas: 5 } }),
    );
    const itens = tabelas.agent_inbox_items!;
    expect(itens.map((i) => i.para_user_id)).toEqual(["adm1", "adm2"]);
    expect(itens[0]).toMatchObject({ kind: "pico_de_falhas_de_login", severity: "critical", ref_id: null });
    expect(itens[0]!.body).toContain("Foram 23 senhas erradas em 10 minutos, em 5 contas.");
    expect(h.sendEmail).not.toHaveBeenCalled();
  });
});

describe("dispositivo novo", () => {
  it("diz o navegador e o IP", async () => {
    const r = await avisarDispositivoNovo(h.cliente as never, "ana", {
      ip: "203.0.113.9",
      userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36",
      quando: new Date("2026-12-31T15:00:00Z"),
    });
    expect(r).toBe("enviado");
    const [args] = h.sendEmail.mock.calls[0]!;
    expect(args.text).toContain("Chrome · Windows");
    expect(args.text).toContain("203.0.113.9");
    expect(args.text).toContain("12:00");
  });

  it("falha no envio não lança", async () => {
    h.sendEmail.mockRejectedValue(new Error("smtp caiu"));
    await expect(
      avisarDispositivoNovo(h.cliente as never, "ana", { ip: null, userAgent: null, quando: new Date() }),
    ).resolves.toBe("falhou");
  });
});
