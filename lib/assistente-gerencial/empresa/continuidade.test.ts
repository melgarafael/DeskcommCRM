// @vitest-environment node
import { it, expect, vi } from "vitest";
import { conferirOrigem } from "./internas";
import { exigeAdministrador } from "./acesso-operacoes";
import { saldoDaComanda, saldoDasParcelas } from "./financeiro";
import { resumoDeRegras, pedidoDeConferencia } from "./estrutura";
import { conferirMapa } from "../studio/conferir-mapa";
const { filtro, resultado } = vi.hoisted(() => ({
  filtro: vi.fn().mockReturnThis(),
  resultado: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({ select: () => ({ eq: filtro, maybeSingle: resultado }) }),
  }),
}));
vi.mock("../preparar-plano", () => ({ Impedimento: class extends Error {}, mudou: "mudou" }));
it("exige mapa da mesma empresa na mesma versão e falha fechado", async () => {
  const ref = { id: "mapa", versao: "2026-04-05T00:00:00Z" };
  resultado
    .mockResolvedValueOnce({ data: { id: ref.id } })
    .mockResolvedValueOnce({ data: null })
    .mockResolvedValueOnce({ error: { code: "erro" } });
  await conferirMapa("org", ref);
  expect(filtro.mock.calls).toEqual([
    ["organization_id", "org"],
    ["id", "mapa"],
    ["updated_at", ref.versao],
  ]);
  await expect(conferirMapa("org", ref)).rejects.toThrow();
  await expect(conferirMapa("org", ref)).rejects.toThrow();
});
it("a conferência aceita áreas conhecidas, sem instruções, segredos ou ferramentas arbitrárias", () => {
  for (const entrada of [
    { areas: ["crm_create_task"] },
    { areas: ["funil"], organization_id: "org" },
    { areas: [] },
  ])
    expect(pedidoDeConferencia.safeParse(entrada).success).toBe(false);
  const regra = { name: "Teste", is_active: false, quantidade_de_condicoes: 0 };
  const r = resumoDeRegras(
    Array(30).fill({ ...regra, actions: [{ url: "privado" }], token: "privado" }),
  );
  expect(r).toMatchObject({ total: 30, ativas: 0, pausadas: 30, parcial: true, sem_condicoes: 30 });
  expect(r.regras).toHaveLength(25);
  expect(JSON.stringify(r)).not.toContain("privado");
  expect(() => resumoDeRegras(undefined)).toThrow();
});
it("recupera somente o saldo da comanda, inclusive com itens repetidos, sem aceitar descontos diferentes", () => {
  const item = { descricao: "Hora", quantidade: 2, unitario_centavos: 1300 };
  const q = {
    acao: "abrir_comanda" as const,
    contato: "Joana",
    moeda: "BRL",
    retomar: true as const,
    itens: [item, item, { ...item, descricao: "Base" }],
  };
  const a = {
    description: "Hora",
    quantity: 2,
    unit_price_cents: 1300,
    discount_cents: 0,
    total_cents: 2600,
  };
  expect(saldoDaComanda(q, [a, a])).toBe(2);
  for (const b of [
    { ...a, quantity: 1 },
    { ...a, total_cents: 0 },
    { ...a, discount_cents: 10 },
    { ...a, description: "Base" },
  ])
    expect(() => saldoDaComanda(q, [b])).toThrow();
  expect(() => saldoDaComanda(q, [a, a, a])).toThrow();
});
it("uma parcela recebida, vinculada, fora de ordem, em outra moeda ou com vencimento alterado impede a continuação", () => {
  const q = {
    acao: "parcelas_de_honorarios" as const,
    negocio: "Projeto",
    moeda: "BRL",
    parcelas: [
      { valor_centavos: 100, vencimento: "2028-04-02" },
      { valor_centavos: 150, vencimento: "2028-05-02" },
    ],
  };
  const a = {
    numero: 1,
    valor_cents: 100,
    vencimento: "2028-04-02",
    currency: "BRL",
    financial_entry_id: null,
    status: "pendente",
  };
  expect(saldoDasParcelas(q, [a])).toEqual(1);
  for (const campo of [
    { status: "pago" },
    { financial_entry_id: "id" },
    { numero: 2 },
    { currency: "USD" },
    { valor_cents: 99 },
    { vencimento: "2028-04-01" },
  ])
    expect(() => saldoDasParcelas(q, [{ ...a, ...campo }])).toThrow();
});

it("não aceita delegar a escolha da principal nem juntar consentimento ou aprovação de outro pedido", () => {
  const q = { acao: "unir_fichas" as const, contato: "Rita A", duplicada: "Rita B" };
  const t = "Junte Rita B com Rita A e mantenha Rita A como principal";
  expect(exigeAdministrador(q.acao)).toBe(true);
  expect(() =>
    conferirOrigem({ ...q, contato: q.duplicada, duplicada: q.contato }, t, 1),
  ).toThrow();
  expect(() => conferirOrigem(q, t, 1)).not.toThrow();
  for (const msg of ["Junte Rita A e Rita B", "Não " + t, t + "?", t.replace("Rita B", "Rita C")])
    expect(() => conferirOrigem(q, msg, 1)).toThrow();
  expect(() => conferirOrigem(q, t, 2)).toThrow();
  const r = { acao: "registrar_recusa_de_ofertas" as const, contato: q.contato };
  expect(exigeAdministrador(r.acao)).toBe(true);
  expect(() => conferirOrigem(r, "Desfaça a recusa de ofertas de Rita A", 1)).toThrow();
  expect(() => conferirOrigem(r, "Rita A recusou ofertas", 1)).not.toThrow();
  expect(() => conferirOrigem(r, "Rita A autorizou marketing", 1)).toThrow();
});

it("distingue valores iniciais nulos de recusas, concessões e novos escopos", async () => {
  const { semHistoricoDeConsentimento: livre } = await import("./fichas");
  const estado = { granted_at: null, source: null, version: null };
  const inicial = { marketing: estado, transactional: estado, profiling: estado };
  expect(livre({})).toBe(true);
  expect(livre(inicial)).toBe(true);
  for (const v of [
    null,
    { ...inicial, novo: estado },
    ...["granted_at", "source", "declined_at"].map((c) => ({
      ...inicial,
      marketing: { ...estado, [c]: "preenchido" },
    })),
  ])
    expect(livre(v)).toBe(false);
});
