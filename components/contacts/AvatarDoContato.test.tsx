/**
 * A URL da foto na ficha — o que decide se o browser serve a foto antiga.
 *
 * `GET /api/v1/contacts/:id/avatar` responde 307 com
 * `Cache-Control: private, max-age=240`: o browser guarda o redirect POR URL.
 * Na prova pela tela do #5751 a URL levava `?v=` de um contador local que
 * voltava a 0 a cada montagem, e a foto removida ou trocada reaparecia do
 * cache ao reabrir a ficha. A régua aqui é a URL: ela tem de mudar quando a
 * versão do servidor (`avatar_updated_at`) muda, e repetir quando não muda.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AvatarDoContato } from "@/components/contacts/AvatarDoContato";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));

const ID = "33333333-3333-4333-8333-333333333333";
const V1 = "2026-12-06T12:00:00.000Z";
const V2 = "2026-12-06T12:05:00.000Z";

function ficha(versao: string | null, extra: Partial<Parameters<typeof AvatarDoContato>[0]> = {}) {
  return (
    <AvatarDoContato contactId={ID} nome="Maria Souza" origem="manual" versao={versao} podeEditar {...extra} />
  );
}

function srcDaFoto(): string | null {
  return screen.queryByAltText("Foto do contato")?.getAttribute("src") ?? null;
}

afterEach(() => vi.unstubAllGlobals());

describe("AvatarDoContato — a URL segue a versão do servidor", () => {
  it("duas montagens da mesma versão pedem a MESMA URL, com a versão nela", () => {
    const a = render(ficha(V1));
    const primeira = srcDaFoto();
    a.unmount();
    render(ficha(V1));
    expect(primeira).toBe(`/api/v1/contacts/${ID}/avatar?v=${encodeURIComponent(V1)}`);
    expect(srcDaFoto()).toBe(primeira);
  });

  it("trocar a foto (versão nova) pede uma URL que o browser nunca viu, mesmo numa montagem nova", () => {
    const a = render(ficha(V1));
    const antes = srcDaFoto();
    a.unmount();
    render(ficha(V2));
    expect(srcDaFoto()).not.toBe(antes);
  });

  it("sem versão (removida ou nunca enviada) não monta o <img>: só as iniciais", () => {
    render(ficha(null));
    expect(screen.queryByAltText("Foto do contato")).toBeNull();
    expect(screen.getByText("MS")).toBeTruthy();
  });

  it("remover mostra as iniciais na hora, e uma versão nova volta a pedir a foto", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: {} }), { status: 200 })));
    const onMudou = vi.fn();
    const r = render(ficha(V1, { onMudou }));
    await userEvent.click(screen.getByRole("button", { name: "Remover imagem" }));
    expect(screen.queryByAltText("Foto do contato")).toBeNull();
    expect(onMudou).toHaveBeenCalledTimes(1);
    r.rerender(ficha(V2, { onMudou }));
    expect(srcDaFoto()).toBe(`/api/v1/contacts/${ID}/avatar?v=${encodeURIComponent(V2)}`);
  });

  it("o input de arquivo não disputa o nome do botão 'Enviar imagem'", () => {
    render(ficha(null, { origem: "whatsapp" }));
    expect(screen.getAllByRole("button", { name: "Enviar imagem" })).toHaveLength(1);
    expect(screen.queryByLabelText("Enviar imagem")).toBeNull();
  });
});
