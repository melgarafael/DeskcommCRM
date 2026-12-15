/**
 * O BOTÃO "ENTRAR COM GOOGLE" SOME QUANDO A INSTALAÇÃO DESLIGOU O PROVEDOR.
 *
 * Issue #5504. Numa instalação sem o provedor Google no GoTrue, `/login` e
 * `/signup` ofereciam o botão mesmo assim, e quem clicava só então lia a
 * recusa da #1652. Este arquivo guarda, pela TELA inteira (as duas páginas
 * renderizadas, não o componente solto):
 *
 *   1. `desligado` → nenhum botão, nas duas páginas;
 *   2. `ligado` e `desconhecido` → o botão aparece, como sempre — "não sei"
 *      não esconde (régua da #1652);
 *   3. o cadastro esconde junto a frase do plano padrão, que só fala do botão;
 *      e o `googleSemPlano` continua mandando antes de qualquer leitura;
 *   4. a leitura que não responde NÃO segura o formulário: com a pergunta
 *      pendurada para sempre, o formulário de e-mail e senha sai assim mesmo
 *      (é o `<Suspense>` em volta só do botão). Sem ele, o render síncrono
 *      reprova aqui em vez de devolver a tela.
 *
 * A leitura em si (`estadoDoProvedorGoogle`, o `fetch` das settings e o
 * prazo) já tem os seus testes; aqui ela é a fronteira mockada, e o que se
 * mede é a decisão da tela sobre o que ela devolve.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { prerender } from "react-dom/static";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as CadastroNaTela from "@/lib/cobranca/cadastro";

type Estado = "ligado" | "desligado" | "desconhecido";

const cena = vi.hoisted(() => ({
  estado: (): Promise<Estado> => Promise.resolve("ligado"),
  cadastro: {
    oferecidos: [] as Array<Record<string, unknown>>,
    padraoId: null as string | null,
    exigeEscolha: false,
  },
}));

vi.mock("@/lib/auth/provedor-google", () => ({
  estadoDoProvedorGoogle: vi.fn(() => cena.estado()),
}));
vi.mock("@/components/auth/EntrarComGoogle", () => ({
  EntrarComGoogle: () => <button data-sonda="google">Entrar com Google</button>,
}));
vi.mock("@/components/auth/LoginForm", () => ({
  LoginForm: () => <form data-sonda="formulario-de-login" />,
}));
vi.mock("@/components/auth/SignupForm", () => ({
  SignupForm: () => <form data-sonda="formulario-de-cadastro" />,
}));
vi.mock("@/lib/branding/saida", () => ({ marcaDaSaida: async () => ({ nome: "Marca sintética" }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => ({})) }));
vi.mock("@/lib/i18n/idiomaAnonimo", () => ({ idiomaDoVisitante: async () => "pt-BR" }));
vi.mock("@/lib/i18n/dicionario", () => ({ traduzir: (texto: string) => texto }));
vi.mock("@/lib/auth/politica-de-cadastro", () => ({ modoDeCadastro: async () => "aberto" }));
vi.mock("@/lib/cobranca/cadastro", async (importOriginal) => ({
  ...(await importOriginal<typeof CadastroNaTela>()),
  lerCadastroNaTela: async () => cena.cadastro,
}));

const PLANO = {
  id: "plano-1",
  nome: "Plano sintético",
  preco_cents: 1000,
  moeda: "BRL",
  intervalo: "month",
  trial_dias: 0,
};
const FRASE_DO_PLANO_PADRAO = "Com o Google, a empresa começa no plano padrão.";
const FRASE_DO_PLANO_ESCOLHIDO = "Para garantir que o plano selecionado seja contratado";

/** Render que ESPERA o Suspense resolver — o HTML final que a pessoa vê. */
async function telaCompleta(arvore: ReactNode): Promise<string> {
  const { prelude } = await prerender(arvore);
  return new Response(prelude as ReadableStream).text();
}

async function login(searchParams: Record<string, string> = {}) {
  const { default: LoginPage } = await import("@/app/(public)/login/page");
  return LoginPage({ searchParams: Promise.resolve(searchParams) });
}

async function cadastro(searchParams: Record<string, string> = {}) {
  const { default: SignupPage } = await import("@/app/(public)/signup/page");
  return SignupPage({ searchParams: Promise.resolve(searchParams) });
}

beforeEach(() => {
  cena.estado = () => Promise.resolve("ligado");
  cena.cadastro = { oferecidos: [], padraoId: null, exigeEscolha: false };
});

describe("o botão do Google segue o provedor da instalação (#5504)", () => {
  describe.each([
    ["/login", login, "formulario-de-login"],
    ["/signup", cadastro, "formulario-de-cadastro"],
  ] as const)("%s", (_rota, pagina, formulario) => {
    it("provedor desligado: sem botão, com o formulário de e-mail e senha", async () => {
      cena.estado = () => Promise.resolve("desligado");
      const html = await telaCompleta(await pagina());
      expect(html).toContain(`data-sonda="${formulario}"`);
      expect(html).not.toContain('data-sonda="google"');
    });

    it.each(["ligado", "desconhecido"] as const)("provedor %s: o botão aparece", async (estado) => {
      cena.estado = () => Promise.resolve(estado);
      const html = await telaCompleta(await pagina());
      expect(html).toContain('data-sonda="google"');
    });

    it("a leitura que não responde não segura o formulário", async () => {
      cena.estado = () => new Promise<Estado>(() => {});
      const html = renderToStaticMarkup(await pagina());
      expect(html).toContain(`data-sonda="${formulario}"`);
      expect(html).not.toContain('data-sonda="google"');
    });
  });

  describe("/signup: a frase do plano padrão acompanha o botão", () => {
    it("provedor ligado, com plano oferecido: botão e frase", async () => {
      cena.cadastro = { oferecidos: [PLANO], padraoId: PLANO.id, exigeEscolha: false };
      const html = await telaCompleta(await cadastro());
      expect(html).toContain('data-sonda="google"');
      expect(html).toContain(FRASE_DO_PLANO_PADRAO);
    });

    it("provedor desligado, com plano oferecido: nem botão, nem frase", async () => {
      cena.estado = () => Promise.resolve("desligado");
      cena.cadastro = { oferecidos: [PLANO], padraoId: PLANO.id, exigeEscolha: false };
      const html = await telaCompleta(await cadastro());
      expect(html).not.toContain('data-sonda="google"');
      expect(html).not.toContain(FRASE_DO_PLANO_PADRAO);
    });

    it("plano exige escolha: a regra do plano vence, sem nem perguntar ao GoTrue", async () => {
      const pergunta = vi.fn(() => Promise.resolve<Estado>("ligado"));
      cena.estado = pergunta;
      cena.cadastro = { oferecidos: [PLANO], padraoId: null, exigeEscolha: true };
      const html = await telaCompleta(await cadastro());
      expect(html).not.toContain('data-sonda="google"');
      expect(html).toContain(FRASE_DO_PLANO_ESCOLHIDO);
      expect(pergunta).not.toHaveBeenCalled();
    });
  });
});
