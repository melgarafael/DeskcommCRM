// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { createClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/auth/require-role";
import { proporPrazo } from "./prazo-da-tarefa";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
const pedido = { titulo: "ligar", dia: "2040-01-01", hora: "16:00" };
const tarefa = {
  id: "alvo",
  title: "Ligar",
  due_date: "prazo",
  updated_at: "versao",
  status: "pending",
};
const buscar = () => proporPrazo("empresa", "gestor", "pedido", pedido);
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: "empresa" },
    user: { id: "gestor" },
  } as never);
});
it("sem permissão de edição não busca nem devolve prévia", async () => {
  vi.mocked(requireRole).mockResolvedValueOnce({ ok: false } as never);
  expect(await buscar()).toEqual({ estado: "acesso_restrito" });
  expect(createClient).not.toHaveBeenCalled();
});
it.each([
  { data: [], estado: "nenhuma_tarefa_visivel_atribuida_a_voce_com_esse_titulo" },
  { data: [tarefa, tarefa], estado: "varias_tarefas_refine_o_titulo" },
  { data: [{ ...tarefa, status: "done" }], estado: "tarefa_fechada" },
  { data: [{ ...tarefa, due_date: null }], estado: "sem_prazo_ou_versao_edite_em_tarefas" },
  {
    data: [{ ...tarefa, recurrence: { ativa: true } }],
    estado: "serie_recorrente_edite_em_tarefas",
  },
  {
    data: [{ ...tarefa, recurrence_source_id: "serie" }],
    estado: "serie_recorrente_edite_em_tarefas",
  },
  { data: [tarefa], estado: null },
])("restringe a consulta e exige um alvo único: $estado", async ({ data, estado }) => {
  const q = {
    eq: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    ilike: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue({ data }),
  };
  vi.mocked(createClient).mockResolvedValue({ from: () => q } as never);
  expect(await buscar()).toEqual(
    estado
      ? { estado }
      : {
          proposta: { ...pedido, titulo: "Ligar", id: "alvo", versao: "versao", anterior: "prazo" },
        },
  );
  expect(q.eq.mock.calls).toEqual([
    ["organization_id", "empresa"],
    ["assigned_to", "gestor"],
  ]);
});
