import { expect, it } from "vitest";
import { consultarManual } from "./manual-do-crm";

it("localiza o procedimento do curso mesmo com a pergunta feita em outra tela", async () => {
  const achados = await consultarManual(
    "editar duração da consulta",
    "admin",
    ["/app/settings/tenant/agenda", "/app/kanban"],
    "/app/kanban",
  );
  expect(achados[0]?.href).toBe("/app/settings/tenant/agenda");
  expect(achados[0]?.passos?.length).toBeGreaterThan(0);
  expect(achados[0]?.passos?.[0]).toContain('clique em "Editar"');
  expect(achados[0]).not.toHaveProperty("antes");
});
it("restringe ao catálogo, ao papel e aos destinos da interface", async () => {
  expect(
    await consultarManual(
      "Conectar um canal",
      "manager",
      ["/app/connections", "/admin/tenants"],
      "/app",
    ),
  ).toEqual([]);
  expect(await consultarManual("kanban", "admin", [], "/app")).toEqual([]);
  expect(await consultarManual("xyzabcdef", "admin", ["/app/kanban"], "/app/kanban")).toEqual([]);
});
