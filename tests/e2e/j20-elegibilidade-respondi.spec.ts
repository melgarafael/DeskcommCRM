/**
 * J20.6 — UMA NOVA SUBMISSÃO DO RESPONDI AUTORIZA A IA (e o retorno do lead
 * pelo WhatsApp é atendido).
 *
 * Num canal com o gate LIGADO (`channel_sessions.metadata.ai_gate='allowlist'`),
 * a IA só assume um contato que uma ORIGEM ELEGÍVEL autorizou. Uma submissão do
 * Respondi é uma dessas origens: o webhook `POST /api/v1/webhooks/in/:token`
 * carimba `contacts.ai_authorized_at` + `ai_authorized_reason='respondi:<form>:<sub>'`.
 * Depois disso, quando o lead responder pelo WhatsApp, o drain do agent-engine
 * ENFILEIRA o turno em vez de pular.
 *
 * O que este spec prova, e por qual observável:
 *   - a submissão do Respondi, de fonte ASSINADA,  → `contacts.ai_authorized_at` / `_reason`
 *     autoriza o contato
 *   - NEGATIVO — o mesmo envelope numa fonte SEM    → `ai_authorized_at` null, e o retorno
 *     assinatura não autoriza (#6607)                  pelo WhatsApp não gera turno
 *   - o retorno do lead autorizado gera turno       → linha em `job_queue` (kind `inbound_turn`)
 *   - CONTROLE — um número que NÃO passou pelo       → `event_log` vira `done`, SEM job
 *     Respondi, no mesmo canal, não gera turno
 *
 * O drain do agent-engine roda no `workers/agent-worker` (processo 24/7) em
 * produção; a suíte E2E não sobe worker, então o tick é chamado pela MESMA
 * função (`drainTick`) via `scripts/e2e-elegibilidade-helpers.ts drain-once`.
 *
 * Pré-requisitos (banco local estilo VPS, app buildada):
 *   npx tsx scripts/seed-e2e-credentials.ts
 *   npx tsx scripts/seed-e2e-elegibilidade.ts
 *   pnpm e2e:env && pnpm e2e:build
 *   E2E_PORT=3001 pnpm exec playwright test tests/e2e/j20-elegibilidade-respondi.spec.ts
 */
import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { HEADER_ASSINATURA_DE_ENTRADA } from "@/lib/webhooks/assinatura";

import { expect, test, type Page } from "./helpers/test";

const APP_URL = `http://localhost:${process.env.E2E_PORT ?? "3001"}`;
const CREDS_PATH = path.join(process.cwd(), ".e2e-creds.json");
const RESPONDI_FIXTURE = path.join(process.cwd(), "tests/fixtures/webhooks/respondi-imobiliario.json");
const EVIDENCIA = path.join(process.cwd(), "evidence/j20-elegibilidade");

const RESPONDI_PHONE_ALIAS = "Qual é o melhor WhatsApp para falarmos sobre essa análise?";
const RESPONDI_EMAIL_ALIAS = "Qual é o seu melhor e-mail?";

interface Creds {
  password: string;
  org_id: string;
  users: Record<string, { email: string }>;
  elegibilidade?: {
    channel_session_id: string;
    waha_path_token: string;
    credential_id: string;
    webhook_source_id: string;
    webhook_source_token: string;
  };
}

let creds: Creds;

function seedBase(): void {
  if (!fs.existsSync(CREDS_PATH)) {
    execFileSync("npx", ["tsx", "scripts/seed-e2e-credentials.ts"], { stdio: "inherit" });
  }
  const atual = JSON.parse(fs.readFileSync(CREDS_PATH, "utf8")) as Creds;
  if (!atual.elegibilidade) {
    execFileSync("npx", ["tsx", "scripts/seed-e2e-elegibilidade.ts"], { stdio: "inherit" });
  }
  creds = JSON.parse(fs.readFileSync(CREDS_PATH, "utf8")) as Creds;
  if (!creds.elegibilidade) {
    throw new Error("bloco `elegibilidade` ausente após seed — veja a saída de seed-e2e-elegibilidade.ts");
  }
}

function helper<T = unknown>(...args: string[]): T {
  const stdout = execFileSync("npx", ["tsx", "scripts/e2e-elegibilidade-helpers.ts", ...args], {
    encoding: "utf8",
  });
  const last = stdout.trim().split("\n").filter(Boolean).pop();
  if (!last) throw new Error(`helper ${args[0]} não imprimiu JSON`);
  return JSON.parse(last) as T;
}

