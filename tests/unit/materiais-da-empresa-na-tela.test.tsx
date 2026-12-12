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
 *  4. a lista mostra o que já está cadastrado, com o `quando_enviar`;
 *  5. o material cadastrado pode ser ALTERADO (#6078): nome, "quando enviar",
 *     agentes ligados e desligados, e o estado ativo. O desativado continua na
 *     tela, numa seção própria — sumir dela faria de "Desativar" um caminho só
 *     de ida.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MateriaisDaEmpresa, type MaterialDaEmpresa } from "@/app/app/settings/materiais/_client";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
const atualizar = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: atualizar }) }));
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
    ativo: true,
  },
];

const AGENTES = [{ id: "0b110000-0000-4000-8000-0000000000a1", nome: "Sofia" }];

const DOIS_AGENTES = [...AGENTES, { id: "0b110000-0000-4000-8000-0000000000a2", nome: "Bruno" }];

/** O `fetch` de mentira que aceita tudo, e o corpo JSON do que foi pedido. */
function servidor(resposta: { ok: boolean; corpo: unknown } = { ok: true, corpo: { data: {} } }) {
  const buscar = vi.fn(async (_url: string, _opcoes: RequestInit) => ({
    ok: resposta.ok,
    json: async () => resposta.corpo,
  }));
  vi.stubGlobal("fetch", buscar);
  return buscar;
}

const cartao = () => within(screen.getByTestId(`material-${MATERIAIS[0]!.id}`));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  atualizar.mockClear();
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

describe("alterar o material já cadastrado", () => {
  it("edita nome, quando enviar e agentes, com o formulário já preenchido", async () => {
    const buscar = servidor();
    const usuario = userEvent.setup();
    render(<MateriaisDaEmpresa materiais={MATERIAIS} agentes={DOIS_AGENTES} />);

    await usuario.click(cartao().getByRole("button", { name: /Editar/i }));

    const nome = cartao().getByLabelText(/Nome do material/i);
    const quando = cartao().getByLabelText(/Quando enviar/i);
    expect(nome).toHaveValue("Catálogo 2026");
    expect(quando).toHaveValue("Quando pedirem a lista de planos");
    expect(cartao().getByRole("checkbox", { name: "Sofia" })).toBeChecked();
    expect(cartao().getByRole("checkbox", { name: "Bruno" })).not.toBeChecked();

    await usuario.clear(nome);
    await usuario.type(nome, "Catálogo 2027");
    await usuario.clear(quando);
    await usuario.type(quando, "Quando pedirem preços");
    await usuario.click(cartao().getByRole("checkbox", { name: "Sofia" }));
    await usuario.click(cartao().getByRole("checkbox", { name: "Bruno" }));
    await usuario.click(cartao().getByRole("button", { name: /Salvar/i }));

    expect(buscar).toHaveBeenCalledTimes(1);
    const [url, opcoes] = buscar.mock.calls[0]!;
    expect(url).toBe(`/api/v1/materiais/${MATERIAIS[0]!.id}`);
    expect(opcoes.method).toBe("PATCH");
    expect(JSON.parse(String(opcoes.body))).toEqual({
      nome: "Catálogo 2027",
      quando_enviar: "Quando pedirem preços",
      agentes: ["0b110000-0000-4000-8000-0000000000a2"],
    });
    expect(atualizar).toHaveBeenCalled();
    expect(cartao().queryByLabelText(/Nome do material/i)).not.toBeInTheDocument();
  });

  it("desliga o último agente: salvar sem nenhum é permitido", async () => {
    const buscar = servidor();
    const usuario = userEvent.setup();
    render(<MateriaisDaEmpresa materiais={MATERIAIS} agentes={AGENTES} />);

    await usuario.click(cartao().getByRole("button", { name: /Editar/i }));
    await usuario.click(cartao().getByRole("checkbox", { name: "Sofia" }));
    await usuario.click(cartao().getByRole("button", { name: /Salvar/i }));

    expect(JSON.parse(String(buscar.mock.calls[0]![1].body))).toMatchObject({ agentes: [] });
  });

  it("mostra o motivo da recusa e mantém o que foi digitado", async () => {
    servidor({ ok: false, corpo: { error: { message: "Motivo do servidor" } } });
    const usuario = userEvent.setup();
    render(<MateriaisDaEmpresa materiais={MATERIAIS} agentes={AGENTES} />);

    await usuario.click(cartao().getByRole("button", { name: /Editar/i }));
    await usuario.type(cartao().getByLabelText(/Nome do material/i), " novo");
    await usuario.click(cartao().getByRole("button", { name: /Salvar/i }));

    expect(await cartao().findByRole("alert")).toHaveTextContent("Motivo do servidor");
    expect(cartao().getByLabelText(/Nome do material/i)).toHaveValue("Catálogo 2026 novo");
    expect(atualizar).not.toHaveBeenCalled();
  });

  it("cancelar não grava, e reabrir volta ao que está cadastrado", async () => {
    const buscar = servidor();
    const usuario = userEvent.setup();
    render(<MateriaisDaEmpresa materiais={MATERIAIS} agentes={AGENTES} />);

    await usuario.click(cartao().getByRole("button", { name: /Editar/i }));
    await usuario.type(cartao().getByLabelText(/Nome do material/i), " rascunho");
    await usuario.click(cartao().getByRole("button", { name: /Cancelar/i }));
    await usuario.click(cartao().getByRole("button", { name: /Editar/i }));

    expect(cartao().getByLabelText(/Nome do material/i)).toHaveValue("Catálogo 2026");
    expect(buscar).not.toHaveBeenCalled();
  });

  it("desativa pelo cartão, mandando só o estado", async () => {
    const buscar = servidor();
    const usuario = userEvent.setup();
    render(<MateriaisDaEmpresa materiais={MATERIAIS} agentes={AGENTES} />);

    await usuario.click(cartao().getByRole("button", { name: /Desativar/i }));

    expect(JSON.parse(String(buscar.mock.calls[0]![1].body))).toEqual({ ativo: false });
    expect(atualizar).toHaveBeenCalled();
  });

  it("o desativado fica em seção própria, com o caminho de volta", async () => {
    const buscar = servidor();
    const usuario = userEvent.setup();
    render(
      <MateriaisDaEmpresa materiais={[{ ...MATERIAIS[0]!, ativo: false }]} agentes={AGENTES} />,
    );

    const secao = within(screen.getByRole("region", { name: /Materiais desativados/i }));
    expect(secao.getByText("Catálogo 2026")).toBeInTheDocument();
    // "Enviado por: Sofia" num material que a IA não oferece seria mentira.
    expect(secao.queryByText(/Enviado por/i)).not.toBeInTheDocument();

    await usuario.click(secao.getByRole("button", { name: /Reativar/i }));
    expect(JSON.parse(String(buscar.mock.calls[0]![1].body))).toEqual({ ativo: true });
  });

  it("sem desativados, a seção não aparece", () => {
    render(<MateriaisDaEmpresa materiais={MATERIAIS} agentes={AGENTES} />);
    expect(screen.queryByRole("region", { name: /Materiais desativados/i })).toBeNull();
  });
});
