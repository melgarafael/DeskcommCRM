/**
 * HOTELARIA PELA TELA: O DONO INSTALA, LIGA, CADASTRA O HOTEL E A RESERVA CHEGA NA CONVERSA.
 *
 * O módulo `hotelaria` (ADR-0002, migration 9636) nasce desligado duas vezes: a
 * instalação não tem as tabelas até o dono instalar, e cada empresa só vê a
 * hotelaria depois de ligar (`settings.hotelaria.ativa`). O banco deste e2e é o
 * `baseline.sql` aplicado do zero, sem o módulo.
 *
 * O caminho, como um leigo faria (T9 do plano docs/superpowers/plans/2026-12-03-hotelaria.md):
 *   1. o dono instala "Hotelaria" em /admin/modulos;
 *   2. com a empresa ainda desligada, /app/hotelaria não existe (404) — observação 1
 *      do veredito da T7;
 *   3. liga em Configurações › Hotelaria;
 *   4. cadastra o hotel e lê o endereço e o segredo DA TELA;
 *   5. o "sistema do hotel" manda a reserva com o segredo no cabeçalho → 200;
 *   6. a mesma entrega de novo → 200 com o recibo `repetido` (o PMS reenvia);
 *   7. o painel do dia mostra o hóspede em "Chegam hoje";
 *   8. a conversa do hóspede mostra o bloco Hospedagem com o nome do hotel;
 *   9. uma entrega sem `chegada` → 422, e a aba Conexão lista o recibo recusado
 *      com "chegada: obrigatório".
 *
 * ⚠️ Instalar é da INSTALAÇÃO e não se desfaz (como em `honorarios-instalar-e-pagar`).
 * Ligar é da EMPRESA: o `afterAll` desliga, para as specs seguintes da parte não
 * verem o menu da hotelaria. O hotel e a reserva ficam (não há rota de apagar);
 * os nomes levam um carimbo para a próxima rodada não confundir.
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { createClient } from "@supabase/supabase-js";

import { expect, test } from "./helpers/test";

import { carregarEnvLocal } from "../../scripts/lib/env-de-teste";
import { lerCreds, loginComoDono } from "./helpers/login-admin";
import { afirmarDonoDoServidor } from "./utils/precondicao";

const EVIDENCIA = path.join(process.cwd(), "evidence/hotelaria");
const CREDS_PATH = path.join(process.cwd(), ".e2e-creds.json");

const env = carregarEnvLocal();
const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const CARIMBO = String(Date.now()).slice(-8);
const HOTEL = `Pousada Teste e2e ${CARIMBO}`;
const HOSPEDE = `Hóspede E2E ${CARIMBO}`;
// Telefone único por rodada: com o número fixo do plano, um contato de outra
// rodada (ou de outra spec) seria achado pelo telefone e o nome não seria este.
const TELEFONE = `+55119${CARIMBO}`;
const FUSO = "America/Sao_Paulo";

/** `AAAA-MM-DD` de hoje no fuso do hotel, mais `dias`. */
function diaNoFuso(dias = 0): string {
  const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const [a, m, d] = hoje.split("-").map(Number);
  return new Date(Date.UTC(a!, m! - 1, d! + dias)).toISOString().slice(0, 10);
}

let orgId = "";
let conversaId = "";

