// @vitest-environment node
import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { audit } from "@/lib/audit";
import { permitir } from "./implantacao";
import type { PassoEmpresa } from "./implantacao-schema";
import { estadoAgente, localizar, revisarRecurso } from "./reler-implantacao";
import { salvarRecurso } from "./salvar-implantacao";
import type { ContextoPlano } from "./preparar-plano";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => ({ query }) }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: {} }));

const agente = {
  id: randomUUID(),
  kind: "mcp_agent",
  is_default: false,
  updated_at: new Date().toISOString(),
  paused_at: new Date().toISOString(),
  published_version_id: null,
};
const anterior = {
  id: randomUUID(),
  revisao: "10",
  funis: [randomUUID()],
  fontes: [randomUUID()],
  fluxo: { enabled: false, flow_pointer_ids: [] },
  ferramentas: [],
  mesma: true,
  canal: null,
};
const db = {
  from: vi.fn().mockReturnThis(),
  select: vi.fn().mockReturnThis(),
  eq: vi.fn().mockReturnThis(),
  is: vi.fn().mockReturnThis(),
  ilike: vi.fn().mockReturnThis(),
  limit: vi.fn().mockReturnThis(),
  maybeSingle: vi.fn().mockReturnThis(),
  throwOnError: vi.fn(),
};
const c = {
  usuario: randomUUID(),
  org: randomUUID(),
  requestId: randomUUID(),
  db,
} as unknown as ContextoPlano;
const p: PassoEmpresa = {
  tipo: "implantacao",
  id: agente.id,
  conteudo: {
    recurso: "agente",
    nome: "Equipe",
    instrucoes: null,
    funil: null,
    fluxo: "Retorno",
    materiais: ["Guia"],
  },
  anterior: null,
  modo: "vincular",
  fluxo_id: randomUUID(),
  destino: null,
  materiais: [randomUUID()],
  etapas: [],
};
const auth = { ok: true, user: { id: c.usuario }, org: { orgId: c.org } };
const antes = vi.fn(async () => {});
const salvar = (passo: PassoEmpresa) => salvarRecurso(c, passo, "http://localhost", antes);
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireRole).mockResolvedValue(auth as never);
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
  db.throwOnError.mockResolvedValue({ data: agente });
  query.mockResolvedValue({ rows: [anterior] });
});
it("revalida empresa, pessoa e permissão de acesso às etapas antes de consultar", async () => {
  for (const valor of [
    { ok: false },
    { ...auth, user: { id: randomUUID() } },
    { ...auth, org: { orgId: randomUUID() } },
  ]) {
    vi.mocked(requireRole).mockResolvedValueOnce(valor as never);
    await expect(localizar(c, p.conteudo)).rejects.toThrow(/permissão/);
  }
  vi.mocked(requireRole)
    .mockResolvedValueOnce(auth as never)
    .mockResolvedValueOnce({ ok: false } as never);
  await expect(permitir(c, "funil")).rejects.toThrow(/permissão/);
  expect(db.from).not.toHaveBeenCalled();
  vi.mocked(requireSupportWrite).mockResolvedValueOnce(
    new Response(null, { status: 403 }) as never,
  );
  await expect(salvar(p)).rejects.toThrow(/permissão/);
  expect(query).not.toHaveBeenCalled();
});
it("recusa um homônimo, uma versão ausente ou um acompanhamento já habilitado", async () => {
  db.throwOnError.mockResolvedValueOnce({ data: [agente, agente] });
  await expect(localizar(c, p.conteudo)).rejects.toThrow(/mesmo nome/);
  query
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({
      rows: [{ ...anterior, fluxo: { enabled: true, flow_pointer_ids: [] } }],
    });
  for (let i = 0; i < 2; i++) await expect(estadoAgente(c, p)).rejects.toThrow();
  expect(antes).not.toHaveBeenCalled();
});
it("preserva os vínculos anteriores e suspende a revisão se o rascunho mudar", async () => {
  const v = await estadoAgente(c, p);
  expect(v.alteracao).toMatchObject({
    funis: anterior.funis,
    fontes: [...anterior.fontes, ...p.materiais],
    fluxo: { enabled: false, flow_pointer_ids: [p.fluxo_id] },
  });
  expect(db.eq).toHaveBeenCalledWith("organization_id", c.org);
  db.throwOnError.mockResolvedValueOnce({ data: [agente] });
  query.mockResolvedValueOnce({ rows: [{ ...anterior, revisao: "11" }] });
  await expect(revisarRecurso(c, { ...p, anterior: v.estado }, false)).rejects.toThrow();
});
it("uma corrida na gravação do rascunho não gera uma auditoria de sucesso", async () => {
  const v = await estadoAgente(c, p);
  db.throwOnError.mockResolvedValueOnce({ data: [agente] });
  query
    .mockResolvedValueOnce({ rows: [anterior] })
    .mockResolvedValueOnce({ rows: [anterior] })
    .mockResolvedValueOnce({ rowCount: 0 });
  await expect(salvar({ ...p, anterior: v.estado })).rejects.toThrow();
  expect(antes).toHaveBeenCalledOnce();
  expect(query).toHaveBeenLastCalledWith(expect.stringContaining("xmin::text=$4"), [
    c.org,
    p.id,
    anterior.id,
    anterior.revisao,
    anterior.funis,
    [...anterior.fontes, ...p.materiais],
    { enabled: false, flow_pointer_ids: [p.fluxo_id] },
    p.fluxo_id,
  ]);
  expect(audit).not.toHaveBeenCalled();
});
