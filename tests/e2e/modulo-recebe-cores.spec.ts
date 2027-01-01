/**
 * O MÓDULO CONECTADO ACOMPANHA AS CORES DO CRM (Spec 33, F4, J72.15).
 *
 * O módulo daqui é a página pronta da documentação
 * (`.agents/skills/deskcomm-extensao/references/pagina-com-as-cores-do-crm.html`), servida de outra
 * origem: se o exemplo que mandamos copiar parar de funcionar, esta spec reprova.
 *
 * Prova, pelo valor computado DENTRO do quadro:
 *   1. aparência aplicada pela tela, no claro e no escuro, com a troca de tema sem recarregar;
 *   2. prévia da Aparência com o módulo aberto ao lado, sem salvar nada;
 *   3. módulo que não pede cores recebe só `host:context`, com os campos de antes.
 *
 * A instalação é semeada pelas RPCs reais (o download do catálogo é de
 * `extensoes-declarativas.spec.ts`).
 */
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as path from "node:path";

import { createClient } from "@supabase/supabase-js";

import { TEMPLATES } from "@/lib/aparencia/catalogo";

import { credenciaisSupabaseDeTeste } from "../../scripts/lib/env-de-teste";
import { lerCreds, loginComoAdmin } from "./helpers/login-admin";
import { expect, test, type FrameLocator, type Page } from "./helpers/test";

const EVIDENCIA = path.join(process.cwd(), "evidence", "modulo-recebe-cores");
const PAGINA = path.join(
  process.cwd(),
  ".agents/skills/deskcomm-extensao/references/pagina-com-as-cores-do-crm.html",
);
const PUBLICADOR = "exemploe2e";
const TELA = `/app/m/${PUBLICADOR}-cores`;
const APARENCIA = "/app/settings/aparencia";

const creds = lerCreds() as ReturnType<typeof lerCreds> & {
  org_id: string;
  users: Record<string, { id?: string; email: string }>;
};

let servidor: http.Server;
let desativar: () => Promise<void>;

/** Serve a página do guia em `/embed`. */
async function subirModulo(origemDoCrm: string): Promise<string> {
  const pagina = fs
    .readFileSync(PAGINA, "utf8")
    .replace('"https://crm.exemplo.com.br"', JSON.stringify(origemDoCrm));
  servidor = http.createServer((_req, res) => {
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": `frame-ancestors ${origemDoCrm}`,
    });
    res.end(pagina);
  });
  await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
  return `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
}

/** Instala e ativa o módulo; devolve como desativá-lo, para o menu das outras specs não mudar. */
async function instalar(origemDoServico: string): Promise<() => Promise<void>> {
  const { url, serviceRole } = credenciaisSupabaseDeTeste();
  const db = createClient(url, serviceRole, { auth: { persistSession: false } });
  const dono = (creds.users.dono ?? creds.users.admin)!.id!;
  const admin = creds.users.admin!.id!;
  const rpc = async (nome: string, args: Record<string, unknown>) => {
    const r = await db.rpc(nome, args);
    if (r.error) throw new Error(`${nome}: ${r.error.message}`);
    return r.data as Record<string, unknown>;
  };

  await db.from("platform_admins").upsert(
    {
      user_id: dono,
      granted_by: dono,
      scope: "full",
      mfa_required: false,
      reason: "Fixture E2E",
    },
    { onConflict: "user_id" },
  );

  const manifesto = {
    format_version: 1,
    profile: "connected",
    publisher: PUBLICADOR,
    name: "cores",
    version: "1.0.0",
    license: "MIT",
    host_api: { min: 2, max: 2 },
    permissions: ["area.contatos.leitura"],
    dependencies: [],
    data: { mode: "none" },
    display: {
      title: { "pt-BR": "Módulo de exemplo" },
      summary: { "pt-BR": "Uma página que veste as cores do CRM" },
      category: "service",
      icon: "ListChecks",
    },
    configuration: {},
    contributions: {},
  };
  const documento = JSON.stringify(manifesto);
  const sha256 = createHash("sha256").update(documento).digest("hex");
  const catalogo = {
    format_version: 1,
    // Uma origem por rodada: o endereço do serviço muda de porta e o catálogo admitido não se troca.
    origin: `https://cores-${randomUUID()}.e2e.invalid`,
    revision: 1,
    entries: [
      {
        publisher: PUBLICADOR,
        name: "cores",
        version: "1.0.0",
        license: "MIT",
        host_api: manifesto.host_api,
        display: manifesto.display,
        permissions: manifesto.permissions,
        sha256,
        byte_length: Buffer.byteLength(documento),
        service_origin: origemDoServico,
      },
    ],
  };
  const admissao = await rpc("fn_extensions_admit_catalog", {
    p_actor: dono,
    p_operation: randomUUID(),
    p_snapshot: catalogo,
    p_digest: createHash("sha256").update(JSON.stringify(catalogo)).digest("hex"),
  });
  const preparo = await rpc("fn_extensions_prepare_install", {
    p_actor: dono,
    p_operation: randomUUID(),
    p_catalog: admissao.catalog_id,
    p_publisher: PUBLICADOR,
    p_name: "cores",
    p_version: "1.0.0",
    p_expected_installation_revision: null,
  });
  await rpc("fn_extensions_finish_install", {
    p_actor: dono,
    p_operation: preparo.id,
    p_manifest: manifesto,
    p_sha256: sha256,
    p_byte_length: Buffer.byteLength(documento),
    p_document: documento,
  });
  const instalacao = await db
    .from("extension_installations")
    .select("id")
    .eq("catalog_id", admissao.catalog_id as string)
    .single();
  if (instalacao.error) throw new Error(`ler instalação: ${instalacao.error.message}`);
  const ativar = async (ligado: boolean, revisaoVista: number) => {
    await rpc("fn_extensions_configure", {
      p_actor: admin,
      p_organization: creds.org_id,
      p_installation: instalacao.data.id,
      p_operation: randomUUID(),
      p_expected_revision: revisaoVista,
      p_enabled: ligado,
      p_configuration: { density: "comfortable", show_description: true },
      p_accepted_permissions: null,
    });
  };
  await ativar(true, 0);
  return () => ativar(false, 1);
}

