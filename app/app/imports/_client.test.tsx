import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ImportsListClient } from "./_client";

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useUser: () => ({ id: "user-1" }),
  useActiveOrg: () => ({ role: "agent" }),
}));

afterEach(() => vi.unstubAllGlobals());

describe("lista de importações", () => {
  it("pede a página e ordenação da lista ao servidor", async () => {
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), "http://localhost");
      const page = Number(url.searchParams.get("page"));
      return {
        ok: true,
        json: async () => ({
          data: [
            {
              id: String(page),
              filename: `arquivo-${page}.csv`,
              status: "completed",
              total_rows: 2,
              successful_rows: 2,
              failed_rows: 0,
              conflict_rows: 0,
              created_at: "2026-12-08T00:00:00Z",
            },
          ],
          meta: { total: 25 },
        }),
      };
    });
    vi.stubGlobal("fetch", fetcher);
    const user = userEvent.setup();
    render(<ImportsListClient />);
    expect(await screen.findByRole("link", { name: "arquivo-1.csv" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Próxima página" }));
    expect(await screen.findByRole("link", { name: "arquivo-2.csv" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Arquivo/ }));
    expect(await screen.findByRole("link", { name: "arquivo-1.csv" })).toBeInTheDocument();
    expect(fetcher).toHaveBeenLastCalledWith(expect.stringContaining("order_by=filename"));
  });
});

const previewResponse = () => Response.json({
  data: {
    previa: {
      total: 1, novas: 1, anexadas: 0, ja_existem: 0, conflitos: 0,
      repetidas: 0, sem_telefone: 0, invalidas: 0,
    },
    headers: [],
    linhas_fora: [],
  },
});

function mountImport(post: (form: FormData) => Promise<Response>) {
  vi.stubGlobal("fetch", vi.fn(async (_input: unknown, init?: RequestInit) =>
    init?.method === "POST" ? post(init.body as FormData) : Response.json({ data: [], meta: { total: 0 } }),
  ));
  const user = userEvent.setup();
  render(<ImportsListClient />);
  return { user, input: screen.getByLabelText<HTMLInputElement>("Arquivo") };
}

const file = (name: string) => new File(["name\nExample"], name, { type: "text/csv" });

it("imports the same file presented in the preview when another file is picked during the request", async () => {
  let finishPreview!: (response: Response) => void;
  const pendingPreview = new Promise<Response>((resolve) => { finishPreview = resolve; });
  const post = vi.fn(async (form: FormData) => form.has("previa")
    ? pendingPreview
    : Response.json({ data: { successful_rows: 1, conflict_rows: 0, failed_rows: 0 } }),
  );
  const { user, input } = mountImport(post);
  await user.upload(input, file("first.csv"));
  await user.click(screen.getByTestId("conferir-importacao"));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));

  await user.upload(input, file("second.csv"));
  finishPreview(previewResponse());
  await user.click(await screen.findByTestId("importar-so-as-novas"));
  expect((post.mock.calls[0]![0].get("file") as File).name).toBe("first.csv");
  expect((post.mock.calls[1]![0].get("file") as File).name).toBe("first.csv");
  expect(await screen.findByText(/Lote processado/)).toBeInTheDocument();
});

it("releases the chosen file and preview button after an unreadable response", async () => {
  const post = vi.fn<(form: FormData) => Promise<Response>>()
    .mockResolvedValueOnce(new Response("Gateway timeout", { status: 502 }))
    .mockResolvedValueOnce(previewResponse());
  const { user, input } = mountImport(post);
  await user.upload(input, file("sample.csv"));
  const button = screen.getByTestId("conferir-importacao");
  await user.click(button);
  expect(await screen.findByText("Falha na importação.")).toBeInTheDocument();
  expect(button).toBeEnabled();
  expect(input).toBeEnabled();
  await user.click(button);
  expect(await screen.findByTestId("previa-da-importacao")).toBeInTheDocument();
});
