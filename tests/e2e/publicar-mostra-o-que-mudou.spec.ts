/**
 * A CAIXA DE PUBLICAR MOSTRA O QUE MUDA — e publica-se o que foi visto.
 *
 * Pela tela, como quem administra o agente:
 *
 *   1. Publicar abre uma caixa que mostra o que muda entre a versão publicada e
 *      o rascunho: o texto das instruções linha a linha, e os ajustes que
 *      mudaram com o rótulo que têm no formulário. Antes ela dizia só quantos
 *      caracteres o texto ganhou ou perdeu.
 *   2. Se o rascunho mudar com a caixa aberta (aqui: o MESMO rascunho regravado
 *      por fora, como faria outra aba), confirmar NÃO publica: a caixa avisa,
 *      recarrega com o conteúdo novo, e só o segundo confirmar publica — já o
 *      conteúdo novo.
 *
 * Fixtures, as mesmas de `fotos-skills-e-peso-da-memoria-pela-tela.spec.ts`:
 *   - `seed-e2e-credentials.ts` (admin com TOTP);
 *   - `seed-e2e-elegibilidade.ts` (credencial de IA validada + número `WORKING`,
 *     as duas condições para o botão "Publicar" destravar). Rodado aqui se o
 *     bloco faltar;
 *   - o agente nasce pela API real (`POST /api/v1/ai/agents`) e é arquivado no
 *     `finally`.
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { test, expect, type Locator, type Page } from "./helpers/test";

import { loginComoAdmin, lerCreds, type CredsE2E } from "./helpers/login-admin";
import { abrirConfiguracoesAvancadas } from "./helpers/editor-do-agente";

const CREDS_PATH = path.join(process.cwd(), ".e2e-creds.json");
const EVIDENCIA =
  process.env.E2E_EVIDENCIA ?? path.join(process.cwd(), "evidence", "publicar-mostra-o-que-mudou");

const PROMPT = "Você é a recepção de uma clínica. Atenda com educação, em pt-BR.";
const LINHA_NOVA = "Nunca prometa desconto sem falar com uma pessoa da equipe.";
const LINHA_VISTA = "Ofereça sempre os dois próximos horários livres.";
const LINHA_DE_FORA = "Confirme o nome completo antes de agendar.";

let creds: CredsE2E = lerCreds();

function fixturesDePublicacao(): { credential_id: string; channel_session_id: string } {
  const ler = () =>
    (JSON.parse(fs.readFileSync(CREDS_PATH, "utf8")) as {
      elegibilidade?: { credential_id: string; channel_session_id: string };
    }).elegibilidade;
  if (!ler()) {
    execFileSync("npx", ["tsx", "scripts/seed-e2e-elegibilidade.ts"], { stdio: "inherit" });
  }
  const bloco = ler();
  if (!bloco) throw new Error("bloco `elegibilidade` ausente depois do seed — veja a saída de seed-e2e-elegibilidade.ts");
  return bloco;
}

const PUBLICAVEL = fixturesDePublicacao();

test.use({ locale: "pt-BR" });
// 240s, como as vizinhas: inclui UMA re-semeadura do TOTP no login e duas publicações.
test.describe.configure({ timeout: 240_000 });

test.beforeEach(async ({ page }) => {
  fs.mkdirSync(EVIDENCIA, { recursive: true });
  creds = await loginComoAdmin(page, creds);
});

async function foto(page: Page, nome: string): Promise<void> {
  await page.screenshot({ path: path.join(EVIDENCIA, `${nome}.png`), fullPage: true });
}

/** Agente publicável (credencial validada + número conectado), pela API real. */
async function criarAgente(page: Page, nome: string): Promise<string> {
  const r = await page.request.post("/api/v1/ai/agents", {
    data: {
      name: nome,
      version: {
        system_prompt: PROMPT,
        provider: "anthropic",
        model: "claude-sonnet-4-6",
        credential_id: PUBLICAVEL.credential_id,
        channel_session_id: PUBLICAVEL.channel_session_id,
      },
    },
  });
  expect(r.status(), `a fixture do agente não nasceu: ${await r.text()}`).toBe(201);
  return ((await r.json()) as { data: { agent: { id: string } } }).data.agent.id;
}

/** Clica em "Publicar vN" e devolve a caixa de confirmação aberta. */
async function abrirACaixa(page: Page, n: number): Promise<Locator> {
  const botao = page.getByRole("button", { name: `Publicar v${n}` }).first();
  const motivo = page.getByTestId("motivo-do-publicar");
  const porque = (await motivo.count()) > 0 ? await motivo.innerText() : "";
  await expect(botao, `o Publicar v${n} devia estar livre (motivo na tela: "${porque}")`).toBeEnabled();
  await botao.click();
  const caixa = page.getByRole("alertdialog");
  await expect(caixa.getByRole("heading", { name: `Publicar v${n}?` })).toBeVisible({ timeout: 30_000 });
  return caixa;
}

