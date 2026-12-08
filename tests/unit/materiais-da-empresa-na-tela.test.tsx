/**
 * A TELA DO MATERIAL DA EMPRESA — o formulário e a lista (#5326, fatia da tela).
 *
 * O que este arquivo prende, e por quê:
 *
 *  1. o formulário EXISTE com os três campos que a ferramenta lê (`nome`,
 *     arquivo e `quando_enviar`) e com os agentes que podem enviá-lo — sem a
 *     lista de agentes o material fica inerte, porque o turno só oferece ao
 *     modelo o que está em `crm_materiais_do_agente`;
 *  2. o `accept` do seletor inclui vídeo, porque é o que a issue pediu;
 *  3. a tela RECUSA antes do `fetch` o vídeo acima de 16 MB e o áudio, chamando
 *     a MESMA régua do servidor (`tipoDeMaterial`/`tamanhoDoMaterialAceito`) —
 *     um segundo número para a mesma regra é o que a fatia anterior evitou;
 *  4. a lista mostra o que já está cadastrado, com o `quando_enviar`.
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MateriaisDaEmpresa, type MaterialDaEmpresa } from "@/app/app/settings/materiais/_client";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const MB = 1024 * 1024;

const MATERIAIS: MaterialDaEmpresa[] = [
  {
    id: "0b110000-0000-4000-8000-0000000000f1",
    nome: "Catálogo 2026",
    mime: "application/pdf",
    tamanho: 2 * MB,
    quando_enviar: "Quando pedirem a lista de planos",
    storage_path: "org/catalogo.pdf",
    url: "https://exemplo/assinada",
    agentes: ["0b110000-0000-4000-8000-0000000000a1"],
  },
];

const AGENTES = [{ id: "0b110000-0000-4000-8000-0000000000a1", nome: "Sofia" }];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("tela de materiais da empresa", () => {
  it("mostra o formulário com nome, arquivo (vídeo incluso), quando enviar e agentes", () => {
    render(<MateriaisDaEmpresa materiais={MATERIAIS} agentes={AGENTES} />);

    expect(screen.getByRole("heading", { name: /Materiais da empresa/i })).toBeInTheDocument();

    const arquivo = screen.getByLabelText(/Arquivo/i) as HTMLInputElement;
    expect(arquivo).toHaveAttribute("type", "file");
    expect(arquivo.getAttribute("accept")).toContain("video/mp4");

    expect(screen.getByLabelText(/Nome do material/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Quando enviar/i)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /Sofia/i })).toBeInTheDocument();
  });

  it("lista o que já está cadastrado, com o quando enviar", () => {
    render(<MateriaisDaEmpresa materiais={MATERIAIS} agentes={AGENTES} />);

    expect(screen.getByText("Catálogo 2026")).toBeInTheDocument();
    expect(screen.getByText("Quando pedirem a lista de planos")).toBeInTheDocument();
  });

  it("recusa o vídeo acima de 16 MB sem chamar o servidor", async () => {
    const buscar = vi.fn();
    vi.stubGlobal("fetch", buscar);
    const usuario = userEvent.setup();
    render(<MateriaisDaEmpresa materiais={[]} agentes={AGENTES} />);

    const grande = new File([new Uint8Array(16 * MB + 1)], "depoimento.mp4", { type: "video/mp4" });
    await usuario.upload(screen.getByLabelText(/Arquivo/i), grande);

    expect(await screen.findByRole("alert")).toHaveTextContent(/16 MB/);
    expect(buscar).not.toHaveBeenCalled();
  });

  it("recusa áudio antes do envio", async () => {
    const buscar = vi.fn();
    vi.stubGlobal("fetch", buscar);
    // `applyAccept: false` porque o seletor declara `accept` e o jsdom
    // filtraria o `.ogg` antes de chegar ao `onChange` — o usuário de verdade
    // consegue escolher "todos os arquivos" no diálogo do sistema.
    const usuario = userEvent.setup({ applyAccept: false });
    render(<MateriaisDaEmpresa materiais={[]} agentes={AGENTES} />);

    const voz = new File([new Uint8Array(16)], "voz.ogg", { type: "audio/ogg" });
    await usuario.upload(screen.getByLabelText(/Arquivo/i), voz);

    expect(await screen.findByRole("alert")).toHaveTextContent(/Áudio/i);
    expect(buscar).not.toHaveBeenCalled();
  });
});
