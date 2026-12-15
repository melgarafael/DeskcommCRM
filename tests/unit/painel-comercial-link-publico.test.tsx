/**
 * O LINK PÚBLICO DO PAINEL COMERCIAL (TV, sem login), de ponta a ponta sem banco:
 *
 *  - POST/DELETE de `/api/v1/painel-comercial/link-publico` gravam SÓ o hash, a
 *    troca invalida a chave anterior e a revogação apaga; só o ADMIN da área
 *    (`podeAdministrarEmpresa`) mexe: gerente recebe 403 e não vê o bloco na tela;
 *  - a página `/painel/<chave>` responde o MESMO 404 para chave fora do
 *    formato, errada, trocada, revogada, organização que não opera e painel
 *    desligado;
 *  - a chave da organização A só lê a organização A (toda consulta leva o id
 *    dela) e não mostra nada da B;
 *  - a versão pública não desenha controle nenhum (formulário, botão, Roleta,
 *    Configuração), nem com `?aba=config` ou `?aba=roleta` na URL.
 *
 * Os dublês são do banco (um `settings` por organização em memória, que o
 * `gravarLinkPublico` de verdade lê e grava por SQL interpretado aqui), da
 * sessão (`portaDaRota`) e da capacidade (`painelLigado`, lida do mesmo
 * `settings`). O SQL real do jsonb roda nas invariantes, não aqui.
 */
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { zerarCacheDoPainel } from "@/lib/painel-comercial/cache";
import { hashDaChave } from "@/lib/painel-comercial/link-publico";

interface OrgFalsa {
  settings: Record<string, unknown>;
  status: string;
  display_name: string;
  timezone: string;
}

const estado = vi.hoisted(() => ({
  orgs: new Map<string, OrgFalsa>(),
  sessao: "",
  consultas: [] as { sql: string; params: readonly unknown[] }[],
  auditoria: [] as { action: string; metadata?: unknown }[],
  tetoLiberado: true,
  papel: "admin" as string,
}));

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";

function painelDe(org: string): Record<string, unknown> {
  return (estado.orgs.get(org)!.settings.painel_comercial ?? {}) as Record<string, unknown>;
}

// ─── Banco em memória ────────────────────────────────────────────────────────

/** O cliente da transação: entende só as quatro frases de `gravarLinkPublico`. */
const clienteFalso = {
  query: async (sql: string, params: unknown[] = []) => {
    if (/^(begin|commit|rollback)$/.test(sql)) return { rows: [] };
    const org = estado.orgs.get(params[0] as string);
    if (sql.includes("for update")) return { rows: org ? [{ settings: org.settings }] : [] };
    if (!org) return { rows: [] };
    const [, chavePainel, chaveLink, json] = params as [string, string, string, string?];
    const painel = { ...((org.settings[chavePainel] ?? {}) as Record<string, unknown>) };
    if (sql.includes("jsonb_build_object")) painel[chaveLink] = JSON.parse(json!);
    else if (sql.includes("#-")) delete painel[chaveLink];
    else throw new Error(`SQL inesperado: ${sql}`);
    org.settings = { ...org.settings, [chavePainel]: painel };
    return { rows: [] };
  },
  release: () => undefined,
};
const poolFalso = { connect: async () => clienteFalso };

const LEADS_POR_ORG: Record<string, { funil: string; etapa: string; nomeDoFunil: string; leads: number }> = {
  [ORG_A]: { funil: "a0000000-0000-4000-8000-000000000001", etapa: "a0000000-0000-4000-8000-000000000002", nomeDoFunil: "Funil Alfa", leads: 3 },
  [ORG_B]: { funil: "b0000000-0000-4000-8000-000000000001", etapa: "b0000000-0000-4000-8000-000000000002", nomeDoFunil: "Funil Beta", leads: 7 },
};

