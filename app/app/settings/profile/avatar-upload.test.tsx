import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { updateProfile } from "@/app/actions/settings/updateProfile";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { ProfileForm } from "./_form";

/**
 * A TELA DO PERFIL COM A FOTO POR ARQUIVO (issue #6002).
 *
 * O que estes casos prendem, e o que reprova se alguém tirar:
 *
 *  1. o botão «Enviar foto» EXISTE — a issue nasce de ele não existir;
 *  2. escolher um arquivo CHAMA a rota (POST multipart) e mostra a URL
 *     devolvida no próprio campo — é a prova de que a tela usa o caminho novo
 *     e não volta a depender de um link externo;
 *  3. a RECUSA da rota aparece na tela com a frase do código nomeado — um
 *     arquivo grande demais não pode virar "erro inesperado" em silêncio.
 */

vi.mock("@/app/actions/settings/updateProfile", () => ({
  updateProfile: vi.fn(async () => ({ ok: true })),
}));

// O componente chama `router.refresh()` depois do upload (o menu do topo lê o
// usuário do layout do servidor). Fora do App Router, o hook real lança.
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const URL_DEVOLVIDA = "/api/v1/profile/avatar/11111111-1111-4111-8111-111111111111.22222222-2222-4222-8222-222222222222";

function renderForm(locale: "pt-BR" | "es" = "pt-BR", avatar: string | null = null) {
  return render(
    <IdiomaProvider locale={locale}>
      <ProfileForm
        email="dona@empresa.com"
        initialFullName="Dona da Empresa"
        initialAvatarUrl={avatar}
        initialLocale={locale}
        initialTimezone="America/Sao_Paulo"
      />
    </IdiomaProvider>,
  );
}

function arquivoPng(): File {
  return new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "foto.png", { type: "image/png" });
}

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.mocked(updateProfile).mockClear();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("alert", vi.fn());
});

describe("Profile saves and immediate photo changes", () => {
  it("omits an untouched URL so an older tab cannot overwrite a replacement", async () => {
    renderForm("pt-BR", URL_DEVOLVIDA);
    fireEvent.change(screen.getByLabelText("Nome completo"), { target: { value: "Alex" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(updateProfile).toHaveBeenCalledOnce());
    const patch = vi.mocked(updateProfile).mock.calls[0]![0];
    expect(patch.full_name).toBe("Alex");
    expect(patch).not.toHaveProperty("avatar_url");
  });

  it.each(["https://example.test/avatar.jpg", ""])("persists a manual URL edit to %j once", async (url) => {
    renderForm("pt-BR", URL_DEVOLVIDA);
    fireEvent.change(screen.getByLabelText("Avatar URL"), { target: { value: url } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(updateProfile).toHaveBeenCalledWith(expect.objectContaining({ avatar_url: url || null })),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(updateProfile).toHaveBeenCalledTimes(2));
    expect(vi.mocked(updateProfile).mock.calls[1]![0]).not.toHaveProperty("avatar_url");
  });

  it.each(["POST", "DELETE"])("waits for the photo %s before saving a name", async (method) => {
    let finish!: () => void;
    const done = new Promise<void>((resolve) => { finish = resolve; });
    const url = method === "POST" ? URL_DEVOLVIDA : null;
    fetchMock.mockImplementationOnce(async () => {
      await done;
      return { ok: true, json: async () => ({ data: { avatar_url: url } }) };
    });
    renderForm("pt-BR", method === "POST" ? null : URL_DEVOLVIDA);
    if (method === "POST") {
      fireEvent.change(screen.getByLabelText("Foto do perfil"), { target: { files: [arquivoPng()] } });
    } else {
      fireEvent.click(screen.getByRole("button", { name: "Remover foto" }));
    }
    fireEvent.change(screen.getByLabelText("Nome completo"), { target: { value: "Alex" } });
    const save = screen.getByRole("button", { name: "Salvar" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.submit(save.form!);
    expect(updateProfile).not.toHaveBeenCalled();
    finish();
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(updateProfile).toHaveBeenCalledOnce());
    const patch = vi.mocked(updateProfile).mock.calls[0]![0];
    expect(patch.full_name).toBe("Alex");
    expect(patch).not.toHaveProperty("avatar_url");
  });
});

describe("ProfileForm — foto por upload", () => {
  it("tem o botão «Enviar foto» e um seletor de arquivo acessível", () => {
    renderForm();
    expect(screen.getByRole("button", { name: "Enviar foto" })).toBeTruthy();
    // O input é `sr-only` (o botão abre o seletor), mas continua rotulado.
    const seletor = screen.getByLabelText("Foto do perfil") as HTMLInputElement;
    expect(seletor.type).toBe("file");
    expect(seletor.accept).toBe("image/png,image/jpeg,image/webp");
  });

  it("escolher um arquivo chama a rota (POST) e mostra a URL devolvida", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ data: { avatar_url: URL_DEVOLVIDA } }),
    });
    renderForm();

    fireEvent.change(screen.getByLabelText("Foto do perfil"), {
      target: { files: [arquivoPng()] },
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/v1/profile/avatar");
    expect((init as RequestInit).method).toBe("POST");
    expect(((init as RequestInit).body as FormData).get("file")).toBeInstanceOf(File);

    // The upload has already saved this URL. Show it in the field.
    await waitFor(() =>
      expect((screen.getByLabelText("Avatar URL") as HTMLInputElement).value).toBe(URL_DEVOLVIDA),
    );
  });

  it("mostra a frase do código quando a rota recusa por tamanho", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      json: async () => ({
        error: { code: "payload_too_large", message: "A foto precisa ter até 2 MB." },
      }),
    });
    renderForm();

    fireEvent.change(screen.getByLabelText("Foto do perfil"), {
      target: { files: [arquivoPng()] },
    });

    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toBe("A foto precisa ter até 2 MB.");
  });

  it("mostra a frase do código quando a rota recusa por formato", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      json: async () => ({ error: { code: "unsupported_media_type", message: "…" } }),
    });
    renderForm();

    fireEvent.change(screen.getByLabelText("Foto do perfil"), {
      target: { files: [arquivoPng()] },
    });

    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toBe("A foto precisa ser PNG, JPG ou WebP.");
  });

  it("recusa o arquivo grande no NAVEGADOR, sem chamar a rota", async () => {
    renderForm();
    const grande = new File([new Uint8Array(2 * 1024 * 1024 + 1)], "grande.png", {
      type: "image/png",
    });

    fireEvent.change(screen.getByLabelText("Foto do perfil"), {
      target: { files: [grande] },
    });

    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toBe("A foto precisa ter até 2 MB.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("em espanhol, o botão e a recusa saem no idioma da tela", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      json: async () => ({ error: { code: "payload_too_large", message: "…" } }),
    });
    renderForm("es");

    expect(screen.getByRole("button", { name: "Subir foto" })).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Foto de perfil"), {
      target: { files: [arquivoPng()] },
    });

    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toBe("La foto debe pesar como máximo 2 MB.");
  });
});
