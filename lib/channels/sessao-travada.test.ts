import { describe, expect, it } from "vitest";

import {
  ACAO_DE_AUDIT,
  ESPERA_ENTRE_RESTARTS_MS,
  KIND_DO_AVISO,
  PREFIXO_DO_AVISO,
  TETO_DE_RESTARTS,
  avaliarSessaoTravada,
  sincronizarSessaoTravada,
  type EvidenciasDaSessaoTravada,
  type SessaoTravada,
} from "./sessao-travada";

/**
 * A SESSÃO QUE DIZ `WORKING` E ESTÁ MUDA (#5557).
 *
 * O que estes casos prendem, e é o coração do fix:
 *
 *   (a) `WORKING` + envio sem ack + sem entrada → reinicia;
 *   (b) `FAILED`/`SCAN_QR_CODE`/`STOPPED` → NUNCA reinicia, nem com envio preso;
 *   (c) `WORKING` com entrada recente → nada (a sessão está recebendo);
 *   (d) dois restarts na janela → não reinicia de novo e abre UM aviso;
 *   (e) sessão volta a receber → o MESMO aviso é resolvido.
 *
 * A asserção é de COMPORTAMENTO: o dublê de `reiniciar` é chamado ou não, e o
 * que foi escrito em `agent_inbox_items`/`api_audit_log` é o que se afirma.
 */
const AGORA = new Date("2026-12-04T15:20:00-03:00");
const minutos = (n: number) => n * 60_000;

const sessao: SessaoTravada = {
  id: "sess-1",
  organization_id: "org-1",
  sessionRef: "vendas",
  status: "WORKING",
  apelido: "Vendas",
};

/** O caso-base é o defeito: envio preso, nenhuma entrada recente. */
function evidencias(parcial: Partial<EvidenciasDaSessaoTravada> = {}): EvidenciasDaSessaoTravada {
  return {
    status: "WORKING",
    enviosSemAckNaJanela: 1,
    ultimaEntradaEm: AGORA.getTime() - minutos(90),
    ultimoRestartEm: null,
    restartsNaJanela: 0,
    agoraMs: AGORA.getTime(),
    ...parcial,
  };
}

interface Op {
  tabela: string;
  op: string;
  payload?: unknown;
  filtros: [string, unknown][];
}

/** Dublê do admin client: registra escritas e responde a leitura do aviso. */
class FalsoAdmin {
  ops: Op[] = [];
  avisoAberto = false;

  from(tabela: string) {
    return {
      select: () => this.cadeia(tabela, "select"),
      insert: (payload: unknown) => this.cadeia(tabela, "insert", payload),
      update: (payload: unknown) => this.cadeia(tabela, "update", payload),
    };
  }

  private cadeia(tabela: string, op: string, payload?: unknown) {
    const registro: Op = { tabela, op, payload, filtros: [] };
    this.ops.push(registro);
    const proxy: Record<string, unknown> = new Proxy(
      {},
      {
        // `this` (o dublê) fica capturado pela arrow: sem alias local, que o
        // `@typescript-eslint/no-this-alias` recusa.
        get: (_t, prop) => {
          if (prop === "maybeSingle") {
            return async () => ({
              data: op === "select" && this.avisoAberto ? { id: "aviso-1" } : null,
              error: null,
            });
          }
          if (prop === "then") {
            return (ok: (v: unknown) => unknown) => ok({ data: null, error: null });
          }
          return (...args: unknown[]) => {
            if (prop === "eq" || prop === "in" || prop === "gte" || prop === "like") {
              registro.filtros.push([String(args[0]), args[1]]);
            }
            return proxy;
          };
        },
      },
    );
    return proxy;
  }
}

function dependencias(admin: FalsoAdmin, chamadas: string[], entrada = evidencias()) {
  return {
    admin: admin as never,
    reiniciar: async (nome: string) => {
      chamadas.push(nome);
    },
    agora: AGORA,
    coletarEvidencias: async () => ({
      enviosSemAckNaJanela: entrada.enviosSemAckNaJanela,
      ultimaEntradaEm: entrada.ultimaEntradaEm,
      ultimoRestartEm: entrada.ultimoRestartEm,
      restartsNaJanela: entrada.restartsNaJanela,
    }),
  };
}

