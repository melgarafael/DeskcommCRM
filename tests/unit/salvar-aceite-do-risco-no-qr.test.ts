import { beforeEach, expect, it, vi } from "vitest";

import type { SupabaseClient } from "@supabase/supabase-js";

const h = vi.hoisted(() => ({
  escrita: vi.fn(),
  gravar: vi.fn(),
  admin: vi.fn(),
  audit: vi.fn(),
  revalidate: vi.fn(),
}));

vi.mock("@/lib/auth/escritaDeAdminOuRecusa", () => ({
  escritaDeAdminOuRecusa: h.escrita,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: h.admin }));
vi.mock("@/lib/instalacao/config", () => ({ gravarPelaTela: h.gravar }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("next/cache", () => ({ revalidatePath: h.revalidate }));

import { salvarAceiteDoRiscoNoQr } from "@/app/actions/settings/salvarAceiteDoRiscoNoQr";
import {
  CHAVE_EXIGIR_ACEITE_DO_RISCO_NO_QR,
  CHAVE_TEXTO_ACEITE_DO_RISCO_NO_QR,
  TEXTO_PADRAO_ACEITE_DO_RISCO_NO_QR,
} from "@/lib/instalacao/aceite-do-risco-no-qr";
import {
  hashDoTextoDoAceite,
  lerConfiguracaoDoAceiteDoRiscoNoQr,
} from "@/lib/instalacao/aceite-do-risco-no-qr-servidor";

let linhas: Array<{ chave: string; valor: string }>;

function adminDeMentira() {
  return {
    from(tabela: string) {
      const filtros: Array<(linha: { chave: string; valor: string }) => boolean> = [];
      const q = {
        select() {
          return q;
        },
        in(coluna: "chave", valores: string[]) {
          filtros.push((linha) => linha[coluna] !== undefined && valores.includes(linha[coluna]));
          return q;
        },
        then(
          resolver: (valor: { data: unknown; error: null }) => unknown,
          rejeitar?: (erro: unknown) => unknown,
        ) {
          const dados =
            tabela === "platform_config" ? linhas.filter((l) => filtros.every((f) => f(l))) : [];
          return Promise.resolve({ data: dados, error: null }).then(resolver, rejeitar);
        },
      };
      return q;
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  linhas = [];
  h.admin.mockImplementation(adminDeMentira);
  h.escrita.mockResolvedValue({ ok: true, ctx: { user: { id: "platform-admin" } } });
  h.gravar.mockImplementation(async (chave: string, valor: string) => {
    const existente = linhas.find((linha) => linha.chave === chave);
    if (existente) existente.valor = valor;
    else linhas.push({ chave, valor });
    return { ok: true };
  });
  h.audit.mockResolvedValue(undefined);
});

it("sem linha em platform_config, a opção nasce desligada com o texto padrão", async () => {
  const config = await lerConfiguracaoDoAceiteDoRiscoNoQr(
    adminDeMentira() as unknown as SupabaseClient,
  );
  expect(config).toEqual({
    exigir: false,
    texto: TEXTO_PADRAO_ACEITE_DO_RISCO_NO_QR,
    textoHash: hashDoTextoDoAceite(TEXTO_PADRAO_ACEITE_DO_RISCO_NO_QR),
    lida: true,
  });
});

it("salva texto e interruptor desligado por padrão, audita sem guardar o texto e revalida a tela", async () => {
  const resposta = await salvarAceiteDoRiscoNoQr({ exigir: false, texto: "  Aviso editado  " });

  expect(resposta).toMatchObject({ ok: true, estado: { exigir: false, texto: "Aviso editado" } });
  expect(h.gravar).toHaveBeenNthCalledWith(
    1,
    CHAVE_TEXTO_ACEITE_DO_RISCO_NO_QR,
    "Aviso editado",
    { ehSegredo: false, ator: "platform-admin" },
  );
  expect(h.gravar).toHaveBeenNthCalledWith(
    2,
    CHAVE_EXIGIR_ACEITE_DO_RISCO_NO_QR,
    "desligado",
    { ehSegredo: false, ator: "platform-admin" },
  );
  const entrada = h.audit.mock.calls[0]?.[0] as Record<string, unknown>;
  expect(entrada).toMatchObject({
    action: "platform.config_changed",
    actorUserId: "platform-admin",
    actingAsPlatformAdmin: true,
    resourceType: "platform_config",
    metadata: {
      chave: CHAVE_EXIGIR_ACEITE_DO_RISCO_NO_QR,
      chaves: [CHAVE_EXIGIR_ACEITE_DO_RISCO_NO_QR, CHAVE_TEXTO_ACEITE_DO_RISCO_NO_QR],
      exigir: false,
      texto_hash: hashDoTextoDoAceite("Aviso editado"),
    },
  });
  expect(JSON.stringify(entrada)).not.toContain("Aviso editado");
  expect(h.revalidate).toHaveBeenCalledWith("/admin/sistema");
});

it("liga a exigência e publica o texto na mesma gravação", async () => {
  const resposta = await salvarAceiteDoRiscoNoQr({ exigir: true, texto: "Risco aceito." });

  expect(resposta).toMatchObject({ ok: true, estado: { exigir: true, texto: "Risco aceito." } });
  expect(h.gravar).toHaveBeenNthCalledWith(
    2,
    CHAVE_EXIGIR_ACEITE_DO_RISCO_NO_QR,
    "ligado",
    { ehSegredo: false, ator: "platform-admin" },
  );
});

it("recusa texto em branco antes de gravar qualquer chave", async () => {
  const resposta = await salvarAceiteDoRiscoNoQr({ exigir: true, texto: "   " });
  expect(resposta).toEqual({ ok: false, error: "invalid_input" });
  expect(h.gravar).not.toHaveBeenCalled();
  expect(h.audit).not.toHaveBeenCalled();
});

it("devolve a recusa de escrita da plataforma sem tocar no banco", async () => {
  h.escrita.mockResolvedValue({ ok: false, error: "forbidden_scope" });
  const resposta = await salvarAceiteDoRiscoNoQr({ exigir: true, texto: "Risco aceito." });
  expect(resposta).toEqual({ ok: false, error: "forbidden_scope" });
  expect(h.gravar).not.toHaveBeenCalled();
});

it("se o interruptor falhar, restaura o texto anterior e não audita meia mudança", async () => {
  linhas = [
    { chave: CHAVE_EXIGIR_ACEITE_DO_RISCO_NO_QR, valor: "desligado" },
    { chave: CHAVE_TEXTO_ACEITE_DO_RISCO_NO_QR, valor: "Texto anterior" },
  ];
  h.gravar
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: false, motivo: "sem_chave_de_cifra" })
    .mockResolvedValueOnce({ ok: true });

  const resposta = await salvarAceiteDoRiscoNoQr({ exigir: true, texto: "Texto novo" });

  expect(resposta).toEqual({ ok: false, error: "write_failed" });
  expect(h.gravar).toHaveBeenNthCalledWith(
    3,
    CHAVE_TEXTO_ACEITE_DO_RISCO_NO_QR,
    "Texto anterior",
    { ehSegredo: false, ator: "platform-admin" },
  );
  expect(h.audit).not.toHaveBeenCalled();
  expect(h.revalidate).not.toHaveBeenCalled();
});
