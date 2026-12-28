/**
 * Gestão de funis pela tela do Kanban — a jornada de quem organiza o próprio CRM.
 *
 * Cobre a feature inteira num só fio, porque é assim que ela é usada: a lista
 * respeita a organização ativa, o funil nasce com colunas, é renomeado,
 * reordenado, vira padrão, e as duas recusas que protegem a operação aparecem
 * explicadas na tela (arquivar o padrão, arquivar o último).
 *
 * ⚠️ O PRIMEIRO CASO SÓ TEM PODER COM DUAS ORGANIZAÇÕES. `seed-e2e-funis.ts`
 * coloca o manager numa segunda org que também tem um funil "Pedidos" (o gatilho
 * de seed cria um em toda org nova). Com uma org só, o caso passaria mesmo com o
 * filtro de `organization_id` apagado da página — mediria o seed, não o código.
 *
 * O teste devolve o estado como encontrou (o funil criado termina arquivado, e o
 * padrão volta para onde estava), então roda quantas vezes for preciso.
 *
 * Pré-requisito: seed de credenciais + seed de funis (rodados aqui se faltarem).
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { createClient } from "@supabase/supabase-js";

import { test, expect, type Page } from "./helpers/test";
import { credenciaisSupabaseDeTeste } from "../../scripts/lib/env-de-teste";

const CREDS_PATH = path.join(process.cwd(), ".e2e-creds.json");
const EVIDENCIA = path.join(process.cwd(), ".superpowers", "evidence");

interface Creds {
  password: string;
  users: Record<string, { email: string }>;
  funis?: { segunda_org_id: string };
}

function loadCreds(): Creds {
  if (!fs.existsSync(CREDS_PATH)) {
    execFileSync("npx", ["tsx", "scripts/seed-e2e-credentials.ts"], { stdio: "inherit" });
  }
  let c = JSON.parse(fs.readFileSync(CREDS_PATH, "utf8")) as Creds;
  if (!c.users?.manager) {
    execFileSync("npx", ["tsx", "scripts/seed-e2e-credentials.ts"], { stdio: "inherit" });
    c = JSON.parse(fs.readFileSync(CREDS_PATH, "utf8")) as Creds;
  }
  if (!c.funis?.segunda_org_id) {
    execFileSync("npx", ["tsx", "scripts/seed-e2e-funis.ts"], { stdio: "inherit" });
    c = JSON.parse(fs.readFileSync(CREDS_PATH, "utf8")) as Creds;
  }
  return c;
}

const creds = loadCreds();
const NOME = `Clinica E2E ${Date.now()}`;
const RENOMEADO = `${NOME} renomeado`;

async function login(page: Page, email: string): Promise<void> {
  await page.goto("/login");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(creds.password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.waitForURL(/\/app(\/|$)/);
}

/** A linha do funil pelo nome visível — a lista não expõe id para o usuário. */
function linhaDoFunil(page: Page, nome: string) {
  return page.locator('li[data-testid^="funil-"]').filter({ hasText: nome });
}

/**
 * O id do funil, lido da própria linha.
 *
 * ⚠️ SEM ISTO O SPEC PEGA O BOTÃO ERRADO. "Arquivar" aparece três vezes na tela
 * com o painel de confirmação aberto (o botão de cada linha e o de confirmar), e
 * casar por TEXTO resolve para vários elementos. Com o id, cada clique aponta
 * para um alvo só — que é o que o teste quer dizer quando diz "clique aqui".
 */
async function idDoFunil(page: Page, nome: string): Promise<string> {
  const testid = await linhaDoFunil(page, nome).getAttribute("data-testid");
  if (!testid) throw new Error(`funil «${nome}» não está na lista`);
  return testid.replace(/^funil-/, "");
}

