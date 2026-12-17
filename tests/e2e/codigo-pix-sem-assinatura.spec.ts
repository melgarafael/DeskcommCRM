/**
 * O CÓDIGO PIX SAI SEM O NOME DO ATENDENTE (#6441) — PELA TELA, ATÉ O CANAL.
 *
 * Com "Assinar as mensagens dos atendentes" ligada, toda mensagem de texto vai
 * ao WhatsApp com `*Nome*` na primeira linha. Num código Pix copia e cola o
 * cliente copiava o nome junto, e o código não colava no aplicativo do banco.
 *
 * Por que a prova é o que CHEGA AO CANAL, e não o balão: a assinatura nunca é
 * gravada em `messages.body` (cabeçalho de `lib/messaging/assinatura.ts`). O
 * balão mostra o que o atendente digitou, com ou sem a regra; a diferença só
 * existe no texto entregue ao WhatsApp. Por isso há um receptor HTTP de verdade
 * no endereço do canal, e as asserções leem o corpo que ele recebeu.
 *
 * O roteiro é o de quem usa: Configurações › Atendimento → ligar a assinatura →
 * salvar → abrir a conversa → mandar um texto comum → mandar o código Pix →
 * mandar outro texto comum.
 *
 *   texto comum         → chega com `*Nome*\n` na frente   (controle)
 *   só o código Pix     → chega igual ao que foi digitado
 *   texto comum de novo → volta a chegar assinado           (controle)
 *
 * Os dois controles cercam o caso do Pix: sem eles, uma assinatura que não
 * ligou, ou que parou de ser lida no meio, deixaria o caso verde sem a regra.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import * as path from "node:path";

import { createClient } from "@supabase/supabase-js";

import { credenciaisSupabaseDeTeste } from "../../scripts/lib/env-de-teste";
import { test, expect } from "./helpers/test";

const credenciais = credenciaisSupabaseDeTeste();
const db = createClient(credenciais.url, credenciais.serviceRole, {
  auth: { persistSession: false },
});

/**
 * O exemplo de Pix estático do Manual de Padrões para Iniciação do Pix, do
 * Banco Central, com o CRC `1D3D` do próprio manual. Nenhum dado de pessoa real.
 */
const PIX =
  "00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***63041D3D";
const TEXTO_COMUM = "Segue o código para pagar:";
const TEXTO_DEPOIS = "Qualquer dúvida, é só chamar.";
const ATENDENTE = "Carla Prova";
const EVIDENCIA = path.join(process.cwd(), "evidence", "codigo-pix-sem-assinatura");
/** O envio acontece dentro do próprio POST /api/v1/messages, sem fila; o prazo é folga para o runner do CI. */
const PRAZO_DO_ENVIO = { timeout: 15_000 };

async function inserir(tabela: string, valores: Record<string, unknown>): Promise<string> {
  const { data, error } = await db.from(tabela).insert(valores).select("id").single();
  if (error) throw error;
  return data.id as string;
}