/** Confirma na caixa aberta e espera a versão virar a publicada. */
async function confirmar(page: Page, n: number): Promise<void> {
  await page.getByRole("alertdialog").getByRole("button", { name: `Publicar v${n}` }).click();
  await expect(page.getByText(`v${n} publicada e ativa.`)).toBeVisible({ timeout: 30_000 });
  // O `router.refresh()` reinicia o formulário: mexer antes dele é mexer no que vai sumir.
  await expect(page.getByText(`Publicado v${n}`, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
}

async function salvarRascunho(page: Page, n: number): Promise<void> {
  const salvar = page.getByRole("button", { name: "Salvar rascunho" });
  await expect(salvar, "a edição não contou como mudança a salvar").toBeEnabled();
  await salvar.click();
  await expect(page.getByText(`Rascunho v${n} salvo.`)).toBeVisible({ timeout: 30_000 });
}

interface VersaoNaApi {
  id: string;
  version_number: number;
  status: string;
  system_prompt: string;
}

async function versoes(page: Page, agentId: string): Promise<VersaoNaApi[]> {
  const r = await page.request.get(`/api/v1/ai/agents/${agentId}/versions`);
  expect(r.status(), `a lista de versões não respondeu: ${await r.text()}`).toBe(200);
  return ((await r.json()) as { data: VersaoNaApi[] }).data;
}

test.describe("A caixa de publicar mostra o que muda", () => {
  test("o texto aparece linha a linha, o ajuste aparece pelo rótulo do formulário, e publicar põe no ar o que a caixa mostrou", async ({
    page,
  }) => {
    const nome = `E2E Caixa de publicar ${Date.now()}`;
    const agentId = await criarAgente(page, nome);
    try {
      await page.goto(`/app/ai/agents/${agentId}`);
      await expect(page.getByRole("heading", { name: nome })).toBeVisible();
      // A chave de fotos, mexida mais abaixo, mora no modo avançado.
      await abrirConfiguracoesAvancadas(page);

      // Primeira publicação: não há "antes" — o texto inteiro entra.
      const primeira = await abrirACaixa(page, 1);
      await expect(primeira.getByTestId("o-que-muda")).toContainText(`+ ${PROMPT}`);
      await foto(page, "caixa-01-primeira-publicacao");
      await confirmar(page, 1);

      // Uma linha nova nas instruções e um ajuste desligado.
      await page.locator("textarea.font-mono").first().fill(`${PROMPT}\n${LINHA_NOVA}`);
      const fotos = page.locator("#image_vision_enabled");
      await fotos.click();
      await expect(fotos).toHaveAttribute("aria-checked", "false");
      await salvarRascunho(page, 2);

      const caixa = await abrirACaixa(page, 2);
      const oQueMuda = caixa.getByTestId("o-que-muda");
      // O texto: a linha que continua, e a que entrou — não uma contagem.
      await expect(oQueMuda.locator("pre")).toContainText(PROMPT);
      await expect(oQueMuda.locator("pre")).toContainText(`+ ${LINHA_NOVA}`);
      await expect(oQueMuda).not.toContainText("caracteres");
      // O ajuste: com o rótulo do formulário, nunca com o nome da coluna.
      await expect(oQueMuda).toContainText("Ver as fotos que o cliente envia: Ligado → Desligado");
      await expect(oQueMuda).not.toContainText("image_vision_enabled");
      // O agente nasceu pela API (gatilho sem as listas do público) e o rascunho
      // foi salvo pela tela (as seis listas vazias): para o motor dá no mesmo, e
      // a caixa não pode acusar o gatilho como alterado.
      await expect(oQueMuda).not.toContainText("Quando ele entra em ação");
      console.info(`[prova-caixa] o-que-muda="${(await oQueMuda.innerText()).trim().replace(/\n/g, " | ")}"`);

      // Medido, não a olho: a caixa inteira cabe na janela, e o botão de
      // confirmar está dentro dela — uma lista longa rola por dentro.
      const medida = await caixa.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const botoes = [...el.querySelectorAll("button")];
        const confirmarEl = botoes[botoes.length - 1]!.getBoundingClientRect();
        return {
          topo: Math.round(r.top),
          base: Math.round(r.bottom),
          baseDoConfirmar: Math.round(confirmarEl.bottom),
          alturaDaJanela: window.innerHeight,
          larguraDaJanela: window.innerWidth,
          direita: Math.round(r.right),
        };
      });
      console.info(`[prova-caixa] medida=${JSON.stringify(medida)}`);
      expect(medida.topo, "a caixa passa do topo da janela").toBeGreaterThanOrEqual(0);
      expect(medida.base, "a caixa passa da base da janela").toBeLessThanOrEqual(medida.alturaDaJanela);
      expect(medida.baseDoConfirmar, "o botão de confirmar ficou fora da janela").toBeLessThanOrEqual(
        medida.alturaDaJanela,
      );
      expect(medida.direita, "a caixa passa da borda direita").toBeLessThanOrEqual(medida.larguraDaJanela);
      await foto(page, "caixa-02-texto-e-ajuste-que-mudaram");

      await confirmar(page, 2);

      // No ar está o que a caixa mostrou.
      const publicada = (await versoes(page, agentId)).find((v) => v.version_number === 2);
      expect(publicada?.status).toBe("published");
      expect(publicada?.system_prompt).toBe(`${PROMPT}\n${LINHA_NOVA}`);
    } finally {
      await page.request.delete(`/api/v1/ai/agents/${agentId}`);
    }
  });

  test("o rascunho mudou com a caixa aberta: nada é publicado, a caixa avisa e recarrega, e o segundo confirmar publica o conteúdo novo", async ({
    page,
  }) => {
    const nome = `E2E Rascunho mudou ${Date.now()}`;
    const agentId = await criarAgente(page, nome);
    try {
      await page.goto(`/app/ai/agents/${agentId}`);
      await expect(page.getByRole("heading", { name: nome })).toBeVisible();
      await abrirACaixa(page, 1);
      await confirmar(page, 1);

      await page.locator("textarea.font-mono").first().fill(`${PROMPT}\n${LINHA_VISTA}`);
      await salvarRascunho(page, 2);

      const caixa = await abrirACaixa(page, 2);
      const oQueMuda = caixa.getByTestId("o-que-muda");
      await expect(oQueMuda).toContainText(`+ ${LINHA_VISTA}`);
      await expect(caixa.getByTestId("rascunho-mudou")).toHaveCount(0);

      // Com a caixa aberta, o MESMO rascunho é regravado por fora — a mesma
      // rota que outra aba desta pessoa usaria.
      const rascunho = (await versoes(page, agentId)).find((v) => v.status === "draft");
      expect(rascunho, "o rascunho v2 devia existir").toBeTruthy();
      const regravado = await page.request.patch(`/api/v1/ai/agents/${agentId}/versions/${rascunho!.id}`, {
        data: { system_prompt: `${PROMPT}\n${LINHA_DE_FORA}` },
      });
      expect(regravado.status(), `o rascunho não foi regravado por fora: ${await regravado.text()}`).toBe(200);

      await caixa.getByRole("button", { name: "Publicar v2" }).click();

      // A caixa NÃO fecha: avisa, e passa a mostrar o conteúdo de agora.
      const alerta = caixa.getByTestId("rascunho-mudou");
      await expect(alerta).toBeVisible({ timeout: 30_000 });
      await expect(alerta).toContainText("O rascunho mudou depois que você abriu esta caixa, e nada foi publicado.");
      await expect(oQueMuda).toContainText(`+ ${LINHA_DE_FORA}`, { timeout: 30_000 });
      await expect(oQueMuda).not.toContainText(LINHA_VISTA);
      await expect(page.getByText("v2 publicada e ativa.")).toHaveCount(0);
      // E no banco nada foi ao ar: a v2 segue rascunho.
      const depoisDaRecusa = (await versoes(page, agentId)).find((v) => v.version_number === 2);
      expect(depoisDaRecusa?.status, "publicou o que a pessoa não viu").toBe("draft");
      console.info(`[prova-caixa] alerta="${(await alerta.innerText()).trim()}"`);
      await foto(page, "caixa-03-rascunho-mudou-com-a-caixa-aberta");

      // Confirmar de novo publica — e publica o conteúdo novo, o que a caixa mostra agora.
      await confirmar(page, 2);
      const publicada = (await versoes(page, agentId)).find((v) => v.version_number === 2);
      expect(publicada?.status).toBe("published");
      expect(publicada?.system_prompt).toBe(`${PROMPT}\n${LINHA_DE_FORA}`);

      // O formulário acompanha: recarregar não é necessário para ver o texto novo.
      await expect(page.locator("textarea.font-mono").first()).toHaveValue(`${PROMPT}\n${LINHA_DE_FORA}`);
    } finally {
      await page.request.delete(`/api/v1/ai/agents/${agentId}`);
    }
  });
});
