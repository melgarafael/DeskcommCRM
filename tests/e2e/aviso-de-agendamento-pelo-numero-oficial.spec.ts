/**
 * AVISO DE AGENDAMENTO AO DONO PELO NÚMERO OFICIAL, COM MODELO APROVADO
 * (migration 9812) — pela tela.
 *
 * Antes, "Agenda › Avisos" nem oferecia o número que só manda modelo aprovado,
 * e quem só tinha o número oficial nunca recebia aviso de horário marcado,
 * remarcado ou cancelado. Agora ele aparece no seletor marcado "só modelo
 * aprovado", a tela pede o modelo (com o texto que vai sair), salva, e o teste
 * passa da barreira do canal — a recusa que sobra é a do ambiente (o endereço
 * público desta bancada), a mesma de qualquer conexão.
 *
 * Os dados são sintéticos: uma conexão oficial semeada pelo service role, sem
 * rede nenhuma — o teste é recusado ANTES do transporte, então nenhum provedor
 * é chamado e não há dublê a subir. Espelha `aviso-pelo-numero-oficial.spec.ts`
 * (o aviso de caso, 9094).
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { createClient } from "@supabase/supabase-js";

import { carregarEnvLocal } from "../../scripts/lib/env-de-teste";
import { lerCreds, loginComoAdmin, type CredsE2E } from "./helpers/login-admin";
import { expect, test, type Page } from "./helpers/test";

const ESPERA = 60_000;
const EVIDENCIA = path.join(process.cwd(), "evidence", "aviso-de-agendamento-pelo-numero-oficial");
const SUFIXO = String(Date.now()).slice(-6);
const SESSAO = randomUUID();
const MODELO = randomUUID();
const MODELO_DUAS_VARIAVEIS = randomUUID();
const NOME_DA_CONEXAO = `Número oficial agenda E2E ${SUFIXO}`;
const NOME_DO_MODELO = `aviso_agenda_e2e_${SUFIXO}`;
const CORPO_DO_MODELO = "📅 Agenda\n\n{{1}}\n\nAbra o CRM para ver o detalhe.";
/** Um número que não é contato nem conexão desta organização. */
const NUMERO_DO_DONO = `+55319001${SUFIXO.slice(-5)}`;

type Creds = CredsE2E & { org_id: string };

const env = carregarEnvLocal();
const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { autoRefreshToken: false, persistSession: false },
});

async function captura(page: Page, nome: string): Promise<void> {
  fs.mkdirSync(EVIDENCIA, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCIA, `${nome}.png`), fullPage: true });
}

