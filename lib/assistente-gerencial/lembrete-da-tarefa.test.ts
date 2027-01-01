// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/auth/require-role";
import { conferirLembrete } from "./lembrete-da-tarefa";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));

const auth = { ok: true, org: { orgId: "empresa" }, user: { id: "gestor" } };
const tarefa = { id: "interna", status: "pending", due_date: "2026-12-14T18:00:00Z" };
const consultar = (titulo: string | null = "Ligar") =>
  conferirLembrete("empresa", "gestor", "req", titulo, "America/Sao_Paulo");
const query = () => ({
  eq: vi.fn().mockReturnThis(),
  select: vi.fn().mockReturnThis(),
  order: vi.fn().mockReturnThis(),
  in: vi.fn().mockReturnThis(),
  ilike: vi.fn().mockReturnThis(),
  limit: vi.fn(),
});
function preparar(preferencias = {}) {
  const tarefas = query(),
    avisos = query();
  tarefas.limit.mockResolvedValue({ data: [tarefa] });
  avisos.limit.mockResolvedValue({ data: [] });
  const from = vi.fn().mockReturnValueOnce(tarefas).mockReturnValueOnce(avisos);
  const getUser = vi.fn().mockResolvedValue({
    data: {
      user: {
        id: "gestor",
        user_metadata: { lembretes_de_tarefa: { whatsapp_numero: "privado", ...preferencias } },
      },
    },
  });
  vi.mocked(createClient).mockResolvedValue({ auth: { getUser }, from } as never);
  return { tarefas, avisos, from, getUser };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-14T17:05:00Z"));
  vi.mocked(requireRole).mockResolvedValue(auth as never);
});
afterEach(() => vi.useRealTimers());

it("distingue a janela de aviso do registro e limita a consulta à ocasião da pessoa", async () => {
  const { tarefas, avisos } = preparar();
  const resultado = await consultar("Ligar_50%");
  expect(resultado).toMatchObject({
    inicio_da_janela_atual: expect.stringContaining("14:00"),
    prazo: expect.stringContaining("15:00"),
    regra_no_momento: "task_due",
    avisos_na_central_para_este_prazo: [],
  });
  expect(tarefas.ilike).toHaveBeenCalledWith("title", "%Ligar\\_50\\%%");
  for (const q of [tarefas, avisos])
    expect(q.eq).toHaveBeenCalledWith("organization_id", "empresa");
  expect(tarefas.eq).toHaveBeenCalledWith("assigned_to", "gestor");
  expect(avisos.eq).toHaveBeenCalledWith("para_user_id", "gestor");
  expect(avisos.eq).toHaveBeenCalledWith("ref_kind", "task");
  expect(avisos.eq).toHaveBeenCalledWith("ref_id", "interna");
  expect(avisos.eq).toHaveBeenCalledWith("task_reminder_due_at", tarefa.due_date);
  expect(JSON.stringify(resultado)).not.toMatch(/privado|interna/);
});
it("aviso gravado continua sendo evidência mesmo com a preferência hoje desligada", async () => {
  const { avisos } = preparar({ task_due: false });
  avisos.limit.mockResolvedValue({
    data: [{ kind: "task_due", created_at: "2026-12-14T17:02:00Z", status: "resolved" }],
  });
  expect(await consultar()).toMatchObject({
    regra_no_momento: null,
    inicio_da_janela_atual: null,
    avisos_na_central_para_este_prazo: [
      { tipo: "task_due", registro: expect.stringContaining("14:02"), situacao: "resolved" },
    ],
  });
});
it("preferências sem título não leem tarefas nem retornam o número do perfil", async () => {
  const { from } = preparar({ antecedencia_min: 15 });
  expect(await consultar(null)).toEqual({
    preferencias: { antes_do_prazo_minutos: 15, ao_vencer: false },
  });
  expect(from).not.toHaveBeenCalled();
});
it.each([
  { data: [], estado: "nenhuma_tarefa_visivel_atribuida_a_voce_com_esse_titulo" },
  { data: [tarefa, tarefa], estado: "varias_tarefas_refine_o_titulo" },
  { data: [{ ...tarefa, due_date: null }], estado: "sem_prazo" },
])("não atribui alertas em caso de $estado", async ({ data, estado }) => {
  const { tarefas, from } = preparar();
  tarefas.limit.mockResolvedValue({ data });
  expect(await consultar()).toMatchObject({ estado });
  expect(from).toHaveBeenCalledExactlyOnceWith("crm_tasks");
});
it("recusa uma sessão divergente e não substitui falha de perfil pelo padrão", async () => {
  const { from, getUser } = preparar();
  getUser
    .mockResolvedValueOnce({ data: { user: { id: "outro" } } })
    .mockResolvedValueOnce({ error: true });
  for (let i = 0; i < 2; i++)
    expect(await consultar()).toEqual({ estado: "consulta_indisponivel" });
  expect(from).not.toHaveBeenCalled();
});
it("sem permissão ou com outra empresa não consulta tarefas", async () => {
  vi.mocked(requireRole)
    .mockResolvedValueOnce({ ok: false } as never)
    .mockResolvedValueOnce({ ...auth, org: { orgId: "outra" } } as never);
  for (let i = 0; i < 2; i++) expect(await consultar()).toEqual({ estado: "acesso_restrito" });
  expect(createClient).not.toHaveBeenCalled();
});
it("respeita a permissão própria da Central e não confunde falha com ausência", async () => {
  const { from } = preparar();
  vi.mocked(requireRole)
    .mockResolvedValueOnce(auth as never)
    .mockResolvedValueOnce({ ok: false } as never);
  expect(await consultar()).toMatchObject({ central: "acesso_restrito" });
  expect(from).toHaveBeenCalledExactlyOnceWith("crm_tasks");
  preparar().avisos.limit.mockResolvedValue({ error: true });
  expect(await consultar()).toMatchObject({ central: "consulta_indisponivel" });
});
