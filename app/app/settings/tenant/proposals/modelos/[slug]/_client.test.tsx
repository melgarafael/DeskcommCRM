// app/app/settings/tenant/proposals/modelos/[slug]/_client.test.tsx
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CHAVE_DO_MODELO_IMPORTADO } from "../_client";
import { EditorDeModelo } from "./_client";

const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
const patch = vi.hoisted(() => vi.fn());
const push = vi.hoisted(() => vi.fn());
const replace = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ apiClient: { get, post, patch } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace }) }));

const MODELO_EMPRESA = {
  nome: "E-commerce nosso",
  descricao: null,
  sections: [
    { id: "summary", title: "Resumo", body: "Texto um.", required: true, conditional: false },
    { id: "terms", title: "Termos", body: "Texto dois.", required: true, conditional: false },
  ],
  sectionOrder: ["summary", "terms"],
  origem: "empresa",
};

describe("EditorDeModelo", () => {
  beforeEach(() => {
    get.mockReset();
    post.mockReset();
    patch.mockReset();
    push.mockReset();
    replace.mockReset();
    window.sessionStorage.clear();
    get.mockResolvedValue({ data: MODELO_EMPRESA });
    patch.mockResolvedValue({ data: { slug: "ecommerce", version: 3 } });
    post.mockResolvedValue({ data: { slug: "empresa_portal" } });
  });

  it("gera a prévia do HTML ainda não salvo com o negócio escolhido", async () => {
    get.mockResolvedValueOnce({ data: { ...MODELO_EMPRESA, layoutHtml: "<p>{{client.name}}</p>" } })
      .mockResolvedValueOnce({ data: [{ id: "negocio-1", title: "Cliente da loja", contact: null }] });
    const buscarPdf = vi.fn(async () => ({ ok: true, blob: async () => new Blob(["PDF"]) }));
    vi.stubGlobal("fetch", buscarPdf);
    const criarUrl = vi.fn(() => "blob:previa");
    const revogarUrl = vi.fn();
    vi.stubGlobal("URL", { createObjectURL: criarUrl, revokeObjectURL: revogarUrl });
    try {
      render(<EditorDeModelo slug="ecommerce" />);
      await screen.findByLabelText("Layout HTML personalizado");
      fireEvent.click(screen.getByRole("button", { name: "Buscar" }));
      const seletor = await screen.findByLabelText("Negócio para prévia");
      fireEvent.change(seletor, { target: { value: "negocio-1" } });
      fireEvent.click(screen.getByRole("button", { name: "Gerar prévia em PDF" }));
      expect(await screen.findByRole("link", { name: "Abrir prévia em PDF" })).toHaveAttribute("href", "blob:previa");
      expect(buscarPdf).toHaveBeenCalledWith("/api/v1/proposals/previa-html", expect.objectContaining({
        body: JSON.stringify({ lead_id: "negocio-1", layout_html: "<p>{{client.name}}</p>" }),
      }));
    } finally { vi.unstubAllGlobals(); }
  });

  it("vincula arquivos ao HTML e salva a referência devolvida pelo servidor", async () => {
    get.mockResolvedValueOnce({ data: { ...MODELO_EMPRESA, layoutHtml: '<img src="logo.png">' } });
    const enviar = vi.fn(async () => ({ ok: true, json: async () => ({ data: { layout_html: '<img src="cid:privada.png">' } }) }));
    vi.stubGlobal("fetch", enviar);
    try {
      render(<EditorDeModelo slug="ecommerce" />);
      const campo = await screen.findByLabelText("Imagens do layout");
      fireEvent.change(campo, { target: { files: [new File(["png"], "logo.png", { type: "image/png" })] } });
      expect(screen.getByRole("button", { name: "Salvar modelo" })).toBeDisabled();
      fireEvent.click(screen.getByRole("button", { name: "Vincular imagens ao layout" }));
      await waitFor(() => expect(screen.getByLabelText("Layout HTML personalizado")).toHaveValue('<img src="cid:privada.png">'));
      expect(enviar).toHaveBeenCalledWith("/api/v1/settings/proposal-templates/recursos", expect.objectContaining({ method: "POST", body: expect.any(FormData) }));
      fireEvent.click(screen.getByRole("button", { name: "Salvar modelo" }));
      await waitFor(() => expect(patch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ layout_html: '<img src="cid:privada.png">' })));
    } finally { vi.unstubAllGlobals(); }
  });

  it("mapeia um campo do designer para um campo do negócio e salva o vínculo no HTML", async () => {
    get.mockResolvedValueOnce({ data: { ...MODELO_EMPRESA, layoutHtml: '<span data-field="economia">{{economia}}</span>' } });
    render(<EditorDeModelo slug="ecommerce" camposDoFunil={[{ key: "economia_mensal", label: "Economia mensal", type: "currency" }]} />);
    const campo = await screen.findByRole("combobox", { name: "Preencher campo economia", exact: true });
    fireEvent.change(campo, { target: { value: "lead.economia_mensal" } });
    expect((await screen.findByLabelText("Layout HTML personalizado") as HTMLTextAreaElement).value).toContain("{{lead.economia_mensal}}");
    expect(campo).toHaveValue("lead.economia_mensal");
    fireEvent.click(screen.getByRole("button", { name: "Salvar modelo" }));
    await waitFor(() => expect(patch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ layout_html: expect.stringContaining("{{lead.economia_mensal}}") })));
  });

  it("mostra apenas campos do HTML ativo para o briefing, sem contar a seção padrão", async () => {
    get.mockResolvedValueOnce({ data: { ...MODELO_EMPRESA,
      sections: [{ id: "summary", title: "Resumo", body: "{{project.name}} {{scope.pages_list}}", required: true, conditional: false }],
      layoutHtml: "<article>{{project.objective}} {{scope.actions}} {{lead.titulo}} {{proposta.codigo}}</article>",
    } });
    render(<EditorDeModelo slug="ecommerce" />);
    const quadro = (await screen.findByText("Este modelo vai pedir ao cliente:")).parentElement as HTMLElement;
    expect(quadro).toHaveTextContent("Objetivo do projeto");
    expect(quadro).toHaveTextContent("Ações da automação");
    expect(quadro).not.toHaveTextContent("Nome do projeto");
    expect(quadro).not.toHaveTextContent("Título do negócio");
    expect(quadro).not.toHaveTextContent("Código da proposta");
  });

  it("permite dispensar itens no modelo e grava a escolha", async () => {
    render(<EditorDeModelo slug="ecommerce" />);
    const opcao = await screen.findByRole("checkbox", { name: "Mostrar tabela de itens e total na proposta" });
    expect(opcao).toBeChecked();
    fireEvent.click(opcao);
    fireEvent.click(screen.getByRole("button", { name: "Salvar modelo" }));
    await waitFor(() => expect(patch).toHaveBeenCalledWith(
      "/api/v1/settings/proposal-templates/ecommerce",
      expect.objectContaining({ mostrar_itens: false }),
    ));
  });

  it("permite usar condições escritas no modelo sem repetir as condições da proposta", async () => {
    render(<EditorDeModelo slug="ecommerce" />);
    const opcao = await screen.findByRole("checkbox", { name: "Mostrar condições da proposta no PDF" });
    expect(opcao).toBeChecked();
    fireEvent.click(opcao);
    fireEvent.click(screen.getByRole("button", { name: "Salvar modelo" }));
    await waitFor(() => expect(patch).toHaveBeenCalledWith(
      "/api/v1/settings/proposal-templates/ecommerce",
      expect.objectContaining({ mostrar_condicoes: false }),
    ));
  });

  it("modelo da plataforma abre só leitura (sem botão Salvar modelo)", async () => {
    get.mockResolvedValue({
      data: { ...MODELO_EMPRESA, origem: "plataforma", nome: "E-commerce" },
    });
    render(<EditorDeModelo slug="ecommerce" />);
    await waitFor(() => expect(screen.getByDisplayValue("E-commerce")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Salvar modelo" })).not.toBeInTheDocument();
  });

  it("editar título e salvar chama PATCH com section_order na ordem da tela", async () => {
    render(<EditorDeModelo slug="ecommerce" />);
    const titulo = await screen.findByDisplayValue("Resumo");
    fireEvent.change(titulo, { target: { value: "Resumo novo" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar modelo" }));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith(
        "/api/v1/settings/proposal-templates/ecommerce",
        expect.objectContaining({ section_order: ["summary", "terms"] }),
      ),
    );
    const corpo = patch.mock.calls[0]![1] as { sections: Array<{ title: string }> };
    expect(corpo.sections[0]?.title).toBe("Resumo novo");
  });

  it("↓ troca a ordem enviada", async () => {
    render(<EditorDeModelo slug="ecommerce" />);
    await screen.findByDisplayValue("Resumo");
    fireEvent.click(screen.getAllByRole("button", { name: "Descer seção" })[0]!);
    fireEvent.click(screen.getByRole("button", { name: "Salvar modelo" }));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith(
        "/api/v1/settings/proposal-templates/ecommerce",
        expect.objectContaining({ section_order: ["terms", "summary"] }),
      ),
    );
  });

  it("com slug novo e sessionStorage preenchido, salvar chama POST acao novo", async () => {
    window.sessionStorage.setItem(
      CHAVE_DO_MODELO_IMPORTADO,
      JSON.stringify({ nome: "Portal", sections: MODELO_EMPRESA.sections, sectionOrder: ["summary", "terms"] }),
    );
    render(<EditorDeModelo slug="novo" />);
    await screen.findByDisplayValue("Portal");
    expect(get).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Salvar modelo" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/api/v1/settings/proposal-templates",
        expect.objectContaining({ acao: "novo", nome: "Portal" }),
      ),
    );
  });

  it("salvar com sucesso volta para a lista com ?salvo=", async () => {
    // O nome vem na query string de propósito: é a lista que mostra "Modelo «X»
    // salvo." (ver `modelos/_client.test.tsx`). O nome é codificado — sem isso
    // um modelo chamado "Site & Landing" chega truncado no `&`.
    render(<EditorDeModelo slug="ecommerce" />);
    await screen.findByDisplayValue("Resumo");
    fireEvent.click(screen.getByRole("button", { name: "Salvar modelo" }));
    await waitFor(() =>
      expect(push).toHaveBeenCalledWith(
        "/app/settings/tenant/proposals/modelos?salvo=E-commerce%20nosso",
      ),
    );
  });

  it("modelo que só tem {{investment.total_formatted}} avisa que quase não pede nada", async () => {
    // O que o sistema CALCULA não é pergunta ao cliente. Sem esta distinção, o
    // quadro "Este modelo vai pedir ao cliente:" contaria o total investido e a
    // tela prometeria à pessoa que a IA vai perguntar o valor — que ela nunca
    // pergunta, porque ele vem das colunas da proposta.
    get.mockResolvedValue({
      data: {
        ...MODELO_EMPRESA,
        sections: [
          { id: "investimento", title: "Investimento", body: "Total: {{investment.total_formatted}}.", required: true, conditional: false },
        ],
        sectionOrder: ["investimento"],
      },
    });
    render(<EditorDeModelo slug="ecommerce" />);
    const aviso = await screen.findByText(/quase não pede nada/);
    expect(aviso).toHaveTextContent(
      "Este modelo quase não pede nada ao cliente: a IA não saberá o que perguntar.",
    );
    expect(screen.queryByText("Este modelo vai pedir ao cliente:")).toBeNull();
  });

  it("todas as caixas de marcar têm alvo de 44px abaixo de md (as novas e as já existentes)", async () => {
    // Medido a 375px na prova do #6277: cada caixa ficava com 20px de altura
    // (a linha de `text-sm`), no mesmo padrão das caixas "Obrigatória". O
    // conserto vale para todas juntas, não só para as duas novas.
    render(<EditorDeModelo slug="ecommerce" />);
    await screen.findByDisplayValue("Resumo");
    const novas = [
      screen.getByRole("checkbox", { name: "Mostrar tabela de itens e total na proposta" }),
      screen.getByRole("checkbox", { name: "Mostrar condições da proposta no PDF" }),
    ];
    const obrigatorias = screen.getAllByRole("checkbox", { name: "Obrigatória" });
    const condicionais = screen.getAllByRole("checkbox", { name: "Só aparece se tiver dado" });
    expect(obrigatorias).toHaveLength(2);
    expect(condicionais).toHaveLength(2);
    for (const caixa of [...novas, ...obrigatorias, ...condicionais]) {
      // O ELEMENTO CLICÁVEL é o `<label>`: nas caixas antigas ele próprio tem a
      // altura; nas migradas para `CheckboxField` o `::after` do rótulo cobre o
      // contêiner de 44px (`after:inset-0` + `min-h-11` no contêiner).
      const rotulo = caixa.closest("label") ?? (caixa as HTMLInputElement).labels?.[0];
      expect(rotulo).toBeTruthy();
      if (rotulo!.className.includes("after:")) {
        expect(rotulo).toHaveClass("max-md:after:absolute", "max-md:after:inset-0");
        expect(rotulo!.parentElement).toHaveClass("relative", "max-md:min-h-11");
      } else {
        expect(rotulo).toHaveClass("max-md:min-h-11");
      }
    }
  });

  it("{{scope.pages_list}} entra no quadro de perguntas com o rótulo legível", async () => {
    // `{{scope.pages_list}}` é o que FAZ a proposta de um site mudar de um
    // cliente para o outro. O quadro é onde a pessoa descobre o que a IA vai
    // perguntar, então o caminho tem de aparecer com nome humano — e não só o
    // identificador, que ninguém lê.
    get.mockResolvedValue({
      data: {
        ...MODELO_EMPRESA,
        sections: [
          { id: "escopo", title: "Escopo", body: "Páginas: {{scope.pages_list}}.", required: true, conditional: false },
          { id: "entrega", title: "Entrega", body: "Prazo de {{schedule.estimated_days}} dias úteis.", required: true, conditional: false },
        ],
        sectionOrder: ["escopo", "entrega"],
      },
    });
    render(<EditorDeModelo slug="ecommerce" />);
    const quadro = (await screen.findByText("Este modelo vai pedir ao cliente:")).parentElement as HTMLElement;
    expect(quadro).toHaveTextContent("{{scope.pages_list}}");
    expect(quadro).toHaveTextContent("Lista de páginas");
  });
});
