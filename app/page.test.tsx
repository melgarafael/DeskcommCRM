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

// A apresentação vende contas: só a instalação com a Cobrança ligada e algum plano
// oferecido ao cliente a mostra. As outras ficam com a página simples — numa clínica,
// por exemplo, quem abre o endereço é paciente, não comprador do CRM.
const TITULO_DA_APRESENTACAO = "Do primeiro oi à venda fechada, sem trocar de sistema";

const INSTALACOES = [
  { caso: "página simples", planos: [] },
  { caso: "apresentação", planos: [PLANO] },
];

describe("/ — a página inicial pública", () => {
  // A verificação de um app que pede dados de conta Google abre o endereço
  // principal SEM entrar. Antes, `/` era só um redirect para o painel e o
  // revisor caía no login.
  it.each(INSTALACOES)(
    "sem sessão ($caso): mostra o nome da marca, o que o produto faz e os links legais",
    async ({ planos }) => {
      cena.planos = planos;
      await montar();

      // O nome escrito no topo, e não só dentro de uma imagem de logo.
      expect(within(screen.getByRole("banner")).getByText("Marca da Revenda")).toBeInTheDocument();
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
      expect(screen.getByText(/^O Marca da Revenda reúne em um só lugar/)).toBeInTheDocument();

      const politica = screen
        .getAllByRole("link", { name: "Política de Privacidade" })
        .map((a) => a.getAttribute("href"));
      expect(politica).toContain("/legal/privacy");
      expect(politica).toContain("/legal/privacy#dados-do-google");
      expect(screen.getByRole("link", { name: "Termos de Uso" })).toHaveAttribute(
        "href",
        "/legal/terms",
      );
      expect(screen.getByRole("link", { name: "Entrar" })).toHaveAttribute("href", "/login");
    },
  );

  // `lerCadastroNaTela` devolve lista vazia com a cobrança desligada.
  it("sem plano oferecido: página simples, sem apresentação e sem criar conta", async () => {
    await montar();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Marca da Revenda");
    expect(screen.queryByRole("heading", { name: TITULO_DA_APRESENTACAO })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Planos" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Criar conta" })).toBeNull();
  });

  it("com plano oferecido: apresenta o produto e oferece criar conta", async () => {
    cena.planos = [PLANO];
    await montar();
    expect(screen.getByRole("heading", { name: TITULO_DA_APRESENTACAO })).toBeInTheDocument();
    const criar = screen.getAllByRole("link", { name: "Criar conta" });
    expect(criar.length).toBeGreaterThan(0);
    for (const link of criar) expect(link).toHaveAttribute("href", "/signup");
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

  it("cadastro só por convite: ninguém consegue contratar, então fica a página simples", async () => {
    cena.modo = "so_convite";
    cena.planos = [PLANO];
    await montar();
    expect(screen.queryByRole("heading", { name: TITULO_DA_APRESENTACAO })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Planos" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Criar conta" })).toBeNull();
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