/** A porta do banco da página: responde por organização, como o `where organization_id = $1`. */
const dbFalso = {
  async query<T>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
    estado.consultas.push({ sql, params });
    const dados = LEADS_POR_ORG[params[0] as string];
    if (!dados) return [];
    if (sql.includes("from public.crm_pipelines")) return [{ id: dados.funil, nome: dados.nomeDoFunil, posicao: 0 }] as T[];
    if (sql.includes("from public.crm_stages")) {
      return [{ id: dados.etapa, pipeline_id: dados.funil, nome: "Etapa única", posicao: 0, is_won: false, is_lost: false }] as T[];
    }
    if (sql.includes("from public.crm_leads") && sql.includes("as campos")) {
      return Array.from({ length: dados.leads }, (_, i) => ({
        id: `${params[0] as string}-lead-${i}`,
        pipeline_id: dados.funil,
        stage_id: dados.etapa,
        status: "open",
        tags: [],
        source: null,
        lost_reason: null,
        lost_from_stage_id: null,
        created_at: "2020-01-01T00:00:00Z",
        closed_at: null,
        stage_changed_at: "2020-01-01T00:00:00Z",
        campos: {},
      })) as T[];
    }
    return [];
  },
  async queryOne<T>(sql: string, params: readonly unknown[] = []): Promise<T | null> {
    estado.consultas.push({ sql, params });
    if (sql.includes("from public.organizations") && sql.includes("->>'hash' = $1")) {
      for (const [id, org] of estado.orgs) {
        const link = (org.settings.painel_comercial as { link_publico?: { hash?: string } } | undefined)?.link_publico;
        if (link?.hash === params[0]) {
          return { id, nome: org.display_name, timezone: org.timezone, status: org.status, settings: org.settings } as T;
        }
      }
      return null;
    }
    if (sql.includes("from public.organizations")) {
      const org = estado.orgs.get(params[0] as string);
      return (org ? { settings: org.settings } : null) as T | null;
    }
    return null;
  },
};

// ─── Dublês ──────────────────────────────────────────────────────────────────

vi.mock("@/lib/db", () => ({ portaDaAplicacao: () => dbFalso }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => poolFalso }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/audit", () => ({
  audit: async (e: { action: string; metadata?: unknown }) => {
    estado.auditoria.push(e);
  },
}));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: estado.tetoLiberado, count: 1, limit: 30, window_sec: 60 }),
}));
vi.mock("@/lib/painel-comercial/porta", async () => {
  const { configPadrao } = await import("@/lib/painel-comercial/config");
  return {
    PAPEL_DA_CONFIGURACAO: "manager",
    alcancaPapel: () => true,
    painelLigado: async (org: string) => painelDe(org).enabled === true,
    portaDaRota: async () => ({
      ok: true,
      user: { id: "00000000-0000-4000-8000-0000000000aa", idioma: "pt-BR", is_platform_admin: false, platform_admin_scope: null, support: null },
      org: { orgId: estado.sessao, role: estado.papel },
      config: configPadrao(),
      t: (texto: string) => texto,
    }),
  };
});
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/i18n/idiomaAnonimo", () => ({ idiomaDoVisitante: async () => "pt-BR" }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: () => {
    throw new Error("NEXT_REDIRECT");
  },
  useRouter: () => ({ refresh: () => undefined }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, prefetch: _p, ...resto }: { href: string; children: React.ReactNode; prefetch?: boolean }) => (
    <a href={href} {...resto}>
      {children}
    </a>
  ),
}));
vi.mock("@/app/app/analise/comercial/_components/GraficoDiario", () => ({ GraficoDiario: () => <div data-grafico /> }));

import { DELETE as revogar, POST as gerar } from "@/app/api/v1/painel-comercial/link-publico/route";
import PainelPublico from "@/app/painel/[chave]/page";

// ─── Ajudantes ───────────────────────────────────────────────────────────────

function organizacao(id: string, extra: Partial<OrgFalsa> = {}) {
  estado.orgs.set(id, {
    settings: { painel_comercial: { enabled: true, papel_minimo: "manager" }, crm: { outra: 1 } },
    status: "active",
    display_name: id === ORG_A ? "Empresa A" : "Empresa B",
    timezone: "America/Sao_Paulo",
    ...extra,
  });
}

async function gerarPara(org: string): Promise<string> {
  estado.sessao = org;
  const resposta = await gerar();
  expect(resposta.status).toBe(201);
  expect(resposta.headers.get("cache-control")).toBe("no-store");
  const { data } = (await resposta.json()) as { data: { chave: string; caminho: string } };
  expect(data.caminho).toBe(`/painel/${data.chave}`);
  return data.chave;
}