describe("avaliarSessaoTravada — a tabela de decisão", () => {
  it("(a) ⭐ WORKING + envio sem ack + sem entrada → reinicia", () => {
    expect(avaliarSessaoTravada(evidencias())).toEqual({ acao: "reiniciar", motivo: "devido" });
  });

  it("(b) ⭐ FAILED, SCAN_QR_CODE e STOPPED nunca reiniciam — nem com envio preso", () => {
    for (const status of ["FAILED", "SCAN_QR_CODE", "STOPPED"]) {
      expect(avaliarSessaoTravada(evidencias({ status })), status).toEqual({
        acao: "nada",
        motivo: "fora_do_estado",
      });
    }
  });

  it("(c) WORKING com entrada recente → nada; a sessão está recebendo", () => {
    expect(
      avaliarSessaoTravada(evidencias({ ultimaEntradaEm: AGORA.getTime() - minutos(2) })),
    ).toEqual({ acao: "nada", motivo: "recebendo" });
  });

  it("WORKING sem envio sem ack → nada; não há evidência do defeito", () => {
    expect(avaliarSessaoTravada(evidencias({ enviosSemAckNaJanela: 0 }))).toEqual({
      acao: "nada",
      motivo: "sem_envio_preso",
    });
  });

  it("(d) no teto, não reinicia de novo: avisa", () => {
    expect(
      avaliarSessaoTravada(
        evidencias({
          restartsNaJanela: TETO_DE_RESTARTS,
          ultimoRestartEm: AGORA.getTime() - ESPERA_ENTRE_RESTARTS_MS - minutos(1),
        }),
      ),
    ).toEqual({ acao: "avisar", motivo: "teto_atingido" });
  });

  it("no teto, mas ainda dentro da espera → aguarda antes de avisar", () => {
    expect(
      avaliarSessaoTravada(
        evidencias({
          restartsNaJanela: TETO_DE_RESTARTS,
          ultimoRestartEm: AGORA.getTime() - minutos(1),
        }),
      ),
    ).toEqual({ acao: "nada", motivo: "intervalo" });
  });
});

