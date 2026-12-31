/**
 * O PAINEL DE LOGIN DO CODEX MUDA DE LUGAR — e a conta vira DA EMPRESA.
 *
 * A decisão do mantenedor (PR #1672) em três linhas testáveis: o interruptor
 * continua em `/admin/sistema` (instalação), o painel de conexão vai para
 * Credenciais (empresa), e lá ele só aparece com o módulo `login_codex`
 * ligado. O texto que diz "cada empresa conecta a própria conta" também é
 * frases de tela que ninguém reescreve num refactor de layout sem este teste
 * ficar vermelho.
 *
 * Sabotagem que confirma que a guarda vigia: tirar `moduloLigado` da página de
 * Credenciais deixa o caso do módulo vermelho; devolver o painel para
 * `/admin/sistema` deixa o caso da saída vermelho.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { PainelDeLoginCodex } from "@/app/app/ai/credentials/_components/PainelDeLoginCodex";

const conectar = vi.hoisted(() => vi.fn(async (_entrada: unknown) => ({ ok: true } as const)));
const desconectar = vi.hoisted(() => vi.fn(async () => ({ ok: true } as const)));

vi.mock("@/app/actions/settings/conectarLoginCodex", () => ({
  conectarLoginCodex: conectar,
  desconectarLoginCodexAgora: desconectar,
}));

describe("o painel de conexão da empresa", () => {
  it("mostra o aviso SIWC, o campo de colagem e o estado da conta", () => {
    render(
      <PainelDeLoginCodex url="https://auth.openai.com/api/accounts/authorize?x=1" codeVerifier={"v".repeat(60)} conectado={false} validada={false} siwcAutorizado={false} />,
    );
    expect(screen.getByTestId("painel-login-codex")).toBeTruthy();
    expect(screen.getByTestId("aviso-login-codex").textContent).toContain(
      "termos e limites de uso da assinatura",
    );
    expect(screen.getByLabelText("Endereço em que o navegador parou")).toBeTruthy();
    expect(screen.getByTestId("estado-login-codex").textContent).toContain(
      "Nenhuma conta conectada nesta empresa ainda.",
    );
    cleanup();
  });

  it("diz que a assinatura não ouve áudio e aponta a outra chave e o cartão de áudio (#6324)", () => {
    render(
      <PainelDeLoginCodex url="u" codeVerifier={"v".repeat(60)} conectado={true} validada={true} siwcAutorizado={true} />,
    );
    const aviso = screen.getByTestId("assinatura-nao-ouve-audio");
    expect(aviso.textContent).toContain("cobre a conversa, mas não ouve áudio");
    expect(aviso.textContent).toContain("chave de API da OpenAI ou do ElevenLabs");
    expect(aviso.textContent).toContain("Ouvir o áudio do cliente");
    expect(aviso.querySelector("a")?.getAttribute("href")).toBe("/app/ai/providers");
    cleanup();
  });

  it("avisa que o nome sugerido pela OpenAI pode ser trocado quando o link leva a sugestão (#5343)", () => {
    // Quem instala com marca própria viu a tela de consentimento da OpenAI com o
    // campo "Nome" preenchido pelo nome do produto original. O aviso usa o nome
    // que o link de fato manda, para não mentir se a sugestão mudar.
    const url =
      "https://auth.openai.com/api/accounts/authorize?client_id=x&agent_name_hint=Produto+Original";
    render(
      <PainelDeLoginCodex url={url} codeVerifier={"v".repeat(60)} conectado={false} validada={false} siwcAutorizado={false} />,
    );
    const aviso = screen.getByTestId("aviso-nome-sugerido-codex").textContent ?? "";
    expect(aviso).toContain("“Produto Original”");
    expect(aviso).toContain("campo “Nome”");
    expect(aviso).toContain("antes de continuar");
    cleanup();
  });

  it("não fala de nome sugerido quando o link não leva sugestão (reconexão com client_id)", () => {
    render(
      <PainelDeLoginCodex url="https://auth.openai.com/api/accounts/authorize?client_id=app_1" codeVerifier={"v".repeat(60)} conectado={true} validada={true} siwcAutorizado={true} />,
    );
    expect(screen.queryByTestId("aviso-nome-sugerido-codex")).toBeNull();
    cleanup();
  });

  it("diz que a conta conectada é DA EMPRESA e oferece desconectar", () => {
    render(
      <PainelDeLoginCodex url="u" codeVerifier={"v".repeat(60)} conectado={true} validada={true} siwcAutorizado={true} />,
    );
    expect(screen.getByTestId("estado-login-codex").textContent).toContain(
      "Conta conectada nesta empresa",
    );
    expect(screen.getByRole("button", { name: "Desconectar" })).toBeTruthy();
    cleanup();
  });

  it("identifica um login legado que precisa ser reconectado com SIWC", () => {
    render(
      <PainelDeLoginCodex url="u" codeVerifier={"v".repeat(60)} conectado={true} validada={true} siwcAutorizado={false} />,
    );
    expect(screen.getByTestId("estado-login-codex").textContent).toContain(
      "ainda não autorizou o uso do plano ChatGPT",
    );
    cleanup();
  });

  it("conecta com o código colado e desconecta pela mesma ação da empresa", async () => {
    render(
      <PainelDeLoginCodex url="u" codeVerifier={"v".repeat(60)} conectado={true} validada={true} siwcAutorizado={true} />,
    );
    await userEvent.type(screen.getByLabelText("Endereço em que o navegador parou"), "abc");
    await userEvent.click(screen.getByRole("button", { name: "Conectar" }));
    await vi.waitFor(() => expect(conectar).toHaveBeenCalled());
    const chamada = conectar.mock.calls[0]![0] as { codeVerifier: string };
    expect(chamada.codeVerifier).toHaveLength(60);

    await userEvent.click(screen.getByRole("button", { name: "Desconectar" }));
    await vi.waitFor(() => expect(desconectar).toHaveBeenCalled());
    cleanup();
  });
});

describe("onde o painel e o interruptor moram (#1672, itens 1 e 6)", () => {
  const admin = readFileSync("app/admin/(protected)/sistema/page.tsx", "utf8");
  const creds = readFileSync("app/app/ai/credentials/page.tsx", "utf8");
  const form = readFileSync("app/admin/(protected)/sistema/_form.tsx", "utf8");

  it("o interruptor do módulo continua em /admin/sistema", () => {
    expect(form).toContain('modulo: "login_codex"');
    expect(form).toContain("cada empresa vê em Credenciais o painel");
  });

  it("o painel SAIU de /admin/sistema", () => {
    expect(admin).not.toContain("PainelDeLoginCodex");
    expect(admin).not.toContain("criarSessaoPkce");
  });

  it("o painel ENTROU em Credenciais, atrás do módulo da instalação", () => {
    expect(creds).toContain("PainelDeLoginCodex");
    expect(creds).toContain('moduloLigado(createAdminClient(), "login_codex")');
    // A linha do login não é chave: some da lista de chaves e vai ao painel.
    expect(creds).toContain("PROVEDOR_POR_ASSINATURA");
  });
});