async function abrir(chave: string, sp: Record<string, string> = {}): Promise<string> {
  const el = (await PainelPublico({ params: Promise.resolve({ chave }), searchParams: Promise.resolve(sp) })) as ReactElement;
  return renderToStaticMarkup(el);
}

async function status(chave: string, sp: Record<string, string> = {}): Promise<"ok" | "404"> {
  try {
    await abrir(chave, sp);
    return "ok";
  } catch (erro) {
    if (erro instanceof Error && erro.message === "NEXT_NOT_FOUND") return "404";
    throw erro;
  }
}

beforeEach(() => {
  // O cache do painel vive no processo: cada caso começa sem leitura guardada.
  zerarCacheDoPainel();
  estado.orgs.clear();
  estado.consultas.length = 0;
  estado.auditoria.length = 0;
  estado.tetoLiberado = true;
  estado.papel = "admin";
  organizacao(ORG_A);
  organizacao(ORG_B);
});

// ─── Testes ──────────────────────────────────────────────────────────────────

describe("gerar, trocar e revogar o link", () => {
  it("gera: guarda só o hash, preserva o resto do settings e audita sem a chave", async () => {
    const chave = await gerarPara(ORG_A);
    const painel = painelDe(ORG_A);
    expect(painel.link_publico).toMatchObject({ hash: hashDaChave(chave), criado_por: "00000000-0000-4000-8000-0000000000aa" });
    expect(JSON.stringify(estado.orgs.get(ORG_A)!.settings)).not.toContain(chave);
    expect(painel.enabled).toBe(true);
    expect(painel.papel_minimo).toBe("manager");
    expect(estado.orgs.get(ORG_A)!.settings.crm).toEqual({ outra: 1 });
    expect(estado.auditoria).toEqual([
      expect.objectContaining({ action: "painel_comercial.public_link_created", metadata: { substituiu_anterior: false } }),
    ]);
    expect(JSON.stringify(estado.auditoria)).not.toContain(chave);
    expect(JSON.stringify(estado.auditoria)).not.toContain(hashDaChave(chave));
    expect(await status(chave)).toBe("ok");
  });

  it("trocar invalida a chave anterior na hora", async () => {
    const antiga = await gerarPara(ORG_A);
    const nova = await gerarPara(ORG_A);
    expect(nova).not.toBe(antiga);
    expect(estado.auditoria.at(-1)).toMatchObject({ metadata: { substituiu_anterior: true } });
    expect(await status(antiga)).toBe("404");
    expect(await status(nova)).toBe("ok");
  });

  it("revogar apaga o link e a chave para de abrir; revogar de novo não audita", async () => {
    const chave = await gerarPara(ORG_A);
    const resposta = await revogar();
    expect(resposta.status).toBe(200);
    expect(await resposta.json()).toMatchObject({ data: { havia: true } });
    expect(painelDe(ORG_A)).not.toHaveProperty("link_publico");
    expect(painelDe(ORG_A).enabled).toBe(true);
    expect(estado.auditoria.at(-1)).toMatchObject({ action: "painel_comercial.public_link_revoked" });
    expect(await status(chave)).toBe("404");

    const tamanho = estado.auditoria.length;
    expect(await (await revogar()).json()).toMatchObject({ data: { havia: false } });
    expect(estado.auditoria).toHaveLength(tamanho);
  });
});

describe("só o admin da área mexe no link", () => {
  it("gerente (que configura o painel) recebe 403 no POST e no DELETE, e nada muda", async () => {
    const chave = await gerarPara(ORG_A);
    const antes = JSON.stringify(estado.orgs.get(ORG_A)!.settings);
    const auditadas = estado.auditoria.length;
    estado.papel = "manager";

    const post = await gerar();
    expect(post.status).toBe(403);
    expect(await post.json()).toMatchObject({ error: { code: "forbidden" } });
    const del = await revogar();
    expect(del.status).toBe(403);

    expect(JSON.stringify(estado.orgs.get(ORG_A)!.settings)).toBe(antes);
    expect(estado.auditoria).toHaveLength(auditadas);
    expect(await status(chave)).toBe("ok");
  });

  it("o bloco Link para TV só aparece para o admin", async () => {
    const { ConfiguracaoDoPainel } = await import("@/app/app/analise/comercial/_components/ConfiguracaoDoPainel");
    const { configPadrao } = await import("@/lib/painel-comercial/config");
    const tela = (podeGerarLink: boolean) =>
      renderToStaticMarkup(
        <ConfiguracaoDoPainel config={configPadrao()} funis={[]} pesoLiberado={false} podeGerarLink={podeGerarLink} linkPublicoDesde={null} />,
      );
    expect(tela(true)).toContain("Link para TV");
    expect(tela(true)).toContain("Gerar link");
    expect(tela(false)).not.toContain("Link para TV");
    expect(tela(false)).not.toContain("Gerar link");
    expect(tela(false)).toContain("Salvar configuração");
  });
});

