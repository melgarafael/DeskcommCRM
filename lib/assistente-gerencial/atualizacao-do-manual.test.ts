import { expect, it, vi } from "vitest";
import type * as arquivos from "node:fs/promises";

vi.mock("@/lib/agent-engine/edge/llm/run-model-call", () => ({ tool: vi.fn() }));

// Simula os arquivos e o catálogo entregues por uma versão nova.
vi.mock("node:fs/promises", async (importar) => {
  const fs = await importar<typeof arquivos>();
  const simulado = {
    ...fs,
    readdir: async () => ["nova.json", "incompativel.json"],
    readFile: async (arquivo: string) => {
      if (arquivo.endsWith("incompativel.json")) return "{";
      const modulo = JSON.parse(
        await fs.readFile("curso/licoes/tipos-de-agendamento.json", "utf8"),
      );
      return JSON.stringify({ ...modulo, tela: "/app/recurso-novo" });
    },
  };
  return { ...simulado, default: simulado };
});
vi.mock("@/lib/navigation/catalogo", () => ({
  NAV_CATALOG: [
    { href: "/app/recurso-novo", label: "Recurso novo", description: "Configurar horários" },
    {
      href: "/app/previsoes",
      label: "Previsões",
      description: "Consultar tendências",
      minRole: "admin",
    },
  ],
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn() } }));

import { consultarManual } from "./manual-do-crm";
import { logger } from "@/lib/logger";

it("descobre uma aula nova e preserva o restante do manual se outro arquivo vier inválido", async () => {
  const resultados = await consultarManual(
    "editar duração da consulta",
    "admin",
    ["/app/recurso-novo"],
    "/app",
  );
  expect(resultados[0]).toMatchObject({ href: "/app/recurso-novo", passos: expect.any(Array) });
  expect(logger.warn).toHaveBeenCalledWith("assistente.modulo_do_curso_invalido", {
    arquivo: "incompativel.json",
  });
});

it("descobre uma tela nova sem inventar passos quando só existe descrição no catálogo", async () => {
  const destinos = ["/app/previsoes"];
  const [resultado] = await consultarManual("previsões", "admin", destinos, "/app");
  expect(resultado?.descricao).toBe("Consultar tendências");
  expect(resultado).not.toHaveProperty("passos");
  expect(await consultarManual("previsões", "manager", destinos, "/app")).toEqual([]);
});
