// @vitest-environment node
import { beforeEach, it, expect, vi } from "vitest";
import { consultarVinculos } from "./vinculos-da-tarefa";
import { createClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/auth/require-role";
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
const acesso = { ok: true, user: { id: "gestor" }, org: { orgId: "empresa" } };
const buscar = () =>
  consultarVinculos("empresa", "gestor", "pedido", {
    busca: { contato: "Âna", com_negocio: true, titulo_negocio: null },
  });
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireRole).mockResolvedValue(acesso as never);
});
it("sem permissão de negócio não busca nem lista contatos", async () => {
  vi.mocked(requireRole)
    .mockResolvedValueOnce(acesso as never)
    .mockResolvedValueOnce({ ok: false } as never);
  expect(await buscar()).toHaveProperty("erro");
  expect(createClient).not.toHaveBeenCalled();
});
it("exclui pessoais e procura negócios apenas entre contatos visíveis da empresa", async () => {
  const q = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    like: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValueOnce({
      data: [{ id: "b", title: "Proposta", contato: { id: "a", name: "Ana" } }],
    }),
  };
  vi.mocked(createClient).mockResolvedValue({ from: () => q } as never);
  expect(await buscar()).toEqual({
    opcoes: [{ contact_id: "a", contato: "Ana", lead_id: "b", negocio: "Proposta" }],
  });
  expect(q.eq).toHaveBeenCalledWith("organization_id", "empresa");
  expect(q.eq).toHaveBeenCalledWith("contato.organization_id", "empresa");
  expect(q.eq).toHaveBeenCalledWith("contato.is_personal", false);
  expect(q.eq).toHaveBeenCalledWith("contato.is_anonymized", false);
  expect(q.is).toHaveBeenCalledWith("contato.is_merged_into", null);
  expect(q.like).toHaveBeenCalledWith("contato.busca_sem_acento", "*ana*");
  expect(q.select).toHaveBeenCalledWith("id,title,contato:contact_id!inner(id,name,display_name)");
  expect(q.eq).toHaveBeenCalledWith("status", "open");
});

it("recusa nome técnico e apelido privado na revisão, aceitando o nome do perfil", async () => {
  const contato = { id: "a", name: null, display_name: "12345@s.whatsapp.net" };
  const q = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    like: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi
      .fn()
      .mockResolvedValueOnce({ data: [contato] })
      .mockResolvedValueOnce({ data: [{ ...contato, address_book_name: "Apelido privado" }] })
      .mockResolvedValueOnce({
        data: [{ ...contato, display_name: "Ana", address_book_name: "Apelido privado" }],
      }),
  };
  vi.mocked(createClient).mockResolvedValue({ from: () => q } as never);
  const consulta = () =>
    consultarVinculos("empresa", "gestor", "pedido", {
      busca: { contato: "Ana", com_negocio: false, titulo_negocio: null },
    });
  expect(await consulta()).toHaveProperty("erro");
  expect(await consulta()).toHaveProperty("erro");
  expect(q.select).toHaveBeenCalledWith("id,name,display_name");
  expect(await consulta()).toMatchObject({ opcoes: [{ contato: "Ana", contact_id: "a" }] });
});
