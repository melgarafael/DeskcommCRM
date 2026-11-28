import { beforeEach, expect, it, vi } from "vitest";
import { consultarAvisos, consultarEspera, consultarHorarios } from "./consultas-da-agenda";
const m = vi.hoisted(() => ({ horarios: vi.fn(), modulo: vi.fn(), config: vi.fn() }));
vi.mock("@/lib/agenda/consulta", () => ({ MAXIMO_DE_DIAS: 62, horariosLivresDaOrg: m.horarios }));
vi.mock("@/lib/agenda/encaixe-supabase", () => ({ configDaEspera: m.config }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: m.modulo }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
const req = { nome: "Consulta", de: "2026-11-30T09:00:00-03:00", ate: "2026-11-30T17:00:00-03:00" };
function consulta() {
  const cadeia = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    is: vi.fn(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn(),
    maybeSingle: vi.fn(),
  };
  const from = vi.fn(() => cadeia);
  return { cadeia, from, db: { from } as unknown as Parameters<typeof consultarHorarios>[0] };
}
beforeEach(() => vi.resetAllMocks());
it("recusa o período invertido antes da leitura e não confunde dois tipos homônimos", async () => {
  const { db, cadeia, from } = consulta();
  expect(await consultarHorarios(db, "A", { ...req, ate: req.de })).toMatchObject({
    estado: "periodo_invalido",
  });
  expect(from).not.toHaveBeenCalled();
  cadeia.limit.mockResolvedValue({ data: [{ id: "1" }, { id: "2" }] });
  expect(await consultarHorarios(db, "A", req)).toMatchObject({ estado: "nome_ambiguo" });
  expect(m.horarios).not.toHaveBeenCalled();
});
it.each([true, false])(
  "mantém o fuso e só oferece horários com cobertura completa (%s)",
  async (parcial) => {
    const { db, cadeia } = consulta();
    cadeia.limit.mockResolvedValue({ data: [{ id: "tipo" }] });
    m.horarios.mockResolvedValue({
      ok: true,
      slots: [{ inicio: new Date(req.de), fim: new Date(req.ate) }],
      fusoDaRegra: "America/Sao_Paulo",
      publicouHorarios: true,
      googleCoberturaParcial: parcial,
      fontesDefasadas: [],
    });
    const r = await consultarHorarios(db, "A", req);
    expect(cadeia.eq).toHaveBeenCalledWith("organization_id", "A");
    expect(m.horarios).toHaveBeenCalledWith(
      db,
      "A",
      expect.objectContaining({ eventTypeId: "tipo", de: new Date(req.de) }),
    );
    expect(r).toMatchObject({
      total_no_periodo: parcial ? null : 1,
      fuso_da_regra: "America/Sao_Paulo",
    });
    expect(r.primeiros_horarios).toHaveLength(parcial ? 0 : 1);
  },
);
it("preserva sem_responsavel para a correção e oculta erro bruto do banco", async () => {
  const { db, cadeia } = consulta();
  cadeia.limit.mockResolvedValue({ data: [{ id: "tipo" }] });
  for (const codigo of ["sem_responsavel", "erro_interno"]) {
    m.horarios.mockResolvedValue({ ok: false, codigo, motivoParaOperador: "detalhe interno" });
    expect(await consultarHorarios(db, "A", req)).toEqual({
      estado: codigo === "erro_interno" ? "indisponivel" : codigo,
    });
  }
});
it("só consulta a fila habilitada e mantém falha distinta de contagem zero", async () => {
  const { db, cadeia, from } = consulta();
  m.modulo.mockResolvedValueOnce(false).mockResolvedValue(true);
  expect((await consultarEspera(db, "A")).estado).toBe("modulo_indisponivel");
  expect(from).not.toHaveBeenCalled();
  cadeia.is.mockResolvedValue({ count: 0 }).mockResolvedValueOnce({ count: null, error: {} });
  expect((await consultarEspera(db, "A")).estado).toBe("indisponivel");
  expect(await consultarEspera(db, "A")).toMatchObject({ aguardando: 0, com_oferta: 0 });
  expect(cadeia.eq).toHaveBeenCalledWith("organization_id", "A");
});
it("lê a configuração e o registro de entrega sem consultar telefone ou contato", async () => {
  const { db, cadeia } = consulta();
  cadeia.limit.mockReturnValue(cadeia);
  cadeia.maybeSingle
    .mockResolvedValueOnce({ data: { ligado: true } })
    .mockResolvedValueOnce({ data: null });
  expect(await consultarAvisos(db, "A")).toMatchObject({
    configuracao: { ligado: true },
    ultima_entrega_registrada: null,
  });
  expect(cadeia.select.mock.calls.map(([colunas]) => colunas)).toEqual([
    "ligado,lembrar_antes,resumo_so_com_agendamento",
    "status,created_at",
  ]);
  expect(cadeia.eq.mock.calls).toEqual([
    ["organization_id", "A"],
    ["organization_id", "A"],
  ]);
});