describe("sincronizarSessaoTravada — o efeito", () => {
  it("(a) reinicia só a sessão WORKING muda e registra a tentativa no audit", async () => {
    const admin = new FalsoAdmin();
    const chamadas: string[] = [];

    expect(await sincronizarSessaoTravada(dependencias(admin, chamadas), sessao)).toBe("reiniciada");
    expect(chamadas).toEqual(["vendas"]);

    const audit = admin.ops.find((o) => o.tabela === "api_audit_log" && o.op === "insert");
    expect(audit?.payload).toMatchObject({
      action: ACAO_DE_AUDIT,
      resource_type: "channel_session",
      resource_id: "sess-1",
    });
    expect(admin.ops.some((o) => o.tabela === "agent_inbox_items" && o.op === "insert")).toBe(false);
  });

  it("(b) ⭐ FAILED/SCAN_QR_CODE/STOPPED não chamam o restart em NENHUM caminho", async () => {
    for (const status of ["FAILED", "SCAN_QR_CODE", "STOPPED"]) {
      const admin = new FalsoAdmin();
      const chamadas: string[] = [];
      const entrada = evidencias({ status, enviosSemAckNaJanela: 5 });

      expect(
        await sincronizarSessaoTravada(dependencias(admin, chamadas, entrada), { ...sessao, status }),
        status,
      ).toBe("sem_mudanca");
      expect(chamadas, `${status} reiniciou`).toEqual([]);
      expect(admin.ops.some((o) => o.tabela === "api_audit_log")).toBe(false);
    }
  });

  it("(c) WORKING com entrada recente não reinicia nem escreve aviso", async () => {
    const admin = new FalsoAdmin();
    const chamadas: string[] = [];
    const entrada = evidencias({ ultimaEntradaEm: AGORA.getTime() - minutos(1) });

    expect(await sincronizarSessaoTravada(dependencias(admin, chamadas, entrada), sessao)).toBe(
      "sem_mudanca",
    );
    expect(chamadas).toEqual([]);
    expect(admin.ops.some((o) => o.op === "insert" || o.op === "update")).toBe(false);
  });

  it("(d) ⭐ dois restarts na janela: não reinicia de novo e abre UM aviso na Central", async () => {
    const admin = new FalsoAdmin();
    const chamadas: string[] = [];
    const entrada = evidencias({
      restartsNaJanela: TETO_DE_RESTARTS,
      ultimoRestartEm: AGORA.getTime() - ESPERA_ENTRE_RESTARTS_MS - minutos(1),
    });

    expect(await sincronizarSessaoTravada(dependencias(admin, chamadas, entrada), sessao)).toBe(
      "avisada",
    );
    expect(chamadas).toEqual([]);

    const aviso = admin.ops.find((o) => o.tabela === "agent_inbox_items" && o.op === "insert");
    expect(aviso?.payload).toMatchObject({
      kind: KIND_DO_AVISO,
      severity: "critical",
      ref_kind: "channel_session",
      ref_id: "sess-1",
    });
    const corpo = (aviso?.payload as { body?: string; title?: string }).body ?? "";
    expect(corpo).toContain(`${TETO_DE_RESTARTS} reinícios não resolveram`);
    expect(corpo).toContain("leia o QR em Conexões");
    expect(corpo).toMatch(/desde \d{2}:\d{2}/);
    expect((aviso?.payload as { title?: string }).title).toContain(PREFIXO_DO_AVISO);
  });

  it("(d) com o aviso já aberto, a rodada seguinte não abre um segundo", async () => {
    const admin = new FalsoAdmin();
    admin.avisoAberto = true;
    const chamadas: string[] = [];
    const entrada = evidencias({
      restartsNaJanela: TETO_DE_RESTARTS,
      ultimoRestartEm: AGORA.getTime() - ESPERA_ENTRE_RESTARTS_MS - minutos(1),
    });

    expect(await sincronizarSessaoTravada(dependencias(admin, chamadas, entrada), sessao)).toBe(
      "ja_avisado",
    );
    expect(chamadas).toEqual([]);
  });

  it("(e) ⭐ quando a sessão volta a receber, o MESMO aviso é resolvido", async () => {
    const admin = new FalsoAdmin();
    admin.avisoAberto = true;
    const chamadas: string[] = [];
    const entrada = evidencias({ ultimaEntradaEm: AGORA.getTime() - minutos(1) });

    expect(await sincronizarSessaoTravada(dependencias(admin, chamadas, entrada), sessao)).toBe(
      "resolvido",
    );
    const atualizacao = admin.ops.find((o) => o.tabela === "agent_inbox_items" && o.op === "update");
    expect(atualizacao?.payload).toEqual({ status: "resolved" });
    const filtros = Object.fromEntries(atualizacao?.filtros ?? []);
    expect(filtros).toMatchObject({ ref_id: "sess-1", status: "open", kind: KIND_DO_AVISO });
    expect(chamadas).toEqual([]);
  });

  it("(f) o idioma da organização é perguntado UMA vez, e só no ramo que GRAVA o aviso", async () => {
    // O aviso é texto gravado e vai ser lido por quem opera aquela organização;
    // a hora sai pela camada de data, com o idioma DELE. Custa uma consulta —
    // por isso ela não pode acontecer na rodada comum, que é a maioria.
    const chamadas: string[] = [];
    let consultas = 0;
    const deps = {
      ...dependencias(
        new FalsoAdmin(),
        chamadas,
        evidencias({
          restartsNaJanela: TETO_DE_RESTARTS,
          ultimoRestartEm: AGORA.getTime() - ESPERA_ENTRE_RESTARTS_MS - minutos(1),
        }),
      ),
      idiomaDaOrganizacao: async () => {
        consultas++;
        return "es" as const;
      },
    };

    expect(await sincronizarSessaoTravada(deps, sessao)).toBe("avisada");
    expect(consultas).toBe(1);

    const reinicia = dependencias(new FalsoAdmin(), chamadas);
    let consultasNoReinicio = 0;
    expect(
      await sincronizarSessaoTravada(
        {
          ...reinicia,
          idiomaDaOrganizacao: async () => {
            consultasNoReinicio++;
            return "pt-BR" as const;
          },
        },
        sessao,
      ),
    ).toBe("reiniciada");
    expect(consultasNoReinicio).toBe(0);
  });
});