test.describe("aviso de agendamento pelo número oficial", () => {
  let creds = lerCreds() as Creds;

  test.beforeAll(async () => {
    // Configurações deixadas por outra spec mudariam o que o formulário mostra:
    // sem aviso de caso, a tela pede conexão e número próprios.
    await admin.from("config_aviso_de_agendamento").delete().eq("organization_id", creds.org_id);
    await admin.from("config_aviso_de_caso").delete().eq("organization_id", creds.org_id);
    const sessao = await admin.from("channel_sessions").insert({
      id: SESSAO,
      organization_id: creds.org_id,
      provider: "meta_cloud",
      meta_phone_number_id: `e2e-agenda-${SUFIXO}`,
      meta_waba_id: `e2e-conta-agenda-${SUFIXO}`,
      display_name: NOME_DA_CONEXAO,
      webhook_secret_encrypted: "\\x00",
      status: "WORKING",
    });
    if (sessao.error) throw sessao.error;
    const modelos = await admin.from("meta_templates").insert([
      {
        id: MODELO,
        organization_id: creds.org_id,
        channel_session_id: SESSAO,
        waba_id: `e2e-conta-agenda-${SUFIXO}`,
        name: NOME_DO_MODELO,
        language: "pt_BR",
        status: "APPROVED",
        components: [{ type: "BODY", text: CORPO_DO_MODELO }],
        contract_hash: "",
      },
      {
        // Duas variáveis: o aviso não tem como ser repartido — a tela não oferece.
        id: MODELO_DUAS_VARIAVEIS,
        organization_id: creds.org_id,
        channel_session_id: SESSAO,
        waba_id: `e2e-conta-agenda-${SUFIXO}`,
        name: `agenda_duas_variaveis_${SUFIXO}`,
        language: "pt_BR",
        status: "APPROVED",
        components: [{ type: "BODY", text: "Oi {{1}}, agenda: {{2}}." }],
        contract_hash: "",
      },
    ]);
    if (modelos.error) throw modelos.error;
  });

  test.afterAll(async () => {
    await admin.from("config_aviso_de_agendamento").delete().eq("organization_id", creds.org_id);
    await admin.from("meta_templates").delete().in("id", [MODELO, MODELO_DUAS_VARIAVEIS]);
    await admin.from("channel_sessions").delete().eq("id", SESSAO);
  });

  test("escolhe o número oficial, o modelo, liga e salva — e o teste passa da barreira do canal", async ({
    page,
  }) => {
    test.setTimeout(300_000);
    creds = { ...creds, ...(await loginComoAdmin(page, creds)) };
    await page.goto("/app/agenda/avisos");
    await expect(page.getByRole("heading", { name: "Aviso de agendamento" })).toBeVisible({ timeout: ESPERA });

    // ─── 1. o número oficial aparece, marcado pelo que ele faz ──────────────
    await page.locator("#telefone").fill(NUMERO_DO_DONO);
    await page.locator("#conexao").click();
    const opcao = page.getByRole("option", { name: `${NOME_DA_CONEXAO} · só modelo aprovado` });
    await expect(opcao, "o número oficial com modelo aprovado tem de ser oferecido").toBeVisible({
      timeout: ESPERA,
    });
    await opcao.click();

    // ─── 2. a tela pede o modelo e mostra o texto que vai sair ──────────────
    const bloco = page.getByTestId("bloco-do-modelo");
    await expect(bloco).toBeVisible();
    // Um só modelo serve, então ele já vem escolhido; o de duas variáveis não entra.
    await expect(page.getByTestId("previa-do-modelo")).toContainText("{{1}}");
    await page.locator("#modelo").click();
    await expect(page.getByRole("option")).toHaveCount(1);
    await expect(page.getByRole("option").first()).toContainText(NOME_DO_MODELO);
    await page.keyboard.press("Escape");
    await expect(bloco).toContainText("Cada aviso é uma mensagem cobrada");
    // Esse número não envia a grupo: a escolha não aparece.
    await expect(page.getByTestId("grupo-do-aviso")).toHaveCount(0);
    await captura(page, "10-oficial-com-modelo");

    // ─── 3. liga, salva, e o banco guarda o modelo DESTA conexão ────────────
    const liga = page.getByRole("switch", { name: "Receber avisos de agendamento no WhatsApp" });
    await expect(liga).toBeEnabled();
    if ((await liga.getAttribute("aria-checked")) !== "true") await liga.click();
    await page.getByRole("button", { name: /^Salvar$/ }).click();
    await expect(page.getByText("Aviso salvo.").first()).toBeVisible({ timeout: ESPERA });
    const salvo = await admin
      .from("config_aviso_de_agendamento")
      .select("channel_session_id, modelo_id, ligado")
      .eq("organization_id", creds.org_id)
      .single();
    expect(salvo.data).toEqual({ channel_session_id: SESSAO, modelo_id: MODELO, ligado: true });

    await page.reload();
    await expect(page.getByTestId("previa-do-modelo"), "o modelo salvo volta na tela").toContainText("Agenda", {
      timeout: ESPERA,
    });
    await captura(page, "20-salvo");

    // ─── 4. o teste passa da barreira do canal ──────────────────────────────
    //
    // Antes, a recusa era "só envia mensagens aprovadas". Agora o modelo leva o
    // aviso, e o que recusa é o ambiente desta bancada (sem endereço público),
    // o mesmo de qualquer conexão — antes de qualquer chamada ao provedor.
    await page.getByRole("button", { name: /^Enviar teste$/ }).click();
    const resposta = page.locator("[data-sonner-toast]").last();
    await expect(resposta).toBeVisible({ timeout: ESPERA });
    await expect(resposta).not.toContainText(/só envia mensagens aprovadas/i);
    await captura(page, "30-teste-passa-do-canal");

    // ─── 5. no telefone, sem rolagem para o lado ────────────────────────────
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    const rolagem = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(rolagem, "em 390px a tela do aviso não pode rolar para o lado").toBeLessThanOrEqual(0);
    await captura(page, "40-telefone");
  });
});
