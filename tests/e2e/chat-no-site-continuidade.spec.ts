import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";

import { createClient } from "@supabase/supabase-js";
import type { BrowserContext, FrameLocator, Page } from "@playwright/test";

import { credenciaisSupabaseDeTeste } from "../../scripts/lib/env-de-teste";
import { expect, test } from "./helpers/test";

/**
 * CHAT NO SITE — a conversa continua quando o visitante navega (spec 36, F6).
 *
 * O site do cliente é outra origem (`https://loja.example`, servida pelo próprio teste) com o
 * código de instalação de verdade. É o que só o navegador responde: armazenamento e canal entre
 * abas são particionados por site dentro do iframe, e o `sandbox` decide se o link abre.
 *
 *  · mudar de página mantém a conversa na tela, sem repetir mensagem;
 *  · com duas abas, a resposta da equipe aparece nas DUAS, e a pergunta feita numa aparece na outra;
 *  · o link da resposta abre em aba nova;
 *  · "digitando…" acende pelo sinal do motor e some com a resposta.
 *
 * A resposta sai pela Inbox (rota de envio real, sessão de atendente). O sinal de digitando sai
 * por `scripts/e2e-digitando.ts`, que chama a mesma função do motor; o turno do modelo não roda aqui.
 */

const SITE = "https://loja.example";
const SUFIXO = randomUUID().slice(0, 8);
const CHAVE = `wck_continuidade_${SUFIXO}`;
const EVIDENCIA =
  process.env.E2E_EVIDENCIA ?? path.join(process.cwd(), "evidence/chat-no-site-continuidade");
const LINK = "https://meet.example/abc-defg-hij";

const credenciais = credenciaisSupabaseDeTeste();
const db = createClient(credenciais.url, credenciais.serviceRole, { auth: { persistSession: false } });

let orgId = "";
let sessaoId = "";
let moduloAntes: { valor: string | null } | null = null;
const arquivadas: string[] = [];

interface Creds {
  password: string;
  users: Record<string, { id: string; email: string }>;
}
const lerCreds = () =>
  JSON.parse(fs.readFileSync(path.join(process.cwd(), ".e2e-creds.json"), "utf8")) as Creds;

async function captura(page: Page, nome: string) {
  fs.mkdirSync(EVIDENCIA, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCIA, `${nome}.png`) });
}

