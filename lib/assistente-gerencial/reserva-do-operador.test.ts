// @vitest-environment node
import { randomUUID } from "node:crypto";
import { vi, expect, it, beforeEach } from "vitest";
import { horariosLivresDaOrg } from "@/lib/agenda/consulta";
import { marcarAgendamentoHandler } from "@/app/api/v1/agenda/agendamentos/_handler";
import { GET } from "@/app/api/v1/agenda/pessoas/route";
import { requireRole } from "@/lib/auth/require-role";
import {
  consultarTipo,
  prepararReserva,
  gravarReserva,
  revisarReserva,
} from "./reserva-do-operador";
import type { ContextoPlano } from "./preparar-plano";
vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 3).toString("base64") } }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/agenda/consulta", () => ({ horariosLivresDaOrg: vi.fn() }));
vi.mock("@/app/api/v1/agenda/agendamentos/_handler", () => ({ marcarAgendamentoHandler: vi.fn() }));
vi.mock("@/app/api/v1/agenda/pessoas/route", () => ({ GET: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("./recibo-do-operador", () => ({ reciboDaOperacao: vi.fn() }));
const org = randomUUID(),
  usuario = randomUUID(),
  dono = randomUUID(),
  inicio = "2099-08-20T12:00:00.000Z",
  fim = "2099-08-20T12:30:00.000Z";
const contato = { id: randomUUID(), nome: "Lia", versao: "2026-12-01T10:00:00Z" };
const tipo = {
  id: randomUUID(),
  name: "Visita",
  duration_minutes: 30,
  requires_confirmation: true,
  updated_at: contato.versao,
  default_owner_user_id: dono,
  service_enabled: false,
  external_provider: null,
  reminder_enabled: false,
  location_kind: "in_person",
};
const q = {
  select: vi.fn().mockReturnThis(),
  eq: vi.fn().mockReturnThis(),
  ilike: vi.fn().mockReturnThis(),
  limit: vi.fn().mockReturnThis(),
  in: vi.fn().mockReturnThis(),
  throwOnError: vi.fn(),
};
const c = {
  org,
  usuario,
  requestId: randomUUID(),
  db: {
    from: (t: string) =>
      t === "calendar_event_types" ? q : { ...q, throwOnError: async () => ({ data: [] }) },
  },
} as unknown as ContextoPlano;
const livre = {
  ok: true as const,
  slots: [{ inicio: new Date(inicio), fim: new Date(fim) }],
  fusoDaRegra: "America/Sao_Paulo",
  publicouHorarios: true,
  fusoSuposto: false,
  agendaExternaNuncaLida: false,
  googleCoberturaParcial: false,
  fontesDefasadas: [],
};
const preparar = () => prepararReserva(c, contato, "Visita", null, inicio);
beforeEach(() => {
  vi.clearAllMocks();
  q.throwOnError.mockResolvedValue({ data: [tipo] });
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: usuario },
    org: { orgId: org, role: "manager" },
  } as never);
  vi.mocked(GET).mockImplementation(
    async () => Response.json({ data: [{ display_label: "Maria", user_id: dono }] }) as never,
  );
  vi.mocked(horariosLivresDaOrg).mockResolvedValue(livre);
});
it("reserva só a vaga conferida, respeitando a necessidade de confirmação e o responsável", async () => {
  const p = await preparar(),
    id = randomUUID();
  expect(p).toMatchObject({ dono, inicio, fim, situacao: "pending" });
  expect((await preparar()).operacao).toBe(p.operacao);
  expect(marcarAgendamentoHandler).not.toHaveBeenCalled();
  vi.mocked(marcarAgendamentoHandler).mockResolvedValue({ id });
  expect(await gravarReserva(c, p, vi.fn())).toBe(id);
  expect(marcarAgendamentoHandler).toHaveBeenCalledWith(
    c.db,
    expect.objectContaining({
      organization_id: org,
      idempotencyKey: p.operacao,
      revisaoLocal: true,
    }),
    expect.objectContaining({
      contact_id: contato.id,
      owner_user_id: dono,
      event_type_id: tipo.id,
      starts_at: inicio,
    }),
  );
});
it("bloqueia vaga perdida ou tipo alterado antes de gravar", async () => {
  const p = await preparar(),
    antes = vi.fn();
  vi.mocked(horariosLivresDaOrg).mockResolvedValueOnce({ ...livre, slots: [] });
  await expect(gravarReserva(c, p, antes)).rejects.toThrow(/livre/);
  q.throwOnError.mockResolvedValueOnce({ data: [{ ...tipo, updated_at: "2098-12-01T12:00:00Z" }] });
  await expect(revisarReserva(c, p)).rejects.toThrow(/mudaram/);
  expect(antes).not.toHaveBeenCalled();
  expect(marcarAgendamentoHandler).not.toHaveBeenCalled();
});
it("não usa integrações externas, compromissos com lembrete ou agendamentos de serviço", async () => {
  const p = await preparar();
  const antes = vi.fn();
  for (const codigo of [
    "amigo_context_required",
    "feegow_context_required",
    "erro_interno",
  ] as const) {
    const recusa = {
      ok: false as const,
      codigo,
      motivoParaOperador: "Confira a Agenda responsável.",
      motivoParaCliente: "Não ofereça horários.",
    };
    vi.mocked(horariosLivresDaOrg).mockResolvedValueOnce(recusa);
    await expect(preparar()).rejects.toThrow(/Agenda/);
    vi.mocked(horariosLivresDaOrg).mockResolvedValueOnce(recusa);
    await expect(gravarReserva(c, p, antes)).rejects.toThrow(/Agenda/);
  }
  expect(antes).not.toHaveBeenCalled();
  for (const k of [
    { reminder_enabled: true },
    { service_enabled: true },
    { external_provider: "externo" },
  ]) {
    q.throwOnError.mockResolvedValueOnce({ data: [{ ...tipo, ...k }] });
    await expect(preparar()).rejects.toThrow(/Agenda/);
  }
  expect(marcarAgendamentoHandler).not.toHaveBeenCalled();
});

it("mostra ao operador a hora local da agenda sem perder o instante e sem prometer que uma amostra é a grade inteira", async () => {
  const slots = Array.from({ length: 31 }, (_, i) => ({
    inicio: new Date(Date.parse(inicio) + i * 1800000),
    fim: new Date(Date.parse(fim) + i * 1800000),
  }));
  vi.mocked(horariosLivresDaOrg).mockResolvedValueOnce({ ...livre, slots });
  const grade = await consultarTipo(c, "Visita", { de: inicio, ate: slots[30]!.fim.toISOString() });
  expect(grade).toMatchObject({ parcial: true, fuso: "America/Sao_Paulo" });
  if (!("livres" in grade) || !Array.isArray(grade.livres))
    throw Error("A consulta não retornou a grade");
  expect(grade.livres).toHaveLength(30);
  expect(grade.livres[4]).toMatchObject({
    inicio: "2099-08-20T14:00:00.000Z",
    inicio_local: expect.stringMatching(/20\/08\/(?:20)?99.*11:00/),
  });
  expect(marcarAgendamentoHandler).not.toHaveBeenCalled();
});

it("segue o idioma do operador sem mudar o fuso da agenda nem o instante", async () => {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: usuario, idioma: "en" },
    org: { orgId: org, role: "manager" },
  } as never);
  const grade = await consultarTipo(c, "Visita", { de: inicio, ate: fim });
  expect(grade).toMatchObject({
    fuso: "America/Sao_Paulo",
    livres: [{ inicio, fim, inicio_local: expect.stringMatching(/8\/20\/(?:20)?99.*09:00/) }],
  });
});
