/**
 * E2E — A cota de clientes do plano pela tela (migration 9836).
 *
 * O que a empresa e o dono veem quando o plano é vendido por clientes por mês:
 *   1. a caminho da cota, Plano e cobrança diz até onde a IA atende;
 *   2. o cron avisa na Central, e o aviso leva ao plano;
 *   3. passada a cortesia, a tela diz que a IA parou de atender conversas novas;
 *   4. com um plano maior, a conversa que a cota tinha parado volta para a IA —
 *      e a que alguém da equipe pegou, não.
 * O corte no turno (que precisa do motor) é medido em
 * `tests/unit/cota-de-clientes-no-turno.test.ts` e as contas no Postgres em
 * `tests/invariants/cota-de-clientes-do-plano.test.ts`.
 *
 * Empresa em espanhol e em pesos mexicanos: a tela é a dela, e o idioma também é medido.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";

import { HANDOFF_REASON_COTA } from "@/lib/escalacao/devolucao-automatica";

import { test, expect } from "./helpers/test";
import {
  criarPessoa, db, entrar, fotografarChaves, horasAtras, inserir, restaurarChaves, rodarCronDaCobranca, type FotoDasChaves,
} from "./helpers/cobranca";

const sufixo = randomUUID().slice(0, 8);
const EVIDENCIA = "evidence/cota-de-clientes";
const COTA = 10;

test("a cota de clientes avisa, para as conversas novas e as devolve com um plano maior", async ({ page, request }) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(20_000);
  mkdirSync(EVIDENCIA, { recursive: true });
  const foto: FotoDasChaves = await fotografarChaves();
  const planos: string[] = [];
  let pessoa: string | null = null;
  let org: string | null = null;
  let falhaDoCenario: unknown;

  try {
    const ligar = await db.from("platform_config").upsert(
      { chave: "MODULO_COBRANCA", valor: "ligado", eh_segredo: false, semeado_do_env: false },
      { onConflict: "chave" },
    );
    if (ligar.error) throw ligar.error;
    const plano = (nome: string, cota: number) =>
      inserir("cobranca_planos", { nome: `${nome} ${sufixo}`, preco_cents: 7900, moeda: "USD", intervalo: "mes", trial_dias: 14, teto_ia_usd_cents: 5700, cota_clientes_mes: cota });
    const basico = await plano("Básico cota", COTA);
    planos.push(basico);
    const maior = await plano("Inicial cota", COTA * 2);
    planos.push(maior);

    const admin = await criarPessoa("cota", sufixo);
    pessoa = admin.id;
    org = await inserir("organizations", {
      slug: `cota-${sufixo}`, display_name: `Tienda ${sufixo}`, legal_name: "Tienda", currency: "MXN", locale: "es",
      timezone: "America/Mexico_City", onboarded_at: new Date().toISOString(),
    });
    const orgId = org;
    const vinculo = await db.from("user_organizations").insert({ organization_id: orgId, user_id: admin.id, role: "admin", accepted_at: new Date().toISOString() });
    if (vinculo.error) throw vinculo.error;
    const assinatura = await db.from("cobranca_assinaturas").insert({ organization_id: orgId, plano_id: basico, estado: "ativa" });
    if (assinatura.error) throw assinatura.error;
    const canal = await inserir("channel_sessions", { organization_id: orgId, waha_session_name: `cota-${randomUUID()}`, display_name: "Canal", status: "STOPPED", webhook_secret_encrypted: "\\x00" });

    /** N clientes novos, cada um com uma mensagem de agora (sempre dentro do mês corrente). */
    const chegam = async (n: number): Promise<string[]> => {
      const conversas: string[] = [];
      for (let i = 0; i < n; i++) {
        const contato = await inserir("contacts", { organization_id: orgId, display_name: `Cliente ${randomUUID().slice(0, 4)}` });
        const conversa = await inserir("conversations", { organization_id: orgId, contact_id: contato, channel_session_id: canal, status: "open" });
        const m = await db.from("messages").insert({
          organization_id: orgId, conversation_id: conversa, channel_session_id: canal, contact_id: contato,
          type: "text", direction: "inbound", status: "received", sent_via: "crm", body: "Hola, ¿tienen stock?", sent_at: new Date().toISOString(),
        });
        if (m.error) throw m.error;
        conversas.push(conversa);
      }
      return conversas;
    };
    const avisos = async () => {
      const r = await db.from("agent_inbox_items").select("title").eq("organization_id", orgId).eq("ref_kind", "cota").order("created_at");
      if (r.error) throw r.error;
      return r.data.map((a) => a.title as string);
    };
    const limite = page.getByTestId("limite-de-clientes");

    // ── 1 e 2. 80%: a tela diz até onde vai, e o aviso chega uma vez só ──────
    await chegam(8);
    await rodarCronDaCobranca(request);
    await rodarCronDaCobranca(request);
    expect(await avisos()).toEqual(["Tu empresa ya usó el 80 % de los clientes del plan este mes"]);
    await entrar(page, admin.email);
    await page.goto("/app/settings/billing");
    await expect(page.locator('[data-uso="clientes"]')).toHaveText("8 de 10");
    await expect(limite).toContainText("Al pasar de 11, las conversaciones nuevas van al equipo");
    await page.screenshot({ path: `${EVIDENCIA}/plano-a-caminho-da-cota.png`, fullPage: true });
    await page.goto("/app/ai/inbox");
    await expect(page.getByText("Tu empresa ya usó el 80 % de los clientes del plan este mes").first()).toBeVisible();
    await page.screenshot({ path: `${EVIDENCIA}/central-aviso-de-80.png`, fullPage: true });

    // ── 3. Passou da cortesia ───────────────────────────────────────────────
    const [parada, daEquipe] = (await chegam(4)).slice(-2) as [string, string];
    // O que o motor grava ao passar a conversa nova para a equipe.
    const passar = await db.from("conversations").update({
      last_handoff_reason: HANDOFF_REASON_COTA, last_handoff_at: horasAtras(1), bot_silenced_until: "infinity", status: "pending",
    }).in("id", [parada, daEquipe]);
    if (passar.error) throw passar.error;
    const assumir = await db.from("conversations").update({ assigned_to_user_id: admin.id, assignee_kind: "user" }).eq("id", daEquipe);
    if (assumir.error) throw assumir.error;
    await rodarCronDaCobranca(request);
    expect(await avisos()).toEqual([
      "Tu empresa ya usó el 80 % de los clientes del plan este mes",
      "La IA dejó de atender conversaciones nuevas este mes",
    ]);
    await page.goto("/app/settings/billing");
    await expect(page.locator('[data-uso="clientes"]')).toHaveText("12 de 10");
    await expect(limite).toContainText("La IA dejó de atender conversaciones nuevas");
    await page.screenshot({ path: `${EVIDENCIA}/plano-cota-cheia.png`, fullPage: true });
    const silencio = async (id: string) => {
      const r = await db.from("conversations").select("bot_silenced_until").eq("id", id).single();
      if (r.error) throw r.error;
      return r.data.bot_silenced_until as string | null;
    };
    expect(await silencio(parada), "sem vaga, ninguém volta").not.toBeNull();

    // ── 4. Plano maior: a vaga vale na rodada seguinte ──────────────────────
    const subir = await db.from("cobranca_assinaturas").update({ plano_id: maior }).eq("organization_id", orgId);
    if (subir.error) throw subir.error;
    await rodarCronDaCobranca(request);
    expect(await silencio(parada), "a conversa voltou para a IA").toBeNull();
    expect(await silencio(daEquipe), "quem alguém assumiu fica com a pessoa").not.toBeNull();
    await page.goto("/app/settings/billing");
    await expect(page.locator('[data-uso="clientes"]')).toHaveText("12 de 20");
    await expect(limite).toContainText("Al pasar de 22");
    await page.screenshot({ path: `${EVIDENCIA}/plano-maior-ia-de-volta.png`, fullPage: true });
  } catch (e) {
    falhaDoCenario = e;
    throw e;
  } finally {
    try {
      await restaurarChaves(foto);
      if (org) {
        const a = await db.from("cobranca_assinaturas").delete().eq("organization_id", org);
        if (a.error) throw a.error;
        const o = await db.from("organizations").delete().eq("id", org);
        if (o.error) throw o.error;
      }
      const p = await db.from("cobranca_planos").delete().in("id", planos);
      if (p.error) throw p.error;
      if (pessoa) {
        const u = await db.auth.admin.deleteUser(pessoa);
        if (u.error) throw u.error;
      }
    } catch (e) {
      test.info().annotations.push({ type: "cleanup", description: `limpeza incompleta: ${e instanceof Error ? e.message : String(e)}` });
      if (!falhaDoCenario) throw e;
    }
  }
});
