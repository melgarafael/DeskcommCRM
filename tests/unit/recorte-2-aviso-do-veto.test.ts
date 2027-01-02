/**
 * Recorte 2 do #636 — a CADEIA `before_send` e o que o veto DISPARA.
 *
 * ─── O que este arquivo vigia ───────────────────────────────────────────────
 *
 * 1. A DECISÃO É PURA E MORAM AQUI. Quais avisos um veto dispara (teto de
 *    respostas, interlocutor automático, limite da rede) sai de um predicado
 *    sem I/O — `avisosDoVeto` — em vez de três `if` aninhados no meio de
 *    `send_message` dentro de um arquivo de 9 mil linhas. É o defeito que a
 *    issue nomeia: o próximo veto entra no sítio errado porque o arquivo não
 *    tem fronteira.
 * 2. NADA ENVIADO / PRÉVIA = NENHUM AVISO. Um aviso à equipe disparado por um
 *    envio que saiu, ou por uma prévia que nem toca no canal, é ruído na
 *    Central — a decisão tem de devolver lista vazia.
 * 3. O EXECUTOR FAZ O QUE A DECISÃO DIZ, E SÓ ISSO. Com as ações injetadas,
 *    o teste prova que um veto de teto não silencia por interlocutor e que a
 *    ordem/composição é a da lista.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  avisarEquipePeloVeto,
  avisosDoVeto,
  type AcoesDoAvisoDeVeto,
} from "@/lib/agent-engine/agent/envio/aviso-do-veto";

const DIR = join(process.cwd(), "lib", "agent-engine", "agent");
const ler = (nome: string): string => readFileSync(join(DIR, nome), "utf8");

describe("a decisão do aviso é pura", () => {
  it("envio que saiu não dispara aviso nenhum", () => {
    expect(avisosDoVeto({ status: "sent", isPreview: false })).toEqual([]);
  });

  it("veto do teto de respostas pede o aviso do teto", () => {
    expect(
      avisosDoVeto({ status: "vetoed", codigo: "teto_de_respostas", isPreview: false }),
    ).toEqual(["teto_de_respostas"]);
  });

  it("veto do interlocutor automático pede o aviso dele", () => {
    expect(
      avisosDoVeto({ status: "vetoed", codigo: "interlocutor_automatico", isPreview: false }),
    ).toEqual(["interlocutor_automatico"]);
  });

  it("veto da conversa sem propósito pede o aviso dela", () => {
    expect(
      avisosDoVeto({ status: "vetoed", codigo: "sem_proposito", isPreview: false }),
    ).toEqual(["sem_proposito"]);
  });

  it.each(["janela_da_rede_fechada", "teto_da_rede", "reserva_da_equipe"])(
    "veto de limite da rede (%s) pede o aviso da rede",
    (codigo) => {
      expect(avisosDoVeto({ status: "vetoed", codigo, isPreview: false })).toEqual([
        "limite_da_rede",
      ]);
    },
  );

  it("veto comum (stop, LGPD, janela) não inventa aviso", () => {
    expect(avisosDoVeto({ status: "vetoed", codigo: "opted_out", isPreview: false })).toEqual([]);
  });

  it("prévia nunca avisa a equipe — ela não toca no canal", () => {
    expect(
      avisosDoVeto({ status: "vetoed", codigo: "teto_de_respostas", isPreview: true }),
    ).toEqual([]);
    expect(avisosDoVeto({ status: "vetoed", codigo: "teto_da_rede", isPreview: true })).toEqual([]);
  });
});

describe("o executor faz o que a decisão diz — e só isso", () => {
  function acoes() {
    return {
      teto: vi.fn(async () => {}),
      interlocutor: vi.fn(async () => {}),
      limiteDaRede: vi.fn(async () => {}),
      semProposito: vi.fn(async () => {}),
    } satisfies AcoesDoAvisoDeVeto;
  }

  const base = {
    organizationId: "org-1",
    conversationId: "conv-1",
    codigo: "teto_de_respostas",
    mensagem: "veto",
    log: { info: () => {}, warn: () => {}, error: () => {} } as never,
    pool: {} as never,
    teto: { porConversa: 10, janelaMinutos: 60, silenciarMinutos: 0 },
    pistas: 0,
    familias: [],
  };

  it("lista vazia = nenhuma ação chamada", async () => {
    const a = acoes();
    await avisarEquipePeloVeto({ ...base, avisos: [], acoes: a });
    expect(a.teto).not.toHaveBeenCalled();
    expect(a.interlocutor).not.toHaveBeenCalled();
    expect(a.limiteDaRede).not.toHaveBeenCalled();
  });

  it("aviso do teto não aciona o interlocutor nem a rede", async () => {
    const a = acoes();
    await avisarEquipePeloVeto({ ...base, avisos: ["teto_de_respostas"], acoes: a });
    expect(a.teto).toHaveBeenCalledTimes(1);
    expect(a.interlocutor).not.toHaveBeenCalled();
    expect(a.limiteDaRede).not.toHaveBeenCalled();
  });

  it("aviso do interlocutor leva as pistas e as famílias medidas", async () => {
    const a = acoes();
    await avisarEquipePeloVeto({
      ...base,
      avisos: ["interlocutor_automatico"],
      pistas: 3,
      familias: ["menu"],
      acoes: a,
    });
    expect(a.interlocutor).toHaveBeenCalledWith(expect.objectContaining({ pistas: 3 }));
  });

  it("aviso da conversa sem propósito aciona só a dele", async () => {
    const a = acoes();
    await avisarEquipePeloVeto({ ...base, codigo: "sem_proposito", avisos: ["sem_proposito"], acoes: a });
    expect(a.semProposito).toHaveBeenCalledTimes(1);
    expect(a.teto).not.toHaveBeenCalled();
    expect(a.interlocutor).not.toHaveBeenCalled();
    expect(a.limiteDaRede).not.toHaveBeenCalled();
  });
});

describe("o turno delega a decisão (grep do caminho legado)", () => {
  it("inbound-turn.ts usa o módulo do recorte 2", () => {
    const fonte = ler("inbound-turn.ts");
    // Importar não basta: com o import sozinho o gancho pode estar DESLIGADO e o
    // teste passa. O turno tem de entregar o estado à decisão E chamar o executor.
    expect(fonte).toMatch(/const avisosDoVetoDoEnvio = avisosDoVeto\(\{/);
    expect(fonte).toMatch(/await avisarEquipePeloVeto\(\{/);
    expect(fonte).toMatch(/isPreview:\s*Boolean\(preview\)/);
    expect(fonte).toMatch(/silenciarMinutos:\s*tetoQueVale\?\.silenciarMinutos/);
  });

  it("o módulo novo não importa de volta do inbound-turn — sem ciclo", () => {
    expect(ler(join("envio", "aviso-do-veto.ts"))).not.toMatch(/from ["'][^"']*inbound-turn["']/);
  });
});
