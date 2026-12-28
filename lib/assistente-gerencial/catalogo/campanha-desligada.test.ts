// @vitest-environment node
import { it, vi, expect } from "vitest";
import { prepararCadastro } from "./cadastro-comercial";
import type { ContextoPlano } from "./preparar-plano";
import { POST } from "@/app/api/v1/campaigns/preview/route";
vi.mock("@/app/api/v1/campaigns/preview/route", () => ({ POST: vi.fn() }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn(async () => false) }));
vi.mock("./preparar-plano", () => ({ acesso: vi.fn(), Impedimento: class extends Error {} }));
it("não oferece a revisão de campanha por e-mail quando o módulo está desligado", async () => {
  await expect(
    prepararCadastro({ db: {} } as ContextoPlano, {
      tipo: "campanha",
      nome: "Campanha",
      mensagem: "Mostra",
      canal: "email",
      assunto: "Convite",
      conexao: null,
      incluir_etiquetas: ["Assinante"],
      excluir_etiquetas: [],
      base_legal: "consent",
      referencia_lia: null,
    }),
  ).rejects.toThrow(/desligada/);
  expect(POST).not.toHaveBeenCalled();
});
