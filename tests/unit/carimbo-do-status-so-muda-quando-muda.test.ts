import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

import { avisoDaConexao } from "@/lib/channels/health";
import { limitesDoStartingPreso, startingPresoHa } from "@/lib/channels/starting-preso";
import { dispatchWahaEvent, type WahaEnvelope } from "@/lib/waha/ingest";

/**
 * `last_status_change_at` É O RELÓGIO DO STATUS — e o webhook o zerava a cada
 * evento, não a cada mudança de status (#5522).
 *
 * ─── A corrente quebrada ────────────────────────────────────────────────────
 *
 * `handleSessionStatus` montava o UPDATE com `last_status_change_at: now` em
 * TODO `session.status`/`state.change`. Num laço de reconexão do WAHA saíram
 * ~180 `STARTING` em 1h35: a idade do status nunca passava de poucos segundos.
 * Quem lê essa idade é o aviso de `STARTING` preso (`lib/channels/health.ts`) e
 * o restart automático (`session-reconciler.ts`), ambos com o prazo de
 * `PRAZO_STARTING_MS` (5 min) de `lib/channels/starting-preso.ts`. Com o
 * carimbo sempre fresco, o prazo nunca vencia: a sessão ficava dias presa em
 * `STARTING` sem aviso e sem restart.
 *
 * ─── O que estes casos prendem ──────────────────────────────────────────────
 *
 * Que dois `STARTING` seguidos NÃO movam o carimbo (o defeito da issue), e que
 * com o carimbo parado a idade passe do prazo e a regra de saúde devolva o
 * aviso; que a transição real `STARTING` → `WORKING` mova o carimbo; e que a
 * PRIMEIRA `session.status` numa linha com `status` nulo carimbe. Em todos, o
 * `status` continua sendo gravado — o espelho não pode congelar.
 *
 * O evento entra por `dispatchWahaEvent`, o mesmo roteador que a rota do
 * webhook chama, e a sessão é relida do "banco" a cada evento — o que a rota faz
 * quando a memória de 30 s (`lib/waha/sessao-do-webhook.ts`) expira. Aqui não há
 * memória: o que se mede é o caminho com a linha fresca, o único que o teste
 * consegue controlar — e a janela de 30 s só ATRASA o carimbo, não o esconde.
 */

interface Escrita {
  tabela: string;
  op: string;
  payload?: unknown;
}
const escritas: Escrita[] = [];

/** A linha de `channel_sessions`; as escritas do caminho são aplicadas nela. */
const linha: Record<string, unknown> = {
  id: "sess-1",
  organization_id: "org-1",
  status: "STARTING",
  last_status_change_at: null as string | null,
  warmup_started_at: null,
  warmup_completed_at: null,
  display_name: "Vendas",
  phone_number: "5511999999999",
};

const CARIMBO_ANTIGO = new Date(Date.now() - 7 * 60_000).toISOString();

function reiniciar(status: string | null, carimbo: string | null): void {
  escritas.length = 0;
  linha.status = status;
  linha.last_status_change_at = carimbo;
  linha.warmup_started_at = null;
  linha.warmup_completed_at = null;
  linha.is_warmup_complete = linha.warmup_completed_at !== null;
}

function chain(tabela: string, op: string, payload?: unknown): Record<string, unknown> {
  escritas.push({ tabela, op, payload });
  if (tabela === "channel_sessions" && op === "update" && payload && typeof payload === "object") {
    Object.assign(linha, payload);
    linha.is_warmup_complete = linha.warmup_completed_at !== null;
  }
  const proxy: Record<string, unknown> = new Proxy(
    {},
    {
      get(_alvo, prop) {
        if (prop === "maybeSingle")
          return async () => ({ data: { ...linha, escalated_status: null }, error: null });
        if (prop === "then")
          return (ok: (v: unknown) => unknown) => ok({ data: null, error: null });
        return () => proxy;
      },
    },
  );
  return proxy;
}

const admin = {
  from: (tabela: string) => ({
    select: () => chain(tabela, "select"),
    update: (payload: unknown) => chain(tabela, "update", payload),
    insert: (payload: unknown) => chain(tabela, "insert", payload),
    upsert: (payload: unknown) => chain(tabela, "upsert", payload),
  }),
  rpc: async () => ({ data: null, error: null }),
} as never;

/** A sessão COMO A ROTA LÊ — do banco, não o objeto que o evento anterior gravou. */
function sessaoDaRota(): never {
  return { ...linha } as never;
}

