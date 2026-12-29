/**
 * [P0] A EMPRESA COBRA O CLIENTE NA CONVERSA (ADR-0009, Entrega 1) — pela tela.
 *
 * Quem administra conecta a conta em Receber pagamentos; na conversa, "+" › Cobrar;
 * o cliente recebe o link e, em outra mensagem, só o código Pix; ele paga, o Asaas
 * avisa, o CRM relê a cobrança lá e o cartão vira "Paga" com o negócio ganho. Depois:
 * aviso forjado não muda nada, cancelar vale nos dois lados, e pago depois de
 * cancelada vai para "A conferir" sem fechar negócio.
 *
 * O Asaas e o WhatsApp são receptores HTTP de verdade (dublês); nenhum dinheiro.
 * O módulo é ligado só durante a spec. O caso de celular mede geometria a 390 px.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import * as path from "node:path";

import type { Page } from "@playwright/test";

import { PIX_DE_EXEMPLO, subirGatewayDeRecebimento } from "./fixtures/gateway-de-recebimento";
import { criarPessoa, db, entrar, inserir } from "./helpers/cobranca";
import { expect, test } from "./helpers/test";

const CHAVE_DO_MODULO = "MODULO_LINK_DE_PAGAMENTO";
const CHAVE_DO_ASAAS = "$aact_hmlg_prova-pela-tela-0001";
const EVIDENCIA = path.join(process.cwd(), "evidence", "pagamentos-na-conversa");
const foto = (page: Page, nome: string) => page.screenshot({ path: path.join(EVIDENCIA, `${nome}.png`), fullPage: true });

test.describe.configure({ mode: "serial" });

const s = randomUUID().slice(0, 8);
const sessao = `pag-${s}`;
const recebidos: string[] = [];
let gateway: Awaited<ReturnType<typeof subirGatewayDeRecebimento>>;
let whatsapp: Server;
let moduloAntes: string | null = null;
let org = "";
let conversa = "";
let negocio = "";
let pessoa = { id: "", email: "" };

test.beforeAll(async () => {
  mkdirSync(EVIDENCIA, { recursive: true });
  gateway = await subirGatewayDeRecebimento(process.env.PAGAMENTOS_API_BASE_URL_TESTE ?? "http://127.0.0.1:3994", CHAVE_DO_ASAAS);
  const waha = new URL(process.env.WAHA_API_BASE_URL!);
  whatsapp = createServer((req, res) => {
    const partes: Buffer[] = [];
    req.on("data", (p: Buffer) => partes.push(p));
    req.on("end", () => {
      const rota = new URL(req.url ?? "/", waha).pathname;
      if (rota.endsWith("/sendText")) {
        const corpo = JSON.parse(Buffer.concat(partes).toString()) as { session?: string; text?: string };
        if (corpo.session === sessao) recebidos.push(corpo.text ?? "");
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          rota.endsWith("/sessions")
            ? [{ name: sessao, status: "WORKING" }]
            : rota.includes("check-exists")
              ? { numberExists: true, chatId: "5511999907264@c.us" }
              : { id: `pag-${randomUUID()}`, name: sessao, status: "WORKING" },
        ),
      );
    });
  });
  await new Promise<void>((certo, errado) => {
    whatsapp.once("error", errado);
    whatsapp.listen(Number(waha.port), waha.hostname, certo);
  });

  const antes = await db.from("platform_config").select("valor").eq("chave", CHAVE_DO_MODULO).maybeSingle();
  moduloAntes = (antes.data?.valor as string | null) ?? null;
  const ligar = await db.from("platform_config").upsert({ chave: CHAVE_DO_MODULO, valor: "ligado", eh_segredo: false, semeado_do_env: false }, { onConflict: "chave" });
  if (ligar.error) throw ligar.error;

  pessoa = await criarPessoa("pagamentos", s);
  org = await inserir("organizations", { display_name: "Clínica da Prova", legal_name: "Clínica da Prova", slug: `pag-${s}`, onboarded_at: new Date().toISOString() });
  const vinculo = await db.from("user_organizations").insert({ organization_id: org, user_id: pessoa.id, role: "admin", accepted_at: new Date().toISOString() });
  if (vinculo.error) throw vinculo.error;
  const contato = await inserir("contacts", { organization_id: org, name: "Cliente que paga", phone_number: "+5511999907264" });
  const canal = await inserir("channel_sessions", { organization_id: org, waha_session_name: sessao, display_name: "Canal", status: "WORKING", webhook_secret_encrypted: "\\x00" });
  conversa = await inserir("conversations", {
    organization_id: org, contact_id: contato, channel_session_id: canal, assigned_to_user_id: pessoa.id, assignee_kind: "user",
    status: "claimed", bot_silenced_until: "infinity", last_inbound_at: new Date().toISOString(),
  });
  await inserir("messages", {
    organization_id: org, contact_id: contato, conversation_id: conversa, channel_session_id: canal, direction: "inbound", type: "text",
    status: "received", body: "Quero pagar a consulta", sent_via: "external_device",
  });
  const funil = await inserir("crm_pipelines", { organization_id: org, name: "Funil da prova", slug: `pag-${s}` });
  const etapa = await inserir("crm_stages", { organization_id: org, pipeline_id: funil, name: "Novo", slug: `novo-${s}`, position: 1 });
  await inserir("crm_stages", { organization_id: org, pipeline_id: funil, name: "Ganho", slug: `ganho-${s}`, position: 2, is_won: true });
  negocio = await inserir("crm_leads", { organization_id: org, pipeline_id: funil, stage_id: etapa, contact_id: contato, title: "Consulta", status: "open", position_in_stage: 1 });
});

test.afterAll(async () => {
  await gateway?.fechar();
  await new Promise<void>((certo) => {
    if (!whatsapp) return certo();
    whatsapp.close(() => certo());
    whatsapp.closeAllConnections();
  });
  if (moduloAntes === null) await db.from("platform_config").delete().eq("chave", CHAVE_DO_MODULO);
  else await db.from("platform_config").update({ valor: moduloAntes }).eq("chave", CHAVE_DO_MODULO);
  if (org) await db.from("organizations").delete().eq("id", org);
  if (pessoa.id) await db.auth.admin.deleteUser(pessoa.id);
});

async function cobrar(page: Page, valor: string, comCpf: boolean) {
  await page.getByRole("button", { name: "Anexar" }).click();
  await page.getByRole("button", { name: "Cobrar", exact: true }).click();
  const janela = page.getByTestId("cobrar-dialog");
  await janela.getByLabel("Valor").fill(valor);
  await janela.getByLabel("Descrição").fill("Consulta de avaliação");
  // Conta de teste começa em "só registrar": a prova escolhe fechar o negócio.
  if (await janela.getByLabel("Quando pagar").isVisible()) await janela.getByLabel("Quando pagar").selectOption("ganhar_negocio");
  await janela.getByRole("button", { name: "Criar e enviar" }).click();
  if (comCpf) {
    await janela.getByLabel("CPF ou CNPJ de quem vai pagar").fill("249.715.637-92");
    await foto(page, "03-cobrar-pede-cpf");
    await janela.getByRole("button", { name: "Criar e enviar" }).click();
  }
  await expect(janela).toBeHidden({ timeout: 30_000 });
}
const cartoes = (page: Page) => page.getByTestId("cartao-da-cobranca");

test("[P0] conectar, cobrar na conversa, receber e ver o negócio ganho", async ({ page }) => {
  test.setTimeout(180_000);
  await entrar(page, pessoa.email);

  await test.step("sem conta conectada, a conversa não oferece Cobrar", async () => {
    await page.goto(`/app/inbox?id=${conversa}`);
    await page.getByRole("button", { name: "Anexar" }).click();
    await expect(page.getByRole("button", { name: "Documento", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Cobrar", exact: true })).toHaveCount(0);
  });

  await test.step("a chave errada é recusada com frase; a certa conecta e deixa tudo pronto", async () => {
    await page.goto("/app/settings/pagamentos");
    await foto(page, "01-receber-pagamentos-vazia");
    await page.getByLabel("Chave de API do Asaas").fill("$aact_hmlg_chave-que-nao-existe");
    await page.getByRole("button", { name: "Conectar", exact: true }).click();
    await expect(page.getByText("O Asaas não aceitou esta chave.", { exact: false })).toBeVisible();
    await page.getByLabel("Chave de API do Asaas").fill(CHAVE_DO_ASAAS);
    await page.getByRole("button", { name: "Conectar", exact: true }).click();
    await expect(page.getByText("Conta conectada: Clínica da Prova")).toBeVisible();
    await expect(page.getByTestId("prontidao").locator('li:not([data-estado="ok"])')).toHaveCount(0);
    await expect(page.getByTestId("faixa-de-teste")).toBeVisible();
    await foto(page, "02-receber-pagamentos-pronta");
  });

  await test.step("cobra: duas mensagens no canal, a segunda é só o código", async () => {
    await page.goto(`/app/inbox?id=${conversa}`);
    await cobrar(page, "150,00", true);
    await expect.poll(() => recebidos.length, { timeout: 15_000 }).toBe(2);
    const [cobranca] = [...gateway.cobrancas.values()];
    expect(cobranca).toMatchObject({ value: 150, billingType: "PIX" });
    expect(recebidos[0]).toContain(cobranca!.invoiceUrl);
    expect(recebidos[0]).toContain("Cobrança de teste, não pague.");
    expect(recebidos[1]).toBe(PIX_DE_EXEMPLO);
    await expect(cartoes(page)).toHaveCount(1);
    await expect(cartoes(page).first()).toHaveAttribute("data-situacao", "pendente");
    await foto(page, "04-cartao-aguardando");
  });

  await test.step("aviso com segredo errado não muda nada; o pagamento de verdade marca e fecha", async () => {
    const [cobranca] = [...gateway.cobrancas.values()];
    expect(await gateway.avisar(cobranca!.id, "PAYMENT_RECEIVED", "segredo-inventado")).toBe(401);
    // Segredo certo, mas o Asaas ainda diz "pendente": quem marca é a leitura, não o aviso.
    expect(await gateway.avisar(cobranca!.id, "PAYMENT_RECEIVED")).toBe(200);
    const antes = await db.from("pagamento_recebimentos").select("status").eq("organization_id", org).single();
    expect(antes.data?.status).toBe("pendente");

    expect(await gateway.pagar(cobranca!.id)).toBe(200);
    await expect(cartoes(page).first()).toHaveAttribute("data-situacao", "paga", { timeout: 45_000 });
    await expect.poll(async () => (await db.from("crm_leads").select("status").eq("id", negocio).single()).data?.status).toBe("won");
    await foto(page, "05-cartao-paga");
  });

  await test.step("cancela pela tela; pago depois disso vai para A conferir", async () => {
    await cobrar(page, "80,00", false);
    await expect(cartoes(page)).toHaveCount(2);
    const segunda = [...gateway.cobrancas.values()][1]!;
    const cartao = cartoes(page).filter({ hasText: "80,00" });
    await cartao.getByRole("button", { name: "Cancelar cobrança" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancelar cobrança" }).click();
    await expect(cartao).toHaveAttribute("data-situacao", "cancelada");
    expect(segunda.deleted).toBe(true);

    segunda.deleted = false;
    expect(await gateway.pagar(segunda.id)).toBe(200);
    await page.goto("/app/pagamentos");
    await page.getByLabel("Situação").selectOption("a_conferir");
    await expect(page.getByTestId("linha-da-cobranca")).toHaveCount(1);
    await expect(page.getByText("O pagamento chegou depois de a cobrança ter sido encerrada.")).toBeVisible();
    await foto(page, "06-pagamentos-de-clientes");
  });

  await test.step("enviar de novo repete as duas mensagens; marcar como paga apaga o link no gateway", async () => {
    await page.goto(`/app/inbox?id=${conversa}`);
    await cobrar(page, "60,00", false);
    await expect.poll(() => recebidos.length, { timeout: 15_000 }).toBe(6);
    const cartao = cartoes(page).filter({ hasText: "60,00" });
    await cartao.getByRole("button", { name: "Enviar de novo" }).click();
    await expect.poll(() => recebidos.length, { timeout: 15_000 }).toBe(8);
    expect(recebidos.slice(6)).toEqual(recebidos.slice(4, 6));
    // A reentrega não desenha outro cartão.
    await expect(cartoes(page)).toHaveCount(3);

    await cartao.getByRole("button", { name: "Marcar como paga" }).click();
    const janela = page.getByTestId("baixa-dialog");
    await janela.getByLabel("Por quê").selectOption("recebido_por_fora");
    await foto(page, "09-marcar-como-paga");
    await janela.getByRole("button", { name: "Marcar como paga" }).click();
    await expect(cartao).toHaveAttribute("data-situacao", "paga");
    await expect(cartao.getByText("Marcada como paga pela equipe")).toBeVisible();
    expect([...gateway.cobrancas.values()][2]!.deleted).toBe(true);
    // Nada foi dito ao cliente.
    expect(recebidos).toHaveLength(8);
  });
});

test.describe("a 390 px", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("[P1] as telas de pagamento cabem no celular", async ({ page }) => {
    await entrar(page, pessoa.email);
    for (const [nome, rota, alvo] of [
      ["receber", "/app/settings/pagamentos", "prontidao"],
      ["lista", "/app/pagamentos", "lista-de-cobrancas"],
    ] as const) {
      await page.goto(rota);
      await expect(page.getByTestId(alvo)).toBeVisible();
      const sobra = await page.locator("main").evaluate((m) => m.scrollWidth - m.clientWidth);
      expect(sobra, `${rota} rola para o lado`).toBeLessThanOrEqual(1);
      await foto(page, `07-celular-${nome}`);
    }
    await page.goto(`/app/inbox?id=${conversa}`);
    const caixa = await cartoes(page).first().boundingBox();
    expect(caixa!.x).toBeGreaterThanOrEqual(0);
    expect(caixa!.x + caixa!.width).toBeLessThanOrEqual(390);
    await page.getByRole("button", { name: "Anexar" }).click();
    const item = await page.getByRole("button", { name: "Cobrar", exact: true }).boundingBox();
    expect(item!.height).toBeGreaterThanOrEqual(44);
    await page.getByRole("button", { name: "Cobrar", exact: true }).click();
    const janela = page.getByTestId("cobrar-dialog");
    await expect(janela.getByLabel("Valor")).toBeVisible();
    const enviar = await janela.getByRole("button", { name: "Criar e enviar" }).boundingBox();
    expect(enviar!.x).toBeGreaterThanOrEqual(0);
    expect(enviar!.x + enviar!.width).toBeLessThanOrEqual(390);
    expect(enviar!.y + enviar!.height).toBeLessThanOrEqual(844);
    await foto(page, "08-celular-cobrar");
  });
});
