/**
 * #5891/#5958 — o `session.status` do webhook, pelo caminho REAL
 * (`dispatchWahaEvent` → `handleSessionStatus` → `sincronizarSaudeDaConexao`).
 *
 * O WAHA manda `session.status WORKING` a cada reconexão, quase sempre sem
 * `reachoutTimelock`/`messageCapping`. Esse evento não mediu a restrição, então
 * não pode fechar o aviso que a sonda ou o envio abriram — e só consegue não
 * fechar se o handler LER o `status_reason` gravado e o passar adiante. O teste
 * de `numero-de-pe-com-defeito` injetava `status_reason` à mão e não pegava a
 * leitura faltando.
 */
import { beforeEach, describe, expect, it } from "vitest";

const ops: { tabela: string; op: string }[] = [];
let statusReasonGravado: string | null = null;

function cadeia(tabela: string, op: string): Record<string, unknown> {
  ops.push({ tabela, op });
  const proxy: Record<string, unknown> = new Proxy(
    {},
    {
      get(_alvo, prop) {
        if (prop === "maybeSingle")
          return async () => ({
            data:
              tabela === "channel_sessions"
                ? { display_name: "Vendas", phone_number: "5511999999999", status_reason: statusReasonGravado }
                : { escalated_status: "envio_restrito_463" },
            error: null,
          });
        if (prop === "then") return (ok: (v: unknown) => unknown) => ok({ data: [], error: null });
        return () => proxy;
      },
    },
  ) as Record<string, unknown>;
  return proxy;
}

const admin = {
  from: (t: string) => ({
    select: () => cadeia(t, "select"),
    insert: () => cadeia(t, "insert"),
    update: () => cadeia(t, "update"),
    upsert: () => cadeia(t, "upsert"),
  }),
} as never;

async function reconectarSemOsCampos() {
  const { dispatchWahaEvent } = await import("@/lib/waha/ingest");
  await dispatchWahaEvent(
    admin,
    {
      id: "sess-1",
      organization_id: "org-1",
      status: "WORKING",
      is_warmup_complete: true,
      warmup_started_at: null,
    } as never,
    { event: "session.status", payload: { status: "WORKING" } },
    "req-1",
  );
  return ops.find((o) => o.tabela === "agent_inbox_items" && o.op === "update");
}

describe("session.status WORKING sem os campos da restrição (webhook real)", () => {
  beforeEach(() => {
    ops.length = 0;
  });

  it("NÃO fecha o aviso quando o número está gravado como restrito", async () => {
    statusReasonGravado = "envio_restrito_463";
    expect(await reconectarSemOsCampos(), "o webhook fechou o aviso sem medir a restrição").toBeUndefined();
  });

  it("controle: sem defeito gravado, o mesmo evento fecha o episódio normalmente", async () => {
    statusReasonGravado = null;
    expect(await reconectarSemOsCampos(), "a volta ao WORKING deixou de fechar o episódio").toBeDefined();
  });
});
