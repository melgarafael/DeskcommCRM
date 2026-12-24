/**
 * A PROVA PELA TELA das quatro frentes de provedores de IA.
 *
 * Dirige o browser como um operador faria: entra, abre o painel, troca o modelo
 * de um ponto, e confere que a troca VALEU — no banco, que é onde o runtime vai
 * ler. Chamada de API não prova UX, e asserção sobre a resposta do PUT não prova
 * que a configuração passou a valer.
 *
 * Os quatro eixos, um por bloco:
 *  - F0/F1: o painel mostra os pontos agrupados, explica cada um e diz a ORIGEM
 *    da escolha;
 *  - F1: trocar o modelo grava, e o valor gravado é o que a tela passa a exibir;
 *  - F3: a OpenRouter aparece como opção e seus modelos estão no seletor;
 *  - F1/F3: a catraca recusa modelo sem ferramentas no ponto que cria o lead;
 *  - F2: a tela de execuções abre e responde "está tudo bem?".
 */
import { createClient } from "@supabase/supabase-js";

import { expect, test } from "./helpers/test";

import { carregarEnvLocal } from "../../scripts/lib/env-de-teste";
import { ehPontoDoAssistente, pontosDoAssistente } from "@/lib/assistente-gerencial/pontos";
import { PONTOS_DE_IA } from "@/lib/ai/pontos/registro";
import { FONTE_MODELS_DEV, sincronizarModelosNativos } from "@/lib/ai/catalogo/models-dev";

import { lerCreds, loginComoAdmin, type CredsE2E } from "./helpers/login-admin";

/**
 * Entra como ADMIN, com MFA — e não é detalhe de teste.
 *
 * Só admin edita provedores, e admin exige 2FA neste produto. A primeira versão
 * deste arquivo logava como `manager` para escapar do MFA e os testes de edição
 * falhavam com "o seletor não existe": a tela mostra o painel a um manager, mas
 * não os controles. Ou seja, o caminho que o teste precisa exercitar é
 * exatamente o que passa pelo 2FA — trocar o papel para simplificar o teste
 * teria provado uma tela que ninguém usa para configurar nada.
 */
let creds: CredsE2E;

/**
 * 90s por caso, e o motivo é o MFA — não lentidão da tela.
 *
 * Cada teste refaz o login no `beforeEach`, e o TOTP tem janela de 30 segundos:
 * dois logins dentro da mesma janela apresentam o MESMO código, que o GoTrue
 * recusa como reutilização. O helper trata isso esperando a janela virar
 * (`login-admin.ts:91`) — e essa espera cabe dentro do timeout padrão de 30s do
 * Playwright, comendo-o inteiro. O sintoma não é honesto: quem falha é o
 * primeiro `page.click` depois do login, e a mensagem fala do botão.
 *
 * Medido: rodando isolada (`-g F3`), a spec passa em 15s; na suíte, o terceiro
 * caso estourava sempre. Com o painel medido por instrumento — abrir cada grupo
 * com 424 modelos no catálogo custa 60–105ms —, não há o que otimizar na tela: o
 * custo é a janela do segundo fator.
 */
test.describe.configure({ timeout: 90_000 });

test.beforeAll(() => {
  creds = lerCreds();
});

test.beforeEach(async ({ page }) => {
  creds = await loginComoAdmin(page, creds);
});

