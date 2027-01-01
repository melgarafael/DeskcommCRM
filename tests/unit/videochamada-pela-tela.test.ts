/**
 * A videochamada liga, desliga e troca de endereço pela tela; o `.env` é o piso.
 *
 * O caso que originou: o serviço público do Jitsi caiu e, com o endereço só no
 * `.env`, não havia como tirar o botão da frente dos atendentes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cena = vi.hoisted(() => ({
  linhas: new Map<string, string>() as Map<string, string> | "erro",
  env: "",
  admin: true,
  gravou: true,
  gravado: null as Record<string, string> | null,
  audit: vi.fn(async () => {}),
}));
vi.mock("@/lib/env", () => ({
  env: {
    get JITSI_SERVER_URL() {
      return cena.env;
    },
  },
}));
vi.mock("@/lib/instalacao/config", () => ({
  linhasDaInstalacao: async () => cena.linhas,
  gravarLinhasDaInstalacao: async (linhas: Record<string, string>) => {
    cena.gravado = linhas;
    return cena.gravou;
  },
}));
vi.mock("@/lib/auth/escritaDeAdminOuRecusa", () => ({
  escritaDeAdminOuRecusa: async () =>
    cena.admin ? { ok: true, ctx: { user: { id: "u1" } } } : { ok: false, error: "forbidden" },
}));
vi.mock("@/lib/audit", () => ({ audit: cena.audit }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { updateVideochamada } from "@/app/actions/settings/updateVideochamada";
import {
  esquecerVideochamada,
  servidorDeVideoResponde,
  urlDeVideoParaONavegador,
  videochamadaDaInstalacao,
} from "@/lib/video/servidor";

beforeEach(() => {
  esquecerVideochamada();
  Object.assign(cena, { linhas: new Map(), env: "", admin: true, gravou: true, gravado: null });
  cena.audit.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe("videochamadaDaInstalacao", () => {
  it("sem linha salva, vale o .env", async () => {
    cena.env = "https://video.exemplo.com";
    expect(await videochamadaDaInstalacao()).toEqual({
      ligada: true,
      endereco: "https://video.exemplo.com",
    });
  });

  it("desligada pela tela, o navegador não recebe endereço mesmo com o .env preenchido", async () => {
    cena.env = "https://video.exemplo.com";
    cena.linhas = new Map([["VIDEOCHAMADA", "desligado"]]);
    expect(await urlDeVideoParaONavegador()).toBe("");
    expect((await videochamadaDaInstalacao()).endereco).toBe("https://video.exemplo.com");
  });

  it("o endereço da tela vence o do .env", async () => {
    cena.env = "https://video.exemplo.com";
    cena.linhas = new Map([["JITSI_SERVER_URL", "https://sala.exemplo.com"]]);
    expect(await urlDeVideoParaONavegador()).toBe("https://sala.exemplo.com");
  });

  it("banco fora do ar cai no .env e não fica memorizado", async () => {
    cena.env = "https://video.exemplo.com";
    cena.linhas = "erro";
    expect((await videochamadaDaInstalacao()).ligada).toBe(true);
    cena.linhas = new Map([["VIDEOCHAMADA", "desligado"]]);
    expect((await videochamadaDaInstalacao()).ligada).toBe(false);
  });
});

describe("servidorDeVideoResponde", () => {
  it("pede uma SALA, não a página inicial: na queda, só a sala falhava", async () => {
    const busca = vi.fn(async () => new Response("", { status: 502 }));
    vi.stubGlobal("fetch", busca);
    expect(await servidorDeVideoResponde("https://video.exemplo.com")).toBe(false);
    expect(busca).toHaveBeenCalledWith("https://video.exemplo.com/verificacao", expect.anything());
  });

  it("rede fora é não, sem lançar", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("offline");
    });
    expect(await servidorDeVideoResponde("https://video.exemplo.com")).toBe(false);
  });
});

describe("updateVideochamada", () => {
  it("desligar guarda o endereço e audita", async () => {
    expect(
      await updateVideochamada({ ligada: false, endereco: "https://video.exemplo.com" }),
    ).toEqual({
      ok: true,
    });
    expect(cena.gravado).toEqual({
      VIDEOCHAMADA: "desligado",
      JITSI_SERVER_URL: "https://video.exemplo.com",
    });
    expect(cena.audit).toHaveBeenCalledTimes(1);
  });

  it.each(["javascript:alert(1)", "nada", ""])("recusa ligar com endereço %j", async (endereco) => {
    expect(await updateVideochamada({ ligada: true, endereco })).toEqual({
      ok: false,
      error: "endereco_invalido",
    });
    expect(cena.gravado).toBeNull();
  });

  it("quem não administra a instalação não grava", async () => {
    cena.admin = false;
    expect((await updateVideochamada({ ligada: false, endereco: "" })).ok).toBe(false);
    expect(cena.gravado).toBeNull();
  });

  it("falha de gravação não vira sucesso nem auditoria", async () => {
    cena.gravou = false;
    expect(await updateVideochamada({ ligada: false, endereco: "" })).toEqual({
      ok: false,
      error: "write_failed",
    });
    expect(cena.audit).not.toHaveBeenCalled();
  });
});
