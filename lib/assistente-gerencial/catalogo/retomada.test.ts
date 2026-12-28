// @vitest-environment node
import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { requireRole } from "@/lib/auth/require-role";
import { POST as retomar } from "@/app/api/v1/ai/followups/enrollments/[id]/resume/route";
import { conferirRetomada, executarRetomada, proporRetomada } from "./retomada";
import type { Passo } from "./plano";
import type { ContextoPlano } from "./preparar-plano";
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 1).toString("base64") } }));
vi.mock("@/app/api/v1/ai/followups/enrollments/[id]/resume/route", () => ({ POST: vi.fn() }));
const id = randomUUID(),
  contato = randomUUID(),
  org = randomUUID(),
  usuario = randomUUID(),
  conversa = randomUUID();
const data = "2026-12-14T14:00:00.000Z";
function prepara() {
  const d = {
    id,
    contact_id: contato,
    contato: { name: "Ana" },
    fluxo: { name: "Retorno" },
    status: "paused_manual",
    updated_at: data,
    next_eval_at: null as string | null,
  };
  const marca = randomUUID();
  const filtros = vi.fn();
  const eventos = { id: marca, payload: { prior_status: "waiting_reply", restante_ms: 7200000 } };
  let recibo: unknown = null;
  const db = {
    from: (t: string) => {
      const q = {
        select: () => q,
        eq: (campo: string, valor: unknown) => {
          filtros(t, campo, valor);
          return q;
        },
        order: () => q,
        limit: async () => ({ data: [eventos], error: null }),
        maybeSingle: () => q,
        throwOnError: async () => ({
          data:
            t === "conversations"
              ? { contact_id: contato }
              : t === "followup_enrollments"
                ? d
                : recibo,
        }),
      };
      return q;
    },
  };
  const c = { org, usuario, db, requestId: randomUUID() } as unknown as ContextoPlano;
  const propor = async () =>
    (await proporRetomada(c, "/app/inbox", conversa, id)).dados.passos[0] as Extract<
      Passo,
      { tipo: "retomada" }
    >;
  return {
    c,
    d,
    propor,
    filtros,
    marca,
    registrar: (r: unknown) => {
      recibo = r;
    },
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: org },
    user: { id: usuario },
  } as never);
});
it("revisa a pausa e o efeito sem executar e vincula a confirmação ao dossiê e à pessoa", async () => {
  const { propor, c, d, filtros, marca, registrar } = prepara();
  const p = await propor();
  expect(p).toMatchObject({
    id,
    contatoId: contato,
    conversa,
    pessoa: "Ana",
    nome: "Retorno",
    pausa: marca,
    esperaMs: 7200000,
  });
  expect(retomar).not.toHaveBeenCalled();
  expect(filtros).toHaveBeenCalledWith("followup_enrollments", "contato.is_personal", false);
  expect(filtros).toHaveBeenCalledWith("followup_enrollments", "conversation_id", conversa);
  vi.mocked(retomar).mockResolvedValue(new Response());
  await executarRetomada(c, p, "http://localhost", async () => {});
  expect(retomar).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      revisao: expect.objectContaining({
        org,
        usuario,
        pausa: marca,
        atualizadoEm: data,
        operacao: p.operacao,
      }),
    }),
  );
  d.status = "waiting_reply";
  d.next_eval_at = "2026-12-14T16:00:00.000Z";
  await expect(conferirRetomada(c, p)).rejects.toThrow("histórico");
  registrar({ created_at: data, payload: { status: d.status, next_eval_at: d.next_eval_at } });
  expect(await conferirRetomada(c, p)).toMatchObject({
    id,
    retomada: { estado: d.status, proxima: d.next_eval_at },
  });
  expect(filtros).toHaveBeenCalledWith(
    "followup_enrollment_events",
    "payload->>revisao_do_operador",
    p.operacao,
  );
  expect(filtros).toHaveBeenCalledWith(
    "followup_enrollment_events",
    "payload->>actor_user_id",
    usuario,
  );
  d.status = "completed";
  d.next_eval_at = null;
  expect((await conferirRetomada(c, p)).retomada?.avancou).toBe(true);
  expect(retomar).toHaveBeenCalledTimes(1);
});
it("pede nova revisão depois de uma mudança de versão e preserva outra pausa", async () => {
  const { propor, c, d } = prepara();
  const p = await propor();
  d.updated_at = "2026-12-14T14:01:00Z";
  await expect(executarRetomada(c, p, "http://localhost", async () => {})).rejects.toThrow(
    "mudaram",
  );
  d.status = "paused_handoff";
  await expect(propor()).rejects.toThrow("não está pausado por uma pessoa");
  expect(retomar).not.toHaveBeenCalled();
});
it("usa no dossiê a inscrição da URL mesmo com referência residual de outra tela", async () => {
  const { c, filtros } = prepara();
  const plano = await proporRetomada(c, "/app/ai/followups/enrollments/" + id, null, randomUUID());
  expect(plano.dados.passos[0]).toMatchObject({ tipo: "retomada", id, conversa: null });
  expect(filtros).toHaveBeenCalledWith("followup_enrollments", "id", id);
  expect(filtros).not.toHaveBeenCalledWith("conversations", expect.anything(), expect.anything());
  expect(retomar).not.toHaveBeenCalled();
});

it("recusa alvo ausente e autorização de outra pessoa", async () => {
  const { propor, c } = prepara();
  await expect(proporRetomada(c, "/app/inbox", conversa, null)).rejects.toThrow(
    "Abra o acompanhamento",
  );
  vi.mocked(requireRole).mockResolvedValueOnce({
    ok: true,
    org: { orgId: org },
    user: { id: randomUUID() },
  } as never);
  await expect(propor()).rejects.toThrow("permissão");
  expect(retomar).not.toHaveBeenCalled();
});
