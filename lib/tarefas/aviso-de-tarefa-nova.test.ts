/**
 * O push de tarefa nova (`aviso-de-tarefa-nova.ts`).
 *
 * Roda com: npx vitest run lib/tarefas/aviso-de-tarefa-nova.test.ts
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const enviar = vi.fn(async (..._a: unknown[]) => ({ sent: 1, gone: 0 }));
vi.mock("@/lib/notifications/web_push", () => ({ enviarPushAoUsuario: (...a: unknown[]) => enviar(...a) }));

import { avisarResponsavelDaTarefaNova } from "./aviso-de-tarefa-nova";

describe("avisarResponsavelDaTarefaNova", () => {
  beforeEach(() => enviar.mockClear());

  it("avisa o responsável com a tag da tarefa", async () => {
    await avisarResponsavelDaTarefaNova({
      organizationId: "o",
      tarefaId: "t1",
      titulo: "Ligar pro lead",
      responsavel: "u-ari",
      criadoPor: null,
    });
    expect(enviar).toHaveBeenCalledWith(
      "o",
      "u-ari",
      expect.objectContaining({ title: "Nova tarefa", body: "Ligar pro lead", tag: "task:t1" }),
    );
  });

  it("não avisa quem criou a tarefa para si mesmo", async () => {
    await avisarResponsavelDaTarefaNova({
      organizationId: "o",
      tarefaId: "t1",
      titulo: "x",
      responsavel: "u-ari",
      criadoPor: "u-ari",
    });
    expect(enviar).not.toHaveBeenCalled();
  });

  it("tarefa sem responsável não avisa ninguém", async () => {
    await avisarResponsavelDaTarefaNova({ organizationId: "o", tarefaId: "t1", titulo: "x", responsavel: null });
    expect(enviar).not.toHaveBeenCalled();
  });

  it("falha do push não sobe: a tarefa já está gravada", async () => {
    enviar.mockRejectedValueOnce(new Error("rede"));
    await expect(
      avisarResponsavelDaTarefaNova({ organizationId: "o", tarefaId: "t1", titulo: "x", responsavel: "u-ari" }),
    ).resolves.toBeUndefined();
  });
});
