import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import type { PassoEmpresa } from "@/lib/assistente-gerencial/implantacao-schema";
import { ResumoImplantacao, DependenciasDaEmpresa, caminhoRecurso } from "./ResumoImplantacao";
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (k: string) => k }));
afterEach(cleanup);
it("expõe o destino dos vínculos, o estágio de rascunho e as dependências ausentes", () => {
  const p: PassoEmpresa = {
    tipo: "implantacao",
    id: crypto.randomUUID(),
    modo: "vincular",
    anterior: "1",
    conteudo: {
      recurso: "agente",
      nome: "Triagem",
      instrucoes: null,
      fluxo: "Retorno",
      materiais: ["Perguntas"],
      funil: "Projetos",
    },
    fluxo_id: crypto.randomUUID(),
    materiais: [crypto.randomUUID()],
    etapas: [],
    destino: { funil: { id: crypto.randomUUID(), nome: "Projetos" }, etapa: null },
  };
  render(
    <>
      <ResumoImplantacao p={p} />
      <DependenciasDaEmpresa estado={{ canal: false, credencial: false }} />
    </>,
  );
  expect(screen.getByText(/Acrescentar vínculos.*Triagem/)).toBeTruthy();
  for (const nome of [/Perguntas/, /Retorno/, /Projetos/, /Não haverá envio/])
    expect(screen.getByText(nome)).toBeTruthy();
  expect(screen.getByRole("link", { name: /Provedores/ }).getAttribute("href")).toBe(
    "/app/ai/providers",
  );
  expect(screen.getByRole("link", { name: /Conexões/ }).getAttribute("href")).toBe(
    "/app/connections",
  );
  expect(caminhoRecurso(p)).toBe("/app/ai/agents/" + p.id);
  expect(screen.queryByRole("button")).toBeNull();
});
it("uma leitura restrita não vira ausência de credencial ou canal", () => {
  render(<DependenciasDaEmpresa estado={{ canal: null, credencial: null }} />);
  expect(screen.getByText(/com seu acesso/)).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
});