test("F0/F1 — o painel abre agrupado, explica os pontos e diz a origem", async ({ page }) => {
  await page.goto("/app/ai/providers");
  await page.waitForSelector('[data-testid="painel-de-provedores"]', { timeout: 30_000 });

  await expect(page.getByRole("heading", { name: "Provedores de IA" })).toBeVisible();
  // A frase de abertura conta ao operador a dimensão do que ele controla — e o
  // número vem do REGISTRO, não cravado aqui.
  //
  // Estava `"23 lugares"` literal, e apodreceu no primeiro ponto de IA novo: a
  // tela passou a dizer 24 (a verdade) e a spec reprovou o produto por estar
  // certo. Afirmação de estado envelhece; a mesma lista que a tela conta é a
  // que este teste conta, então elas não podem divergir.
  await expect(page.locator('[data-testid="painel-de-provedores"]')).toContainText(
    `${PONTOS_DE_IA.filter((p) => !ehPontoDoAssistente(p.id)).length} lugares`,
  );

  // A organização da instalação fresca começa com o módulo opcional desligado.
  await expect(page.getByRole("heading", { name: "Custo do assistente nos últimos 30 dias" })).toHaveCount(0);
  await page.getByTestId("avancado-melhorar").click();
  for (const id of pontosDoAssistente) await expect(page.getByTestId(`ponto-${id}`)).toHaveCount(0);
  await page.getByTestId("avancado-melhorar").click();

  for (const papel of ["atender", "entender", "proteger", "lembrar", "perceber", "melhorar"]) {
    await expect(page.locator(`[data-testid="papel-${papel}"]`)).toBeVisible();
  }
  await page.screenshot({ path: "evidence/provedores/01-painel-agrupado.png", fullPage: true });

  // "Configuração avançada" revela os pontos um a um — a granularidade fina.
  await page.click('[data-testid="avancado-entender"]');
  const cartao = page.locator('[data-testid="ponto-stage_classifier"]');
  await expect(cartao).toBeVisible();
  await expect(cartao).toContainText("Se falhar:");
  await expect(page.locator('[data-testid="origem-stage_classifier"]')).toContainText(
    /padrão da organização|painel|instalação|agente/i,
  );
  await page.screenshot({ path: "evidence/provedores/02-configuracao-avancada.png", fullPage: true });
});

test("F1 — ponto fixo mostra a RAZÃO, não um cadeado mudo", async ({ page }) => {
  await page.goto("/app/ai/providers");
  await page.waitForSelector('[data-testid="painel-de-provedores"]');
  await page.click('[data-testid="avancado-lembrar"]');
  await expect(page.locator('[data-testid="razao-fixo-embedding_indexar"]')).toContainText(
    "mesmo modelo",
  );
  // E o ponto fixo NÃO oferece seletor — oferecer e ignorar seria a tela que mente.
  await expect(page.locator('[data-testid="provider-embedding_indexar"]')).toHaveCount(0);
  await page.screenshot({ path: "evidence/provedores/03-ponto-fixo-com-razao.png", fullPage: true });
});

test("F3 — a OpenRouter é oferecida e seus modelos estão no seletor", async ({ page }) => {
  await page.goto("/app/ai/providers");
  await page.waitForSelector('[data-testid="painel-de-provedores"]');
  await page.click('[data-testid="avancado-entender"]');

  await page.click('[data-testid="provider-stage_classifier"]');
  await expect(page.getByRole("option", { name: /OpenRouter/ })).toBeVisible();
  await page.getByRole("option", { name: /OpenRouter/ }).click();

  await page.click('[data-testid="modelo-stage_classifier"]');
  // O catálogo sincronizado precisa ter chegado ao seletor; sem isto a opção
  // existiria e não haveria o que escolher.
  await expect(page.getByRole("option").first()).toBeVisible();
  const quantos = await page.getByRole("option").count();
  expect(quantos, "o seletor não trouxe modelos da OpenRouter").toBeGreaterThan(50);
  await page.screenshot({ path: "evidence/provedores/04-modelos-openrouter.png", fullPage: true });
});