describe("a página pública responde o mesmo 404 para tudo que não abre", () => {
  it("formato errado, chave desconhecida, painel desligado e organização parada", async () => {
    const chave = await gerarPara(ORG_A);
    expect(await status("qualquer")).toBe("404");
    expect(await status(`pnl_${"A".repeat(43)}`)).toBe("404");
    expect(await status(chave.slice(0, -1))).toBe("404");

    estado.orgs.get(ORG_A)!.settings.painel_comercial = { ...painelDe(ORG_A), enabled: false };
    expect(await status(chave)).toBe("404");

    estado.orgs.get(ORG_A)!.settings.painel_comercial = { ...painelDe(ORG_A), enabled: true };
    estado.orgs.get(ORG_A)!.status = "suspended";
    expect(await status(chave)).toBe("404");
  });

  it("fora do formato nem consulta o banco", async () => {
    await status("pnl_curta");
    expect(estado.consultas).toHaveLength(0);
  });

  it("acima do teto por IP, não consulta o banco", async () => {
    const chave = await gerarPara(ORG_A);
    estado.tetoLiberado = false;
    const html = await abrir(chave);
    expect(html).toContain("Muitas aberturas seguidas");
    expect(estado.consultas).toHaveLength(0);
  });
});

describe("isolamento e só leitura", () => {
  it("a chave da A só lê a A e não mostra nada da B", async () => {
    const chaveA = await gerarPara(ORG_A);
    await gerarPara(ORG_B);
    estado.consultas.length = 0;

    const html = await abrir(chaveA, { aba: "funil" });
    expect(html).toContain("Funil Alfa");
    expect(html).toContain("Empresa A");
    expect(html).not.toContain("Funil Beta");
    expect(html).not.toContain("Empresa B");

    // Toda consulta depois de achar a organização leva o id da A como 1º parâmetro.
    const depoisDaChave = estado.consultas.filter((c) => !c.sql.includes("->>'hash' = $1"));
    expect(depoisDaChave.length).toBeGreaterThan(0);
    for (const c of depoisDaChave) expect(c.params[0]).toBe(ORG_A);
  });

  it.each(["visao", "funil", "origem", "ligacoes", "disparos", "ranking", "config", "roleta"])(
    "aba %s: sem formulário, sem botão, sem Roleta nem Configuração",
    async (aba) => {
      const chave = await gerarPara(ORG_A);
      const html = await abrir(chave, { aba });
      expect(html).not.toMatch(/<form|<button|<input|<select|<textarea/);
      expect(html).not.toContain("Configuração");
      expect(html).not.toContain("Roleta");
      expect(html).not.toContain("Salvar configuração");
      expect(html).toContain("Atualizado às");
      expect(html).not.toContain("/app/");
    },
  );

  it("nomes de quem moveu o lead: o modo sem e-mail chega ao SQL", async () => {
    const { nomesDeUsuarios } = await import("@/lib/painel-comercial/leitura");
    const u = "00000000-0000-4000-8000-0000000000bb";
    await nomesDeUsuarios(dbFalso, ORG_A, [u], { semEmail: true });
    await nomesDeUsuarios(dbFalso, ORG_A, [u]);
    const [publico, logado] = estado.consultas.filter((c) => c.sql.includes("fn_nomes_dos_membros"));
    expect(publico!.params).toEqual([ORG_A, [u], true]);
    expect(logado!.params).toEqual([ORG_A, [u], false]);
    expect(publico!.sql).toMatch(/case when \$3::boolean then nullif\(trim\(full_name\), ''\)/);
  });
});
