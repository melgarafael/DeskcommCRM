// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { consultarAgenda, revisarAgenda } from "./agenda-do-operador";
import { gradeConferida } from "../grade-do-operador";
import { horariosLivresDaOrg } from "@/lib/agenda/consulta";
import { requireRole } from "@/lib/auth/require-role";
import { GET as chamadas } from "@/app/api/v1/calls/route";
import type { ContextoPlano } from "./preparar-plano";
import type { PassoAgenda } from "./agenda-do-operador-schema";

vi.mock("@/lib/agenda/consulta", () => ({ horariosLivresDaOrg: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/app/api/v1/calls/route", () => ({ GET: vi.fn() }));
const org = randomUUID(),
  usuario = randomUUID(),
  id = randomUUID();
const de = new Date("2030-02-01T10:00:00Z"),
  ate = new Date(+de + 1800000);
function contexto(dados: unknown[] = []) {
  const q = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    ilike: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    throwOnError: vi.fn().mockResolvedValue({ data: dados }),
  };
  const from = vi.fn(() => q);
  const c = { org, usuario, requestId: randomUUID(), db: { from } } as unknown as ContextoPlano;
  return { q, from, c };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: org },
    user: { id: usuario },
  } as never);
});
it("reconsulta a agenda pessoal da sessão e recusa uma tela oculta", async () => {
  const { q, c, from } = contexto([{ status: "token_expired", last_sync_at: null }]);
  const pedido = { area: "agenda_pessoal", provedor: "google_calendar" } as const;
  await expect(consultarAgenda(c, pedido, [])).rejects.toThrow("permissão");
  expect(from).not.toHaveBeenCalled();
  const anterior = await consultarAgenda(c, pedido, ["/app/agenda"]);
  expect(anterior).toMatchObject({ contas: [{ status: "token_expired" }] });
  q.throwOnError.mockResolvedValueOnce({
    data: [{ status: "healthy", last_sync_at: de.toISOString() }],
  });
  expect(await consultarAgenda(c, pedido, ["/app/agenda"])).toMatchObject({
    contas: [{ status: "healthy" }],
  });
  expect(q.eq).toHaveBeenCalledWith("organization_id", org);
  expect(q.eq).toHaveBeenCalledWith("user_id", usuario);
  expect(q.eq).toHaveBeenCalledWith("provider", "google_calendar");
});
it("telefonia só repassa o estado, a direção e os tempos da chamada", async () => {
  const { c } = contexto();
  vi.mocked(chamadas).mockResolvedValue(
    Response.json({
      data: [
        {
          status: "busy",
          direction: "outbound",
          started_at: de.toISOString(),
          answered_at: null,
          duration_seconds: 0,
          from_number: "pessoal",
          transcript: "privado",
        },
      ],
    }),
  );
  expect(await consultarAgenda(c, { area: "telefonia" }, ["/app/calls"])).toEqual({
    tela: "/app/calls",
    chamadas: [
      {
        status: "busy",
        direction: "outbound",
        started_at: de.toISOString(),
        answered_at: null,
        duration_seconds: 0,
      },
    ],
  });
});
it.each(["fora da jornada", "nunca sincronizada", "cobertura parcial", "fonte defasada"])(
  "recusa disponibilidade quando a agenda está %s",
  async (motivo) => {
    const { c } = contexto();
    vi.mocked(horariosLivresDaOrg).mockResolvedValue({
      ok: true,
      slots: [{ inicio: de, fim: ate }],
      publicouHorarios: motivo !== "fora da jornada",
      agendaExternaNuncaLida: motivo === "nunca sincronizada",
      googleCoberturaParcial: motivo === "cobertura parcial",
      fontesDefasadas: motivo === "fonte defasada" ? [{}] : [],
    } as never);
    await expect(gradeConferida(c, { de, ate })).rejects.toThrow("sincronização");
  },
);
it("recusa compromisso privado, homônimos e revisão desatualizada antes da escrita", async () => {
  const linha = {
    id,
    title: "Visita",
    revision: 2,
    owner_user_id: usuario,
    status: "confirmed",
    authority: "local",
    contact_id: null,
    time_zone: "UTC",
    starts_at: de.toISOString(),
    ends_at: ate.toISOString(),
  };
  const p: PassoAgenda = {
    id,
    tipo: "compromisso",
    operacao: randomUUID(),
    revisao: 1,
    titulo: "Visita",
    inicio: linha.starts_at,
    fim: linha.ends_at,
    fuso: "UTC",
    dono: usuario,
    responsavel: "Pessoa de prova",
    alteracao: { acao: "cancelar", motivo: "A pedido da pessoa" },
  };
  await expect(revisarAgenda(contexto([linha]).c, p)).rejects.toThrow("mudaram");
  for (const linhas of [
    [linha, linha],
    [{ ...linha, contact_id: randomUUID(), contato: { is_personal: true, is_anonymized: false } }],
  ]) {
    await expect(
      consultarAgenda(
        contexto(linhas).c,
        { area: "compromisso", titulo: "Visita", inicio_atual: null },
        ["/app/agenda"],
      ),
    ).rejects.toThrow("único compromisso visível");
  }
});

it("distingue conexão ausente, ambígua, única e falha de consulta sem revelar as alternativas", async () => {
  const { q, c } = contexto();
  const ler = () => consultarAgenda(c, { area: "conexao", nome: "Ateliê" }, ["/app/connections"]);
  await expect(ler()).resolves.toMatchObject({
    busca: "Ateliê",
    conexao: { estado: "nenhuma_conexao_visivel" },
  });
  expect(q.eq).toHaveBeenCalledWith("organization_id", org);
  expect(q.is).toHaveBeenCalledWith("archived_at", null);
  const primeira = { display_name: "Ateliê Centro", status: "connected" };
  q.throwOnError.mockResolvedValueOnce({ data: [primeira, { display_name: "Ateliê Sul" }] });
  const varias = await ler();
  expect(varias).toMatchObject({ conexao: { estado: "varias_conexoes_refine_o_nome" } });
  expect(JSON.stringify(varias)).not.toContain("Centro");
  q.throwOnError.mockResolvedValueOnce({ data: [primeira] });
  await expect(ler()).resolves.toMatchObject({ conexao: primeira });
  q.throwOnError.mockRejectedValueOnce(Error("consulta falhou"));
  await expect(ler()).rejects.toThrow("consulta falhou");
});
it("não consulta conexões sem o papel exigido", async () => {
  const { from, c } = contexto();
  vi.mocked(requireRole).mockResolvedValueOnce({ ok: false } as never);
  await expect(
    consultarAgenda(c, { area: "conexao", nome: "Ateliê" }, ["/app/connections"]),
  ).rejects.toThrow("permissão");
  expect(from).not.toHaveBeenCalled();
});