function envelope(status: string): WahaEnvelope {
  return { event: "session.status", session: "default", payload: { status } };
}

async function despacha(status: string): Promise<void> {
  // O caminho de produção já gravou; o próximo evento lê esta linha atualizada.
  await dispatchWahaEvent(admin, sessaoDaRota(), envelope(status), `req-${status}`);
}

function updatesDeChannelSessions(): Array<Record<string, unknown>> {
  return escritas
    .filter((e) => e.tabela === "channel_sessions" && e.op === "update")
    .map((e) => e.payload as Record<string, unknown>);
}

describe("o carimbo de last_status_change_at só muda quando o status muda (#5522)", () => {
  it("dois STARTING seguidos não movem o carimbo — e o vigia enxerga a sessão presa", async () => {
    reiniciar("STARTING", CARIMBO_ANTIGO);

    await despacha("STARTING");
    await despacha("STARTING");

    expect(
      linha.last_status_change_at,
      "o segundo STARTING reescreveu o carimbo: num laço de reconexão do WAHA a " +
        "idade nunca passa do prazo e o vigia de STARTING preso não dispara (#5522)",
    ).toBe(CARIMBO_ANTIGO);
    expect(linha.status, "o espelho do status deixou de ser gravado").toBe("STARTING");

    // O status continua indo em TODO UPDATE; só o carimbo é condicional.
    const updates = updatesDeChannelSessions();
    expect(updates).toHaveLength(2);
    for (const update of updates) {
      expect(update.status, "um UPDATE saiu sem o status — o espelho congelaria").toBe("STARTING");
      expect(
        "last_status_change_at" in update,
        "carimbou de novo um status que não mudou",
      ).toBe(false);
    }

    // O efeito chega a quem decide: com o carimbo parado, a idade vence o prazo
    // e a regra de saúde devolve o aviso de STARTING preso.
    const { prazoMs } = limitesDoStartingPreso();
    const idadeEmMs = Date.now() - Date.parse(String(linha.last_status_change_at));
    expect(
      startingPresoHa(idadeEmMs, prazoMs),
      "a idade do carimbo não passou do prazo: o vigia continuaria cego",
    ).toBe(true);

    const aviso = avisoDaConexao(
      {
        reachable: true,
        status: "STARTING",
        detail: null,
        segundosNoStatus: idadeEmMs / 1000,
      },
      "Vendas",
    );
    expect(
      aviso?.episodio,
      "a regra de saúde não abriu o aviso de STARTING preso com a idade vencida",
    ).toBe("STARTING_PRESO");
  });

  it("STARTING → WORKING move o carimbo para o segundo evento", async () => {
    reiniciar("STARTING", CARIMBO_ANTIGO);

    await despacha("STARTING");
    expect(linha.last_status_change_at, "o STARTING repetido já tinha movido o carimbo").toBe(
      CARIMBO_ANTIGO,
    );

    const antesDoWorking = Date.now();
    await despacha("WORKING");

    expect(linha.status, "o status real não foi gravado").toBe("WORKING");
    expect(
      linha.last_status_change_at,
      "a transição real de status não moveu o carimbo",
    ).not.toBe(CARIMBO_ANTIGO);
    expect(
      Date.parse(String(linha.last_status_change_at)),
      "o carimbo da transição não é o instante do segundo evento",
    ).toBeGreaterThanOrEqual(antesDoWorking);

    const updates = updatesDeChannelSessions();
    expect(updates[0], "o STARTING inicial carimbou sem mudança").not.toHaveProperty(
      "last_status_change_at",
    );
    expect(updates[1], "a transição para WORKING não levou o carimbo").toHaveProperty(
      "last_status_change_at",
    );
    expect(updates[1]?.status, "a transição não gravou o status novo").toBe("WORKING");
  });

  it("a primeira session.status numa linha com status nulo carimba", async () => {
    reiniciar(null, null);

    await despacha("STARTING");

    expect(linha.status, "o primeiro status não foi gravado").toBe("STARTING");
    expect(
      linha.last_status_change_at,
      "a primeira transição (status nulo → STARTING) não carimbou",
    ).toEqual(expect.any(String));

    const [update] = updatesDeChannelSessions();
    expect(update?.status).toBe("STARTING");
    expect(update, "o primeiro carimbo não foi para o UPDATE").toHaveProperty(
      "last_status_change_at",
    );
  });
});
