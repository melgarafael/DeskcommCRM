import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type * as ModuloDeAuth from "@/hooks/auth/AuthProvider";

import { DEFAULT_CHANNEL_PROVIDER } from "@/lib/channels/capabilities";
import type { OperacaoDoDia } from "@/lib/operacao/tipos";

import { SecoesDaOperacao } from "./SecoesDaOperacao";

const papel = vi.hoisted(() => ({ atual: "admin" }));
vi.mock("@/hooks/auth/AuthProvider", async (original) => ({
  ...(await original<typeof ModuloDeAuth>()),
  useAuth: () => ({ user: { is_platform_admin: false }, activeOrg: { role: papel.atual } }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));

const SEM_CONVERSAS = { whatsapp: 0, instagram: 0, outros: 0, total: 0 };
const OPERACAO: OperacaoDoDia = {
  versao: 1,
  dia: "2026-12-24",
  fuso: "UTC",
  inicio: "2026-12-24T00:00:00.000Z",
  fim: "2026-12-25T00:00:00.000Z",
  lido_em: "2026-12-24T12:00:00.000Z",
  tags: { produto: "produto", projeto: "projeto", reclamacao: "reclamacao", urgente: "urgente" },
  contadores: { novas: SEM_CONVERSAS, com_entrada: SEM_CONVERSAS },
  aguardando: [],
  projetos: [],
  reclamacoes: [],
  produtos: [],
  funil: { ganhos: [], perdidos: [], em_proposta: [], mudaram_de_etapa: 0 },
  falhas: {
    mensagens: [],
    execucoes_da_ia: [],
    canais: [
      {
        channel_session_id: "canal-1",
        numero: "Vendas SP",
        provedor: DEFAULT_CHANNEL_PROVIDER,
        status: "FAILED",
        motivo: null,
        desde: null,
      },
    ],
    avisos: [],
  },
  truncado: [],
};

it("o administrador abre Conexões pelo número fora do ar", () => {
  papel.atual = "admin";
  render(<SecoesDaOperacao operacao={OPERACAO} referencia={OPERACAO.lido_em} />);
  expect(screen.getByRole("link", { name: "Vendas SP" })).toHaveAttribute("href", "/app/connections");
});

it.each(["viewer", "agent", "manager"])("%s lê o número fora do ar, sem o link", (role) => {
  papel.atual = role;
  render(<SecoesDaOperacao operacao={OPERACAO} referencia={OPERACAO.lido_em} />);
  expect(screen.getByText(/Vendas SP/)).toBeVisible();
  expect(screen.queryByRole("link", { name: "Vendas SP" })).toBeNull();
});
