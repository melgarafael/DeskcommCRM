import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const cena = vi.hoisted(() => ({
  usuario: null as { id: string } | null,
  modo: "aberto" as "aberto" | "com_aprovacao" | "so_convite",
  planos: [] as Array<Record<string, unknown>>,
}));

vi.mock("next/navigation", () => ({
  redirect: vi.fn((destino: string) => {
    throw new Error(`NEXT_REDIRECT:${destino}`);
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: cena.usuario } }) },
  }),
}));
vi.mock("@/lib/i18n/idiomaAnonimo", () => ({ idiomaDoVisitante: async () => "pt-BR" }));
vi.mock("@/lib/auth/politica-de-cadastro", () => ({ modoDeCadastro: async () => cena.modo }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/cobranca/cadastro", () => ({
  lerCadastroNaTela: async () => ({ oferecidos: cena.planos, padraoId: null, exigeEscolha: false }),
}));
vi.mock("@/lib/branding/saida", () => ({
  marcaDaSaida: async () => ({ nome: "Marca da Revenda", logoUrl: null }),
}));

import { razaoDeContraste, PISOS } from "@/lib/branding/contraste";
import { oklchParaHex, rampaDeSemente } from "@/lib/branding/rampa";

import HomePage from "./page";

async function montar() {
  return render(await HomePage());
}

beforeEach(() => {
  cena.usuario = null;
  cena.modo = "aberto";
  cena.planos = [];
});

const PLANO = {
  id: "22222222-2222-4222-8222-222222222222",
  nome: "Essencial",
  preco_cents: 4900,
  moeda: "USD",
  intervalo: "mes",
  trial_dias: 14,
};

describe("/ — a página inicial pública", () => {
  // A verificação de um app que pede dados de conta Google abre o endereço
  // principal SEM entrar. Antes, `/` era só um redirect para o painel e o
  // revisor caía no login.
  it("sem sessão: mostra o nome da marca, o que o produto faz e os links legais", async () => {
    await montar();

    // O nome escrito no topo, e não só dentro de uma imagem de logo.
    expect(within(screen.getByRole("banner")).getByText("Marca da Revenda")).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByText(/^O Marca da Revenda reúne em um só lugar/)).toBeInTheDocument();

    const politica = screen
      .getAllByRole("link", { name: "Política de Privacidade" })
      .map((a) => a.getAttribute("href"));
    expect(politica).toContain("/legal/privacy");
    expect(screen.getByRole("link", { name: "Termos de Uso" })).toHaveAttribute(
      "href",
      "/legal/terms",
    );
    expect(screen.getByRole("link", { name: "Entrar" })).toHaveAttribute("href", "/login");
  });

  it("o nome vem da marca resolvida, não de texto fixo", async () => {
    await montar();
    expect(document.body.textContent).toContain("Marca da Revenda");
  });

  it("oferece criar conta quando a instalação aceita cadastro", async () => {
    await montar();
    const criar = screen.getAllByRole("link", { name: "Criar conta" });
    expect(criar.length).toBeGreaterThan(0);
    for (const link of criar) expect(link).toHaveAttribute("href", "/signup");
  });

  it("cadastro só por convite: não oferece criar conta, e a entrada continua lá", async () => {
    cena.modo = "so_convite";
    await montar();
    expect(screen.queryByRole("link", { name: "Criar conta" })).toBeNull();
    for (const entrar of screen.getAllByRole("link", { name: "Entrar" })) {
      expect(entrar).toHaveAttribute("href", "/login");
    }
  });

  // `lerCadastroNaTela` devolve lista vazia com a cobrança desligada.
  it("sem plano oferecido: não há seção de planos nem link para ela", async () => {
    await montar();
    expect(screen.queryByRole("heading", { name: "Planos" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Planos" })).toBeNull();
  });

  it("com plano oferecido: mostra o preço e leva ao cadastro com o plano escolhido", async () => {
    cena.planos = [PLANO];
    await montar();
    expect(screen.getByRole("heading", { name: "Planos" })).toBeInTheDocument();
    expect(screen.getByText(/49/)).toBeInTheDocument();
    expect(screen.getByText("14 dias de teste")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Escolher este plano: Essencial" })).toHaveAttribute(
      "href",
      `/signup?plano=${PLANO.id}`,
    );
  });

  it("cadastro só por convite: não anuncia plano que ninguém consegue contratar", async () => {
    cena.modo = "so_convite";
    cena.planos = [PLANO];
    await montar();
    expect(screen.queryByRole("heading", { name: "Planos" })).toBeNull();
  });

  it("explica o uso dos dados do Google e aponta a seção da política", async () => {
    await montar();
    const links = screen
      .getAllByRole("link", { name: "Política de Privacidade" })
      .map((a) => a.getAttribute("href"));
    expect(links).toContain("/legal/privacy#dados-do-google");
  });

  it("com sessão: segue direto para o painel, como sempre foi", async () => {
    cena.usuario = { id: "11111111-1111-4111-8111-111111111111" };
    await expect(montar()).rejects.toThrow("NEXT_REDIRECT:/app");
  });
});

// O topo e o fechamento pintam `bg-accent-900 text-accent-50`: quem escolhe a cor é
// o administrador, então a leitura tem de valer para qualquer uma, não só a de fábrica.
describe("fundo da marca na página inicial", () => {
  it("o texto lê sobre o degrau 900 com qualquer cor de marca", () => {
    for (let L = 0; L <= 1; L += 0.1) {
      for (const C of [0, 0.1, 0.2, 0.3]) {
        for (let h = 0; h < 360; h += 30) {
          const semente = oklchParaHex({ L, C, h });
          const rampa = rampaDeSemente(semente);
          expect(razaoDeContraste(rampa[0], rampa[9]), semente).toBeGreaterThanOrEqual(PISOS.texto);
        }
      }
    }
  });
});
