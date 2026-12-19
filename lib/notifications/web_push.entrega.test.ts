/**
 * O log de entrega do funil (`web_push.ts` → `push.entrega` em `event_log`).
 *
 * Roda com: npx vitest run lib/notifications/web_push.entrega.test.ts
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { sendNotification } = vi.hoisted(() => ({ sendNotification: vi.fn() }));
vi.mock("web-push", () => ({ setVapidDetails: vi.fn(), sendNotification }));
vi.mock("./vapid", () => ({
  vapidPronto: () => true,
  vapidPublica: () => "pub",
  vapidSubject: async () => "mailto:x@example.com",
}));
vi.mock("@/lib/env", () => ({ env: { VAPID_PRIVATE_KEY: "priv" } }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { createAdminClient } from "@/lib/supabase/admin";

import { enviarPushAoUsuario, EVENTO_DE_ENTREGA_DO_PUSH } from "./web_push";

type Linha = { id: string; user_id: string; endpoint: string };

function adminFalso(inscricoes: Linha[]) {
  const gravados: Array<Record<string, unknown>> = [];
  const admin = {
    from: (tabela: string) => {
      if (tabela === "event_log") {
        return {
          insert: async (linha: Record<string, unknown>) => {
            gravados.push(linha);
            return { error: null };
          },
        };
      }
      if (tabela === "organizations") {
        const o: Record<string, unknown> = {};
        Object.assign(o, {
          select: () => o,
          eq: () => o,
          maybeSingle: async () => ({ data: { settings: {}, locale: "pt-BR" }, error: null }),
        });
        return o;
      }
      const dados =
        tabela === "push_subscriptions"
          ? inscricoes.map((i) => ({ ...i, p256dh: "k", auth: "a" }))
          : [{ user_id: "u-ari", role: "agent" }];
      const q: Record<string, unknown> = {};
      Object.assign(q, {
        select: () => q,
        eq: () => q,
        is: () => q,
        in: () => q,
        contains: () => q,
        delete: () => q,
        then: (resolve: (r: unknown) => void) => resolve({ data: dados, error: null }),
      });
      return q;
    },
  };
  return { admin, gravados };
}

const FCM = "https://fcm.googleapis.com/fcm/send/abc";

async function enviar(inscricoes: Linha[]) {
  const { admin, gravados } = adminFalso(inscricoes);
  vi.mocked(createAdminClient).mockReturnValue(admin as never);
  const r = await enviarPushAoUsuario("org-1", "u-ari", { title: "t", body: "b", tag: "task:1" });
  return { r, gravados };
}

describe("push.entrega", () => {
  beforeEach(() => sendNotification.mockReset());

  it("envio aceito grava sent:1 com tag e destinatário", async () => {
    sendNotification.mockResolvedValue({ statusCode: 201 });
    const { r, gravados } = await enviar([{ id: "s1", user_id: "u-ari", endpoint: FCM }]);
    expect(r).toEqual({ sent: 1, gone: 0 });
    expect(gravados).toHaveLength(1);
    expect(gravados[0]).toMatchObject({
      organization_id: "org-1",
      event_type: EVENTO_DE_ENTREGA_DO_PUSH,
      status: "done",
      payload: { tag: "task:1", usuarios: ["u-ari"], inscricoes: 1, sent: 1, gone: 0, failed: 0, falhas: [], pulo: null },
    });
  });

  it("falha grava o status e o motivo do serviço de push", async () => {
    sendNotification.mockRejectedValueOnce({ statusCode: 403, body: "VAPID mismatch" });
    const { gravados } = await enviar([{ id: "s1", user_id: "u-ari", endpoint: FCM }]);
    expect(gravados[0]!.payload).toMatchObject({
      sent: 0,
      failed: 1,
      falhas: [{ status: 403, motivo: "VAPID mismatch", servico: "fcm.googleapis.com" }],
    });
  });

  it("410 conta como gone e também fica no log", async () => {
    sendNotification.mockRejectedValueOnce({ statusCode: 410, body: "expired" });
    const { r, gravados } = await enviar([{ id: "s1", user_id: "u-ari", endpoint: FCM }]);
    expect(r).toEqual({ sent: 0, gone: 1 });
    expect(gravados[0]!.payload).toMatchObject({ gone: 1, failed: 0, falhas: [{ status: 410 }] });
  });

  it("tag de conversa (msg, msg-new, mention) leva conversation_id — a policy esconde do atendente que não a vê", async () => {
    const conv = "7d826d34-cdda-4e87-8b70-243045ed4abc";
    for (const prefixo of ["msg", "msg-new", "mention"]) {
      sendNotification.mockResolvedValueOnce({ statusCode: 201 });
      const { admin, gravados } = adminFalso([{ id: "s1", user_id: "u-ari", endpoint: FCM }]);
      vi.mocked(createAdminClient).mockReturnValue(admin as never);
      await enviarPushAoUsuario("org-1", "u-ari", { title: "t", body: "b", tag: `${prefixo}:${conv}` });
      expect(gravados[0]!.payload).toMatchObject({ conversation_id: conv, tag: `${prefixo}:${conv}` });
    }
  });

  it("sem inscrição: grava o pulo com quem era o destinatário", async () => {
    const { gravados } = await enviar([]);
    expect(gravados[0]!.payload).toMatchObject({ usuarios: ["u-ari"], inscricoes: 0, sent: 0, pulo: "sem_inscricao" });
    expect(sendNotification).not.toHaveBeenCalled();
  });
});