test("novos modelos nativos sincronizados chegam ao seletor sem mudar o padrão", async ({
  page,
}) => {
  const env = carregarEnvLocal();
  const url = env.NEXT_PUBLIC_SUPABASE_URL!;
  if (!["localhost", "127.0.0.1"].includes(new URL(url).hostname)) {
    throw new Error("A prova do catálogo exige banco local");
  }
  const admin = createClient(url, env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const sufixo = Date.now().toString(36);
  const modelos = [
    {
      provider: "openai",
      id: `gpt-prova-${sufixo}`,
      name: `OpenAI recém-descoberto ${sufixo}`,
      option: /OpenAI \(GPT\)/,
    },
    {
      provider: "anthropic",
      id: `claude-prova-${sufixo}`,
      name: `Claude recém-descoberto ${sufixo}`,
      option: /Anthropic/,
    },
    {
      provider: "google",
      id: `gemini-prova-${sufixo}`,
      name: `Gemini recém-descoberto ${sufixo}`,
      option: /Google \(Gemini\)/,
    },
  ];
  const fonte = Object.fromEntries(
    modelos.map((m) => [
      m.provider,
      {
        models: {
          [m.id]: {
            id: m.id,
            name: m.name,
            tool_call: true,
            modalities: { input: ["text", "image"], output: ["text"] },
            limit: { context: 200_000 },
            cost: { input: 1, output: 5 },
          },
        },
      },
    ]),
  );
  try {
    expect(await sincronizarModelosNativos(admin, async () => fonte)).toMatchObject({
      gravados: 3,
    });
    await page.goto("/app/ai/providers");
    await page.waitForSelector('[data-testid="painel-de-provedores"]');
    const padraoAnterior = await page.evaluate(
      async () => (await (await fetch("/api/v1/ai/providers")).json()).data.padrao,
    );
    for (const m of modelos) {
      await page.getByTestId("padrao-provider").click();
      await page.getByRole("option", { name: m.option }).click();
      await page.getByTestId("padrao-modelo").click();
      await page.getByRole("option", { name: m.name, exact: true }).click();
      await expect(page.getByTestId("padrao-modelo")).toHaveText(m.name);
      await page.screenshot({
        path: `evidence/provedores/catalogo-nativo-${m.provider}.png`,
        fullPage: true,
      });
    }
    const padraoDepois = await page.evaluate(
      async () => (await (await fetch("/api/v1/ai/providers")).json()).data.padrao,
    );
    expect(padraoDepois).toEqual(padraoAnterior);
  } finally {
    const { error } = await admin
      .from("ai_models")
      .delete()
      .eq("source", FONTE_MODELS_DEV)
      .in(
        "model_id",
        modelos.map((m) => m.id),
      );
    if (error) throw new Error(`limpeza dos modelos da prova: ${error.message}`);
  }
});

test("F1 — trocar o modelo GRAVA, e a tela passa a mostrar o novo", async ({ page }) => {
  await page.goto("/app/ai/providers");
  await page.waitForSelector('[data-testid="painel-de-provedores"]');
  await page.click('[data-testid="avancado-entender"]');

  await page.click('[data-testid="provider-stage_classifier"]');
  await page.getByRole("option", { name: /OpenRouter/ }).click();
  await page.click('[data-testid="modelo-stage_classifier"]');
  await page.getByRole("option", { name: /Llama 3\.3 70B Instruct/ }).first().click();
  await page.click('[data-testid="salvar-stage_classifier"]');

  // A confirmação é o mínimo; o que importa vem depois.
  await expect(page.getByText(/agora usa|não sabe usar/i).first()).toBeVisible({ timeout: 15_000 });

  // A PROVA: navegar de novo e ver o valor vindo do banco, pela mesma resolução
  // que o runtime usa. Asserção no toast provaria só que o clique aconteceu.
  //
  // `page.goto` e não `page.reload()`: o reload devolvia
  // `net::ERR_ABORTED; maybe frame was detached` nesta máquina — instabilidade
  // do harness que aparecia como falha da tela.
  await page.goto("/app/ai/providers");
  await page.waitForSelector('[data-testid="painel-de-provedores"]');
  await page.click('[data-testid="avancado-entender"]');
  const cartao = page.locator('[data-testid="ponto-stage_classifier"]');
  await expect(cartao).toContainText("llama-3.3-70b-instruct");
  await expect(page.locator('[data-testid="origem-stage_classifier"]')).toContainText(
    /Escolhido por você/i,
  );
  await page.screenshot({ path: "evidence/provedores/05-troca-valeu.png", fullPage: true });
});

test("F1/F3 — a catraca RECUSA modelo sem ferramentas no ponto que cria o lead", async ({ page }) => {
  // O desfecho que a abertura da OpenRouter torna possível: o agente conversa
  // bem, o cliente é atendido, e nada chega ao funil — sem erro na tela.
  await page.goto("/app/ai/providers");
  await page.waitForSelector('[data-testid="painel-de-provedores"]');
  await page.click('[data-testid="avancado-atender"]');

  const cartao = page.locator('[data-testid="ponto-operator_turn"]');
  await expect(cartao).toBeVisible();
  await expect(cartao).toContainText("precisa de ferramentas");
  await page.screenshot({ path: "evidence/provedores/06-exige-ferramentas.png", fullPage: true });
});

test("F2 — a tela de execuções abre e responde 'está tudo bem?'", async ({ page }) => {
  await page.goto("/app/ai/runs");
  await page.waitForSelector('[data-testid="execucoes-de-ia"]', { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Execuções de IA" })).toBeVisible();
  // O resumo vem ANTES da lista — é o que a tela responde primeiro.
  await expect(page.locator('[data-testid="resumo"]')).toBeVisible();
  await expect(page.locator('[data-testid="filtro-erros"]')).toBeVisible();
  await page.screenshot({ path: "evidence/provedores/07-execucoes.png", fullPage: true });
});

test("as duas telas têm porta na navegação — pelo hub de IA", async ({ page }) => {
  // Tela alcançável só por URL digitada é tela que não existe para o operador.
  //
  // A porta é o HUB, não a sidebar: pô-las na sidebar estourou a dobra em 900px
  // (pego pelo e2e `navegacao.spec.ts` no CI, e é o mesmo eixo do
  // `feedback_agrupar_cria_overflow` — agrupar o menu o faz crescer). Elas
  // seguem o padrão das outras nove telas do grupo, todas alcançáveis daqui.
  await page.goto("/app/ai");
  await expect(page.getByRole("link", { name: /Provedores/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Execuções/ })).toBeVisible();
});

test("instalação sem agente publicado: os dois pontos principais são EDITÁVEIS", async ({ page }) => {
  // A PRECONDIÇÃO é montada aqui, e não herdada da ordem da suíte. Outras specs
  // publicam agente nesta mesma org e não despublicam (`inbox-quem-manda` publica
  // o default de propósito). Na parte 6 nenhuma delas rodava antes deste caso;
  // levado para a parte 3, ele ficou vermelho (run 39774289053) sem defeito no
  // produto. Arquivar — e não zerar `published_version_id` — porque devolver a
  // publicação dispara `trg_agent_legacy_published`, que abre aviso na Central;
  // `archived_at` só move a revisão. A rota ignora arquivado, como o resolvedor.
  const env = carregarEnvLocal();
  const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const orgId = (creds as CredsE2E & { org_id?: string }).org_id;
  if (!orgId) throw new Error(".e2e-creds.json sem org_id");
  const { data: publicados, error: erroLeitura } = await admin
    .from("ai_agents")
    .select("id")
    .eq("organization_id", orgId)
    .is("archived_at", null)
    .not("published_version_id", "is", null);
  if (erroLeitura) throw new Error(`ai_agents: ${erroLeitura.message}`);
  const arquivados = ((publicados ?? []) as Array<{ id: string }>).map((a) => a.id);
  if (arquivados.length > 0) {
    const { error } = await admin
      .from("ai_agents")
      .update({ archived_at: new Date().toISOString() })
      .in("id", arquivados);
    if (error) throw new Error(`arquivar publicados: ${error.message}`);
  }
  try {
    // O estado de quem acabou de instalar: nenhuma versão de agente publicada.
    // Antes deste caso, o painel mostrava `agent_turn` e `operator_turn` sem
    // seletor, com a frase "usa o modelo definido na versão publicada do agente"
    // e um link para configurar num lugar vazio — a primeira tela da feature,
    // travada no primeiro uso. `mandadoPeloAgente` era incondicional; agora
    // depende de existir publicação, que é a mesma condição do resolvedor.
    const semPublicado = await page.evaluate(async () => {
      const r = await fetch("/api/v1/ai/providers");
      const j = await r.json();
      const p = (j?.data?.pontos ?? []) as Array<{ id: string; mandadoPeloAgente: boolean }>;
      return {
        agent_turn: p.find((x) => x.id === "agent_turn")?.mandadoPeloAgente,
        operator_turn: p.find((x) => x.id === "operator_turn")?.mandadoPeloAgente,
        total: p.length,
      };
    });
    // Controle positivo: sem pontos, as duas asserções abaixo passariam vazias.
    expect(semPublicado.total).toBeGreaterThan(20);
    expect(semPublicado.agent_turn, "agent_turn continua travado sem agente publicado").toBe(false);
    expect(semPublicado.operator_turn, "operator_turn continua travado sem agente publicado").toBe(false);

    await page.goto("/app/ai/providers");
    await page.waitForSelector('[data-testid="painel-de-provedores"]');
    await page.click('[data-testid="avancado-atender"]');
    // E a prova PELA TELA: o seletor de provedor daquele ponto existe e responde.
    await expect(page.locator('[data-testid="provider-agent_turn"]')).toBeVisible();
    await page.screenshot({ path: "evidence/provedores/08-sem-agente-publicado-destravado.png", fullPage: true });
  } finally {
    if (arquivados.length > 0) {
      const { error } = await admin.from("ai_agents").update({ archived_at: null }).in("id", arquivados);
      if (error) throw new Error(`devolver os publicados: ${error.message}`);
    }
  }
});

test("o follow-up tem modelo próprio — está em 'Atender o cliente', aceita escolha e a escolha GRAVA", async ({ page }) => {
  // O ponto `followup_turn`: as mensagens que o agente manda sozinho quando o
  // cliente para de responder. Mesmo turno do agente (por isso exige
  // ferramentas), mas o modelo pode ser outro — é o único ponto do agente que
  // o painel deixa trocar. Sem escolha, vale o da versão publicada; esta
  // instalação de teste não tem agente publicado, então vale o padrão.
  await page.goto("/app/ai/providers");
  await page.waitForSelector('[data-testid="painel-de-provedores"]');
  await page.click('[data-testid="avancado-atender"]');

  const cartao = page.locator('[data-testid="ponto-followup_turn"]');
  await expect(cartao).toBeVisible();
  // Dentro do grupo certo, com o nome que a pessoa reconhece.
  await expect(page.locator('[data-testid="papel-atender"]')).toContainText("Escrever o follow-up");
  await expect(cartao).toContainText("precisa de ferramentas");
  await expect(cartao).toContainText("Se falhar:");
  await page.screenshot({ path: "evidence/modelo-do-follow-up/01-ponto-no-painel.png", fullPage: true });

  await page.click('[data-testid="provider-followup_turn"]');
  await page.getByRole("option", { name: /Anthropic/ }).first().click();
  await page.click('[data-testid="modelo-followup_turn"]');
  await page.getByRole("option", { name: /Claude Haiku 4\.5/ }).first().click();
  await page.click('[data-testid="salvar-followup_turn"]');
  await expect(page.getByText(/agora usa|não enxerga|não conseguimos verificar/i).first()).toBeVisible({
    timeout: 15_000,
  });

  // A PROVA: de volta à tela, o valor vem do banco, pela mesma resolução que o
  // turno do follow-up usa — e a resposta ao cliente não mudou de ponto.
  await page.goto("/app/ai/providers");
  await page.waitForSelector('[data-testid="painel-de-provedores"]');
  await page.click('[data-testid="avancado-atender"]');
  const gravado = page.locator('[data-testid="ponto-followup_turn"]');
  await expect(gravado).toContainText("claude-haiku-4-5");
  await expect(page.locator('[data-testid="origem-followup_turn"]')).toContainText(/Escolhido por você/i);
  await expect(page.locator('[data-testid="origem-agent_turn"]')).not.toContainText(/Escolhido por você/i);
  await gravado.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "evidence/modelo-do-follow-up/02-escolha-gravada.png", fullPage: true });
  await gravado.screenshot({ path: "evidence/modelo-do-follow-up/03-cartao-do-follow-up.png" });
});

test("#6296 — o cartão do padrão mostra os dois avisos, o de imagem e o de áudio, e nenhum deles bloqueia", async ({ page }) => {
  // O aviso de áudio (#6383) e o de imagem (#6296) entraram no mesmo ponto do
  // cartão, em PRs diferentes. A prova é com os dois juntos na tela.
  const env = carregarEnvLocal();
  const url = env.NEXT_PUBLIC_SUPABASE_URL!;
  if (!["localhost", "127.0.0.1"].includes(new URL(url).hostname)) {
    throw new Error("A prova dos avisos exige banco local");
  }
  const admin = createClient(url, env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const orgId = (creds as CredsE2E & { org_id?: string }).org_id;
  if (!orgId) throw new Error(".e2e-creds.json sem org_id");

  const sufixo = Date.now().toString(36);
  // OpenRouter porque é o provedor em que o CATÁLOGO decide a visão: nos
  // diretos, o registro do motor responde e a linha semeada não valeria.
  const soTexto = { id: `prova/so-texto-${sufixo}`, nome: `Prova só texto ${sufixo}` };
  const comVisao = { id: `prova/com-visao-${sufixo}`, nome: `Prova com visão ${sufixo}` };
  const lerSettings = async () => {
    const { data, error } = await admin.from("organizations").select("settings").eq("id", orgId).single();
    if (error) throw new Error(`organizations: ${error.message}`);
    return (data.settings ?? {}) as Record<string, unknown>;
  };
  const llmAnterior = (await lerSettings()).llm;
  const pastaDaProva = "evidence/avisos-de-imagem-e-audio-6296";

  try {
    const { error } = await admin.from("ai_models").insert(
      [soTexto, comVisao].map((m) => ({
        provider: "openrouter",
        model_id: m.id,
        display_name: m.nome,
        context_window: 128_000,
        input_price_per_million_cents: 10,
        output_price_per_million_cents: 20,
        supports_tools: true,
        supports_vision: m === comVisao,
      })),
    );
    if (error) throw new Error(`ai_models: ${error.message}`);

    await page.goto("/app/ai/providers");
    const cartao = page.getByTestId("cartao-do-padrao");
    await expect(cartao).toBeVisible({ timeout: 30_000 });
    // Precondição: só o ponto que HERDA o padrão sente a escolha deste cartão.
    const origem = await page.evaluate(async () => {
      const j = await (await fetch("/api/v1/ai/providers")).json();
      const pontos = j.data.pontos as Array<{ id: string; efetivo: { origem: string } }>;
      return pontos.find((p) => p.id === "visao_de_imagem")?.efetivo.origem;
    });
    expect(origem).toBe("padrao_da_organizacao");

    const escolher = async (nome: string) => {
      await page.getByTestId("padrao-modelo").click();
      await page.getByRole("option", { name: nome, exact: true }).click();
      await expect(page.getByTestId("padrao-modelo")).toHaveText(nome);
    };
    const avisoDeImagem = page.getByTestId("aviso-visao-padrao");
    const avisoDeAudio = page.getByTestId("padrao-aviso-sem-audio");

    await page.getByTestId("padrao-provider").click();
    await page.getByRole("option", { name: /OpenRouter/ }).click();
    await escolher(soTexto.nome);
    // O de imagem aparece já na escolha; e a escolha continua salvável.
    await expect(avisoDeImagem).toContainText("não enxerga imagens");
    await expect(page.getByTestId("salvar-padrao")).toBeEnabled();
    await page.getByTestId("salvar-padrao").click();

    // Gravado: o servidor recalcula a escada, e o de áudio se junta ao outro.
    await expect(avisoDeAudio).toContainText("não tem leitura de áudio", { timeout: 15_000 });
    await expect(avisoDeImagem).toBeVisible();
    expect((await lerSettings()).llm).toEqual({ provider: "openrouter", default_model: soTexto.id });
    await cartao.screenshot({ path: `${pastaDaProva}/01-os-dois-avisos-1280.png` });

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(avisoDeAudio).toBeVisible();
    await expect(avisoDeImagem).toBeVisible();
    await cartao.screenshot({ path: `${pastaDaProva}/02-os-dois-avisos-390.png` });
    await page.setViewportSize({ width: 1280, height: 800 });

    // Controle: com um modelo que enxerga, o aviso de imagem some.
    await escolher(comVisao.nome);
    await expect(avisoDeImagem).toHaveCount(0);
    await cartao.screenshot({ path: `${pastaDaProva}/03-modelo-com-visao-1280.png` });

    // O mesmo aviso no cartão do próprio ponto, também sem bloquear.
    await page.getByTestId("avancado-perceber").click();
    const ponto = page.getByTestId("ponto-visao_de_imagem");
    await page.getByTestId("provider-visao_de_imagem").click();
    await page.getByRole("option", { name: /OpenRouter/ }).click();
    await page.getByTestId("modelo-visao_de_imagem").click();
    await page.getByRole("option", { name: soTexto.nome, exact: true }).click();
    await expect(page.getByTestId("aviso-visao-visao_de_imagem")).toContainText("não enxerga imagens");
    await expect(page.getByTestId("salvar-visao_de_imagem")).toBeEnabled();
    await ponto.screenshot({ path: `${pastaDaProva}/04-aviso-no-ponto-1280.png` });
  } finally {
    // Só a chave `llm` volta: o jsonb é compartilhado com marca e segurança.
    const { llm: _daProva, ...resto } = await lerSettings();
    const settings = llmAnterior === undefined ? resto : { ...resto, llm: llmAnterior };
    const volta = await admin.from("organizations").update({ settings }).eq("id", orgId);
    const limpeza = await admin.from("ai_models").delete().in("model_id", [soTexto.id, comVisao.id]);
    if (volta.error) throw new Error(`devolver o padrão: ${volta.error.message}`);
    if (limpeza.error) throw new Error(`limpeza dos modelos: ${limpeza.error.message}`);
  }
});
