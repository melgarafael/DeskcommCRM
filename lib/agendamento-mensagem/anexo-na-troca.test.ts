import { describe, expect, it, vi } from "vitest";

import {
  JANELA_DO_ANEXO_MS,
  dentroDaJanelaDoAnexo,
  prepararAnexoParaConversa,
} from "@/lib/agendamento-mensagem/anexo-na-troca";

const ORG = "11111111-1111-4111-8111-111111111111";
const ANTIGA = "3f1c9b7e-0000-4000-8000-00000000000a";
const NOVA = "3f1c9b7e-0000-4000-8000-00000000000b";

function ag(parcial: Partial<Parameters<typeof prepararAnexoParaConversa>[0]> = {}) {
  return {
    organization_id: ORG,
    conversation_id: ANTIGA,
    media_storage_path: `${ORG}/${ANTIGA}/out-abc.pdf`,
    media_mime: "application/pdf",
    ...parcial,
  };
}

describe("anexo do agendamento na troca de conversa", () => {
  it("sem anexo não há o que copiar", async () => {
    const copiar = vi.fn(async () => true);
    await expect(
      prepararAnexoParaConversa(ag({ media_storage_path: null }), NOVA, copiar),
    ).resolves.toEqual({
      tipo: "sem_anexo",
    });
    expect(copiar).not.toHaveBeenCalled();
  });

  it("anexo já na conversa de destino não é copiado para a mesma pasta", async () => {
    const copiar = vi.fn(async () => true);
    await expect(
      prepararAnexoParaConversa(
        ag({ media_storage_path: `${ORG}/${NOVA}/out-def.pdf` }),
        NOVA,
        copiar,
      ),
    ).resolves.toEqual({ tipo: "na_conversa", media_storage_path: `${ORG}/${NOVA}/out-def.pdf` });
    expect(copiar).not.toHaveBeenCalled();
  });

  it("copia da pasta da conversa antiga para a nova, com o mesmo nome de objeto", async () => {
    const copiar = vi.fn(async () => true);
    await expect(prepararAnexoParaConversa(ag(), NOVA, copiar)).resolves.toEqual({
      tipo: "copiado",
      media_storage_path: `${ORG}/${NOVA}/out-abc.pdf`,
    });
    expect(copiar).toHaveBeenCalledWith(
      `${ORG}/${ANTIGA}/out-abc.pdf`,
      `${ORG}/${NOVA}/out-abc.pdf`,
    );
  });

  it("cópia que falhou é indisponível — quem chama decide retentar ou registrar a falha", async () => {
    await expect(prepararAnexoParaConversa(ag(), NOVA, async () => false)).resolves.toEqual({
      tipo: "indisponivel",
    });
  });

  it("caminho de outra organização não é copiado", async () => {
    const copiar = vi.fn(async () => true);
    const r = await prepararAnexoParaConversa(
      ag({ media_storage_path: `outra-org/${ANTIGA}/out-abc.pdf` }),
      NOVA,
      copiar,
    );
    expect(r).toEqual({ tipo: "indisponivel" });
    expect(copiar).not.toHaveBeenCalled();
  });

  it("a janela de retentativa é curta e conta a partir do horário previsto", () => {
    const previsto = "2026-11-16T12:00:00.000Z";
    expect(dentroDaJanelaDoAnexo(previsto, new Date("2026-11-16T12:00:00.000Z"))).toBe(true);
    expect(
      dentroDaJanelaDoAnexo(previsto, new Date(Date.parse(previsto) + JANELA_DO_ANEXO_MS)),
    ).toBe(true);
    expect(
      dentroDaJanelaDoAnexo(previsto, new Date(Date.parse(previsto) + JANELA_DO_ANEXO_MS + 1)),
    ).toBe(false);
    expect(dentroDaJanelaDoAnexo("data-invalida", new Date(previsto))).toBe(false);
  });
});
