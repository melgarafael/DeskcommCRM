// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { aulasDaEmpresa } from "./aulas-da-empresa";
import { consultarManual } from "./manual-do-crm";

it("inclui as aulas do aplicativo instaladas, sem as da plataforma", () => {
  const esperado = readdirSync("curso/licoes")
    .filter((f) => f.endsWith(".json"))
    .map((f) => (JSON.parse(readFileSync("curso/licoes/" + f, "utf8")) as { tela: string }).tela)
    .filter((t) => t.startsWith("/app/"));
  expect(aulasDaEmpresa.map((a) => a.tela).sort()).toEqual(esperado.sort());
});
it("usa também a pergunta original e o texto dos passos na busca entre áreas", async () => {
  const itens = await consultarManual(
    "conectar número WhatsApp",
    "admin",
    aulasDaEmpresa.map((a) => a.tela),
    "/app/webhooks",
    aulasDaEmpresa,
    "Me ensina pelo manual a conectar um número por QR?",
  );
  expect(itens[0]?.href).toBe("/app/connections");
  expect(itens[0]?.passos?.join(" ")).toContain("Números por QR");
});
it("ensina outra área, com passos e apenas nos destinos permitidos", async () => {
  const buscar = (visiveis: string[]) =>
    consultarManual("conectar número QR", "admin", visiveis, "/app/tasks", aulasDaEmpresa);
  expect(await buscar(["/app/connections"])).toMatchObject([
    { href: "/app/connections", passos: expect.any(Array) },
  ]);
  expect(
    await consultarManual(
      "conectar número QR",
      "manager",
      ["/app/connections"],
      "/app/tasks",
      aulasDaEmpresa,
    ),
  ).toEqual([]);
  expect(await buscar([])).toEqual([]);
});
