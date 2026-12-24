/**
 * E2E — O BECO SEM SAÍDA DO PRIMEIRO ACESSO, PELA TELA.
 *
 * ─── O defeito que esta spec vigia ──────────────────────────────────────────
 *
 * `app/auth/confirm/route.ts` firma a SESSÃO e só depois provisiona a
 * organização. Quando o provisionamento falha — banco indisponível por um
 * instante, permissão ainda propagando —, a pessoa fica logada e SEM
 * organização. Antes do conserto, daí em diante todo caminho fechava:
 *
 *     /login       entra de novo -> signInWithPassword.ts -> /app/inbox
 *     /app/inbox   "Aceite um convite ou contate o admin"
 *     /onboarding  sem org -> redirect("/login")            <- o laço
 *
 * As duas saídas que a frase oferecia não existem para quem INSTALOU o sistema:
 * não há convite (ninguém convidou) e não há admin (ele é o admin). Num
 * self-host a conta travada é a do dono, e destravar pedia SQL na mão.
 *
 * É caminho de PRIMEIRA IMPRESSÃO, e é por isso que ele é provado pela tela e
 * não por chamada de rota: um conserto de beco sem saída que não funcione
 * RECRIA o beco, e ninguém descobre até um cliente reclamar.
 *
 * ─── Por que o estado é montado pelo banco, e não pelo signup ───────────────
 *
 * O defeito é "e-mail confirmado, provisionamento falhou". Fazer o signup
 * inteiro e esperar que ele falhe é impossível de forçar de fora; o que se pode
 * reproduzir com fidelidade é o ESTADO FINAL — usuário com e-mail confirmado e
 * nenhuma linha em `user_organizations`. É exatamente o que o cliente tem no
 * disco quando o segundo passo falha.
 *
 * ─── As duas metades, e por que a segunda pesa igual ────────────────────────
 *
 * Provar só que quem NÃO tem organização chega à saída deixaria verde o
 * conserto degenerado: "redirecione todo mundo para /get-started". Isso
 * quebraria o login de toda a base — e a tela nova viraria um "abra outra
 * empresa" para quem já tem a sua. Por isso o CONTROLE: quem TEM organização
 * não é mandado para lá, nem digitando a URL.
 */
import { randomUUID } from "node:crypto";
import * as path from "node:path";

import { test, expect, type Page } from "./helpers/test";
import { createClient } from "@supabase/supabase-js";

const svc = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false } },
);

const SENHA = "PrimeiroAcesso!2026#Deskcomm";

/** O usuário do defeito: e-mail confirmado, nenhuma organização. */
const emailOrfao = `orfao-${randomUUID().slice(0, 8)}@qa.local`;
/** O CONTROLE: mesma jornada, mas com organização. */
const emailComOrg = `comorg-${randomUUID().slice(0, 8)}@qa.local`;

let idOrfao = "";
let idComOrg = "";
let orgId = "";
/** A organização que a recuperação CRIA — limpada no fim. */
let orgCriadaId = "";

