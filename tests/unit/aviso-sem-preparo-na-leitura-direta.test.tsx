/**
 * O AVISO "AINDA NÃO FOI PREPARADO" NÃO VALE PARA O QUE A LEITURA DIRETA LÊ (#7022).
 *
 * Quem tem só a chave da Anthropic liga a Leitura direta justamente para não
 * preparar material. O cartão do agente continuava dizendo "o agente não vai
 * achar nada nele", embora `lerMaterial` abra os pares do FAQ e o arquivo
 * guardado sem trecho nenhum.
 *
 * As duas metades são cobradas: o aviso some no que o motor lê, e CONTINUA no
 * que ele não lê. A régua da página é comparada com o próprio `lerMaterial`,
 * para as duas não divergirem caladas.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({
  apiClient: { patch: vi.fn().mockResolvedValue({ data: {} }) },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));

import {
  BasesDoAgente,
  type MaterialDoAcervo,
} from "@/app/app/ai/agents/[id]/_components/BasesDoAgente";
import { lerMaterial, type LeitorDoAcervo } from "@/lib/ai/knowledge/conteudo-do-material";
import {
  materiaisParaATela,
  type LinhaDoAcervo,
} from "@/lib/ai/knowledge/leitura-sem-preparo";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "22222222-2222-4222-8222-222222222222";
const ARQUIVO = "9b2f4c6e-1d3a-4e5b-8c7d-0a1b2c3d4e5f.md";

function linha(parcial: Partial<LinhaDoAcervo>): LinhaDoAcervo {
  return {
    id: "mat",
    name: "Política de troca",
    source_type: "documento",
    chunks_count: 0,
    last_index_status: "sem_credencial",
    is_active: true,
    source_metadata: null,
    pares: [],
    ...parcial,
  };
}

const FAQ_COM_PARES = linha({ source_type: "faq", pares: [{ id: "par-1" }] });
const FAQ_VAZIO = linha({ source_type: "faq" });
const DOCUMENTO = linha({ source_metadata: { blob_path: `${ORG}/${ARQUIVO}`, ext: "md" } });
const DOCUMENTO_SEM_ARQUIVO = linha({ source_metadata: { filename: "politica.md" } });
const ARQUIVO_DE_OUTRA_PASTA = linha({
  source_metadata: { blob_path: `${OUTRA_ORG}/${ARQUIVO}`, ext: "md" },
});
const CATALOGO = linha({ source_type: "catalogo", source_metadata: { origem: "nuvemshop" } });
const DOCUMENTO_QUE_FALHOU = linha({ ...DOCUMENTO, last_index_status: "failed" });

function abrir(modo: "busca" | "leitura_direta", ...linhas: LinhaDoAcervo[]) {
  const materiais: MaterialDoAcervo[] = materiaisParaATela(linhas, ORG);
  render(
    <BasesDoAgente
      materiais={materiais}
      value={materiais.map((m) => m.id)}
      onChange={() => {}}
      agentId="agente"
      modoInicial={modo}
    />,
  );
}

const aviso = () => screen.queryByTestId("agente-base-sem-preparo");

afterEach(cleanup);

describe("aviso de material sem preparo (#7022)", () => {
  it.each([
    ["FAQ com pares", FAQ_COM_PARES],
    ["documento com arquivo guardado", DOCUMENTO],
  ])("Leitura direta: %s não recebe o aviso", (_nome, material) => {
    abrir("leitura_direta", material);
    expect(aviso()).toBeNull();
  });

  it.each([
    ["FAQ sem par nenhum", FAQ_VAZIO],
    ["documento sem arquivo", DOCUMENTO_SEM_ARQUIVO],
    ["arquivo fora da pasta da organização", ARQUIVO_DE_OUTRA_PASTA],
    ["catálogo, que só existe no índice", CATALOGO],
    ["documento cujo preparo falhou", DOCUMENTO_QUE_FALHOU],
  ])("Leitura direta: %s continua com o aviso", (_nome, material) => {
    abrir("leitura_direta", material);
    expect(aviso()?.textContent).toContain("o agente não vai achar nada nele");
  });

  it.each([
    ["FAQ com pares", FAQ_COM_PARES],
    ["documento com arquivo guardado", DOCUMENTO],
  ])("Busca por assunto: %s sem preparo continua com o aviso", (_nome, material) => {
    abrir("busca", material);
    expect(aviso()?.textContent).toContain("o agente não vai achar nada nele");
  });

  it("com os dois tipos marcados, o aviso cita só o que o agente não lê", () => {
    abrir(
      "leitura_direta",
      { ...DOCUMENTO, id: "a" },
      { ...CATALOGO, id: "b", name: "Catálogo de produtos" },
    );
    expect(aviso()?.textContent).toContain('"Catálogo de produtos"');
    expect(aviso()?.textContent).not.toContain("Política de troca");
  });

  it("trocar o modo na tela tira o aviso sem recarregar", async () => {
    abrir("busca", DOCUMENTO);
    expect(aviso()).not.toBeNull();
    fireEvent.change(screen.getByTestId("modo-de-conhecimento"), {
      target: { value: "leitura_direta" },
    });
    await waitFor(() => expect(aviso()).toBeNull());
  });
});

describe("a régua da página é a do motor", () => {
  it.each([
    ["FAQ com pares", FAQ_COM_PARES],
    ["FAQ vazio", FAQ_VAZIO],
    ["FAQ vazio com arquivo guardado", linha({ ...DOCUMENTO, source_type: "faq" })],
    ["documento", DOCUMENTO],
    ["nome antigo de documento", linha({ ...DOCUMENTO, source_type: "policy" })],
    ["documento sem arquivo", DOCUMENTO_SEM_ARQUIVO],
    ["arquivo de outra pasta", ARQUIVO_DE_OUTRA_PASTA],
    ["catálogo", CATALOGO],
  ])("%s: concorda com lerMaterial quando não há trecho nenhum", async (_nome, material) => {
    const itens = (material.pares ?? []).map(() => ({ question: "Troca?", answer: "7 dias." }));
    const leitor: LeitorDoAcervo = {
      fonte: async () => ({
        ok: true,
        fonte: {
          id: material.id,
          name: material.name,
          source_type: material.source_type,
          source_metadata: material.source_metadata,
          active_kb_version_id: null,
          chunks_count: 0,
        },
      }),
      paresDeFaq: async () => ({ itens, total: itens.length }),
      trechos: async () => [],
    };
    const lido = await lerMaterial(
      leitor,
      { orgId: ORG, sourceId: material.id },
      { extrair: async () => ({ texto: "Trocas em 7 dias.", extensao: "md" }) },
    );
    if (!lido.ok) throw new Error("a leitura não deveria falhar");
    const temTexto = Boolean(lido.material.itens?.length || lido.material.conteudo);

    expect(materiaisParaATela([material], ORG)[0]?.lido_sem_preparo).toBe(temTexto);
  });

  it("os dados do arquivo não vão para o navegador", () => {
    const [m] = materiaisParaATela([DOCUMENTO], ORG);
    expect(m).not.toHaveProperty("source_metadata");
    expect(m).not.toHaveProperty("pares");
  });
});
