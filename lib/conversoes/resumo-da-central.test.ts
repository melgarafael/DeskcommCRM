import { describe, expect, it } from "vitest";

import {
  montarResumoDaCentral,
  situacaoDoEnvio,
  type LinhaDoLivro,
} from "./resumo-da-central";

const L = (
  plataforma: string,
  status: string,
  motivo: string | null,
  leadId: string,
  tentadoEm = "2026-12-16T00:00:00Z",
): LinhaDoLivro => ({ plataforma, status, motivo, leadId, tentadoEm });

describe("situacaoDoEnvio (delega à regra do historico)", () => {
  it("sent → entregue", () => expect(situacaoDoEnvio("sent", null)).toBe("entregue"));
  it("error → falha", () => expect(situacaoDoEnvio("error", "recusado_pela_plataforma")).toBe("falha"));
  it("processing → aguardando", () => expect(situacaoDoEnvio("processing", null)).toBe("aguardando"));
  it("skipped + motivo de espera → aguardando", () =>
    expect(situacaoDoEnvio("skipped", "aguardando_processamento")).toBe("aguardando"));
  it("skipped + motivo de espera → aguardando (nova_tentativa_agendada)", () =>
    expect(situacaoDoEnvio("skipped", "nova_tentativa_agendada")).toBe("aguardando"));
  it("skipped + motivo de espera → aguardando (reprocessamento_solicitado)", () =>
    expect(situacaoDoEnvio("skipped", "reprocessamento_solicitado")).toBe("aguardando"));
  it("skipped + motivo qualquer → nao_enviado", () =>
    expect(situacaoDoEnvio("skipped", "sem_valor")).toBe("nao_enviado"));
  it("skipped + sem motivo → nao_enviado", () => expect(situacaoDoEnvio("skipped", null)).toBe("nao_enviado"));
});

describe("montarResumoDaCentral", () => {
  const canais = { meta: "vivo" as const, google: "sem_conexao" as const };

  it("vazio: nenhum canal, total zero", () => {
    const r = montarResumoDaCentral([], canais);
    expect(r.porPlataforma).toEqual([]);
    expect(r.totais).toMatchObject({
      entregue: 0, falha: 0, aguardando: 0, naoEnviado: 0, total: 0, negociosDistintos: 0,
    });
  });

  it("agrupa por canal e conta as quatro situações", () => {
    const r = montarResumoDaCentral([
      L("meta_ads", "sent", null, "L1"),
      L("meta_ads", "sent", null, "L2"),
      L("meta_ads", "error", "recusado_pela_plataforma", "L1"),
      L("meta_ads", "skipped", "aguardando_processamento", "L3"),
      L("meta_ads", "skipped", "sem_valor", "L4"),
      L("google_ads", "sent", null, "L1"),
      L("google_ads", "processing", null, "L5"),
    ], canais);

    const meta = r.porPlataforma.find((p) => p.plataforma === "meta_ads")!;
    const google = r.porPlataforma.find((p) => p.plataforma === "google_ads")!;
    expect(meta.entregue).toBe(2);
    expect(meta.falha).toBe(1);
    expect(meta.aguardando).toBe(1);
    expect(meta.naoEnviado).toBe(1);
    expect(meta.total).toBe(5);
    // L1, L2, L3, L4 (o L1 que é 2 linhas conta 1 por canal)
    expect(meta.negociosDistintos).toBe(4);
    expect(google.entregue).toBe(1);
    expect(google.aguardando).toBe(1);
    expect(google.total).toBe(2);
    expect(google.negociosDistintos).toBe(2);
    // A união do global conta L1, L2, L3, L4, L5 = 5
    expect(r.totais.negociosDistintos).toBe(5);
    expect(r.totais.total).toBe(7);
  });

  it("ultimoTentadoEm é o MAIS RECENTE no canal", () => {
    const r = montarResumoDaCentral([
      L("meta_ads", "sent", null, "L1", "2026-12-01T00:00:00Z"),
      L("meta_ads", "sent", null, "L2", "2026-12-10T00:00:00Z"),
      L("meta_ads", "sent", null, "L3", "2026-12-05T00:00:00Z"),
    ], canais);
    expect(r.porPlataforma[0].ultimoTentadoEm).toBe("2026-12-10T00:00:00Z");
  });

  it("canal vazio por linha ainda entra em porPlataforma", () => {
    const r = montarResumoDaCentral([L("meta_ads", "sent", null, "L1")], canais);
    expect(r.porPlataforma.map((p) => p.plataforma)).toEqual(["meta_ads"]);
  });

  it("canais preservam a saúdade dada de entrada", () => {
    const r = montarResumoDaCentral([], { meta: "vivo", google: "cifra_indisponivel" });
    expect(r.canais).toEqual({ meta: "vivo", google: "cifra_indisponivel" });
  });

  it("ordena porPlataforma em ordem alfabética", () => {
    const r = montarResumoDaCentral([
      L("google_ads", "sent", null, "L1"),
      L("meta_ads", "sent", null, "L2"),
    ], canais);
    expect(r.porPlataforma.map((p) => p.plataforma)).toEqual(["google_ads", "meta_ads"]);
  });
});
