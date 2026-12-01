// app/app/campaigns/[id]/_client.test.tsx
/**
 * O DETALHE DE UMA CAMPANHA DE E-MAIL ABRE (#5440).
 *
 * Campanha de e-mail não tem número: `campaigns.channel_session_id` é nulo
 * (baseline, `campaigns_numero_ou_email_check`). O nome do número da frase do
 * modo de teste (#5386) era calculado em toda pintura com `.slice` no id, e o
 * nulo derrubava a tela inteira com TypeError.
 *
 * O mesmo nulo entrava no pool de números do card de Progresso (#5421) como se
 * fosse um número: um item sem rótulo, cujo `.slice` estourava. O pool é feito
 * só dos ids que existem, e uma campanha sem número não acusa "nenhum número
 * conectado" — ela não usa número nenhum.
 */
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Metricas } from "@/hooks/campanhas/useCampanhas";

import { DetalheDaCampanha } from "./_client";

const estado = vi.hoisted(() => ({
  status: "ready" as string,
  metricas: undefined as unknown,
}));

const campanha = vi.hoisted(() => ({
  data: {
    id: "c1",
    name: "Newsletter de novembro",
    status: "ready",
    channel_session_id: null as string | null,
    channel_session_ids: [] as string[],
    snapshot_total: 3,
    snapshot_eligible: 3,
    snapshot_excluded: 0,
    scheduled_at: null,
    started_at: null,
    completed_at: null,
    cancelled_at: null,
    created_at: "2026-11-30T00:00:00Z",
    created_by: null,
    message_mode: "text",
    description: null,
    message_body: "Oi {{nome}}",
    email_subject: "Novidades do mês",
    base_legal: "consent",
    lia_ref: null,
    audience_filter: {},
    content_version: 1,
    prepared_at: null,
    paused_at: null,
    failure_code: null,
    intervalo_segundos: null,
    janela_inicio_hora: null,
    janela_fim_hora: null,
    teto_diario: null,
    teto_horario: null,
    modo_de_teste: null,
  },
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/campanhas/useCampanhas", () => ({
  useCampanha: () => ({
    data: { ...campanha.data, status: estado.status },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useMetricasDaCampanha: () => ({ data: estado.metricas }),
  useDestinatarios: () => ({ data: { pages: [] }, isLoading: false, hasNextPage: false }),
  useAcaoDeCampanha: () => ({ mutate: vi.fn(), isPending: false }),
  useEditarCampanha: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useModelosDaCampanha: () => ({ data: undefined, isLoading: false }),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: [], isLoading: false }),
  channelLabel: (c: { display_name?: string | null }) => c.display_name ?? "Número sem nome",
}));
vi.mock("@/hooks/campanhas/useDestinoDaCampanha", () => ({
  useFunis: () => ({ data: [], isLoading: false }),
  useEtapas: () => ({ data: [], isLoading: false }),
  useAgentesPublicados: () => ({ data: [], isLoading: false }),
}));
vi.mock("@/hooks/contacts/useContactList", () => ({
  useContactList: () => ({ data: { pages: [] }, isLoading: false }),
}));

/** Fila parada e NADA enviado — o estado em que o card de Progresso acusa. */
const PARADA: Metricas = {
  contagem: {
    total: 8,
    elegiveis: 8,
    excluidos: 0,
    pendentes: 8,
    naFila: 8,
    enviando: 0,
    enviados: 0,
    entregues: 0,
    lidos: 0,
    responderam: 0,
    falharam: 0,
    cancelados: 0,
    optOut: 0,
  },
  taxas: { entrega: null, leitura: null, resposta: null, falha: null, optOut: null },
  progresso: 0,
  parcial: false,
};

afterEach(() => {
  estado.status = "ready";
  estado.metricas = undefined;
});

describe("detalhe da campanha de e-mail (sem número)", () => {
  it("abre e mostra a campanha, sem derrubar a tela", () => {
    render(<DetalheDaCampanha id="c1" />);
    expect(screen.getByText("Newsletter de novembro")).toBeInTheDocument();
    expect(screen.getByText(/Novidades do mês/)).toBeInTheDocument();
  });

  /**
   * O pool de números NÃO ganha um item para o `channel_session_id` nulo: a
   * campanha de e-mail não tem número, então não há "número caído" a acusar —
   * dizer "nenhum número conectado" seria inventar um problema que não existe.
   */
  it("em andamento e sem número, não acusa 'nenhum número conectado'", () => {
    estado.status = "running";
    estado.metricas = PARADA;

    render(<DetalheDaCampanha id="c1" />);

    expect(screen.getByText("Newsletter de novembro")).toBeInTheDocument();
    expect(screen.getByText("Progresso")).toBeInTheDocument();
    expect(screen.queryByTestId("o-que-segura")).toBeNull();
  });
});