const quadro = (page: Page) => page.frameLocator('iframe[title="Módulo de exemplo"]');

const emRgb = (hex: string) =>
  `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;

async function corDe(frame: FrameLocator, seletor: string, prop: string): Promise<string> {
  return frame.locator(seletor).evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop);
}

/** O valor que o CRM mostra agora, lido na própria tela dele. */
async function noCrm(page: Page, token: string): Promise<string> {
  return page.evaluate((t) => {
    const el = document.createElement("i");
    el.style.color = `var(${t})`;
    document.body.append(el);
    const cor = getComputedStyle(el).color;
    el.remove();
    return cor;
  }, token);
}

async function trocarTema(page: Page, tema: "light" | "dark"): Promise<void> {
  const html = page.locator("html");
  // O botão do topo percorre claro, escuro e sistema: no máximo três cliques.
  for (let i = 0; i < 3 && (await html.getAttribute("data-theme")) !== tema; i++) {
    await page.getByRole("button", { name: /^Tema/ }).first().click();
  }
  await expect(html).toHaveAttribute("data-theme", tema);
}

async function voltarAoPadrao(page: Page): Promise<void> {
  await page.goto(APARENCIA);
  const padrao = page.getByRole("button", { name: "Aplicar Padrão do sistema", exact: true });
  await padrao.waitFor();
  if (await padrao.isEnabled()) {
    await padrao.click();
    await expect(page.getByText("Aparência salva para toda a equipe.")).toBeVisible();
  }
}

test.describe("o módulo conectado acompanha as cores do CRM", () => {
  test.describe.configure({ mode: "serial", timeout: 120_000 });

  test.beforeAll(async ({ baseURL }) => {
    desativar = await instalar(await subirModulo(new URL(baseURL!).origin));
  });

  test.afterAll(async () => {
    await desativar();
    await new Promise((ok) => servidor.close(ok));
  });

  test.beforeEach(async ({ page }) => {
    await loginComoAdmin(page, creds);
    await voltarAoPadrao(page);
  });

  test.afterEach(async ({ page }) => {
    await voltarAoPadrao(page);
  });

  test("aparência aplicada, no claro e no escuro, sem recarregar o módulo", async ({ page }) => {
    fs.mkdirSync(EVIDENCIA, { recursive: true });
    for (const id of ["artico", "obsidiana"]) {
      const template = TEMPLATES.find((t) => t.id === id)!;
      await page.goto(APARENCIA);
      await page.getByRole("button", { name: `Aplicar ${template.nome}`, exact: true }).click();
      await expect(page.getByText("Aparência salva para toda a equipe.")).toBeVisible();
      await page.goto(TELA);
      const frame = quadro(page);

      for (const [tema, modo] of [
        ["light", "claro"],
        ["dark", "escuro"],
      ] as const) {
        await trocarTema(page, tema);
        const cores = template.cores[modo];
        await expect.poll(() => corDe(frame, "body", "background-color")).toBe(emRgb(cores.fundo));
        expect(await corDe(frame, ".cartao", "background-color")).toBe(emRgb(cores.superficie));
        expect(await corDe(frame, ".cartao", "border-top-color")).toBe(emRgb(cores.borda));
        expect(await corDe(frame, "h1", "color")).toBe(emRgb(cores.texto));
        expect(await corDe(frame, ".suave", "color")).toBe(emRgb(cores.textoSuave));
        expect(await corDe(frame, "button", "border-top-left-radius")).toBe(
          template.forma.raios[1],
        );
        expect(await corDe(frame, "button", "background-color")).toBe(
          await noCrm(page, "--color-accent"),
        );
        expect(await corDe(frame, "button", "color")).toBe(await noCrm(page, "--color-accent-fg"));
        expect(await corDe(frame, ".erro", "color")).toBe(await noCrm(page, "--color-error-fg"));
        await page.screenshot({ path: path.join(EVIDENCIA, `${id}-${modo}.png`) });
      }
    }
    await trocarTema(page, "light");
  });

  test("a prévia da Aparência pinta o módulo aberto ao lado, sem salvar", async ({ page }) => {
    // Largo o bastante para a galeria não ficar debaixo do painel de 28rem.
    await page.setViewportSize({ width: 1720, height: 900 });
    await page.goto(APARENCIA);
    await trocarTema(page, "light");
    await page.getByRole("button", { name: "Abrir ao lado: Módulo de exemplo" }).click();
    const frame = quadro(page);
    await expect
      .poll(() => corDe(frame, "body", "background-color"))
      .toBe(await noCrm(page, "--color-bg"));

    const safira = TEMPLATES.find((t) => t.id === "safira")!;
    await page.getByRole("button", { name: "Visualizar Safira", exact: true }).click();
    await expect
      .poll(() => corDe(frame, "body", "background-color"))
      .toBe(emRgb(safira.cores.claro.fundo));
    await page.screenshot({ path: path.join(EVIDENCIA, "previa-no-painel.png") });
  });

  test("módulo que não pede cores recebe só o contexto, com os campos de antes", async ({
    page,
  }) => {
    // A página do módulo, trocada por uma que guarda o que chega e só diz que está pronta.
    await page.route("**/embed?*", (rota) =>
      rota.fulfill({
        contentType: "text/html",
        body: `<script>
          window.recebidas = [];
          addEventListener("message", (e) => recebidas.push(JSON.parse(e.data)));
          setInterval(() => recebidas.length || parent.postMessage({ type: "module:ready" }, "*"), 200);
        </script>`,
      }),
    );
    await page.goto(TELA);
    const recebidas = () =>
      quadro(page)
        .locator("html")
        .evaluate(() => (window as unknown as { recebidas: Record<string, unknown>[] }).recebidas);
    await expect.poll(async () => (await recebidas()).length).toBeGreaterThan(0);
    await trocarTema(page, "dark");
    await expect.poll(async () => (await recebidas()).at(-1)?.theme).toBe("dark");
    for (const m of await recebidas()) {
      expect(m.type).toBe("host:context");
      expect(Object.keys(m).sort()).toEqual(["brand", "locale", "path", "theme", "type"]);
    }
    const ultima = (await recebidas()).at(-1) as { brand: { primary_color: string } };
    expect(emRgb(ultima.brand.primary_color)).toBe(await noCrm(page, "--color-accent"));
    await trocarTema(page, "light");
  });
});