/** O site do cliente: duas páginas com o código de instalação. */
async function publicarSite(contexto: BrowserContext, crm: string) {
  // O CRM do teste está em localhost, e o Chrome barra isso a partir de um site público. Em
  // produção o CRM tem endereço público e a permissão nem é pedida.
  await contexto.grantPermissions(["local-network-access"], { origin: SITE });
  await contexto.grantPermissions(["local-network-access"], { origin: crm });
  await contexto.route(`${SITE}/**`, (rota) => {
    const pagina = new URL(rota.request().url()).pathname;
    return rota.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<!doctype html><meta name="viewport" content="width=device-width"><title>Loja</title>
        <h1>Loja Exemplo</h1><p>Página ${pagina}</p><script src="${crm}/webchat.js?k=${CHAVE}" async></script>`,
    });
  });
  await contexto.route("https://meet.example/**", (rota) =>
    rota.fulfill({ contentType: "text/html", body: "<title>Reunião</title>" }),
  );
}

async function abrirChat(page: Page, caminho: string): Promise<FrameLocator> {
  await page.goto(`${SITE}${caminho}`);
  await page.locator('button[data-webchat="bolha"]').click();
  return page.frameLocator('iframe[data-webchat="iframe"]');
}

const textos = (chat: FrameLocator) => chat.locator(".msg-texto");

test.describe("Chat no site: a conversa continua", () => {
  test.describe.configure({ timeout: 180_000 });

  test.beforeAll(async () => {
    const { data } = await db
      .from("user_organizations")
      .select("organization_id")
      .eq("user_id", lerCreds().users.agent!.id)
      .limit(1)
      .single();
    orgId = (data as { organization_id: string }).organization_id;

    const { data: modulo } = await db
      .from("platform_config")
      .select("valor")
      .eq("chave", "MODULO_CANAL_WEBCHAT")
      .maybeSingle();
    moduloAntes = modulo as { valor: string | null } | null;
    await db.from("platform_config").upsert({ chave: "MODULO_CANAL_WEBCHAT", valor: "ligado" }, { onConflict: "chave" });

    // Uma conexão de chat ativa por organização: a que houver sai da frente e volta no fim.
    const agora = new Date().toISOString();
    const { data: ativas } = await db
      .from("channel_sessions")
      .update({ archived_at: agora })
      .eq("organization_id", orgId)
      .eq("provider", "webchat")
      .is("archived_at", null)
      .select("id");
    arquivadas.push(...((ativas ?? []) as { id: string }[]).map((l) => l.id));

    const { data: sessao, error } = await db
      .from("channel_sessions")
      .insert({
        organization_id: orgId,
        provider: "webchat",
        display_name: "Chat no site",
        status: "WORKING",
        webchat_public_key: CHAVE,
        webchat_allowed_origins: [SITE],
        webhook_secret_encrypted: "\\x00",
        metadata: {
          webchat: {
            saudacao: "Olá! Como posso ajudar?",
            coleta: { nome: "oculto", telefone: "oculto", email: "oculto" },
          },
        },
      })
      .select("id")
      .single();
    if (error) throw new Error(`channel_sessions: ${error.message}`);
    sessaoId = (sessao as { id: string }).id;
  });

  test.afterAll(async () => {
    if (sessaoId) {
      const { data: conversas } = await db
        .from("conversations")
        .select("id, contact_id")
        .eq("channel_session_id", sessaoId);
      for (const c of (conversas ?? []) as { id: string; contact_id: string }[]) {
        await db.from("crm_leads").delete().eq("contact_id", c.contact_id);
        await db.from("conversations").delete().eq("id", c.id);
        await db.from("contacts").delete().eq("id", c.contact_id);
      }
      await db.from("channel_sessions").delete().eq("id", sessaoId);
    }
    if (arquivadas.length > 0) {
      await db.from("channel_sessions").update({ archived_at: null }).in("id", arquivadas);
    }
    if (moduloAntes) {
      await db.from("platform_config").update({ valor: moduloAntes.valor }).eq("chave", "MODULO_CANAL_WEBCHAT");
    } else {
      await db.from("platform_config").delete().eq("chave", "MODULO_CANAL_WEBCHAT");
    }
  });

  test("troca de página, duas abas, link e digitando", async ({ browser, page, baseURL }) => {
    const crm = baseURL!;
    const creds = lerCreds();
    await page.goto("/login");
    await page.locator("#email").fill(creds.users.agent!.email);
    await page.locator("#password").fill(creds.password);
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    await page.waitForURL(/\/app\//, { timeout: 60_000 });

    // dispensa-da-espera: só abre o site do cliente e a janela do chat, HTML pronto sem streaming do React.
    const visitante = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      await publicarSite(visitante, crm);
      const aba1 = await visitante.newPage();
      let chat1 = await abrirChat(aba1, "/cozinhas");
      await chat1.getByRole("button", { name: "Aceitar e continuar" }).click();
      await chat1.getByLabel("Mensagem", { exact: true }).fill("Quero uma cozinha planejada");
      await chat1.getByRole("button", { name: "Enviar" }).click();
      // A primeira ingestão do servidor recém-ligado passa dos 5 s padrão em máquina lenta.
      await expect(chat1.locator(".msg-estado")).toHaveText("enviada", { timeout: 30_000 });

      const { data: conversa } = await db
        .from("conversations")
        .select("id")
        .eq("channel_session_id", sessaoId)
        .single();
      const conversaId = (conversa as { id: string }).id;
      const responder = async (texto: string) => {
        const r = await page.request.post("/api/v1/messages", {
          data: { conversation_id: conversaId, type: "text", body: texto },
        });
        expect(r.status(), await r.text()).toBeLessThan(300);
      };

      await responder("Claro! Qual o tamanho do ambiente?");
      await expect(textos(chat1).last()).toHaveText("Claro! Qual o tamanho do ambiente?");

      // 1. Outra página do site: a conversa está lá, sem repetir nada.
      const ATE_AQUI = [
        "Olá! Como posso ajudar?",
        "Quero uma cozinha planejada",
        "Claro! Qual o tamanho do ambiente?",
      ];
      chat1 = await abrirChat(aba1, "/orcamento");
      await expect(textos(chat1)).toHaveText(ATE_AQUI);
      await captura(aba1, "1-outra-pagina-com-a-conversa");

      // 2. Segunda aba: mesma conversa; a pergunta feita nela aparece na primeira.
      const aba2 = await visitante.newPage();
      const chat2 = await abrirChat(aba2, "/contato");
      await expect(textos(chat2)).toHaveText(ATE_AQUI);
      await chat2.getByLabel("Mensagem", { exact: true }).fill("Uns 12 metros");
      await chat2.getByRole("button", { name: "Enviar" }).click();
      await expect(textos(chat1).last()).toHaveText("Uns 12 metros");

      // 3. Digitando, nas duas abas, pelo caminho do motor.
      await promisify(execFile)(process.execPath, [
        "--import",
        "tsx",
        "scripts/e2e-digitando.ts",
        orgId,
        conversaId,
      ]);
      await expect(chat1.locator(".msg-digitando")).toBeVisible();
      await expect(chat2.locator(".msg-digitando")).toBeVisible();
      await captura(aba2, "2-digitando");

      // 4. A resposta chega nas duas, uma vez em cada, e apaga o digitando.
      const RESPOSTA = `Vamos conversar por vídeo: ${LINK}.`;
      await responder(RESPOSTA);
      for (const chat of [chat1, chat2]) {
        await expect(textos(chat)).toHaveText([...ATE_AQUI, "Uns 12 metros", RESPOSTA]);
        await expect(chat.locator(".msg-digitando")).toHaveCount(0);
      }
      await captura(aba1, "3-resposta-na-primeira-aba");

      // 5. O link abre em aba nova, sem o ponto da frase.
      const link = chat2.getByRole("link", { name: LINK });
      await captura(aba2, "3-resposta-com-link");
      const [nova] = await Promise.all([visitante.waitForEvent("page"), link.click()]);
      await nova.waitForLoadState();
      expect(nova.url()).toBe(LINK);

      // 6. Uma aba fecha; a outra continua recebendo.
      await aba2.close();
      await responder("Te espero lá!");
      await expect(textos(chat1).last()).toHaveText("Te espero lá!");
    } finally {
      await visitante.close();
    }
  });
});
