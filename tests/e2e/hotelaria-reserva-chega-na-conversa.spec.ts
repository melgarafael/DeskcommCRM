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
 * No meio do caminho, com o painel em INGLÊS: a lista de hotéis vazia (passo 3b)
 * e com o hotel (10) (#6809), e na ficha do negócio da reserva a recusa do motivo
 * com 1 letra (11) (#6763).
 *
 * ⚠️ Instalar é da INSTALAÇÃO e não se desfaz (como em `honorarios-instalar-e-pagar`).
 * Ligar é da EMPRESA: o `afterAll` desliga, para as specs seguintes da parte não
 * verem o menu da hotelaria, e apaga pelo service role o hotel, as reservas, os
 * cards, o funil "Hospedagem" e o contato desta rodada (não há rota de apagar).
 * Os nomes levam um carimbo para a próxima rodada não confundir.
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { createClient } from "@supabase/supabase-js";

import { expect, test } from "./helpers/test";

import { carregarEnvLocal } from "../../scripts/lib/env-de-teste";
import { trocarIdiomaPelaTela } from "./helpers/idioma";
import { lerCreds, loginComoDono } from "./helpers/login-admin";
import { afirmarDonoDoServidor } from "./utils/precondicao";

const EVIDENCIA = path.join(process.cwd(), "evidence/hotelaria");
const EVIDENCIA_EM_INGLES = path.join(process.cwd(), "evidence/hoteis-e-recusa-em-ingles");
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

/**
 * Apaga o que esta rodada criou, sempre pela organização e pelo nome `HOTEL`:
 * o hotel (reservas e recebimentos caem em cascata), os cards das reservas, o
 * funil "Hospedagem" que o cadastro criou (decisão 5) com as etapas, e o
 * contato do hóspede. Sem isso a empresa fica com 2 funis e
 * `navegacao.spec.ts` ("a lista de funis é o item vizinho"), que roda depois
 * na mesma parte e depende de haver um funil só, quebra.
 */
async function apagarOHotelDaRodada(): Promise<void> {
  const { data: hoteis } = await admin
    .from("hotelaria_propriedades")
    .select("id, funil_id")
    .eq("organization_id", orgId)
    .eq("nome", HOTEL);
  const linhas = (hoteis ?? []) as Array<{ id: string; funil_id: string | null }>;
  const hotelIds = linhas.map((h) => h.id);
  const funis = [...new Set(linhas.map((h) => h.funil_id).filter((f): f is string => Boolean(f)))];
  if (hotelIds.length === 0) return;

  const { data: reservas } = await admin
    .from("hotelaria_reservas")
    .select("lead_id")
    .eq("organization_id", orgId)
    .in("propriedade_id", hotelIds);
  const leads = ((reservas ?? []) as Array<{ lead_id: string | null }>).map((r) => r.lead_id).filter((l): l is string => Boolean(l));

  await admin.from("hotelaria_propriedades").delete().eq("organization_id", orgId).in("id", hotelIds);
  if (leads.length > 0) {
    await admin.from("crm_lead_activities").delete().eq("organization_id", orgId).in("lead_id", leads);
    await admin.from("crm_leads").delete().eq("organization_id", orgId).in("id", leads);
  }

  // O funil só sai se nenhum outro hotel da empresa ainda o usa (um "Hospedagem"
  // de antes desta rodada é reaproveitado pelo cadastro, e esse fica).
  for (const funilId of funis) {
    const { count } = await admin
      .from("hotelaria_propriedades")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgId)
      .eq("funil_id", funilId);
    if ((count ?? 0) > 0) continue;
    await admin.from("crm_lead_activities").delete().eq("organization_id", orgId).eq("pipeline_id", funilId);
    await admin.from("crm_leads").delete().eq("organization_id", orgId).eq("pipeline_id", funilId);
    await admin.from("crm_stages").delete().eq("organization_id", orgId).eq("pipeline_id", funilId);
    const { error } = await admin.from("crm_pipelines").delete().eq("organization_id", orgId).eq("id", funilId);
    if (error) throw new Error(`o funil da hotelaria não saiu: ${error.message}`);
  }

  await admin.from("contacts").delete().eq("organization_id", orgId).eq("name", HOSPEDE);
}

test.describe("Hotelaria: instalar, ligar, cadastrar o hotel e receber a reserva", () => {
  test.beforeAll(async () => {
    await afirmarDonoDoServidor(lerCreds().users.dono!.email);
    orgId = (JSON.parse(fs.readFileSync(CREDS_PATH, "utf8")) as { org_id: string }).org_id;
  });

  // O dono é o mesmo em toda a suíte. Falha com o painel em inglês não pode deixar
  // a conta assim para as specs seguintes; direto no banco, como em
  // `i18n-espanhol-na-tela`. `null` é como a conta nasce do seed.
  test.afterAll(async () => {
    const email = lerCreds().users.dono!.email;
    const { data } = await admin.auth.admin.listUsers({ page: 1, perPage: 200 });
    const dono = data?.users.find((u) => u.email === email);
    if (!dono) throw new Error(`restauração: não achei ${email} para devolver o idioma`);
    const { error } = await admin.auth.admin.updateUserById(dono.id, {
      user_metadata: { ...dono.user_metadata, locale: null },
    });
    if (error) throw new Error(`restauração do idioma falhou: ${error.message}`);
  });

  test.afterAll(async () => {
    if (conversaId) await admin.from("conversations").delete().eq("organization_id", orgId).eq("id", conversaId);
    if (!orgId) return;
    await apagarOHotelDaRodada();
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
    //
    // ⚠️ PELA RESPOSTA, NÃO PELO `page.goto`. `/app/hotelaria` fica sob
    // `app/app/loading.tsx`, e o `notFound()` da página sai de DUAS formas,
    // conforme o tempo:
    //   - a página decide antes de o shell sair → a carga responde 404;
    //   - o shell (o esqueleto do loading) sai antes → a carga responde 200 e o
    //     boundary termina no stream com `$RX("B:N","NEXT_HTTP_ERROR_FALLBACK;404")`.
    // Na segunda forma a caixa `S:` nunca é revelada, e o `goto` da suíte
    // (#1374) lança "ERRO DE SERVIDOR" — com razão para qualquer outra tela. Foi
    // o vermelho de `4e347e09b6`; em `dc5ec891b6` saiu a primeira forma e passou.
    // `request.get` lê o HTML inteiro sem rodar o revelador, e as duas formas
    // são o servidor dizendo 404: a prova não depende mais de qual delas saiu.
    // O controle positivo é o passo 7, que abre a mesma rota ligada e vê o painel.
    const desligada = await page.request.get("/app/hotelaria", { maxRedirects: 0 });
    const corpo = await desligada.text();
    expect(
      desligada.status() === 404 || (desligada.status() === 200 && corpo.includes("NEXT_HTTP_ERROR_FALLBACK;404")),
      `com a empresa desligada, /app/hotelaria não respondeu 404 (status ${desligada.status()})`,
    ).toBe(true);
    expect(corpo).not.toContain("hotelaria-painel-chegadas-hoje");

    // 3. Ligar em Configurações › Hotelaria.
    await page.goto("/app/settings/hotelaria");
    const interruptor = page.getByRole("switch");
    await expect(interruptor).toBeVisible();
    if ((await interruptor.getAttribute("aria-checked")) !== "true") await interruptor.click();
    await expect(page.getByRole("link", { name: "Abrir hotéis" }), "o interruptor não ligou").toBeVisible({ timeout: 15_000 });

    // 3b. A lista vazia, em inglês (#6809). Volta ao português para o resto do caminho.
    await page.goto("/app/hotelaria/hoteis");
    await trocarIdiomaPelaTela(page, "en");
    const conteudo = page.getByRole("main");
    await expect(conteudo.getByRole("heading", { name: "Hotels", exact: true })).toBeVisible();
    await expect(conteudo.getByText("No hotels registered yet.", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(
      conteudo.getByText("Register the first hotel to receive the reservations from its system.", { exact: true }),
    ).toBeVisible();
    await page.screenshot({ path: path.join(EVIDENCIA_EM_INGLES, "01-lista-vazia.png"), animations: "disabled" });
    await trocarIdiomaPelaTela(page, "pt-BR");
    await page.goto("/app/settings/hotelaria");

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
      .select("contact_id, lead_id")
      .eq("organization_id", orgId)
      .eq("id", reservaId)
      .single();
    const leadId = (linhaDaReserva as { lead_id: string | null } | null)?.lead_id;
    expect(leadId, "a reserva não ganhou card no funil").toBeTruthy();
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

    // 10. A lista com o hotel, em inglês (#6809). A entrega recusada do passo 9 é
    //     o que põe a conexão em falha — UMA falha, e por isso no singular
    //     (#7445): o plural com 1 era o defeito, e esta linha o aceitava.
    await page.goto("/app/hotelaria/hoteis");
    await trocarIdiomaPelaTela(page, "en");
    const linhaDoHotel = page.getByRole("row").filter({ hasText: HOTEL });
    await expect(linhaDoHotel).toContainText(/Failing for 1 attempt(?!s)/, { timeout: 30_000 });
    await expect(page.getByRole("main").getByRole("heading", { name: "Hotels", exact: true })).toBeVisible();
    await page.screenshot({ path: path.join(EVIDENCIA_EM_INGLES, "02-lista-com-hotel.png"), animations: "disabled" });

    // 11. A recusa do motivo com 1 letra, na ficha do negócio da reserva (#6763).
    await page.goto(`/app/leads/${leadId}/pagina`);
    const classificacao = page.getByTestId("classificacao-comercial");
    await classificacao.getByRole("button", { name: "Mark as non-commercial" }).click({ timeout: 30_000 });
    await classificacao.getByRole("textbox").fill("x");
    await expect(classificacao.getByRole("status")).toHaveText("The reason needs at least 3 characters.");
    await classificacao.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(EVIDENCIA_EM_INGLES, "03-recusa-do-motivo.png"), animations: "disabled" });
    await trocarIdiomaPelaTela(page, "pt-BR");
  });
});
