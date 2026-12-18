/**
 * Os formulários do onboarding migraram para `Field`/`CheckboxField`/`Radio`
 * (PR 3). Migrar o desenho não pode mudar o que o formulário ENVIA nem o que a
 * pessoa consegue fazer: este arquivo guarda os nomes dos campos, a ligação
 * rótulo-controle, o aceite dos termos, os radios e o rodapé de ações.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  accept: vi.fn(),
  criar: vi.fn(),
  pular: vi.fn(),
  guardar: vi.fn(),
  erro: vi.fn(),
  aviso: vi.fn(),
}));

vi.mock("@/app/actions/onboarding/acceptWelcome", () => ({ acceptWelcome: m.accept }));
vi.mock("@/app/actions/onboarding/createDefaultAgent", () => ({
  createDefaultAgent: m.criar,
  skipAi: m.pular,
}));
vi.mock("@/app/actions/onboarding/chaveDaIa", () => ({ salvarChaveDaIa: m.guardar }));
// O fuso marcado vem do navegador (`fusoDoNavegador`), e no jsdom isso é o `TZ`
// da máquina: o runner do CI está em UTC, que é uma opção legítima do passo
// ("Outro (horário universal)"), igual na main. Fixar a pista torna o teste
// independente da máquina e permite exigir o valor exato que foi marcado.
vi.mock("@/lib/tempo/fuso-do-navegador", () => ({ fusoDoNavegador: () => "America/Recife" }));
vi.mock("sonner", () => ({
  toast: { error: m.erro, warning: m.aviso, success: vi.fn() },
}));

import { SetupAiForm } from "@/app/onboarding/setup-ai/_form";
import { InteligenciaDele } from "@/app/onboarding/setup-ai/_inteligencia";
import { WelcomeForm } from "@/app/onboarding/welcome/_form";

const ORG = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  vi.clearAllMocks();
  m.accept.mockResolvedValue({ ok: true });
  m.criar.mockResolvedValue({ ok: true });
});
afterEach(cleanup);

describe("welcome: formulário migrado para Field", () => {
  it("liga cada rótulo ao seu campo e a descrição ao campo", () => {
    render(<WelcomeForm orgId={ORG} defaultOrgName="Empresa A" />);
    const nome = screen.getByLabelText("Como se chama o seu negócio?");
    expect(nome).toHaveAttribute("name", "display_name");
    expect(nome).toBeRequired();
    expect(nome.getAttribute("aria-describedby")).toBeTruthy();
    const ramo = screen.getByLabelText("O que vocês fazem?");
    expect(ramo).toHaveAttribute("name", "o_que_faz");
    expect(ramo.getAttribute("aria-describedby")).toBeTruthy();
    expect(screen.getByLabelText("Onde você atende")).toBeInTheDocument();
  });

  it("envia nome, ramo, fuso e organização no FormData", async () => {
    const { container } = render(<WelcomeForm orgId={ORG} defaultOrgName="Empresa A" />);
    fireEvent.change(screen.getByLabelText("Como se chama o seu negócio?"), {
      target: { value: "Clínica Bem Viver" },
    });
    fireEvent.change(screen.getByLabelText("O que vocês fazem?"), {
      target: { value: "Clínica odontológica" },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.submit(container.querySelector("form")!);
    await waitFor(() => expect(m.accept).toHaveBeenCalledTimes(1));
    const fd = m.accept.mock.calls[0]![0] as FormData;
    expect(fd.get("display_name")).toBe("Clínica Bem Viver");
    expect(fd.get("o_que_faz")).toBe("Clínica odontológica");
    expect(fd.get("organization_id")).toBe(ORG);
    expect(fd.get("timezone")).toBe("America/Recife");
  });

  it("exige o aceite dos termos: sem ele o botão fica desabilitado e nada é enviado", async () => {
    const { container } = render(<WelcomeForm orgId={ORG} defaultOrgName="Empresa A" />);
    const botao = screen.getByRole("button", { name: "Continuar" });
    expect(botao).toBeDisabled();
    expect(screen.getByRole("checkbox")).toBeRequired();
    fireEvent.submit(container.querySelector("form")!);
    await waitFor(() => expect(m.erro).toHaveBeenCalledWith("Aceite os termos para continuar."));
    expect(m.accept).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("button", { name: "Continuar" })).toBeEnabled();
  });

  it("a primária do rodapé é type=submit e está no rodapé comum", () => {
    render(<WelcomeForm orgId={ORG} defaultOrgName="Empresa A" />);
    const rodape = screen.getByTestId("onboarding-acoes");
    expect(within(rodape).getByRole("button", { name: "Continuar" })).toHaveAttribute(
      "type",
      "submit",
    );
  });

  it("mantém os links dos termos e da política", () => {
    render(<WelcomeForm orgId={ORG} defaultOrgName="Empresa A" />);
    expect(screen.getByRole("link", { name: "Termos de Uso" })).toHaveAttribute(
      "href",
      "/legal/terms",
    );
    expect(screen.getByRole("link", { name: "Política de Privacidade" })).toHaveAttribute(
      "href",
      "/legal/privacy",
    );
  });

  // Contrato do e2e vps-fresh-onboarding.spec.ts, que acha o gatilho do fuso por
  // `#timezone`: sem `id` no `Field`, o gatilho ganharia `campo-<useId>`.
  it("o gatilho do fuso mantém id=timezone (contrato do e2e)", () => {
    const { container } = render(<WelcomeForm orgId={ORG} defaultOrgName="Empresa A" />);
    expect(container.querySelector("#timezone")).not.toBeNull();
  });
});

describe("setup-ai: formulário migrado para Field e Radio", () => {
  const props = {
    capacidades: ["Ver os clientes"],
    conferencias: [],
  };

  it("o nome e as regras seguem ligados aos rótulos e com os mesmos names", () => {
    const { container } = render(<SetupAiForm {...props} />);
    const nome = screen.getByLabelText("Como ele vai se chamar");
    expect(nome).toHaveAttribute("name", "name");
    expect(nome).toHaveValue("Atendente IA");
    expect(nome.getAttribute("aria-describedby")).toBeTruthy();
    expect(container.querySelector("textarea[name='regras_da_casa']")).not.toBeNull();
  });

  it("os radios do jeito de falar controlam a seleção e vão no FormData", async () => {
    const { container } = render(<SetupAiForm {...props} />);
    const radios = Array.from(
      container.querySelectorAll<HTMLInputElement>("input[type='radio'][name='prompt_template']"),
    );
    expect(radios.length).toBeGreaterThan(1);
    expect(radios.filter((r) => r.checked)).toHaveLength(1);
    const outro = radios.find((r) => !r.checked)!;
    fireEvent.click(outro);
    expect(outro.checked).toBe(true);
    expect(radios.filter((r) => r.checked)).toHaveLength(1);
    fireEvent.submit(container.querySelector("form")!);
    await waitFor(() => expect(m.criar).toHaveBeenCalledTimes(1));
    const fd = m.criar.mock.calls[0]![0] as FormData;
    expect(fd.get("prompt_template")).toBe(outro.value);
    expect(fd.get("name")).toBe("Atendente IA");
  });

  it("rodapé: Pular (button) vem antes de Criar e continuar (submit) no DOM", () => {
    render(<SetupAiForm {...props} />);
    const rodape = screen.getByTestId("onboarding-acoes");
    const botoes = within(rodape).getAllByRole("button");
    expect(botoes.map((b) => b.textContent)).toEqual(["Pular", "Criar e continuar"]);
    expect(botoes[0]).toHaveAttribute("type", "button");
    expect(botoes[1]).toHaveAttribute("type", "submit");
  });

  it("Pular chama skipAi e não envia o formulário", async () => {
    render(<SetupAiForm {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Pular" }));
    await waitFor(() => expect(m.pular).toHaveBeenCalledTimes(1));
    expect(m.criar).not.toHaveBeenCalled();
  });
});

describe("setup-ai: o cérebro dele (provedor e chave)", () => {
  const SEM_CHAVE = {
    origem: "nenhuma" as const,
    provedor: "openai",
    rotulo: "OpenAI",
    final: null,
  };

  it("provedor e chave ficam ligados aos rótulos e à mesma linha", () => {
    render(<InteligenciaDele inicial={SEM_CHAVE} />);
    const provedor = screen.getByLabelText("Qual você contratou");
    const chave = screen.getByLabelText("A chave");
    expect(provedor.tagName).toBe("SELECT");
    expect(provedor).toHaveAttribute("id", "provedor_da_ia");
    expect(chave).toHaveAttribute("id", "api_key_da_ia");
    expect(chave).toHaveAttribute("type", "password");
    expect(chave).toHaveAttribute("autocomplete", "off");
  });

  it("'Guardar a chave' fica desabilitado sem chave e com chave curta", () => {
    render(<InteligenciaDele inicial={SEM_CHAVE} />);
    const botao = screen.getByRole("button", { name: "Guardar a chave" });
    expect(botao).toBeDisabled();
    expect(botao).toHaveAttribute("type", "button");
    fireEvent.change(screen.getByLabelText("A chave"), { target: { value: "curta" } });
    expect(botao).toBeDisabled();
    fireEvent.change(screen.getByLabelText("A chave"), { target: { value: "sk-12345678" } });
    expect(botao).toBeEnabled();
  });

  it("envia o provedor escolhido e a chave digitada à action", async () => {
    m.guardar.mockResolvedValue({ ok: true, final: "5678" });
    render(<InteligenciaDele inicial={SEM_CHAVE} />);
    const provedor = screen.getByLabelText("Qual você contratou") as HTMLSelectElement;
    const outro = Array.from(provedor.options).find((o) => o.value !== provedor.value)!;
    fireEvent.change(provedor, { target: { value: outro.value } });
    fireEvent.change(screen.getByLabelText("A chave"), { target: { value: "sk-12345678" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar a chave" }));
    await waitFor(() => expect(m.guardar).toHaveBeenCalledTimes(1));
    const fd = m.guardar.mock.calls[0]![0] as FormData;
    expect(fd.get("provider")).toBe(outro.value);
    expect(fd.get("api_key")).toBe("sk-12345678");
  });
});
