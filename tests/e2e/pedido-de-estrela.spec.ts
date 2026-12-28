/**
 * Pedido de estrela no GitHub — prova pela TELA (DoD item 12).
 *
 * O dono da instalação, numa instalação com a marca do produto, abre a tela de
 * Atualização no estado em que ela cai depois de uma atualização concluída
 * ("É a mais recente"), VÊ o pedido, o link abre o repositório numa aba nova,
 * ele dispensa — e o pedido não volta, nem recarregando nem voltando à tela.
 *
 * Quem NÃO vê (usuário comum, marca do revendedor) está provado na regra pura,
 * em `tests/unit/pedido-de-estrela.test.tsx`. Aqui o caso negativo pela tela
 * não acrescentaria nada: a tela inteira já é 404 para quem não é dono
 * (`quem não é dono do servidor não vê o botão`, em `system-update.spec.ts`).
 *
 * O estado "É a mais recente" vem de um heartbeat do agente do host, assinado
 * com `INTERNAL_SECRET` — o mesmo arranjo de `system-update.spec.ts`. Sem o
 * segredo o arquivo inteiro pula (ausência de ambiente ≠ defeito).
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { createClient } from "@supabase/supabase-js";

import { credenciaisSupabaseDeTeste } from "../../scripts/lib/env-de-teste";
import { test, expect } from "./helpers/test";
import { lerCreds, loginComoDono } from "./helpers/login-admin";
import { afirmarDonoDoServidor } from "./utils/precondicao";

const SECRET = process.env.INTERNAL_SECRET ?? "";
const EVIDENCIA = path.join(process.cwd(), "evidence", "pedido-de-estrela");

test.skip(!SECRET, "INTERNAL_SECRET ausente — o heartbeat simulado do agente do host não autenticaria.");
test.describe.configure({ mode: "serial", timeout: 120_000 });

let creds = lerCreds();

test.beforeAll(async () => {
  fs.mkdirSync(EVIDENCIA, { recursive: true });
  // Zera runs e versão (uma falha deixada por outra spec mudaria o estado da
  // tela) e promove o `e2e-dono` a dono do servidor — o mesmo seed de
  // `system-update.spec.ts`.
  execFileSync("npx", ["tsx", "scripts/seed-e2e-system-update.ts"], { stdio: "inherit" });
  await afirmarDonoDoServidor(creds.users.dono!.email);

  // PRECONDIÇÃO: a marca da instalação e a da organização são a do produto.
  // Uma spec vizinha que trocou a marca e não restaurou faria o pedido sumir
  // com razão — e a falha tem de dizer isso, não "o pedido não apareceu".
  const c = credenciaisSupabaseDeTeste();
  const db = createClient(c.url, c.serviceRole, { auth: { persistSession: false } });
  const { data: instalacao, error } = await db
    .from("platform_branding")
    .select("app_name, logo_url, logo_path")
    .eq("id", 1)
    .maybeSingle();
  expect(error).toBeNull();
  expect(
    [instalacao?.app_name, instalacao?.logo_url, instalacao?.logo_path].filter((v) => (v ?? "").trim()),
    "precondição: a instalação de teste está com marca própria (outra spec não restaurou /admin/marca)",
  ).toEqual([]);

  const { org_id: orgId } = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), ".e2e-creds.json"), "utf8"),
  ) as { org_id?: string };
  if (orgId) {
    const { data: org } = await db.from("organizations").select("settings").eq("id", orgId).maybeSingle();
    const marca = (org?.settings as { branding?: { app_name?: string; logo_path?: string } } | null)?.branding;
    expect(
      [marca?.app_name, marca?.logo_path].filter((v) => (v ?? "").trim()),
      "precondição: a organização de teste está com marca própria",
    ).toEqual([]);
  }
});

test("o dono vê o pedido de estrela uma vez, dispensa, e ele não volta", async ({ page, request }) => {
  const batida = await request.post("/api/v1/system/agent", {
    headers: { Authorization: `Bearer ${SECRET}` },
    data: {
      kind: "heartbeat",
      current_version: "1.0.0",
      current_sha: "abc1234",
      off_release: false,
      latest_version: "",
      compare_failed: false,
      has_known_release: true,
      changelog: "",
    },
  });
  expect(batida.status()).toBe(200);

  // Contexto novo do Playwright = navegador que nunca respondeu ao pedido.
  creds = await loginComoDono(page, creds);
  await page.goto("/app/settings/atualizacao");
  await expect(page.getByText("É a mais recente. Não há nada a fazer.")).toBeVisible();

  const pedido = page.getByTestId("pedido-de-estrela");
  await expect(pedido).toBeVisible();
  await expect(pedido.getByRole("heading", { name: /Uma estrela no GitHub ajuda este projeto/ })).toBeVisible();
  const link = pedido.getByRole("link", { name: "Abrir o projeto no GitHub" });
  await expect(link).toHaveAttribute("href", /^https:\/\/github\.com\/[^/]+\/[^/]+$/);
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await page.screenshot({ path: path.join(EVIDENCIA, "1-pedido-visivel.png") });

  await pedido.getByRole("button", { name: "Já dei / não mostrar de novo" }).click();
  await expect(pedido).toHaveCount(0);

  // Não volta: nem recarregando, nem saindo e voltando à tela.
  await page.reload();
  await expect(page.getByText("É a mais recente. Não há nada a fazer.")).toBeVisible();
  await expect(page.getByTestId("pedido-de-estrela")).toHaveCount(0);
  await page.goto("/app/inbox");
  await page.goto("/app/settings/atualizacao");
  await expect(page.getByText("É a mais recente. Não há nada a fazer.")).toBeVisible();
  await expect(page.getByTestId("pedido-de-estrela")).toHaveCount(0);
  await page.screenshot({ path: path.join(EVIDENCIA, "2-dispensado-nao-volta.png") });
});
