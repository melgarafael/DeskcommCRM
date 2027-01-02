/**
 * #5277 (item 1) — O ARQUIVO NO CAMPO DO PASSO, PELA TELA.
 *
 * O defeito: o campo de anexo do passo do follow-up era um `<Input type="url">`
 * e o próprio código dizia "o upload pela tela ainda não existe nesta fatia".
 * Quem não tinha o arquivo publicado em algum lugar não configurava o passo.
 *
 * O que este arquivo fixa, e por quê:
 *
 *  (a) ⭐ escolher um arquivo sobe pela rota e o passo passa a carregar o
 *      CAMINHO (`media_storage_path`) — é ele que o envio assina; a URL não é
 *      gravada, porque uma assinatura morreria durante a espera do follow-up;
 *  (b) arquivo grande ou de tipo que a régua não identifica é recusado NA TELA,
 *      com a mensagem da régua única, e nada é enviado;
 *  (c) o campo de URL continua funcionando — retrocompatibilidade: todo fluxo
 *      publicado aponta para uma URL e não pode quebrar;
 *  (d) passo sem anexo continua gerando config sem `media_url` nem
 *      `media_storage_path` (o passo de texto puro de antes).
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ActionForm } from "./ActionForm";

vi.mock("@/hooks/inbox/useMessageTemplates", () => ({
  useGruposDeRespostas: () => ({ data: [] }),
  useMessageTemplates: () => ({ data: [], isLoading: false, isError: false, isSuccess: true }),
}));
vi.mock("@/hooks/followup/useModelosAprovadosDoFluxo", () => ({
  useModelosAprovadosDoFluxo: () => ({ data: [], isLoading: false, isError: false, isSuccess: true }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/webhooks/useWebhookSources", () => ({
  usePipelines: () => ({ data: [], isLoading: false, isError: false, isSuccess: true }),
}));

// `CampoComVariaveis` monta a prévia do texto e puxa o catálogo de variáveis;
// o que este arquivo mede é o ANEXO, então o campo vira um textarea simples.
vi.mock("@/components/variaveis/CampoComVariaveis", () => ({
  CampoComVariaveis: ({ id, valor, onChange, rotulo }: { id: string; valor: string; onChange: (v: string) => void; rotulo?: string }) => (
    <label>
      {rotulo}
      <textarea id={id} value={valor} onChange={(e) => onChange(e.target.value)} />
    </label>
  ),
}));

const CAMINHO = "/api/v1/ai/followup-flows/midia";
const ORG = "11111111-1111-4111-8111-111111111111";
const STORAGE_PATH = `${ORG}/followups/33333333-3333-4333-8333-333333333333.png`;

function respostaJson(corpo: unknown, status = 200) {
  return {
    ok: status < 400,
    status,
    json: async () => corpo,
  } as unknown as Response;
}

let onChange: ReturnType<typeof vi.fn>;
let fetchFalso: ReturnType<typeof vi.fn>;

function renderizar(config: Record<string, unknown> = {}) {
  return render(
    <ActionForm
      config={{ mode: "text", body: "Olha a oferta", ...config } as never}
      onChange={onChange as never}
    />,
  );
}

/** Escolhe um arquivo no input, como o navegador faria. */
function escolher(arquivo: File) {
  const input = screen.getByLabelText("Imagem, vídeo, áudio ou documento (opcional)");
  fireEvent.change(input, { target: { files: [arquivo] } });
}

function startUpload() {
  const pending = Promise.withResolvers<Response>();
  fetchFalso.mockReturnValueOnce(pending.promise);
  escolher(new File(["image"], "oferta.png", { type: "image/png" }));
  return () => act(async () => {
    pending.resolve(respostaJson({ data: { midia: { storage_path: STORAGE_PATH } } }, 201));
  });
}

