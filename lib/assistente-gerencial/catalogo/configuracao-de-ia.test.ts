// @vitest-environment node
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { requireRole } from "@/lib/auth/require-role";
import type { ContextoPlano } from "./preparar-plano";
import { consultarConfiguracao, prepararConfiguracao } from "./configuracao-de-ia";
import { configuracaoIA, type PassoIA } from "./configuracao-de-ia-schema";
import { faltantes, estadoVersao } from "./vinculos-de-ia";
vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 2).toString("base64") } }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
const org = randomUUID(),
  usuario = randomUUID(),
  agente = randomUUID();
const p: PassoIA = {
  tipo: "configuracao_ia",
  operacao: randomUUID(),
  id: randomUUID(),
  estadoAnterior: null,
  reaproveitar: false,
  pedido: {
    tipo: "roteador",
    nome: "Recepção",
    canal: "Oficina",
    intencoes: [
      {
        nome: "Manutenção",
        agente: "Oficina técnica",
        descricao: "Atender reparos",
        exemplos: ["Quebrou"],
      },
    ],
  },
  agentes: [{ nome: "Oficina técnica", id: agente, previsto: true }],
  materiais: [],
  canal: randomUUID(),
};
const membro = {
  agent_id: agente,
  intent_name: "Manutenção",
  intent_description: "Atender reparos",
  examples: ["Quebrou"],
};
const atual = {
  name: "Recepção",
  channel_session_id: p.canal!,
  created_at: "2026-12-01",
  updated_at: "2026-12-01",
  is_active: false,
  membros: [membro],
};
describe("roteamento revisado", () => {
  it("acrescenta apenas o destino pedido e conserva destinos independentes", () => {
    const outro = { ...membro, agent_id: randomUUID(), intent_name: "Garantia" };
    const existentes = [outro];
    expect(faltantes(p, { ...atual, membros: existentes })).toEqual([membro]);
    expect(existentes).toEqual([outro]);
  });
  it("reconhece o mesmo destino mesmo quando já está ativo", () => {
    expect(faltantes(p, { ...atual, is_active: true })).toEqual([]);
  });
  it("exige pausa para alterar destinos e recusa mudanças de canal", () => {
    expect(() => faltantes(p, { ...atual, is_active: true, membros: [] })).toThrow(/Pause/);
    expect(() => faltantes(p, { ...atual, channel_session_id: randomUUID() })).toThrow();
  });
  it.each([
    { agent_id: randomUUID() },
    { intent_name: "Orçamentos" },
    { examples: ["Ajuda"] },
    { intent_description: "Orientar vendas" },
  ])("recusa substituir uma intenção existente %o", (alteracao) => {
    expect(() => faltantes(p, { ...atual, membros: [{ ...membro, ...alteracao }] })).toThrow(
      /diferente/,
    );
  });
});
it("recusa escolher organização e ativação no pedido de roteamento", () => {
  expect(
    configuracaoIA.safeParse({ ...p.pedido, organization_id: org, is_active: true }).success,
  ).toBe(false);
});
it("invalida a revisão se o editor salvou outra versão do mesmo rascunho", () => {
  const v = { id: agente, versao: 1, revisao: "203", criada: "2026-12-01", fontes: [randomUUID()] };
  expect(estadoVersao(v)).not.toBe(estadoVersao({ ...v, revisao: "204" }));
  expect(estadoVersao(v)).not.toBe(estadoVersao({ ...v, fontes: [] }));
});
it("uma tela oculta ou sessão de outra empresa impede consultar e preparar antes de acessar o banco", async () => {
  const from = vi.fn(),
    c = { org, usuario, requestId: randomUUID(), db: { from } } as unknown as ContextoPlano;
  await expect(consultarConfiguracao(c, "memoria", null, [])).rejects.toThrow(/permissão/);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: randomUUID() },
    user: { id: usuario },
  } as Awaited<ReturnType<typeof requireRole>>);
  await expect(
    prepararConfiguracao(
      c,
      { tipo: "memoria", nome: "Prazo", texto: "Dois dias", validade: null },
      [],
    ),
  ).rejects.toThrow(/permissão/);
  expect(from).not.toHaveBeenCalled();
});
