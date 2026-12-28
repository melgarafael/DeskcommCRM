// @vitest-environment node
import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { revisarPendentes } from "./executar-plano";
import { createAdminClient } from "@/lib/supabase/admin";
import { prepararSetor, revisarSetor, executarSetor } from "./setor-do-operador";
import { definirSetorDaConversa } from "@/lib/atendimento/setor-da-conversa";
import { conversaVisivel, membrosDaEquipe, setoresAtivos } from "./fila-do-operador";
import { catalogoDoOperador } from "./catalogo-do-operador";
import { GET as previa, POST as transferir } from "@/app/api/v1/conversations/[id]/transfer/route";
import { POST as anotar } from "@/app/api/v1/conversations/[id]/notes/route";
import { prepararRepasse, executarAtendimento } from "./repasse-do-operador";
import { type ContextoPlano } from "./preparar-plano";
vi.mock("./fila-do-operador", () => ({
  conversaVisivel: vi.fn(),
  membrosDaEquipe: vi.fn(),
  setoresAtivos: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/atendimento/setor-da-conversa", () => ({ definirSetorDaConversa: vi.fn() }));
vi.mock("./catalogo-do-operador", () => ({ catalogoDoOperador: vi.fn() }));
vi.mock("../assinatura-do-plano", () => ({
  assinarPlano: (dados: unknown) => ({ dados, assinatura: "teste" }),
}));
vi.mock("./preparar-plano", () => ({
  acesso: vi.fn(),
  Impedimento: class extends Error {},
  mudou: "Os dados mudaram.",
}));
vi.mock("@/app/api/v1/conversations/[id]/transfer/route", () => ({ GET: vi.fn(), POST: vi.fn() }));
vi.mock("@/app/api/v1/conversations/[id]/notes/route", () => ({ POST: vi.fn() }));
const c = { org: randomUUID(), usuario: randomUUID(), requestId: randomUUID() } as ContextoPlano;
const conv = {
  id: randomUUID(),
  contact_id: randomUUID(),
  sector_id: null,
  assigned_to_user_id: null,
  contacts: { name: "Joana" },
  status: "open",
  updated_at: new Date().toISOString(),
};
const ana = { user_id: randomUUID(), full_name: "Ana" };
const pedido = {
  conversa: conv.id,
  atendente: "Ana",
  setor_destino: null,
  nota: "Conferir orçamento.",
};
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(catalogoDoOperador).mockResolvedValue([
    { id: "repasse" },
    { id: "nota_interna" },
  ] as never);
  vi.mocked(conversaVisivel).mockResolvedValue(conv as never);
  vi.mocked(membrosDaEquipe).mockResolvedValue([ana]);
  vi.mocked(previa).mockImplementation(async () =>
    Response.json({ data: { numero: null, negocio: { leva: true } } }),
  );
});
it("explica o efeito sobre o negócio e prepara os dois passos sem gravar", async () => {
  const { dados } = await prepararRepasse(c, pedido);
  expect(dados.passos).toMatchObject([
    { tipo: "repasse", destino: ana.user_id, negocio: "acompanha" },
    { tipo: "nota_interna", texto: pedido.nota, aposRepasse: ana.user_id },
  ]);
  expect(transferir).not.toHaveBeenCalled();
  expect(anotar).not.toHaveBeenCalled();
});
it("recusa atendentes homônimos e preserva o dono que assumiu depois da revisão", async () => {
  vi.mocked(membrosDaEquipe).mockResolvedValueOnce([ana, { ...ana, user_id: randomUUID() }]);
  await expect(prepararRepasse(c, pedido)).rejects.toThrow("único atendente");
  const { dados } = await prepararRepasse(c, pedido);
  const passo = dados.passos[0]!;
  if (passo.tipo !== "repasse") throw Error("esperava repasse");
  vi.mocked(conversaVisivel).mockResolvedValue({
    ...conv,
    assigned_to_user_id: randomUUID(),
  } as never);
  await expect(executarAtendimento(c, passo, "http://localhost", vi.fn())).rejects.toThrow(
    "mudaram",
  );
  expect(transferir).not.toHaveBeenCalled();
});
it("preserva o setor sem módulo e usa o novo dono somente depois do repasse conferido", async () => {
  const fila = { id: randomUUID(), name: "Pós-venda" };
  const base = {
    id: conv.id,
    ficha: conv.contact_id,
    pessoa: "Joana",
    setor: null,
    dono: null,
    versao: conv.updated_at,
  };
  vi.mocked(setoresAtivos).mockResolvedValueOnce([]).mockResolvedValue([fila]);
  await expect(prepararSetor(c, base, fila.name, ana.user_id)).rejects.toThrow("setor");
  const passo = await prepararSetor(c, base, fila.name, ana.user_id);
  await revisarSetor(c, passo, false, false);
  vi.mocked(conversaVisivel).mockResolvedValue({
    ...conv,
    assigned_to_user_id: ana.user_id,
  } as never);
  await expect(revisarSetor(c, passo, false, false)).rejects.toThrow("mudaram");
  vi.mocked(definirSetorDaConversa).mockResolvedValue({
    ok: true,
    de: null,
    para: fila.id,
    mudou: true,
    redistribuiu: false,
  });
  await executarSetor(c, passo, vi.fn());
  expect(definirSetorDaConversa).toHaveBeenCalledWith(
    expect.objectContaining({
      conversationId: conv.id,
      sectorId: fila.id,
      revisao: { ficha: conv.contact_id, dono: ana.user_id, setor: null, versao: conv.updated_at },
    }),
  );
});
it("retoma a nota e o setor quando a primeira atribuição já tem recibo", async () => {
  vi.mocked(catalogoDoOperador).mockResolvedValue([
    { id: "repasse" },
    { id: "nota_interna" },
    { id: "setor_da_conversa" },
  ] as never);
  vi.mocked(setoresAtivos).mockResolvedValue([{ id: randomUUID(), name: "Financeiro" }]);
  const { dados } = await prepararRepasse(c, { ...pedido, setor_destino: "Financeiro" });
  const repasse = dados.passos[0]!;
  if (repasse.tipo !== "repasse") throw Error("esperava repasse");
  vi.mocked(conversaVisivel).mockResolvedValue({
    ...conv,
    assigned_to_user_id: ana.user_id,
  } as never);
  const consulta = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockReturnThis(),
    throwOnError: vi.fn().mockResolvedValue({ data: { created_at: conv.updated_at } }),
  };
  vi.mocked(createAdminClient).mockReturnValue({ from: () => consulta } as never);
  const conferidos = [{ id: repasse.operacao, versao: conv.updated_at }];
  await expect(revisarPendentes(c, { ...dados, conferidos }, false)).resolves.toEqual(dados.passos);
});
it("preserva o responsável já correto e mantém a nota que ainda falta", async () => {
  vi.mocked(conversaVisivel).mockResolvedValue({
    ...conv,
    assigned_to_user_id: ana.user_id,
  } as never);
  const { dados } = await prepararRepasse(c, pedido);
  expect(dados.passos).toMatchObject([{ tipo: "nota_interna", aposRepasse: null }]);
  expect(previa).not.toHaveBeenCalled();
});
it("prepara uma nota avulsa sem transferir e recusa o pedido sem acesso à nota", async () => {
  const { dados } = await prepararRepasse(c, { ...pedido, atendente: null });
  expect(dados.passos).toMatchObject([{ tipo: "nota_interna", aposRepasse: null }]);
  expect(previa).not.toHaveBeenCalled();
  vi.mocked(catalogoDoOperador).mockResolvedValue([{ id: "repasse" }] as never);
  await expect(prepararRepasse(c, pedido)).rejects.toThrow("permissão");
});