test("só o código Pix sai sem o nome do atendente; o texto comum continua assinado (#6441)", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const sufixo = randomUUID().slice(0, 8);
  const email = `pix-6441-${sufixo}@invariant.test`;
  const senha = `Local-${randomUUID()}!`;
  const sessao = `pix-6441-${sufixo}`;
  const recebidos: string[] = [];
  let org = "";
  let usuario = "";

  const receptorUrl = new URL(process.env.WAHA_API_BASE_URL!);
  const receptor = createServer((req, res) => {
    const partes: Buffer[] = [];
    req.on("data", (parte: Buffer) => partes.push(parte));
    req.on("end", () => {
      const rota = new URL(req.url ?? "/", receptorUrl).pathname;
      if (rota.endsWith("/sendText")) {
        // Corpo que não se lê vira marcador: a asserção reprova e mostra o que veio.
        let texto = "<corpo ilegível>";
        let deOutroCanal = false;
        try {
          const corpo = JSON.parse(Buffer.concat(partes).toString()) as {
            session?: unknown;
            text?: unknown;
          };
          deOutroCanal = typeof corpo.session === "string" && corpo.session !== sessao;
          texto = typeof corpo.text === "string" ? corpo.text : "<sem o campo text>";
        } catch {
          // fica o marcador
        }
        // Só o canal desta prova conta: envio de outra origem no mesmo endereço não é dela.
        if (!deOutroCanal) recebidos.push(texto);
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          rota.endsWith("/sessions")
            ? [{ name: sessao, status: "WORKING" }]
            : rota.includes("check-exists")
              ? { numberExists: true, chatId: "5511999906441@c.us" }
              : { id: `pix-${randomUUID()}`, name: sessao, status: "WORKING" },
        ),
      );
    });
  });
  await new Promise<void>((resolve, reject) => {
    receptor.once("error", reject);
    receptor.listen(Number(receptorUrl.port), receptorUrl.hostname, resolve);
  });

  try {
    const criado = await db.auth.admin.createUser({
      email,
      password: senha,
      email_confirm: true,
      // É deste campo que a assinatura lê o nome (`fn_nomes_dos_membros`).
      user_metadata: { full_name: ATENDENTE },
    });
    if (criado.error || !criado.data.user) throw criado.error ?? new Error("usuário não criado");
    usuario = criado.data.user.id;
    org = await inserir("organizations", {
      display_name: "Empresa do Pix",
      legal_name: "Empresa do Pix",
      slug: `pix-6441-${sufixo}`,
      onboarded_at: new Date().toISOString(),
    });
    const vinculo = await db.from("user_organizations").insert({
      organization_id: org,
      user_id: usuario,
      role: "admin",
      accepted_at: new Date().toISOString(),
    });
    if (vinculo.error) throw vinculo.error;
    const contato = await inserir("contacts", {
      organization_id: org,
      name: "Cliente do Pix",
      phone_number: "+5511999906441",
    });
    const canal = await inserir("channel_sessions", {
      organization_id: org,
      waha_session_name: sessao,
      display_name: "Canal do Pix",
      status: "WORKING",
      webhook_secret_encrypted: "\\x00",
    });
    // Já atribuída a quem vai responder: a prova é do envio, não da fila.
    const conversa = await inserir("conversations", {
      organization_id: org,
      contact_id: contato,
      channel_session_id: canal,
      assigned_to_user_id: usuario,
      assignee_kind: "user",
      status: "claimed",
      bot_silenced_until: "infinity",
      last_inbound_at: new Date().toISOString(),
    });
    await inserir("messages", {
      organization_id: org,
      contact_id: contato,
      conversation_id: conversa,
      channel_session_id: canal,
      direction: "inbound",
      type: "text",
      status: "received",
      body: "Pode me mandar o Pix?",
      sent_via: "external_device",
    });

    await page.goto("/login");
    await page.getByLabel(/e-?mail/i).fill(email);
    await page.getByLabel(/senha/i).fill(senha);
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    await page.waitForURL(/\/app(?:\/|$)/);

    // 1. Liga a assinatura pela tela, como quem administra faria.
    await page.goto("/app/settings/atendimento");
    const ligar = page.getByTestId("assinatura-humanos");
    const salvar = page.getByRole("button", { name: "Salvar assinatura", exact: true });
    // O botão só habilita quando a marcação chegou ao formulário. Cada volta
    // desmarca e marca de novo: `check()` não clica em caixa que já aparece
    // marcada, e um primeiro clique dado antes de a tela estar pronta ficaria
    // sem efeito para sempre.
    await expect(async () => {
      await ligar.uncheck();
      await ligar.check();
      await expect(salvar).toBeEnabled({ timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await salvar.click();
    await expect(page.getByText("Assinatura salva.", { exact: true })).toBeVisible();
    await expect
      .poll(async () => {
        const lida = await db.from("organizations").select("settings").eq("id", org).single();
        const settings = lida.data?.settings as { assinatura_mensagens?: { humanos?: unknown } } | null;
        return settings?.assinatura_mensagens?.humanos;
      })
      .toBe(true);

    // 2. Manda as três mensagens pela caixa de texto da conversa.
    await page.goto(`/app/inbox?id=${conversa}`);
    const campo = page.getByLabel("Mensagem", { exact: true });
    const enviar = page.getByRole("button", { name: "Enviar", exact: true });

    await campo.fill(TEXTO_COMUM);
    await enviar.click();
    await expect(campo).toHaveValue("");
    await expect.poll(() => recebidos.length, PRAZO_DO_ENVIO).toBe(1);
    // Controle: a assinatura está ligada de verdade e chega ao canal.
    expect(recebidos[0]).toBe(`*${ATENDENTE}*\n${TEXTO_COMUM}`);

    await campo.fill(PIX);
    await enviar.click();
    await expect(campo).toHaveValue("");
    await expect.poll(() => recebidos.length, PRAZO_DO_ENVIO).toBe(2);
    expect(recebidos[1]).toBe(PIX);

    await campo.fill(TEXTO_DEPOIS);
    await enviar.click();
    await expect(campo).toHaveValue("");
    await expect.poll(() => recebidos.length, PRAZO_DO_ENVIO).toBe(3);
    // Controle de volta: a assinatura continuava ligada quando o código passou.
    expect(recebidos[2]).toBe(`*${ATENDENTE}*\n${TEXTO_DEPOIS}`);

    // Na tela, os balões mostram o que foi digitado. O começo do código basta:
    // ele não tem asterisco, então não depende de como o balão trata negrito.
    const balao = page.getByTestId("message-bubble");
    await expect(balao.filter({ hasText: TEXTO_COMUM }).first()).toBeVisible();
    await expect(balao.filter({ hasText: PIX.slice(0, 40) }).first()).toBeVisible();
    await expect(balao.filter({ hasText: TEXTO_DEPOIS }).first()).toBeVisible();

    mkdirSync(EVIDENCIA, { recursive: true });
    await page.screenshot({
      path: path.join(EVIDENCIA, "conversa-com-o-codigo-pix.png"),
      fullPage: true,
    });
    writeFileSync(
      path.join(EVIDENCIA, "o-que-o-canal-recebeu.json"),
      `${JSON.stringify(
        { texto_comum: recebidos[0], codigo_pix: recebidos[1], texto_comum_depois: recebidos[2] },
        null,
        2,
      )}\n`,
    );
  } finally {
    await new Promise<void>((resolve) => {
      receptor.close(() => resolve());
      receptor.closeAllConnections();
    });
    if (org) await db.from("organizations").delete().eq("id", org);
    if (usuario) await db.auth.admin.deleteUser(usuario);
  }
});
