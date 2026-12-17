/**
 * O EDITOR DA REGRA AVISA QUE A CONEXÃO SOCIAL PRECISA DE RESSINCRONIZAR PARA
 * RECEBER COMENTÁRIOS (#6317).
 *
 * A regra do gatilho de comentário não dispara enquanto a assinatura do canal
 * social não pedir `comment.received`. Conexões antigas só passam a pedir
 * depois de "Ressincronizar webhook" em Conexões › Redes sociais. O editor mede
 * a lista de canais (que traz a marca derivada pela rota) e mostra o aviso
 * quando há pelo menos uma conexão social desatualizada; conexão atual não
 * mostra.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

beforeAll(() => {
  const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => undefined;
  proto.releasePointerCapture ??= () => undefined;
  proto.scrollIntoView ??= () => undefined;
});

const h = vi.hoisted(() => ({
  sessoes: [] as Array<Record<string, unknown>>,
  criar: vi.fn(),
  atualizar: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), del: vi.fn() },
}));
vi.mock("@/hooks/webhooks/useAutomationRules", () => ({
  useCreateAutomationRule: () => ({ isPending: false, mutateAsync: h.criar }),
  useUpdateAutomationRule: () => ({ isPending: false, mutateAsync: h.atualizar }),
}));
vi.mock("@/hooks/webhooks/useWebhookSources", () => ({
  useWebhookSources: () => ({ data: { data: [] } }),
  usePipelines: () => ({ data: { data: [] } }),
  usePipelineStages: () => ({ data: undefined }),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  channelLabel: (c: { display_name?: string | null }) => c.display_name ?? "Número sem nome",
  useChannelSessions: () => ({ data: h.sessoes }),
}));

import { RuleEditor } from "@/app/app/webhooks/_components/RuleEditor";
import type { AutomationRuleRow } from "@/hooks/webhooks/useAutomationRules";

const REGRA: AutomationRuleRow = {
  id: "regra-comentario",
  organization_id: "org-1",
  name: "Responde comentário",
  trigger_event: "instagram.comment",
  conditions: [],
  actions: [{ type: "add_tag", config: { tags: ["interessado"] } }],
  trigger_config: { posts: [], palavras: ["QUERO"] },
  is_active: true,
  last_run_at: null,
  run_count: 0,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  last_change_actor_kind: null,
  last_change_at: null,
};

function montar() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <RuleEditor open onOpenChange={vi.fn()} rule={REGRA} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  h.sessoes = [];
});

describe("aviso de ressincronizar no editor da regra de comentário", () => {
  it("conexão social com a assinatura antiga mostra o aviso", async () => {
    h.sessoes = [
      {
        id: "ch-1",
        display_name: "Instagram · marca",
        phone_number: null,
        status: "WORKING",
        status_reason: null,
        last_health_check_at: null,
        last_status_change_at: null,
        daily_message_limit: 100,
        is_warmup_complete: null,
        webhook_social_desatualizado: true,
        created_at: "2026-01-01T00:00:00Z",
      },
    ];
    montar();
    expect(
      await screen.findByText("Ressincronize o webhook para receber comentários."),
    ).toBeInTheDocument();
  });

  it("conexão social com a assinatura atual não mostra o aviso", async () => {
    h.sessoes = [
      {
        id: "ch-2",
        display_name: "Instagram · marca",
        phone_number: null,
        status: "WORKING",
        status_reason: null,
        last_health_check_at: null,
        last_status_change_at: null,
        daily_message_limit: 100,
        is_warmup_complete: null,
        webhook_social_desatualizado: false,
        created_at: "2026-01-01T00:00:00Z",
      },
    ];
    montar();
    expect(screen.getByText("Palavras-chave")).toBeInTheDocument();
    expect(
      screen.queryByText("Ressincronize o webhook para receber comentários."),
    ).toBeNull();
  });
});