test.describe("gestão de funis", () => {
  test.beforeEach(async ({ page }) => {
    await login(page, creds.users.manager!.email);
    // ⚠️ `?lista=1` NÃO É RUÍDO (#5769): com um único funil vivo, `/app/kanban`
    // abre o quadro desse funil. A lista — que é o assunto desta spec inteira —
    // é o endereço com o parâmetro, e é ele que o link "Todos os funis" do
    // cabeçalho do quadro oferece. Sem o parâmetro, este `beforeEach` cairia no
    // quadro e o título "Funis" nunca apareceria.
    await page.goto("/app/kanban?lista=1");
    await expect(page.getByRole("heading", { name: "Funis" })).toBeVisible();
  });

  test("a lista mostra só a organização ativa, mesmo com funil homônimo em outra", async ({
    page,
  }) => {
    // O manager é membro de DUAS organizações, e as duas têm um funil "Pedidos".
    // Sem o filtro por organização, apareceriam as duas linhas — indistinguíveis,
    // cada uma levando a um quadro diferente.
    await expect(page.getByText("Pedidos", { exact: true })).toHaveCount(1);
  });

  test("cria funil com colunas, edita, e as recusas aparecem explicadas", async ({ page }) => {
    // ---- criar ----
    await page.getByTestId("novo-funil").click();
    await page.getByTestId("nome-do-novo-funil").fill(NOME);
    await page.getByTestId("confirmar-novo-funil").click();
    await expect(linhaDoFunil(page, NOME)).toBeVisible();
    await page.screenshot({ path: path.join(EVIDENCIA, "funis-01-criado.png"), fullPage: true });

    // ---- o funil nasce com as quatro colunas (senão o quadro é morto) ----
    await linhaDoFunil(page, NOME).getByRole("link").click();
    await page.waitForURL(/\/app\/pipelines\//);
    // Quem cria funil é manager+: para ele o nome da etapa é o campo editável
    // do cabeçalho (#1738), e `getByText` não lê o valor de um <input>.
    for (const coluna of ["Novo", "Em andamento", "Ganho", "Perdido"]) {
      const nome = page.getByRole("textbox", { name: `«${coluna}»` }).first();
      await expect(nome).toHaveValue(coluna);
      await expect(nome).toBeVisible();
    }
    await page.screenshot({ path: path.join(EVIDENCIA, "funis-02-quadro-novo.png"), fullPage: true });

    await page.goto("/app/kanban?lista=1");

    // ---- renomear ----
    const id = await idDoFunil(page, NOME);
    await page.getByTestId(`renomear-${id}`).click();
    await page.getByTestId(`nome-${id}`).fill(RENOMEADO);
    await page.getByTestId(`salvar-nome-${id}`).click();
    await expect(linhaDoFunil(page, RENOMEADO)).toBeVisible();

    // ---- reordenar: sobe para o topo ----
    await page.getByTestId(`subir-${id}`).click();
    await expect(page.locator('li[data-testid^="funil-"]').first()).toContainText(RENOMEADO);

    // ---- tornar padrão ----
    await page.getByTestId(`padrao-${id}`).click();
    await expect(linhaDoFunil(page, RENOMEADO).getByText("Padrão")).toBeVisible();
    await page.screenshot({ path: path.join(EVIDENCIA, "funis-03-padrao.png"), fullPage: true });

    // ---- recusa: arquivar o funil padrão ----
    await page.getByTestId(`arquivar-${id}`).click();
    await page.getByTestId(`arquivar-confirmar-${id}`).click();
    await expect(page.getByTestId(`arquivar-erro-${id}`)).toContainText(/padrão/i);
    await page.screenshot({
      path: path.join(EVIDENCIA, "funis-04-recusa-padrao.png"),
      fullPage: true,
    });

    // ---- devolve o padrão e arquiva de verdade ----
    const idPedidos = await idDoFunil(page, "Pedidos");
    await page.getByTestId(`padrao-${idPedidos}`).click();
    await expect(linhaDoFunil(page, "Pedidos").getByText("Padrão")).toBeVisible();

    await page.getByTestId(`arquivar-${id}`).click();
    await page.getByTestId(`arquivar-confirmar-${id}`).click();
    await expect(linhaDoFunil(page, RENOMEADO)).toHaveCount(0);

    // ---- recusa: arquivar o último funil ----
    await page.getByTestId(`arquivar-${idPedidos}`).click();
    await page.getByTestId(`arquivar-confirmar-${idPedidos}`).click();
    await expect(page.getByTestId(`arquivar-erro-${idPedidos}`)).toContainText(/único/i);
    await page.screenshot({
      path: path.join(EVIDENCIA, "funis-05-recusa-ultimo.png"),
      fullPage: true,
    });
  });

});

/**
 * Fora do `describe` acima de propósito: este caso entra com OUTRO usuário, e o
 * `beforeEach` de lá já teria logado como manager — a sessão do manager mascararia
 * exatamente o que se quer medir.
 */
test("quem não pode gerenciar vê a lista sem os controles de escrita", async ({ page }) => {
  // Botão que o servidor recusaria é promessa que não se cumpre: `requireRole`
  // cobra manager nas rotas, então agent não vê "Novo funil" nem "Arquivar".
  await login(page, creds.users.agent!.email);
  await page.goto("/app/kanban?lista=1");
  await expect(page.getByRole("heading", { name: "Funis" })).toBeVisible();
  await expect(page.getByText("Pedidos", { exact: true })).toHaveCount(1);
  await expect(page.getByTestId("novo-funil")).toHaveCount(0);
  await expect(page.locator('[data-testid^="arquivar-"]')).toHaveCount(0);
});

/**
 * FATURAR A: PESSOA OU EMPRESA (#6420, fatia 1) — pela tela, no quadro.
 *
 * O que só a tela responde: com o módulo DESLIGADO a seção não existe (e a API
 * recusa o campo); LIGADO, quem atende escolhe a empresa, a recusa do servidor
 * aparece sem perder o que foi digitado, o dado volta depois de recarregar — no
 * diálogo do quadro e na página do negócio — e voltar para «O próprio contato»
 * apaga os dados da empresa.
 *
 * Mora aqui porque o caso é do quadro do funil. Semeia o próprio funil, etapa,
 * contato e negócio, apaga tudo no `finally` e devolve a chave do módulo como a
 * encontrou. NÃO cobre Portugal (o NIPC): a organização do e2e é brasileira, e a
 * régua do país é de `tests/unit/negocio-fatura-para-a-empresa.test.ts`.
 */
test("#6420: o negócio é faturado ao contato ou a uma empresa, com o módulo ligado", async ({ page }) => {
  test.setTimeout(180_000);
  const { url, serviceRole } = credenciaisSupabaseDeTeste();
  const db = createClient(url, serviceRole, { auth: { persistSession: false } });
  const CHAVE = "MODULO_FATURACAO_DO_NEGOCIO";
  const pasta = path.join(process.cwd(), "evidence", "faturacao-do-negocio-6420");
  fs.mkdirSync(pasta, { recursive: true });
  const sufixo = Date.now().toString(36);
  const EMPRESA = `Padaria Aurora ${sufixo} Ltda`;
  const CNPJ = "11.222.333/0001-81";
  const ENDERECO = "Rua da Sede, 100 - Centro, Campinas";

  async function insere(tabela: string, valores: Record<string, unknown>): Promise<string> {
    const { data, error } = await db.from(tabela).insert(valores).select("id").single();
    if (error) throw new Error(`${tabela}: ${error.message}`);
    return (data as { id: string }).id;
  }

  const antes = await db.from("platform_config").select("valor").eq("chave", CHAVE).maybeSingle();
  if (antes.error) throw antes.error;
  const valorAntes = (antes.data?.valor as string | null | undefined) ?? null;
  async function modulo(valor: string | null): Promise<void> {
    const r =
      valor === null
        ? await db.from("platform_config").delete().eq("chave", CHAVE)
        : await db
            .from("platform_config")
            .upsert({ chave: CHAVE, valor, eh_segredo: false, semeado_do_env: false }, { onConflict: "chave" });
    if (r.error) throw r.error;
  }

  const org = await db.from("organizations").select("id").eq("slug", "e2e-test-org").single();
  if (org.error) throw org.error;
  const organization_id = (org.data as { id: string }).id;

  let contato = "";
  let funil = "";
  try {
    contato = await insere("contacts", { organization_id, name: `Júlia Compradora ${sufixo}` });
    funil = await insere("crm_pipelines", {
      organization_id,
      name: `Faturação E2E ${sufixo}`,
      slug: `faturacao-e2e-${sufixo}`,
    });
    const etapa = await insere("crm_stages", {
      organization_id,
      pipeline_id: funil,
      name: "Proposta",
      slug: `proposta-${sufixo}`,
      position: 1000,
    });
    const negocio = await insere("crm_leads", {
      organization_id,
      pipeline_id: funil,
      stage_id: etapa,
      title: `Encomenda ${sufixo}`,
      contact_id: contato,
      position_in_stage: 1000,
      source: "manual",
    });
    const gravado = async () => {
      const { data, error } = await db
        .from("crm_leads")
        .select(
          "billing_to, billing_company_name, billing_tax_id, billing_address, billing_address_same_as_delivery",
        )
        .eq("id", negocio)
        .single();
      if (error) throw error;
      return data;
    };

    const dialogo = page.getByRole("dialog", { name: "Editar negócio" });
    const abrirEdicao = async () => {
      await page.goto(`/app/pipelines/${funil}`);
      await page.getByRole("button", { name: "Ações do negócio" }).click();
      await page.getByRole("menuitem", { name: "Editar", exact: true }).click();
      await expect(dialogo.locator("#title")).toHaveValue(`Encomenda ${sufixo}`);
    };

    await page.setViewportSize({ width: 1280, height: 900 });
    await login(page, creds.users.agent!.email);

    await test.step("módulo desligado: a seção não existe e a API recusa o campo", async () => {
      await modulo(null);
      await abrirEdicao();
      await expect(dialogo.getByRole("radiogroup", { name: "Faturar a" })).toHaveCount(0);
      const recusa = await page.request.patch(`/api/v1/leads/${negocio}`, {
        data: { billing_to: "company", billing_company_name: EMPRESA, billing_tax_id: CNPJ },
      });
      expect(recusa.status()).toBe(422);
      expect(await recusa.text()).toContain("module_disabled");
      expect((await gravado()).billing_to).toBeNull();
    });

    await test.step("ligado: sem o CNPJ o servidor recusa e o digitado fica", async () => {
      await modulo("ligado");
      await abrirEdicao();
      await expect(dialogo.getByRole("radio", { name: "O próprio contato" })).toBeChecked();
      await dialogo.getByRole("radio", { name: "Uma empresa" }).check();
      await dialogo.getByLabel("Razão social").fill(EMPRESA);
      await dialogo.getByRole("button", { name: "Salvar" }).click();
      await expect(page.getByText("Informe o CNPJ da empresa para faturar à empresa.")).toBeVisible();
      await expect(dialogo.getByLabel("Razão social")).toHaveValue(EMPRESA);
      expect((await gravado()).billing_to).toBeNull();
    });

    await test.step("com os dados completos, grava a empresa e o endereço fiscal", async () => {
      await dialogo.getByLabel("CNPJ").fill(CNPJ);
      await dialogo.getByRole("checkbox", { name: "Endereço de cobrança igual ao de entrega" }).uncheck();
      await dialogo.getByLabel("Endereço fiscal").fill(ENDERECO);
      await dialogo.getByLabel("Endereço fiscal").scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(pasta, "01-empresa-no-quadro-1280.png") });
      await dialogo.getByRole("button", { name: "Salvar" }).click();
      await expect(dialogo).toBeHidden();
      expect(await gravado()).toEqual({
        billing_to: "company",
        billing_company_name: EMPRESA,
        billing_tax_id: CNPJ,
        billing_address: ENDERECO,
        billing_address_same_as_delivery: false,
      });
    });

    await test.step("a página do negócio mostra o mesmo dado, em computador e em celular", async () => {
      await page.goto(`/app/leads/${negocio}/pagina`);
      const daEmpresa = page.getByTestId("campos-de-faturacao-da-empresa");
      await expect(daEmpresa.getByLabel("Razão social")).toHaveValue(EMPRESA);
      await expect(daEmpresa.getByLabel("CNPJ")).toHaveValue(CNPJ);
      await expect(daEmpresa.getByLabel("Endereço fiscal")).toHaveValue(ENDERECO);
      await daEmpresa.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(pasta, "02-pagina-do-negocio-1280.png") });

      await page.setViewportSize({ width: 390, height: 844 });
      await abrirEdicao();
      const naCaixa = dialogo.getByTestId("campos-de-faturacao-da-empresa");
      await naCaixa.scrollIntoViewIfNeeded();
      await expect(naCaixa.getByLabel("Endereço fiscal")).toHaveValue(ENDERECO);
      const caixa = await naCaixa.boundingBox();
      expect(caixa).not.toBeNull();
      expect(caixa!.x).toBeGreaterThanOrEqual(0);
      expect(caixa!.x + caixa!.width).toBeLessThanOrEqual(390);
      await page.screenshot({ path: path.join(pasta, "03-empresa-no-quadro-390.png") });
    });

    await test.step("voltar para o próprio contato apaga os dados da empresa", async () => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await abrirEdicao();
      await dialogo.getByRole("radio", { name: "O próprio contato" }).check();
      await expect(dialogo.getByLabel("Razão social")).toHaveCount(0);
      await dialogo.getByRole("radiogroup", { name: "Faturar a" }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(pasta, "04-de-volta-ao-contato-1280.png") });
      await dialogo.getByRole("button", { name: "Salvar" }).click();
      await expect(dialogo).toBeHidden();
      expect(await gravado()).toEqual({
        billing_to: "contact",
        billing_company_name: null,
        billing_tax_id: null,
        billing_address: null,
        billing_address_same_as_delivery: true,
      });
    });
  } finally {
    await modulo(valorAntes);
    if (funil) {
      await db.from("crm_lead_activities").delete().eq("pipeline_id", funil);
      await db.from("crm_leads").delete().eq("pipeline_id", funil);
      await db.from("crm_stages").delete().eq("pipeline_id", funil);
      await db.from("crm_pipelines").delete().eq("id", funil);
    }
    if (contato) await db.from("contacts").delete().eq("id", contato);
  }
});
