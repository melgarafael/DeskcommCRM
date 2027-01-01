/**
 * [P0] A EMPRESA COBRA O CLIENTE NA CONVERSA (ADR-0009, Entrega 1) — pela tela.
 *
 * Quem administra conecta a conta em Receber pagamentos; na conversa, "+" › Cobrar;
 * o cliente recebe o link e, em outra mensagem, só o código Pix; ele paga, o Asaas
 * avisa, o CRM relê a cobrança lá e o cartão vira "Paga" com o negócio ganho. Depois:
 * aviso forjado não muda nada, cancelar vale nos dois lados, e pago depois de
 * cancelada vai para "A conferir" sem fechar negócio.
 *
 * Entrega 4: quem administra permite que o agente cobre; o cliente pede para pagar e a IA
 * envia o link do que tem preço no catálogo; valor combinado vira sugestão que uma pessoa
 * confirma; e quem paga recebe a confirmação. Só o modelo é sintético.
 *
 * Entregas 3, 5 e 6: cobrar com a chave Pix da empresa e marcar à mão; a venda registrada
 * e a seção Cobranças; os cinco números; ligar a um negócio; o lembrete; o gatilho de follow-up.
 *
 * O Asaas e o WhatsApp são receptores HTTP de verdade (dublês); nenhum dinheiro.
 * O módulo é ligado só durante a spec. O caso de celular mede geometria a 390 px.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import * as path from "node:path";

import type { APIRequestContext, Page } from "@playwright/test";

import { PIX_DE_EXEMPLO, subirGatewayDeRecebimento } from "./fixtures/gateway-de-recebimento";
import { criarPessoa, db, entrar, inserir } from "./helpers/cobranca";
import { expect, test } from "./helpers/test";
import { turnoQueCobra } from "./helpers/turno-que-cobra";
import { ehCodigoPix } from "../../lib/messaging/codigo-pix";
import { bufToBytea, encryptKey } from "../../lib/crypto/aes_gcm";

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
let canal = "";
let pessoa = { id: "", email: "" };

test.beforeAll(async () => {
  mkdirSync(EVIDENCIA, { recursive: true });
  gateway = await subirGatewayDeRecebimento(process.env.PAGAMENTOS_API_BASE_URL_TESTE ?? "http://127.0.0.1:3994", CHAVE_DO_ASAAS);
  const waha = new URL(process.env.WAHA_API_BASE_URL!);
  whatsapp = createServer((req, res) => {
    const partes: Buffer[] = [];
    req.on("data", (p: Buffer) => partes.push(p));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", waha);
      const rota = url.pathname;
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
              ? { numberExists: true, chatId: `${url.searchParams.get("phone") ?? "5511999907264"}@c.us` }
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
  canal = await inserir("channel_sessions", { organization_id: org, waha_session_name: sessao, display_name: "Canal", status: "WORKING", webhook_secret_encrypted: "\\x00", metadata: { ai_gate: "open" } });
  // Sem janela de horário: a prova roda a qualquer hora, e o aviso ao cliente respeita a do canal.
  const ritmo = await db.from("channel_knobs").insert({ organization_id: org, channel_session_id: canal, throttle_ms: 0, jitter_max_ms: 0, window_start_hour: 0, window_end_hour: 24 });
  if (ritmo.error) throw ritmo.error;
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
async function rodada(request: APIRequestContext) {
  const segredo = process.env.INTERNAL_CRON_SECRET || process.env.INTERNAL_SECRET;
  const r = await request.post("/api/v1/cron/pagamentos-conferir", { headers: { authorization: `Bearer ${segredo}` } });
  expect(r.status(), await r.text()).toBe(200);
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
    // Só depois de conferido, e uma vez.
    await expect.poll(() => recebidos.length, { timeout: 15_000 }).toBe(3);
    expect(recebidos[2]).toContain("Recebemos seu pagamento de");
    expect(recebidos[2]).toContain("150,00");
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
    await expect.poll(() => recebidos.length, { timeout: 15_000 }).toBe(7);
    const cartao = cartoes(page).filter({ hasText: "60,00" });
    await cartao.getByRole("button", { name: "Enviar de novo" }).click();
    await expect.poll(() => recebidos.length, { timeout: 15_000 }).toBe(9);
    expect(recebidos.slice(7)).toEqual(recebidos.slice(5, 7));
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
    expect(recebidos).toHaveLength(9);
  });
});

test("[P0] a IA cobra o que tem preço, e o valor combinado espera uma pessoa", async ({ page }) => {
  test.setTimeout(180_000);
  const contato = await inserir("contacts", { organization_id: org, name: "Cliente da IA", display_name: "Cliente da IA", phone_number: "+5511999907265" });
  const comIa = await inserir("conversations", {
    organization_id: org, contact_id: contato, channel_session_id: canal, status: "ai_handling", service_started_at: new Date(Date.now() - 60_000).toISOString(),
  });
  await inserir("catalog_products", { organization_id: org, codigo: "CONS", nome: "Consulta de avaliação", preco_cents: 12_000, controla_estoque: false });
  const chave = encryptKey("chave-sintetica");
  const credencial = await inserir("ai_provider_credentials", {
    organization_id: org, provider: "anthropic", label: "Prova", is_active: true, validated_at: new Date().toISOString(), created_by: pessoa.id,
    api_key_encrypted: bufToBytea(chave.ciphertext), api_key_iv: bufToBytea(chave.iv), api_key_tag: bufToBytea(chave.tag), api_key_last4: chave.last4,
  });
  const agente = await inserir("ai_agents", { organization_id: org, name: "Lia da prova", operation_mode: "automatic", system_prompt: "Atenda com cordialidade." });
  const versao = await inserir("ai_agent_versions", {
    organization_id: org, agent_id: agente, version_number: 1, status: "published", channel_session_id: canal, provider: "anthropic", model: "claude-sonnet-4-6",
    credential_id: credencial, system_prompt: "Atenda com cordialidade.", max_steps: 5, split_messages: false, tool_ids: ["crm_search_products"],
  });
  for (const r of [
    await db.from("ai_agents").update({ published_version_id: versao }).eq("id", agente),
    await db.from("conversations").update({ active_ai_agent_id: agente }).eq("id", comIa),
  ]) if (r.error) throw r.error;
  const c = { org, contato, conversa: comIa, canal };
  const item = { o_que: "itens", itens: [{ codigo: "CONS", quantidade: 1 }], documento: "249.715.637-92" };
  const antes = recebidos.length;
  const cobrancasAntes = gateway.cobrancas.size;

  await test.step("sem permissão, o agente nem enxerga a ferramenta", async () => {
    expect(await turnoQueCobra(c, "Quero pagar a consulta", item, "Claro! Qual dia fica melhor para você?")).toBeNull();
    expect(gateway.cobrancas.size).toBe(cobrancasAntes);
    expect(recebidos.slice(antes)).toEqual(["Claro! Qual dia fica melhor para você?"]);
  });

  await entrar(page, pessoa.email);
  await test.step("quem administra permite, pela tela", async () => {
    await page.goto("/app/settings/pagamentos");
    const lista = page.getByTestId("agentes-que-cobram");
    await expect(lista.getByText("Não cobra", { exact: true })).toBeVisible();
    await lista.getByRole("button", { name: "Permitir que Lia da prova cobre" }).click();
    await expect(lista.getByText("Cobra pela conversa")).toBeVisible();
    await foto(page, "10-agentes-que-cobram");
  });

  await test.step("o cliente pede, a IA cobra o preço do catálogo e o link chega; o modelo não vê o link", async () => {
    const r = await turnoQueCobra(c, "Pode mandar o link da consulta?", item, "Estou enviando a cobrança para você.");
    expect(r).toMatchObject({ situacao: "a_caminho", valor_cents: 12_000 });
    const cobranca = [...gateway.cobrancas.values()].at(-1)!;
    expect(cobranca.value).toBe(120);
    expect(JSON.stringify(r)).not.toContain(cobranca.invoiceUrl);
    const novas = recebidos.slice(antes + 1);
    expect(novas).toHaveLength(3);
    expect(novas[0]).toContain(cobranca.invoiceUrl);
    expect(novas[1]).toBe(PIX_DE_EXEMPLO);
    expect(novas[2]).toBe("Estou enviando a cobrança para você.");
    await page.goto(`/app/inbox?id=${comIa}`);
    await expect(cartoes(page)).toHaveCount(1);
    await foto(page, "11-a-ia-cobrou");

    expect(await gateway.pagar(cobranca.id)).toBe(200);
    await expect(cartoes(page).first()).toHaveAttribute("data-situacao", "paga", { timeout: 45_000 });
    await expect.poll(() => recebidos.at(-1), { timeout: 15_000 }).toContain("Recebemos seu pagamento de");
  });

  await test.step("valor combinado não chega ao Asaas até uma pessoa confirmar", async () => {
    const total = gateway.cobrancas.size;
    const enviadas = recebidos.length;
    // A trava de promessa deixa esta frase sair porque a cobrança já está com a equipe.
    const r = await turnoQueCobra(c, "Fechamos por 90 então?", { o_que: "valor_combinado", valor_cents: 9_000, descricao: "Consulta com desconto" }, "A equipe já vai confirmar e enviar por aqui.");
    expect(r).toMatchObject({ situacao: "a_equipe_confirma" });
    expect(gateway.cobrancas.size).toBe(total);
    await page.goto("/app/pagamentos");
    await page.getByLabel("Situação").selectOption("sugerida");
    const linha = page.getByTestId("linha-da-cobranca");
    await expect(linha).toHaveCount(1);
    await foto(page, "12-sugerida-pela-ia");
    await linha.getByRole("button", { name: "Revisar e cobrar" }).click();
    const janela = page.getByTestId("cobrar-dialog");
    await expect(janela.getByLabel("Valor")).toHaveValue("90,00");
    await janela.getByRole("button", { name: "Criar e enviar" }).click();
    await expect(janela).toBeHidden({ timeout: 30_000 });
    expect(gateway.cobrancas.size).toBe(total + 1);
    expect([...gateway.cobrancas.values()].at(-1)!.value).toBe(90);
    // A fala da IA, o link e o código.
    await expect.poll(() => recebidos.length, { timeout: 15_000 }).toBe(enviadas + 3);
  });
});

test("[P0] cobrar com a chave Pix da empresa, marcar à mão e ver nos números", async ({ page }) => {
  test.setTimeout(180_000);
  await entrar(page, pessoa.email);

  await test.step("telefone não serve; a chave aleatória é salva", async () => {
    await page.goto("/app/settings/pagamentos");
    const cartao = page.getByTestId("pix-da-empresa");
    await cartao.getByLabel("Chave Pix").fill("+5511999998888");
    await cartao.getByLabel("Nome de quem recebe").fill("Clínica da Prova");
    await cartao.getByLabel("Cidade").fill("São Paulo");
    await cartao.getByRole("button", { name: "Salvar", exact: true }).click();
    await expect(cartao.getByText("Use uma chave aleatória ou o CNPJ da empresa.")).toBeVisible();
    await cartao.getByLabel("Chave Pix").fill("123e4567-e12b-12d1-a456-426655440000");
    await cartao.getByRole("button", { name: "Salvar", exact: true }).click();
    await expect(page.getByText("Chave Pix salva.")).toBeVisible();
    await foto(page, "13-pix-da-empresa");
  });

  const noAsaas = gateway.cobrancas.size;
  await test.step("na conversa, o cliente recebe só o código, que fecha com o valor", async () => {
    const antes = recebidos.length;
    await page.goto(`/app/inbox?id=${conversa}`);
    await page.getByRole("button", { name: "Anexar" }).click();
    await page.getByRole("button", { name: "Cobrar", exact: true }).click();
    const janela = page.getByTestId("cobrar-dialog");
    await janela.getByLabel("Como receber").selectOption("chave");
    await expect(janela.getByText("Confirmação manual:", { exact: false })).toBeVisible();
    await janela.getByLabel("Valor").fill("45,00");
    await janela.getByLabel("Descrição").fill("Retorno");
    await foto(page, "14-cobrar-com-o-pix-da-empresa");
    await janela.getByRole("button", { name: "Criar e enviar" }).click();
    await expect(janela).toBeHidden({ timeout: 30_000 });
    await expect.poll(() => recebidos.length, { timeout: 15_000 }).toBe(antes + 2);
    expect(recebidos.at(-2)).not.toMatch(/https?:/);
    expect(recebidos.at(-2)).toContain("mande o comprovante");
    expect(ehCodigoPix(recebidos.at(-1)!)).toBe(true);
    expect(recebidos.at(-1)).toContain("540545.00");
    expect(gateway.cobrancas.size).toBe(noAsaas);
  });

  await test.step("quem gerencia marca como paga; a cobrança vira venda e aparece na ficha", async () => {
    const cartao = cartoes(page).filter({ hasText: "45,00" });
    await expect(cartao.getByText("Confirmação manual", { exact: true })).toBeVisible();
    await foto(page, "15-cartao-confirmacao-manual");
    await cartao.getByRole("button", { name: "Marcar como paga" }).click();
    await page.getByTestId("baixa-dialog").getByRole("button", { name: "Marcar como paga" }).click();
    await expect(cartao).toHaveAttribute("data-situacao", "paga");
    const vendas = await db.from("vendas_registradas").select("valor_cents, contact_id").eq("organization_id", org);
    // Só esta: o que foi pago na conta de teste não é venda.
    expect(vendas.data).toHaveLength(1);
    expect(vendas.data![0]).toMatchObject({ valor_cents: 4_500 });
    await page.goto(`/app/contacts/${vendas.data![0]!.contact_id}`);
    await expect(page.getByTestId("cobrancas-do-cliente").first()).toContainText("45,00");
    await foto(page, "16-cobrancas-na-ficha");
  });

  await test.step("os números contam só dinheiro de verdade, e abrem a lista que contaram", async () => {
    await page.goto("/app/pagamentos");
    const numeros = page.getByTestId("numeros-dos-pagamentos");
    await expect(numeros.locator('[data-numero="enviadas"] strong')).toHaveText("1");
    await expect(numeros.locator('[data-numero="porcento"] strong')).toHaveText("100%");
    await expect(numeros.locator('[data-numero="dinheiro"] strong')).toContainText("45,00");
    await expect(page.getByTestId("numeros-por-pessoa")).toHaveCount(1);
    await foto(page, "17-cinco-numeros");
    await numeros.locator('[data-numero="pagas"]').click();
    await expect(page.getByTestId("recorte-da-lista")).toBeVisible();
    await expect(page.getByTestId("linha-da-cobranca")).toHaveCount(1);
    await expect(page.getByTestId("linha-da-cobranca")).toContainText("Confirmação manual");
    await page.getByRole("button", { name: "Ver todas", exact: true }).click();
    await expect.poll(() => page.getByTestId("linha-da-cobranca").count()).toBeGreaterThan(1);
  });
});

test("[P1] cobrança sem negócio ganha um, o lembrete sai uma vez e o follow-up conhece a cobrança", async ({ page, request }) => {
  test.setTimeout(180_000);
  // Um fuso em que agora é meio-dia: o lembrete só sai a partir das 9h da empresa.
  const desvio = 12 - new Date().getUTCHours();
  const fuso = desvio === 0 ? "Etc/GMT" : `Etc/GMT${desvio > 0 ? "-" : "+"}${Math.abs(desvio)}`;
  const trocou = await db.from("organizations").update({ timezone: fuso }).eq("id", org);
  if (trocou.error) throw trocou.error;
  await entrar(page, pessoa.email);

  await test.step("cobra sem negócio e liga depois, pelo cartão", async () => {
    await page.goto(`/app/inbox?id=${conversa}`);
    await cobrar(page, "70,00", false);
    const contato = await db.from("conversations").select("contact_id").eq("id", conversa).single();
    const funil = await db.from("crm_stages").select("id, pipeline_id").eq("organization_id", org).eq("is_won", false).limit(1).single();
    const novo = await inserir("crm_leads", { organization_id: org, pipeline_id: funil.data!.pipeline_id, stage_id: funil.data!.id, contact_id: contato.data!.contact_id, title: "Retorno da prova", status: "open", position_in_stage: 2 });
    const cartao = cartoes(page).filter({ hasText: "70,00" });
    await cartao.getByRole("button", { name: "Ligar a um negócio" }).click();
    const janela = page.getByTestId("ligar-ao-negocio");
    await janela.getByLabel("Negócio").selectOption({ label: "Retorno da prova" });
    await foto(page, "18-ligar-ao-negocio");
    await janela.getByRole("button", { name: "Ligar ao negócio" }).click();
    await expect(janela).toBeHidden();
    await expect(cartao.getByRole("button", { name: "Ligar a um negócio" })).toHaveCount(0);
    const ligada = await db.from("pagamento_recebimentos").select("lead_id").eq("organization_id", org).eq("valor_cents", 7_000).single();
    expect(ligada.data?.lead_id).toBe(novo);
  });

  await test.step("ligado pela tela, o lembrete do dia sai uma vez só", async () => {
    const trintaHorasAtras = new Date(Date.now() - 30 * 3_600_000).toISOString();
    const recuou = await db.from("pagamento_recebimentos").update({ enviado_em: trintaHorasAtras }).eq("organization_id", org).eq("valor_cents", 7_000);
    if (recuou.error) throw recuou.error;
    const antes = recebidos.length;
    await rodada(request);
    expect(recebidos).toHaveLength(antes);

    await page.goto("/app/settings/pagamentos");
    const form = page.locator("form").filter({ has: page.getByLabel("Dias para pagar o que a IA cobrou") });
    await form.getByLabel("Lembrar o cliente na véspera e no dia do vencimento").check();
    await form.getByRole("button", { name: "Salvar", exact: true }).click();
    await expect(page.getByText("Ajustes salvos.")).toBeVisible();
    await foto(page, "19-lembrete-ligado");
    await rodada(request);
    await expect.poll(() => recebidos.length, { timeout: 15_000 }).toBe(antes + 2);
    expect(recebidos.at(-2)).toContain("Passando para lembrar");
    expect(recebidos.at(-1)).toBe(PIX_DE_EXEMPLO);
    await rodada(request);
    expect(recebidos).toHaveLength(antes + 2);
  });

  await test.step("o gatilho Cobrança enviada aparece no follow-up e fica salvo", async () => {
    const criado = await page.request.post("/api/v1/ai/followup-flows", { data: { name: `Cobrança ${s}` } });
    expect(criado.status()).toBe(201);
    const { data: fluxo } = (await criado.json()) as { data: { id: string } };
    await page.goto(`/app/ai/followups/${fluxo.id}`);
    await page.getByTestId("trigger-config-button").click();
    const painel = page.getByTestId("trigger-config-panel");
    await painel.getByRole("combobox").first().click();
    await page.getByRole("option", { name: "Cobrança enviada", exact: true }).click();
    await foto(page, "20-gatilho-cobranca-enviada");
    await painel.getByTestId("trigger-config-save").click();
    await expect(page.getByTestId("trigger-config-button")).toHaveText("Gatilho: Cobrança enviada");
    await page.reload();
    await expect(page.getByTestId("trigger-config-button")).toHaveText("Gatilho: Cobrança enviada");
  });
});

test.describe("a 390 px", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("[P1] as telas de pagamento cabem no celular", async ({ page }) => {
    await entrar(page, pessoa.email);
    for (const [nome, rota, alvo] of [
      ["receber", "/app/settings/pagamentos", "prontidao"],
      ["lista", "/app/pagamentos", "lista-de-cobrancas"],
      ["numeros", "/app/pagamentos", "numeros-dos-pagamentos"],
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

// Por último: desconecta a conta que os testes acima usam.
test("[P0] sem conta conectada, a IA cobra pela chave Pix da empresa", async ({ page }) => {
  test.setTimeout(180_000);
  // Conversa nova: na do teste da IA uma pessoa já assumiu, e o agente se cala.
  const agente = await db.from("ai_agents").select("id").eq("organization_id", org).eq("name", "Lia da prova").single();
  if (agente.error) throw agente.error;
  const contato = await inserir("contacts", { organization_id: org, name: "Cliente do Pix", display_name: "Cliente do Pix", phone_number: "+5511999907266" });
  const comIa = await inserir("conversations", {
    organization_id: org, contact_id: contato, channel_session_id: canal, status: "ai_handling", service_started_at: new Date(Date.now() - 60_000).toISOString(), active_ai_agent_id: agente.data.id,
  });
  const c = { org, contato, conversa: comIa, canal };
  await inserir("catalog_products", { organization_id: org, codigo: "RET", nome: "Retorno da consulta", preco_cents: 5_500, controla_estoque: false });
  await entrar(page, pessoa.email);

  await test.step("desconecta a conta pela tela; a permissão dos agentes continua lá", async () => {
    await page.goto("/app/settings/pagamentos");
    await page.getByRole("button", { name: "Desconectar a conta" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Desconectar", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Conectar o Asaas" })).toBeVisible();
    await expect(page.getByTestId("agentes-que-cobram").getByText("Cobra pela conversa")).toBeVisible();
    await foto(page, "20-ia-sem-conta-com-chave");
  });

  await test.step("o cliente pede e recebe só o código, sem CPF; a equipe é avisada para conferir", async () => {
    const antes = recebidos.length;
    const noAsaas = gateway.cobrancas.size;
    const r = await turnoQueCobra(c, "Quero pagar o retorno", { o_que: "itens", itens: [{ codigo: "RET", quantidade: 1 }] }, "Estou enviando o código para você.");
    expect(r).toMatchObject({ situacao: "a_caminho", valor_cents: 5_500 });
    const novas = recebidos.slice(antes);
    expect(novas).toHaveLength(3);
    expect(novas[0]).not.toMatch(/https?:/);
    expect(ehCodigoPix(novas[1]!)).toBe(true);
    expect(novas[1]).toContain("540555.00");
    expect(JSON.stringify(r)).not.toContain(novas[1]!);
    expect(gateway.cobrancas.size).toBe(noAsaas);
    const avisos = await db.from("agent_inbox_items").select("title").eq("organization_id", org).like("title", "A IA cobrou%");
    expect(avisos.data).toHaveLength(1);
    await page.goto(`/app/inbox?id=${c.conversa}`);
    await expect(cartoes(page).filter({ hasText: "55,00" }).getByText("Confirmação manual", { exact: true })).toBeVisible();
    await foto(page, "21-ia-cobrou-pela-chave");
  });
});
