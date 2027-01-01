/**
 * E2E [P1] — os modelos de IA que o plano inclui (jornada J87), pela tela:
 *   1. o dono marca em Cobrança › Planos os modelos que a chave dele paga;
 *   2. a empresa vê "Pede chave própria" nos outros, e publicar o agente com um deles é
 *      recusado com o motivo — nada vai ao ar;
 *   3. o dono libera o modelo só para ela, e a mesma publicação passa.
 *
 * ═══ FORA DO CI, E POR QUÊ ═══
 * O catálogo do dono só tem modelo de provedor com chave no servidor, e a chave é ambiente do
 * `next start`: ligá-la no `.env.e2e` de todas as partes mudaria o que as outras specs medem
 * ("sem chave de IA" é o estado de uma instalação nova). O que o CI prova é a regra
 * (`lib/ai/modelos-do-plano/regra.test.ts`) e as portas
 * (`tests/unit/modelo-fora-do-plano-e-recusado-nas-portas.test.ts`). Sem a variável, ela PULA.
 *
 * ═══ RECEITA ═══
 *   ANTHROPIC_API_KEY=qualquer-texto pnpm exec playwright test modelos-do-plano
 * Com o servidor nascido com a mesma variável. A chave pode ser falsa: nada aqui chama o modelo.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";

import { criarPessoa, db, entrar, fotografarChaves, inserir, restaurarChaves, type FotoDasChaves } from "./helpers/cobranca";
import { esperarARevelacaoNasCargas, expect, test, type BrowserContext, type Page } from "./helpers/test";

test.skip(!process.env.ANTHROPIC_API_KEY, "o servidor precisa nascer com ANTHROPIC_API_KEY (pode ser falsa); a receita está no cabeçalho");
test.use({ locale: "pt-BR" });

const sufixo = randomUUID().slice(0, 8);
const EVIDENCIA = "evidence/modelos-do-plano";
const RECUSA = "Este modelo não está incluído no seu plano.";
const agora = () => new Date().toISOString();

async function vincular(org: string, pessoa: string): Promise<void> {
  const r = await db.from("user_organizations").insert({ organization_id: org, user_id: pessoa, role: "admin", accepted_at: agora() });
  if (r.error) throw r.error;
}

async function versaoNoAr(agente: string): Promise<string | null> {
  const r = await db.from("ai_agents").select("published_version_id").eq("id", agente).single();
  if (r.error) throw r.error;
  return r.data.published_version_id as string | null;
}

async function publicar(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Publicar v1" }).first().click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Publicar v1" }).click();
}

test("[P1] o dono escolhe os modelos do plano, a empresa é avisada, e ele libera um só para ela", async ({ page, browser }) => {
  test.setTimeout(240_000);
  mkdirSync(EVIDENCIA, { recursive: true });
  const pessoas: string[] = [];
  const orgs: string[] = [];
  let ctxEmpresa: BrowserContext | null = null;
  let falhaDoCenario: unknown;
  const foto: FotoDasChaves = await fotografarChaves();
  const plano = `Plano modelos ${sufixo}`;

  try {
    const ligar = await db.from("platform_config").upsert(
      { chave: "MODULO_COBRANCA", valor: "ligado", eh_segredo: false, semeado_do_env: false },
      { onConflict: "chave" },
    );
    if (ligar.error) throw ligar.error;
    const dono = await criarPessoa("dono-modelos", sufixo);
    pessoas.push(dono.id);
    const casa = await inserir("organizations", { slug: `mod-dono-${sufixo}`, display_name: `Casa do dono ${sufixo}`, legal_name: "Casa do dono", onboarded_at: agora() });
    orgs.push(casa);
    await vincular(casa, dono.id);
    const pa = await db.from("platform_admins").insert({ user_id: dono.id, granted_by: dono.id, scope: "full", mfa_required: false, reason: "E2E modelos do plano" });
    if (pa.error) throw pa.error;

    const admin = await criarPessoa("admin-modelos", sufixo);
    pessoas.push(admin.id);
    const empresa = await inserir("organizations", { slug: `mod-emp-${sufixo}`, display_name: `Loja Modelos ${sufixo}`, legal_name: "Loja Modelos", onboarded_at: agora() });
    orgs.push(empresa);
    await vincular(empresa, admin.id);
    const planoId = await inserir("cobranca_planos", { nome: plano, preco_cents: 4990, intervalo: "mes" });
    const assinatura = await db.from("cobranca_assinaturas").insert({ organization_id: empresa, plano_id: planoId, estado: "ativa", periodo_pago_desde: agora() });
    if (assinatura.error) throw assinatura.error;
    const canal = await inserir("channel_sessions", { organization_id: empresa, waha_session_name: `mod-${sufixo}`, display_name: "Atendimento", status: "WORKING", webhook_secret_encrypted: "\\x00" });
    const agente = await inserir("ai_agents", { organization_id: empresa, name: "Recepção", system_prompt: "Você atende os clientes da loja." });
    const versao = await inserir("ai_agent_versions", {
      organization_id: empresa, agent_id: agente, version_number: 1, system_prompt: "Você atende os clientes da loja com educação.",
      provider: "anthropic", model: "claude-sonnet-5-5", channel_session_id: canal, status: "draft",
    });

    // ── 1. O dono marca o que a chave dele paga ─────────────────────────────
    await entrar(page, dono.email);
    await page.goto("/admin/cobranca");
    await page.getByRole("tab", { name: "Planos" }).click();
    const cartao = page.getByTestId("modelos-de-ia");
    await expect(cartao.getByText("Nenhum marcado: os clientes podem usar qualquer modelo com a sua chave.")).toBeVisible();
    await cartao.getByRole("checkbox", { name: /^Claude Haiku 5\.5/ }).check();
    await cartao.getByRole("button", { name: "Salvar modelos" }).click();
    await expect(page.getByText("Modelos salvos.")).toBeVisible();
    await expect(cartao.getByText("Modelos marcados: 1")).toBeVisible();
    await cartao.screenshot({ path: `${EVIDENCIA}/1-modelos-dos-planos.png` });

    // ── 2. A empresa é avisada no seletor, e a publicação é recusada ────────
    ctxEmpresa = await browser.newContext({ locale: "pt-BR" });
    ctxEmpresa.on("page", esperarARevelacaoNasCargas);
    const tela = await ctxEmpresa.newPage();
    await entrar(tela, admin.email);
    await tela.goto(`/app/ai/agents/${agente}`);
    await tela.getByRole("combobox").filter({ hasText: "Claude Sonnet 5.5" }).click();
    const linhaDe = (nome: string) => tela.getByRole("option").filter({ hasText: nome });
    await expect(linhaDe("Claude Sonnet 5.5")).toContainText("Pede chave própria");
    await expect(linhaDe("Claude Haiku 5.5")).not.toContainText("Pede chave própria");
    await tela.screenshot({ path: `${EVIDENCIA}/2-seletor-da-empresa.png` });
    await tela.keyboard.press("Escape");
    await publicar(tela);
    await expect(tela.getByText(RECUSA)).toBeVisible({ timeout: 30_000 });
    await tela.screenshot({ path: `${EVIDENCIA}/3-publicar-recusado.png` });
    expect(await versaoNoAr(agente), "a recusa não pode ter publicado").toBeNull();

    // ── 3. O dono libera só para ela, e a mesma publicação passa ────────────
    await page.goto(`/admin/tenants/${empresa}`);
    const daEmpresa = page.getByTestId("modelos-de-ia");
    await expect(daEmpresa.getByRole("checkbox", { name: /^Claude Haiku 5\.5/ })).toBeDisabled();
    await daEmpresa.getByRole("checkbox", { name: /^Claude Sonnet 5\.5/ }).check();
    await daEmpresa.getByRole("button", { name: "Salvar modelos" }).click();
    await expect(page.getByText("Modelos salvos.")).toBeVisible();
    await daEmpresa.screenshot({ path: `${EVIDENCIA}/4-so-para-esta-empresa.png` });
    await tela.reload();
    await publicar(tela);
    await expect(tela.getByText("v1 publicada e ativa.")).toBeVisible({ timeout: 30_000 });
    expect(await versaoNoAr(agente)).toBe(versao);
  } catch (e) {
    falhaDoCenario = e;
    throw e;
  } finally {
    // Cada passo no seu try: uma falha não pode deixar a chave da instalação ligada para a próxima spec.
    const erros: unknown[] = [];
    const limpar = async (passo: () => PromiseLike<{ error: unknown } | void>) => {
      try {
        const r = await passo();
        if (r?.error) throw r.error;
      } catch (e) {
        erros.push(e);
      }
    };
    await limpar(() => restaurarChaves(foto));
    await limpar(async () => ctxEmpresa?.close());
    await limpar(() => db.from("cobranca_assinaturas").delete().in("organization_id", orgs));
    await limpar(() => db.from("organizations").delete().in("id", orgs));
    await limpar(() => db.from("cobranca_planos").delete().eq("nome", plano));
    await limpar(() => db.from("platform_admins").delete().in("user_id", pessoas));
    for (const id of pessoas) await limpar(() => db.auth.admin.deleteUser(id));
    if (erros.length && !falhaDoCenario) throw erros[0];
  }
});