beforeEach(() => {
  onChange = vi.fn();
  fetchFalso = vi.fn(async () =>
    respostaJson(
      {
        data: {
          midia: { storage_path: STORAGE_PATH, media_mime: "image/png", media_size_bytes: 1024 },
          nome: "oferta.png",
          url: "https://storage.exemplo/previa?assinado=1",
        },
      },
      201,
    ),
  );
  vi.stubGlobal("fetch", fetchFalso);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("#5277 — upload do anexo no passo do follow-up", () => {
  it("⭐ arquivo escolhido sobe pela rota e o passo carrega o CAMINHO do arquivo", async () => {
    renderizar();
    escolher(new File([new Uint8Array(1024)], "oferta.png", { type: "image/png" }));

    await waitFor(() => expect(fetchFalso).toHaveBeenCalledTimes(1));
    const [url, init] = fetchFalso.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(CAMINHO);
    expect(init.method).toBe("POST");
    expect((init.body as FormData).get("file")).toBeInstanceOf(File);

    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const config = onChange.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(config.media_storage_path).toBe(STORAGE_PATH);
    expect(config.media_name).toBe("oferta.png");
    // A URL assinada NÃO vai para o grafo: ela morre antes do disparo.
    expect(config.media_url).toBeUndefined();
    expect(config.body).toBe("Olha a oferta");
  });

  it("attaches the file to the latest message and variations edited during upload", async () => {
    renderizar({ variacoes: ["Outra oferta"] });
    const finish = startUpload();
    fireEvent.change(screen.getByLabelText("Texto enviado ao contato"), { target: { value: "Oferta de hoje" } });
    fireEvent.change(screen.getByLabelText("Redação 2"), { target: { value: "Só hoje" } });
    await finish();

    expect(onChange).toHaveBeenLastCalledWith({
      mode: "text",
      body: "Oferta de hoje",
      variacoes: ["Só hoje"],
      media_storage_path: STORAGE_PATH,
      media_name: "oferta.png",
    });
  });

  it("keeps a replacement URL pasted before the upload finishes", async () => {
    renderizar();
    const finish = startUpload();
    const link = "https://cdn.exemplo.com/novo.pdf";
    fireEvent.change(screen.getByLabelText("ou cole o link de um arquivo que já está publicado"), {
      target: { value: link },
    });
    await finish();

    expect(onChange).toHaveBeenLastCalledWith({ mode: "text", body: "Olha a oferta", media_url: link });
  });

  it("does not write a late upload into the graph after leaving the step", async () => {
    const { unmount } = renderizar();
    const finish = startUpload();
    unmount();
    await finish();

    expect(onChange).not.toHaveBeenCalled();
  });

  it("arquivo grande demais: recusa na TELA, com o teto do tipo, e nada sobe", async () => {
    renderizar();
    escolher(new File([new Uint8Array(6 * 1024 * 1024)], "grande.png", { type: "image/png" }));

    expect((await screen.findByRole("alert")).textContent).toContain("5 MB");
    expect(fetchFalso).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("tipo que o envio não identifica: recusa com o motivo da régua, sem enviar", async () => {
    renderizar();
    escolher(new File([new Uint8Array(64)], "clipe.webm", { type: "" }));

    expect((await screen.findByRole("alert")).textContent).toContain("tipo identificável");
    expect(fetchFalso).not.toHaveBeenCalled();
  });

  it("recusa da rota (413/415) chega à tela como mensagem do servidor", async () => {
    fetchFalso.mockResolvedValueOnce(
      respostaJson({ error: { code: "unsupported_media_type", message: "O arquivo não serve." } }, 415),
    );
    renderizar();
    escolher(new File([new Uint8Array(64)], "oferta.png", { type: "image/png" }));

    expect((await screen.findByRole("alert")).textContent).toBe("O arquivo não serve.");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("retrocompat: a URL colada continua virando `media_url`, como antes", () => {
    renderizar();
    fireEvent.change(screen.getByLabelText("ou cole o link de um arquivo que já está publicado"), {
      target: { value: "https://cdn.exemplo.com/oferta.pdf" },
    });

    const config = onChange.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(config.media_url).toBe("https://cdn.exemplo.com/oferta.pdf");
    expect(config.media_storage_path).toBeUndefined();
  });

  it("passo sem anexo: config sem `media_url` nem `media_storage_path`", () => {
    renderizar();
    fireEvent.change(screen.getByLabelText("Texto enviado ao contato"), { target: { value: "Oi" } });

    const config = onChange.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(config).not.toHaveProperty("media_url");
    expect(config).not.toHaveProperty("media_storage_path");
  });

  it("o anexo já gravado aparece com o nome e o botão de remover", async () => {
    fetchFalso.mockResolvedValueOnce(
      respostaJson({ data: { url: "https://storage.exemplo/previa?assinado=1" } }),
    );
    renderizar({ media_storage_path: STORAGE_PATH, media_name: "oferta.png" });

    expect(await screen.findByText("oferta.png")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remover anexo" }));

    const config = onChange.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(config).not.toHaveProperty("media_storage_path");
    expect(config).not.toHaveProperty("media_name");
  });
});
