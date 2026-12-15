import { randomInt, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { createClient } from "@supabase/supabase-js";
import { test, expect, type Page } from "./helpers/test";

import { credenciaisSupabaseDeTeste } from "../../scripts/lib/env-de-teste";

/**
 * CHAT FLUTUANTE NO FUNIL — responder ao lead sem sair do quadro.
 *
 * O atalho do card levava ao Inbox, e o custo era VOLTAR: o quadro recarregava,
 * a rolagem se perdia, e o vendedor procurava de novo o card em que parou. Agora
 * o clique na prévia abre uma janela por cima do quadro, com o fio e o
 * compositor do Inbox.
 *
 * ─── O que só a tela responde ──────────────────────────────────────────────
 *  · a janela abre SEM navegar (a URL do funil fica, com os filtros);
 *  · o fio mostra a mensagem semeada, por identidade (`message-bubble`);
 *  · o campo de resposta é editável e o texto sobrevive a minimizar;
 *  · o "/" abre as respostas rápidas no mesmo compositor do Inbox;
 *  · fechar devolve o quadro com a MESMA rolagem horizontal;
 *  · a conversa completa continua a um clique (vai ao Inbox).
 *
 * Não cobre o envio de verdade: o que sai para o WhatsApp é do adapter e das
 * specs do Inbox, que usam o mesmo compositor — este arquivo não deve fingir
 * medir a rede.
 *
 * Pré-requisitos (banco local do baseline, app buildada):
 *   pnpm e2e:env && pnpm e2e:build
 *   pnpm exec playwright test tests/e2e/chat-flutuante-no-funil.spec.ts
 */

interface E2ECreds {
  password: string;
  users: Record<string, { id: string; email: string; role: string }>;
}

const CREDS_PATH = path.join(process.cwd(), ".e2e-creds.json");
const EVIDENCIA =
  process.env.E2E_EVIDENCIA ?? path.join(process.cwd(), "evidence/chat-flutuante-no-funil");

const credenciais = credenciaisSupabaseDeTeste();
const db = createClient(credenciais.url, credenciais.serviceRole, {
  auth: { persistSession: false },
});

const SUFIXO = randomUUID().slice(0, 8);
const NOME_DO_CONTATO = `Cliente flutuante ${SUFIXO}`;
const TEXTO_DO_CLIENTE = `Quero saber o preço do plano ${SUFIXO}`;
const TITULO_DO_CARD = `Negócio flutuante ${SUFIXO}`;
/** Etapas o bastante para o quadro rolar para o lado num viewport de 1280px. */
const ETAPAS = 8;

let creds: E2ECreds;
let orgId = "";
let canal = "";
let contato = "";
let conversa = "";
let funil = "";

async function insere(tabela: string, valores: Record<string, unknown>): Promise<string> {
  const { data, error } = await db.from(tabela).insert(valores).select("id").single();
  if (error) throw new Error(`${tabela}: ${error.message}`);
  return (data as { id: string }).id;
}

/** Login do `agent`: o `admin` pode parar no MFA (ver `inbox-responder-citando`). */
async function login(page: Page): Promise<void> {
  await page.goto("/login");
  await page.locator("#email").fill(creds.users.agent!.email);
  await page.locator("#password").fill(creds.password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.waitForURL(/\/app\//, { timeout: 60_000 });
}

async function captura(page: Page, nome: string): Promise<void> {
  fs.mkdirSync(EVIDENCIA, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCIA, `${nome}.png`) });
}

/** O elemento que rola o quadro para o lado — o maior `scrollWidth` da página. */
async function rolagemDoQuadro(page: Page): Promise<number> {
  return page.evaluate(() => {
    const roladores = Array.from(document.querySelectorAll<HTMLElement>("*")).filter(
      (el) => el.scrollWidth > el.clientWidth + 10 && getComputedStyle(el).overflowX !== "visible",
    );
    return roladores.reduce((maior, el) => Math.max(maior, el.scrollLeft), 0);
  });
}

test.describe("Chat flutuante no funil", () => {
  test.describe.configure({ timeout: 180_000 });

  test.beforeAll(async () => {
    creds = JSON.parse(fs.readFileSync(CREDS_PATH, "utf8")) as E2ECreds;
    // A organização é a do próprio usuário: semear noutra cairia no RLS e
    // pareceria defeito de tela.
    const { data, error } = await db
      .from("user_organizations")
      .select("organization_id")
      .eq("user_id", creds.users.agent!.id)
      .limit(1)
      .maybeSingle();
    if (error || !data) throw new Error(`organização do agente: ${error?.message ?? "não achei"}`);
    orgId = (data as { organization_id: string }).organization_id;

    canal = await insere("channel_sessions", {
      organization_id: orgId,
      waha_session_name: `flutuante-${SUFIXO}`,
      display_name: `Canal flutuante ${SUFIXO}`,
      status: "WORKING",
      webhook_secret_encrypted: "\\x00",
    });
    contato = await insere("contacts", {
      organization_id: orgId,
      name: NOME_DO_CONTATO,
      phone_number: `+5511${randomInt(100000000, 1000000000)}`,
    });
    const agora = new Date().toISOString();
    conversa = await insere("conversations", {
      organization_id: orgId,
      contact_id: contato,
      channel_session_id: canal,
      status: "open",
      last_message_at: agora,
      last_inbound_at: agora,
      last_message_preview: TEXTO_DO_CLIENTE,
      // Sem dono e dono do agente dão o mesmo compositor livre (trava #3012
      // desligada, o padrão); com dono, a spec não depende do cartão de passagem.
      assigned_to_user_id: creds.users.agent!.id,
    });
    await insere("messages", {
      organization_id: orgId,
      contact_id: contato,
      conversation_id: conversa,
      channel_session_id: canal,
      direction: "inbound",
      type: "text",
      status: "received",
      body: TEXTO_DO_CLIENTE,
      sent_at: agora,
      external_id: `flutuante-${SUFIXO}-${randomUUID()}`,
    });

    funil = await insere("crm_pipelines", {
      organization_id: orgId,
      name: `Flutuante E2E ${SUFIXO}`,
      slug: `flutuante-e2e-${SUFIXO}`,
    });
    let ultimaEtapa = "";
    for (let i = 1; i <= ETAPAS; i++) {
      ultimaEtapa = await insere("crm_stages", {
        organization_id: orgId,
        pipeline_id: funil,
        name: `Etapa ${i}`,
        slug: `etapa-${i}-${SUFIXO}`,
        position: i * 1000,
      });
    }
    // O card mora na ÚLTIMA etapa: para chegar nele é preciso rolar o quadro
    // para o lado — e é essa rolagem que fechar a janela não pode perder.
    await insere("crm_leads", {
      organization_id: orgId,
      pipeline_id: funil,
      stage_id: ultimaEtapa,
      title: TITULO_DO_CARD,
      contact_id: contato,
      position_in_stage: 1000,
      source: "manual",
    });
  });

  test.afterAll(async () => {
    if (funil) {
      await db.from("crm_lead_activities").delete().eq("pipeline_id", funil);
      await db.from("crm_leads").delete().eq("pipeline_id", funil);
      await db.from("crm_stages").delete().eq("pipeline_id", funil);
      await db.from("crm_pipelines").delete().eq("id", funil);
    }
    if (conversa) await db.from("conversations").delete().eq("id", conversa);
    if (contato) await db.from("contacts").delete().eq("id", contato);
    if (canal) await db.from("channel_sessions").delete().eq("id", canal);
  });

  test("abre por cima do quadro, responde, minimiza, fecha — e o quadro fica onde estava", async ({
    page,
  }) => {
    const errosDeConsole: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") errosDeConsole.push(m.text());
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await login(page);
    // Uma resposta rápida PESSOAL, pela rota real: é ela que o "/" deve achar.
    const atalho = `Valores ${SUFIXO}`;
    const corpoDoAtalho = `Nossos planos começam em R$ 99 ${SUFIXO}`;
    const criada = await page.request.post("/api/v1/message-templates", {
      data: { title: atalho, body: corpoDoAtalho },
    });
    expect(criada.status()).toBe(201);
    const { data: resposta } = (await criada.json()) as { data: { id: string } };
    try {
      const urlDoFunil = `/app/pipelines/${funil}`;
      await page.goto(urlDoFunil);

      const card = page.getByText(TITULO_DO_CARD, { exact: true });
      await card.scrollIntoViewIfNeeded();
      await expect(card).toBeVisible({ timeout: 30_000 });
      const rolagemAntes = await rolagemDoQuadro(page);
      expect(
        rolagemAntes,
        "o quadro não rolou até a última etapa — a fixture não mede nada",
      ).toBeGreaterThan(0);

      const previa = page
        .locator('[data-abre="chat-flutuante"]')
        .filter({ hasText: TEXTO_DO_CLIENTE });
      await expect(previa).toBeVisible();
      await captura(page, "01-quadro-antes");

      // 1. Abre a janela — sem navegar.
      await previa.click();
      const janela = page.getByRole("dialog", { name: `Conversa com ${NOME_DO_CONTATO}` });
      await expect(janela).toBeVisible();
      expect(new URL(page.url()).pathname).toBe(urlDoFunil);
      await expect(janela.getByTestId("chat-flutuante-telefone")).toBeVisible();
      await expect(
        janela.getByTestId("message-bubble").filter({ hasText: TEXTO_DO_CLIENTE }),
        "o fio da janela não mostrou a mensagem semeada",
      ).toBeVisible({ timeout: 30_000 });

      // A janela é do canto inferior direito: medido, não a olho.
      const caixa = await janela.boundingBox();
      expect(caixa).not.toBeNull();
      expect(1280 - (caixa!.x + caixa!.width)).toBeLessThanOrEqual(24);
      expect(800 - (caixa!.y + caixa!.height)).toBeLessThanOrEqual(24);

      // 2. O compositor é o do Inbox: editável, e o "/" chama as respostas rápidas.
      const campo = janela.getByRole("textbox", { name: "Mensagem", exact: true });
      await expect(campo).toBeEditable();
      await campo.fill("/valores");
      const menu = page.getByRole("listbox");
      await expect(menu).toBeVisible();
      await expect(menu.getByText(atalho)).toBeVisible();
      await captura(page, "02-respostas-rapidas-na-janela");
      await menu.getByText(atalho).click();
      await expect(campo).toHaveValue(new RegExp(corpoDoAtalho.replace(/[$.]/g, "\\$&")));
      await campo.fill("Oi! Já te mando os valores.");
      await captura(page, "03-janela-aberta");

      // 3. Minimizar esconde o corpo e guarda o rascunho.
      await janela.getByTestId("chat-flutuante-minimizar").click();
      await expect(janela).toHaveAttribute("data-minimizada", "sim");
      await expect(campo).toBeHidden();
      await captura(page, "04-janela-minimizada");
      await janela.getByRole("button", { name: "Restaurar conversa" }).click();
      await expect(campo).toHaveValue("Oi! Já te mando os valores.");

      // 4. Fechar devolve o quadro como estava: mesma URL, mesma rolagem.
      await janela.getByTestId("chat-flutuante-fechar").click();
      await expect(janela).toBeHidden();
      expect(new URL(page.url()).pathname).toBe(urlDoFunil);
      expect(await rolagemDoQuadro(page)).toBe(rolagemAntes);
      await expect(card).toBeInViewport();
      await captura(page, "05-quadro-depois");

      // 5. A conversa completa continua a um clique.
      await previa.click();
      await janela.getByTestId("chat-flutuante-abrir-inbox").click();
      await page.waitForURL(new RegExp(`/app/inbox\\?id=${conversa}`), { timeout: 30_000 });
    } finally {
      const removida = await page.request.delete(`/api/v1/message-templates/${resposta.id}`);
      expect(removida.ok(), "limpeza da resposta rápida do próprio caso").toBe(true);
    }

    const inesperados = errosDeConsole.filter(
      (e) => !/favicon|ResizeObserver|Download the React DevTools|WebSocket|realtime/i.test(e),
    );
    expect(inesperados, `erros de console: ${inesperados.join(" | ")}`).toEqual([]);
  });
});
