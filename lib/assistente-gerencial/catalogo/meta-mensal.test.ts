// @vitest-environment node
import { expect, it, vi } from "vitest";
import { consultarMetas } from "./meta-mensal";
import { lerMetasDoMes } from "@/lib/metrics/metas-do-mes";
import { consultarGestao } from "./gestao-da-empresa";
import { createAdminClient } from "@/lib/supabase/admin";
import { modulosLigados } from "@/lib/instalacao/modulos";
import { requireRole } from "@/lib/auth/require-role";
import type { ContextoPlano } from "./preparar-plano";
vi.mock("@/lib/metrics/metas-do-mes", () => ({ lerMetasDoMes: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/instalacao/modulos", () => ({ modulosLigados: vi.fn() }));
const c = { org: "org", usuario: "pessoa", db: {}, requestId: "req" } as ContextoPlano;
const empresa = { mes: "2028-02", destino: { escopo: "empresa" } } as const;
const autorizar = () =>
  vi
    .mocked(requireRole)
    .mockResolvedValue({ ok: true, org: { orgId: c.org }, user: { id: c.usuario } } as never);
it("separa meta corporativa de funil e vendedor, usa o mês local e não revela identificadores", async () => {
  autorizar();
  const m = {
    indicador: "valor_vendido",
    alvo: 230055,
    moeda: "BRL",
    realizado: 120000,
    falta: 110055,
    atingida: false,
    percentual: 52,
    pipeline_id: null,
    vendedor_id: null,
    id: "privado",
  };
  vi.mocked(lerMetasDoMes).mockResolvedValueOnce({
    ok: true,
    metas: [m, { ...m, pipeline_id: "outro" }, { ...m, vendedor_id: "pessoa" }],
  } as never);
  const r = await consultarMetas(c, empresa, "America/Sao_Paulo", []);
  expect(lerMetasDoMes).toHaveBeenCalledWith(
    expect.objectContaining({
      orgId: c.org,
      periodo: "2028-02-01",
      de: "2028-02-01T03:00:00.000Z",
      ate: "2028-03-01T03:00:00.000Z",
    }),
  );
  expect(r.metas).toEqual([
    {
      indicador: "valor_vendido",
      moeda: "BRL",
      alvo: 2300.55,
      realizado: 1200,
      falta: 1100.55,
      atingida: false,
      percentual: 52,
    },
  ]);
});
it("não confunde ausência com zero e não calcula saldo com leitura truncada", async () => {
  autorizar();
  vi.mocked(lerMetasDoMes)
    .mockResolvedValueOnce({ ok: true, metas: [] } as never)
    .mockResolvedValueOnce({
      ok: true,
      metas: [
        {
          indicador: "valor_vendido",
          alvo: 50000,
          moeda: "BRL",
          realizado_truncado: true,
          pipeline_id: null,
          vendedor_id: null,
        },
      ],
    } as never);
  expect((await consultarMetas(c, empresa, "UTC", [])).estado).toBe("sem_meta");
  const r = await consultarMetas(c, empresa, "UTC", []);
  expect(r.metas[0]).toMatchObject({ parcial: true });
  expect(r.metas[0]).not.toHaveProperty("falta");
});
it("exige tela visível e administrador da própria empresa para consultar os módulos", async () => {
  const p = { area: "modulos", busca: null } as const;
  await expect(consultarGestao(c, p, [])).rejects.toThrow("permissão");
  vi.mocked(requireRole).mockResolvedValueOnce({
    ok: true,
    org: { orgId: "outra" },
    user: { id: c.usuario },
  } as never);
  await expect(consultarGestao(c, p, ["/app/settings/modulos"])).rejects.toThrow("permissão");
  expect(requireRole).toHaveBeenCalledWith("admin", expect.anything());
});
it("não abre dados de funil sem acesso ao quadro", async () => {
  autorizar();
  await expect(
    consultarMetas(c, { ...empresa, destino: { escopo: "funil", nome: "Loja" } }, "UTC", []),
  ).rejects.toThrow("permissão");
});

it("distingue a escolha da empresa da disponibilidade no servidor e omite configurações privadas", async () => {
  autorizar();
  const db = {
    from: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    single: vi.fn().mockReturnThis(),
    throwOnError: vi
      .fn()
      .mockResolvedValue({
        data: { settings: { financeiro: { ativa: false }, outro: "privado" } },
      }),
  };
  vi.mocked(createAdminClient).mockReturnValue(db as never);
  vi.mocked(modulosLigados).mockResolvedValue(["financeiro", "honorarios"]);
  const tela = "/app/settings/modulos";
  const r = await consultarGestao(c, { area: "modulos", busca: null }, [tela]);
  expect(db.eq).toHaveBeenCalledWith("id", c.org);
  expect(modulosLigados).toHaveBeenCalledWith(db, c.org);
  expect(r).toMatchObject({
    modulos: expect.arrayContaining([
      { nome: "Comandas", estado: "desligado_na_empresa" },
      { nome: "Honorários", estado: "ligado" },
      { nome: "Serviços", estado: "indisponivel_ou_nao_lido" },
    ]),
  });
  expect(JSON.stringify(r)).not.toContain("privado");
});