test.describe("Hotelaria: instalar, ligar, cadastrar o hotel e receber a reserva", () => {
  test.beforeAll(async () => {
    await afirmarDonoDoServidor(lerCreds().users.dono!.email);
    orgId = (JSON.parse(fs.readFileSync(CREDS_PATH, "utf8")) as { org_id: string }).org_id;
  });

  test.afterAll(async () => {
    if (conversaId) await admin.from("conversations").delete().eq("organization_id", orgId).eq("id", conversaId);
    if (!orgId) return;
    // Desliga a hotelaria da empresa (o mesmo que o interruptor grava).
    const { data } = await admin.from("organizations").select("settings").eq("id", orgId).maybeSingle();
    const settings = ((data as { settings?: Record<string, unknown> } | null)?.settings ?? {}) as Record<string, unknown>;
    const hotelaria = (settings.hotelaria ?? {}) as Record<string, unknown>;
    await admin
      .from("organizations")
      .update({ settings: { ...settings, hotelaria: { ...hotelaria, ativa: false } } })
      .eq("id", orgId);
  });

  test("da instalação ao bloco Hospedagem na conversa, com o recibo repetido e o recusado", async ({ page }) => {
    test.setTimeout(240_000);
    fs.mkdirSync(EVIDENCIA, { recursive: true });
    await loginComoDono(page, lerCreds());

    // 1. Instalar pela tela do dono.
    await page.goto("/admin/modulos");
    const cartao = page.getByTestId("modulo-hotelaria");
    await expect(cartao).toBeVisible();
    const instalar = page.getByTestId("instalar-hotelaria");
    if (await instalar.isVisible()) await instalar.click();
    await expect(cartao.getByText(/instalado/i), "o módulo não ficou instalado").toBeVisible({ timeout: 30_000 });

    // 2. Instalado mas DESLIGADO na empresa: a tela do painel não existe.
    await page.goto("/app/hotelaria");
    await expect(page.getByText(/não encontrada/i), "com a empresa desligada, /app/hotelaria abriu").toBeVisible();
    await expect(page.getByTestId("hotelaria-painel-chegadas-hoje")).toHaveCount(0);

    // 3. Ligar em Configurações › Hotelaria.
    await page.goto("/app/settings/hotelaria");
    const interruptor = page.getByRole("switch");
    await expect(interruptor).toBeVisible();
    if ((await interruptor.getAttribute("aria-checked")) !== "true") await interruptor.click();
    await expect(page.getByRole("link", { name: "Abrir hotéis" }), "o interruptor não ligou").toBeVisible({ timeout: 15_000 });

    // 4. Cadastrar o hotel; endereço e segredo lidos da tela.
    await page.getByRole("link", { name: "Abrir hotéis" }).click();
    await expect(page).toHaveURL(/\/app\/hotelaria\/hoteis/);
    await page.getByRole("link", { name: "Cadastrar hotel" }).first().click();
    await page.getByLabel("Nome do hotel").fill(HOTEL);
    await page.getByRole("button", { name: "Cadastrar", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Hotel cadastrado" })).toBeVisible({ timeout: 30_000 });

    const url = ((await page.locator("p", { hasText: "Endereço que o sistema do hotel chama:" }).locator("code").textContent()) ?? "").trim();
    const segredo = ((await page.getByRole("alert").filter({ hasText: "Guarde agora" }).locator("code").textContent()) ?? "").trim();
    expect(url, "a tela não mostrou o endereço da entrega").toMatch(/\/api\/v1\/hotelaria\/entrada\/[^/\s]+$/);
    expect(segredo.length, "a tela não mostrou o segredo").toBeGreaterThan(8);
    await page.screenshot({ path: path.join(EVIDENCIA, "01-hotel-cadastrado.png"), animations: "disabled" });
    const hrefDoHotel = (await page.getByRole("link", { name: "Abrir o hotel" }).getAttribute("href")) ?? "";
    expect(hrefDoHotel).toMatch(/^\/app\/hotelaria\/hoteis\/[0-9a-f-]{36}$/);

    // 5. O "sistema do hotel" manda a reserva.
    const reserva = {
      id_externo: `E2E-${CARIMBO}`,
      status: "confirmada",
      chegada: diaNoFuso(0),
      saida: diaNoFuso(2),
      hospede: { nome: HOSPEDE, telefone: TELEFONE },
    };
    const cabecalhos = { "x-deskcomm-segredo": segredo };
    const primeira = await page.request.post(url, { headers: cabecalhos, data: reserva });
    expect(primeira.status(), await primeira.text()).toBe(200);
    const corpo1 = (await primeira.json()) as { data: { recibos: Array<{ estado: string; reserva_id: string | null }> } };
    expect(corpo1.data.recibos.map((r) => r.estado)).toEqual(["processado"]);

    // 6. A mesma entrega de novo: repetido, nada muda.
    const segunda = await page.request.post(url, { headers: cabecalhos, data: reserva });
    expect(segunda.status()).toBe(200);
    const corpo2 = (await segunda.json()) as { data: { recibos: Array<{ estado: string }> } };
    expect(corpo2.data.recibos.map((r) => r.estado), "a reentrega do PMS não foi reconhecida").toEqual(["repetido"]);

    // 7. O painel do dia: o hóspede chega hoje.
    await page.goto("/app/hotelaria");
    const chegadas = page.getByTestId("hotelaria-painel-chegadas-hoje");
    await expect(chegadas, "o hóspede não está em Chegam hoje").toContainText(HOSPEDE, { timeout: 30_000 });
    await page.screenshot({ path: path.join(EVIDENCIA, "02-painel-do-dia.png"), animations: "disabled", fullPage: true });

    // 8. A conversa do hóspede mostra a estadia. A reserva fez o contato; a
    //    conversa nasceria da primeira mensagem dele — aqui é semeada pelo
    //    service role, como nas outras specs da Inbox.
    const reservaId = corpo1.data.recibos[0]!.reserva_id!;
    const { data: linhaDaReserva } = await admin
      .from("hotelaria_reservas")
      .select("contact_id")
      .eq("organization_id", orgId)
      .eq("id", reservaId)
      .single();
    const contatoId = (linhaDaReserva as { contact_id: string | null } | null)?.contact_id;
    expect(contatoId, "a reserva com telefone não ganhou contato").toBeTruthy();
    const { data: sessao } = await admin
      .from("channel_sessions")
      .select("id")
      .eq("organization_id", orgId)
      .limit(1)
      .maybeSingle();
    let sessaoId = (sessao as { id: string } | null)?.id ?? null;
    if (!sessaoId) {
      const { data, error } = await admin
        .from("channel_sessions")
        .insert({ organization_id: orgId, waha_session_name: `e2e-hotelaria-${CARIMBO}`, webhook_secret_encrypted: "e2e" })
        .select("id")
        .single();
      if (error) throw new Error(`channel_sessions: ${error.message}`);
      sessaoId = (data as { id: string }).id;
    }
    const agora = new Date().toISOString();
    const { data: conversa, error: erroConversa } = await admin
      .from("conversations")
      .insert({ organization_id: orgId, contact_id: contatoId, channel_session_id: sessaoId, status: "open", last_message_at: agora, last_inbound_at: agora })
      .select("id")
      .single();
    if (erroConversa) throw new Error(`conversations: ${erroConversa.message}`);
    conversaId = (conversa as { id: string }).id;

    await page.goto(`/app/inbox/${conversaId}`);
    const abas = page.getByTestId("inbox-abas-do-contato");
    await expect(abas).toBeVisible({ timeout: 60_000 });
    await abas.getByRole("tab", { name: "Negócio" }).click();
    const bloco = page.locator('[data-modulo="hospedagem"] [data-testid="hospedagem-do-contato"]');
    await expect(bloco, "o bloco Hospedagem não mostra o hotel").toContainText(HOTEL, { timeout: 30_000 });
    await expect(bloco).toContainText("Reserva confirmada em");
    // Assert visual medido: o bloco não transborda a lateral.
    const transborda = await bloco.evaluate((el) => {
      const caixa = el.getBoundingClientRect();
      const lateral = (el.closest('[role="tabpanel"]') ?? el.parentElement!).getBoundingClientRect();
      return el.scrollWidth > el.clientWidth + 1 || caixa.right > lateral.right + 1;
    });
    expect(transborda, "o bloco Hospedagem passa da largura da lateral").toBe(false);
    await bloco.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(EVIDENCIA, "03-hospedagem-na-conversa.png"), animations: "disabled" });

    // 9. Uma entrega sem `chegada`: 422 com o campo, e o recibo recusado na tela.
    const { chegada: _semChegada, ...semChegada } = reserva;
    const recusada = await page.request.post(url, { headers: cabecalhos, data: { ...semChegada, id_externo: `E2E-${CARIMBO}-2` } });
    expect(recusada.status()).toBe(422);
    const corpo3 = (await recusada.json()) as { error: { details: { erros: Array<{ campo: string; motivo: string }> } } };
    expect(corpo3.error.details.erros).toContainEqual(expect.objectContaining({ campo: "chegada", motivo: "obrigatório" }));

    await page.goto(hrefDoHotel);
    await page.getByRole("tab", { name: "Conexão" }).click();
    const linhaRecusada = page.getByRole("row").filter({ hasText: "chegada: obrigatório" });
    await expect(linhaRecusada, "a aba Conexão não lista a entrega recusada").toBeVisible({ timeout: 30_000 });
    await expect(linhaRecusada).toContainText("Recusado");
    await page.screenshot({ path: path.join(EVIDENCIA, "04-recebimento-recusado.png"), animations: "disabled", fullPage: true });
  });
});