async function login(page: Page, email: string): Promise<void> {
  await page.goto(`${APP_URL}/login`);
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(creds.password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.waitForURL(/\/app\//);
}

/**
 * Payload do Respondi com telefone, e-mail e respondent_id únicos por envio. O
 * e-mail também: o contato é único por e-mail na organização, e dois envios da
 * mesma execução com o e-mail do fixture cairiam no MESMO contato.
 */
function respondiPayload(phone: string, respondentId: string): unknown {
  const base = JSON.parse(fs.readFileSync(RESPONDI_FIXTURE, "utf8")) as {
    respondent: { respondent_id?: string; answers: Record<string, string> };
  };
  base.respondent.respondent_id = respondentId;
  base.respondent.answers[RESPONDI_PHONE_ALIAS] = phone;
  base.respondent.answers[RESPONDI_EMAIL_ALIAS] = `${respondentId}@example.com`;
  return base;
}

async function esperarContatoPorTelefone(digits: string): Promise<{ id: string; ai_authorized_at: string | null; ai_authorized_reason: string | null }> {
  for (let i = 0; i < 20; i++) {
    const c = helper<{ id: string; ai_authorized_at: string | null; ai_authorized_reason: string | null } | null>(
      "find-contact-by-phone",
      digits,
    );
    if (c?.id) return c;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`contato do telefone ${digits} não apareceu em 10s`);
}

/**
 * Liga (`segredo`) ou desliga (`null`) a assinatura da fonte do Respondi pela
 * API da fonte, com a sessão do gestor. A fonte é só desta spec; o `finally`
 * a devolve sem segredo.
 */
async function definirSegredoDaFonte(page: Page, segredo: string | null): Promise<void> {
  const res = await page.request.patch(
    `${APP_URL}/api/v1/webhook-sources/${creds.elegibilidade!.webhook_source_id}`,
    { data: { secret: segredo } },
  );
  expect(res.status(), await res.text()).toBe(200);
}

/** Uma mensagem do lead pelo WhatsApp, no canal do gate. */
async function mensagemDoLead(chatId: string, marca: string, texto: string): Promise<void> {
  const res = await fetch(`${APP_URL}/api/v1/webhooks/waha/${creds.elegibilidade!.waha_path_token}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      event: "message",
      session: "e2e-elegibilidade-session",
      payload: {
        id: `false_${chatId}_${marca}${Date.now()}`,
        from: chatId,
        fromMe: false,
        body: texto,
        type: "chat",
        timestamp: Math.floor(Date.now() / 1000),
      },
    }),
  });
  expect(res.status).toBe(200);
}

/** O retorno do contato foi consumido (`done`) e NENHUM turno foi enfileirado. */
async function esperarSemTurno(contactId: string, mensagem: string): Promise<void> {
  await expect
    .poll(() => helper<{ status: string } | null>("dispatch-event", contactId)?.status ?? null, {
      timeout: 20_000,
    })
    .toBe("done");
  expect(helper<{ id: string } | null>("job-inbound-turn", contactId), mensagem).toBeNull();
}

async function esperarDispatch(contactId: string): Promise<void> {
  for (let i = 0; i < 24; i++) {
    const ev = helper<{ id: string } | null>("dispatch-event", contactId);
    if (ev?.id) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`ai_agent.dispatch_requested do contato ${contactId} não apareceu em 12s`);
}

test.describe("J20.6 — a submissão do Respondi autoriza a IA", () => {
  test.describe.configure({ timeout: 240_000 });
  test.use({ actionTimeout: 15_000 });

  test.beforeAll(() => {
    seedBase();
  });

  test("Respondi autoriza o contato; o retorno do lead gera turno; número não-autorizado NÃO gera", async ({
    page,
  }) => {
    const tail = String(Date.now()).slice(-8);

    // AUTORIZADO — passa pelo Respondi.
    const respPhone = `55 11 9${tail}`;
    const respDigits = `9${tail}`;
    const respChatId = `55119${tail}@c.us`;
    const respondentId = `e2e-${Date.now()}`;

    // CONTROLE — mesmo canal, sem Respondi.
    const ctrlTail = String(Date.now() + 1).slice(-8);
    const ctrlChatId = `55119${ctrlTail}@c.us`;
    const ctrlDigits = `9${ctrlTail}`;

    // NEGATIVO — o mesmo envelope, de fonte SEM assinatura.
    const negTail = String(Date.now() + 2).slice(-8);
    const negPhone = `55 11 9${negTail}`;
    const negDigits = `9${negTail}`;
    const negChatId = `55119${negTail}@c.us`;
    const negRespondentId = `e2e-neg-${Date.now()}`;

    let agentId = "";
    let respContactId = "";
    let ctrlContactId = "";
    let negContactId = "";
    let segredoLigado = false;

    try {
      await login(page, creds.users.manager!.email);
      // Agente publicado no canal do gate — SETUP (o `POST /api/v1/ai/agents`
      // exige role `admin`/MFA e o agente não é o que está sob teste; sem ele o
      // drain pularia por "nenhum agente publicado para a sessão").
      agentId = helper<{ agentId: string }>("publish-agent").agentId;
      const token = creds.elegibilidade!.webhook_source_token;

      // ---------------------------------------------------------------------
      // (0) NEGATIVO (#6607) — fonte SEM assinatura: o envelope cria o negócio,
      //     mas não autoriza o contato, e o retorno dele não gera turno.
      // ---------------------------------------------------------------------
      await definirSegredoDaFonte(page, null);
      const semAssinatura = await page.request.post(`${APP_URL}/api/v1/webhooks/in/${token}`, {
        data: respondiPayload(negPhone, negRespondentId),
      });
      expect(semAssinatura.status(), await semAssinatura.text()).toBe(200);
      negContactId = (await esperarContatoPorTelefone(negDigits)).id;
      expect(
        helper<{ ai_authorized_at: string | null }>("contact-authorization", negContactId).ai_authorized_at,
        "envelope de fonte sem assinatura não pode autorizar a IA",
      ).toBeNull();
      await mensagemDoLead(negChatId, "J206N", "Oi, preenchi o formulário de vocês.");
      await esperarDispatch(negContactId);
      helper("drain-once");
      await esperarSemTurno(negContactId, "contato de fonte sem assinatura: nenhum turno enfileirado");

      // ---------------------------------------------------------------------
      // (1) A submissão do Respondi entra pela URL da fonte, agora ASSINADA:
      //     o corpo exato vai com `x-deskcomm-signature` = HMAC-SHA256 hex.
      // ---------------------------------------------------------------------
      const segredo = `e2e-j206-${Date.now()}-segredo-da-fonte`;
      await definirSegredoDaFonte(page, segredo);
      segredoLigado = true;
      const corpo = JSON.stringify(respondiPayload(respPhone, respondentId));
      const sub = await page.request.post(`${APP_URL}/api/v1/webhooks/in/${token}`, {
        headers: {
          "content-type": "application/json",
          [HEADER_ASSINATURA_DE_ENTRADA]: createHmac("sha256", segredo).update(corpo).digest("hex"),
        },
        data: corpo,
      });
      expect(sub.status(), await sub.text()).toBe(200);

      // ---------------------------------------------------------------------
      // (2) O contato ficou ELEGÍVEL — carimbo com a origem.
      // ---------------------------------------------------------------------
      const contato = await esperarContatoPorTelefone(respDigits);
      respContactId = contato.id;
      await expect
        .poll(
          () => helper<{ ai_authorized_at: string | null }>("contact-authorization", respContactId).ai_authorized_at,
          { timeout: 15_000, message: "a submissão do Respondi tem de carimbar ai_authorized_at" },
        )
        .not.toBeNull();
      expect(
        helper<{ ai_authorized_reason: string | null }>("contact-authorization", respContactId).ai_authorized_reason,
      ).toMatch(/^respondi:/);

      // ---------------------------------------------------------------------
      // (3) O lead volta pelo WhatsApp → dispatch → drain ENFILEIRA o turno.
      // ---------------------------------------------------------------------
      await mensagemDoLead(respChatId, "J206A", "Oi, recebi o contato de vocês. Podem me explicar como funciona?");
      await esperarDispatch(respContactId);

      helper("drain-once");

      await expect
        .poll(() => helper<{ id: string } | null>("job-inbound-turn", respContactId), {
          timeout: 20_000,
          message: "contato autorizado pelo Respondi: o drain tem de enfileirar o turno",
        })
        .not.toBeNull();

      // ---------------------------------------------------------------------
      // (4) CONTROLE — número que não passou pelo Respondi, no mesmo canal.
      // ---------------------------------------------------------------------
      await mensagemDoLead(ctrlChatId, "J206B", "Bom dia, tudo bem?");
      ctrlContactId = (await esperarContatoPorTelefone(ctrlDigits)).id;
      await esperarDispatch(ctrlContactId);

      helper("drain-once");

      // O evento foi CONSUMIDO (done) mas SEM job — a IA não assume.
      await esperarSemTurno(ctrlContactId, "contato NÃO autorizado no canal com gate: nenhum turno enfileirado");

      // ---------------------------------------------------------------------
      // (5) Evidência: as duas conversas na inbox.
      // ---------------------------------------------------------------------
      await page.goto(`${APP_URL}/app/inbox`);
      await page.waitForLoadState("networkidle");
      fs.mkdirSync(EVIDENCIA, { recursive: true });
      await page.screenshot({ path: path.join(EVIDENCIA, "06-inbox-respondi-vs-controle.png"), fullPage: true });
    } finally {
      if (segredoLigado) {
        try {
          await definirSegredoDaFonte(page, null);
        } catch (e) {
          console.error("[cleanup] tirar o segredo da fonte falhou:", e);
        }
      }
      for (const id of [respContactId, ctrlContactId, negContactId]) {
        if (id) {
          try {
            helper("cleanup-contact", id);
          } catch (e) {
            console.error("[cleanup] contato falhou:", e);
          }
        }
      }
      if (agentId) {
        try {
          helper("archive-agent", agentId);
        } catch (e) {
          console.error("[cleanup] archive-agent falhou:", e);
        }
      }
    }
  });
});