test.beforeAll(async () => {
  const { data: orfao, error: e1 } = await svc.auth.admin.createUser({
    email: emailOrfao,
    password: SENHA,
    email_confirm: true,
  });
  if (e1 || !orfao.user) throw e1 ?? new Error("sem usuário órfão");
  idOrfao = orfao.user.id;
  // De propósito: NENHUMA linha em `user_organizations`. É o estado que o
  // provisionamento falho deixa no disco.

  const { data: comOrg, error: e2 } = await svc.auth.admin.createUser({
    email: emailComOrg,
    password: SENHA,
    email_confirm: true,
  });
  if (e2 || !comOrg.user) throw e2 ?? new Error("sem usuário de controle");
  idComOrg = comOrg.user.id;

  const { data: org, error: e3 } = await svc
    .from("organizations")
    .insert({
      slug: `primeiro-acesso-${randomUUID().slice(0, 8)}`,
      display_name: "Empresa Que Já Existe",
      legal_name: "Empresa Que Já Existe",
      status: "active",
      created_by: idComOrg,
      onboarded_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (e3 || !org) throw e3 ?? new Error("sem org de controle");
  orgId = org.id as string;

  await svc.from("user_organizations").insert({
    organization_id: orgId,
    user_id: idComOrg,
    role: "admin",
    accepted_at: new Date().toISOString(),
  });
});

test.afterAll(async () => {
  for (const id of [orgId, orgCriadaId].filter(Boolean)) {
    await svc.from("user_organizations").delete().eq("organization_id", id);
    await svc.from("crm_stages").delete().eq("organization_id", id);
    await svc.from("crm_pipelines").delete().eq("organization_id", id);
    await svc.from("organizations").delete().eq("id", id);
  }
  for (const id of [idOrfao, idComOrg].filter(Boolean)) {
    await svc.auth.admin.deleteUser(id);
  }
});

async function entrar(page: Page, email: string): Promise<void> {
  await page.goto("/login");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(SENHA);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.waitForURL(/\/(app|onboarding|get-started)/, { timeout: 30_000 });
}

test.describe("conta confirmada e sem organização", () => {
  test("⭐ a porta do onboarding leva à saída, e não de volta ao login", async ({ page }) => {
    // ESTA é a porta do laço: antes, `/onboarding` mandava para `/login`, que
    // mandava para `/app/inbox`, que mandava aceitar um convite que não existe.
    await entrar(page, emailOrfao);
    await page.goto("/onboarding");
    await expect(page).toHaveURL(/\/get-started/, { timeout: 20_000 });
    await expect(page.getByRole("heading", { name: /Configure sua organização/i })).toBeVisible();
  });

  test("⭐ a porta do welcome (o layout) leva ao mesmo lugar", async ({ page }) => {
    // Porta distinta da anterior: quem redireciona aqui é `layout.tsx`, não
    // `page.tsx`. Um conserto que arrumasse só a página deixaria esta aberta.
    await entrar(page, emailOrfao);
    await page.goto("/onboarding/welcome");
    await expect(page).toHaveURL(/\/get-started/, { timeout: 20_000 });
  });

  test("⭐ o estado vazio do Inbox oferece a porta, e ela funciona", async ({ page }) => {
    // A frase antiga oferecia duas saídas que não existem para quem instalou o
    // sistema. O link é a única saída real — e clicá-lo tem de chegar lá.
    await entrar(page, emailOrfao);
    await page.goto("/app/inbox");
    const porta = page.getByRole("link", { name: /Configurar minha organização/i });
    await expect(porta).toBeVisible({ timeout: 20_000 });
    await porta.click();
    await expect(page).toHaveURL(/\/get-started/, { timeout: 20_000 });
  });

  test("⭐ a recuperação CONCLUI: informa o nome e sai para o onboarding", async ({ page }) => {
    // Chegar à tela não é o conserto — SAIR do beco é. Sem este caso, uma tela
    // que aparecesse e não fizesse nada passaria como se resolvesse.
    await entrar(page, emailOrfao);
    await page.goto("/get-started");
    await page.getByLabel(/Nome da empresa/i).fill("Clínica Recuperada E2E");
    await page.getByRole("button", { name: /Continuar para o onboarding/i }).click();

    await expect(page).toHaveURL(/\/onboarding\/welcome/, { timeout: 40_000 });

    // A organização existe DE VERDADE no banco, com o nome digitado — não é só
    // a URL que mudou.
    const { data, error } = await svc
      .from("user_organizations")
      .select("organization_id, role, organizations!user_organizations_organization_id_fkey(display_name)")
      .eq("user_id", idOrfao)
      .maybeSingle();
    expect(error, "a consulta do vínculo precisa ser válida, sem embed ambíguo").toBeNull();
    expect(data, "nenhum vínculo foi criado — a tela navegou sem provisionar").not.toBeNull();
    const vinculo = data as unknown as {
      organization_id: string;
      role: string;
      // O embed to-one do PostgREST chega objeto, mas o tipo gerado diz array —
      // aceitar os dois é o que o resto da casa faz (ver `settingsDoEmbed`).
      organizations: { display_name: string } | { display_name: string }[];
    };
    orgCriadaId = vinculo.organization_id;
    expect(vinculo.role).toBe("admin");
    const org = Array.isArray(vinculo.organizations)
      ? vinculo.organizations[0]
      : vinculo.organizations;
    expect(org?.display_name).toBe("Clínica Recuperada E2E");
  });
});

test.describe("CONTROLE — quem já tem organização não é mandado para a saída", () => {
  test("⭐ digitar /get-started com organização ativa devolve ao app", async ({ page }) => {
    // Sem este caso, "redirecione todo mundo para /get-started" ficaria verde e
    // quebraria a entrada de TODA a base — e a tela viraria um "abra outra
    // empresa" para quem já tem a sua.
    await entrar(page, emailComOrg);
    await page.goto("/get-started");
    await expect(page).toHaveURL(/\/app\/inbox/, { timeout: 20_000 });
    await expect(page.getByRole("heading", { name: /Configure sua organização/i })).toHaveCount(0);
  });

  test("o onboarding de quem tem organização NÃO cai no /get-started", async ({ page }) => {
    // O par do caso acima na outra ponta: o redirect novo em `/onboarding` não
    // pode ter passado a valer para quem tem org.
    await entrar(page, emailComOrg);
    await page.goto("/onboarding");
    await expect(page).not.toHaveURL(/\/get-started/, { timeout: 20_000 });
  });
});

/**
 * O ADMINISTRADOR DA INSTALAÇÃO SEM ORGANIZAÇÃO (#6513, #6682).
 *
 * O mesmo aviso, para quem não deve passar por `/get-started`: a porta dele é
 * `/admin/tenants`. As capturas são a prova pela tela (1280 e 390 px, pt e en),
 * em `evidence/aviso-sem-organizacao-6682/`.
 *
 * O último caso percorre a porta até o fim: de `/admin/tenants` até DENTRO de
 * uma organização que já existe. Link que abre uma tela sem saída seria só
 * outro beco.
 */
test.describe("administrador da instalação sem organização", () => {
  const PASTA = path.join(process.cwd(), "evidence/aviso-sem-organizacao-6682");
  const TELAS = [
    { nome: "1280", width: 1280, height: 800 },
    { nome: "390", width: 390, height: 844 },
  ] as const;
  const IDIOMAS = [
    {
      codigo: "pt-BR",
      sufixo: "pt",
      frase:
        "Você não pertence a nenhuma organização. Abra “Gerenciar organizações” para escolher ou criar uma.",
      link: "Gerenciar organizações",
      linkAntigo: "Configurar minha organização",
      configuracoes: "Configurações",
    },
    {
      codigo: "en",
      sufixo: "en",
      frase: "You don't belong to any organization. Open “Manage organizations” to choose or create one.",
      link: "Manage organizations",
      linkAntigo: /set up my organization|configurar minha organização/i,
      configuracoes: "Settings",
    },
  ] as const;

  const sufixo = randomUUID().slice(0, 8);
  const nomeDaOrg = `Empresa Existente ${sufixo}`;
  const slugDaOrg = `existente-${sufixo}`;
  const admins: Record<string, { id: string; email: string }> = {};
  let orgExistente = "";

  test.beforeAll(async () => {
    for (const { codigo, sufixo: lingua } of IDIOMAS) {
      const email = `instalador-${lingua}-${sufixo}@qa.local`;
      // O idioma nasce com a pessoa: gravado depois, com a sessão aberta, ele
      // esperaria o cache curto da autorização (ver `helpers/idioma.ts`).
      const { data, error } = await svc.auth.admin.createUser({
        email,
        password: SENHA,
        email_confirm: true,
        user_metadata: { locale: codigo },
      });
      if (error || !data.user) throw error ?? new Error(`sem administrador ${codigo}`);
      admins[codigo] = { id: data.user.id, email };
      const { error: erroDaPromocao } = await svc.from("platform_admins").insert({
        user_id: data.user.id,
        granted_by: data.user.id,
        scope: "full",
        mfa_required: false,
        reason: "e2e — administrador da instalação sem organização (#6682)",
      });
      if (erroDaPromocao) throw erroDaPromocao;
    }
    const { data: org, error } = await svc
      .from("organizations")
      .insert({
        slug: slugDaOrg,
        display_name: nomeDaOrg,
        legal_name: nomeDaOrg,
        status: "active",
        onboarded_at: new Date().toISOString(),
      })
      .select("id")
      .single();
    if (error || !org) throw error ?? new Error("sem organização existente");
    orgExistente = org.id as string;
  });

  test.afterAll(async () => {
    const erros: string[] = [];
    if (orgExistente) {
      const { error } = await svc.from("organizations").delete().eq("id", orgExistente);
      if (error) erros.push(`organizations: ${error.message}`);
    }
    for (const { id } of Object.values(admins)) {
      // `granted_by` é RESTRICT: a linha sai antes do usuário.
      const { error } = await svc.from("platform_admins").delete().eq("user_id", id);
      if (error) erros.push(`platform_admins: ${error.message}`);
      const { error: erroDoUsuario } = await svc.auth.admin.deleteUser(id);
      if (erroDoUsuario) erros.push(`auth.users: ${erroDoUsuario.message}`);
    }
    expect(erros, "limpeza dos administradores sem organização").toEqual([]);
  });

  for (const idioma of IDIOMAS) {
    test(`⭐ o aviso leva a /admin/tenants, em ${idioma.codigo}, no computador e no celular`, async ({ page }) => {
      test.setTimeout(120_000);
      await entrar(page, admins[idioma.codigo]!.email);
      const conteudo = page.getByRole("main");
      const frase = conteudo.getByText(idioma.frase, { exact: true });
      const link = conteudo.getByRole("link", { name: idioma.link, exact: true });

      for (const tela of TELAS) {
        await page.setViewportSize({ width: tela.width, height: tela.height });
        for (const [lugar, rota] of [
          ["inbox", "/app/inbox"],
          ["configuracoes", "/app/settings"],
        ] as const) {
          await page.goto(rota);
          if (lugar === "configuracoes") {
            await expect(conteudo.getByRole("heading", { level: 1, name: idioma.configuracoes })).toBeVisible();
          }
          await expect(frase).toBeVisible({ timeout: 20_000 });
          await expect(link).toHaveAttribute("href", "/admin/tenants");
          await expect(conteudo.getByRole("link", { name: idioma.linkAntigo })).toHaveCount(0);
          await expect(conteudo.locator('a[href="/get-started"]')).toHaveCount(0);
          // Inteiros dentro da largura: no celular, frase cortada não orienta ninguém.
          for (const alvo of [frase, link]) {
            const caixa = (await alvo.boundingBox())!;
            expect(caixa.x).toBeGreaterThanOrEqual(0);
            expect(caixa.x + caixa.width).toBeLessThanOrEqual(tela.width);
          }
          await page.screenshot({ path: path.join(PASTA, `${lugar}-${tela.nome}-${idioma.sufixo}.png`) });
        }
        await page.goto("/app/inbox");
        await link.click();
        await expect(page).toHaveURL(/\/admin\/tenants$/, { timeout: 20_000 });
      }
    });
  }

  test("⭐ de /admin/tenants se entra numa organização que já existe", async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 800 });
    await entrar(page, admins["pt-BR"]!.email);
    await page.goto("/app/inbox");
    await page.getByRole("main").getByRole("link", { name: "Gerenciar organizações", exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/tenants$/, { timeout: 20_000 });

    // O banco é o da suíte inteira: a busca acha a organização, não a primeira linha.
    await page.getByRole("textbox", { name: "Buscar tenants" }).fill(slugDaOrg);
    const editar = page.getByRole("link", { name: `Editar os dados de ${nomeDaOrg}`, exact: true });
    await expect(editar).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("link", { name: "Novo tenant" })).toBeVisible();
    await page.screenshot({ path: path.join(PASTA, "tenants-1280-pt.png") });

    await editar.click();
    await page.getByRole("button", { name: `Acompanhar ${nomeDaOrg}`, exact: true }).click();
    await page.getByLabel("Somente leitura", { exact: true }).check();
    await page.screenshot({ path: path.join(PASTA, "acompanhar-1280-pt.png") });
    await page.getByRole("button", { name: "Confirmar e entrar" }).click();

    await page.waitForURL("**/app/inbox", { timeout: 30_000 });
    await expect(page.getByTestId("tenant-switcher")).toContainText(nomeDaOrg, { timeout: 20_000 });
    await expect(page.getByText(IDIOMAS[0].frase, { exact: true })).toHaveCount(0);
    await page.screenshot({ path: path.join(PASTA, "dentro-da-organizacao-1280-pt.png") });

    await page.getByRole("button", { name: "Sair do acompanhamento" }).click();
    await expect(page.getByRole("main").getByText(IDIOMAS[0].frase, { exact: true })).toBeVisible({ timeout: 30_000 });
  });
});
