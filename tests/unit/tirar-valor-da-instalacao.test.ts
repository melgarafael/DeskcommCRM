/**
 * O BOTÃO QUE TIRA O VALOR DA TELA DIZ O QUE ACONTECE DEPOIS.
 *
 * `/admin/configuracao` mostra "Usar o do servidor" ou "Apagar" conforme o ambiente
 * também defina a chave. Variável ausente chega como texto vazio (o default do
 * schema): contá-la como valor prometia voltar a algo que não existe, e o campo
 * ficava em branco.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const ambiente = vi.hoisted(() => ({ SUPPORT_EMAIL: "" as string | undefined }));
vi.mock("@/lib/env", () => ({ env: ambiente }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    throw new Error("sem banco neste teste");
  },
}));

import { estadoParaTela } from "@/lib/instalacao/config";

afterEach(() => vi.unstubAllEnvs());

describe("estadoParaTela: o servidor tem outro valor para pôr no lugar?", () => {
  it.each([
    ["vazia, como o schema entrega a variável ausente", "", false],
    ["só com espaço", "  ", false],
    ["ausente", undefined, false],
    ["preenchida", "ajuda@exemplo.com.br", true],
  ])("variável %s", async (_nome, valor, esperado) => {
    vi.stubEnv("SUPPORT_EMAIL", valor);
    ambiente.SUPPORT_EMAIL = valor;
    expect((await estadoParaTela("SUPPORT_EMAIL", false)).temNoServidor).toBe(esperado);
  });
});
