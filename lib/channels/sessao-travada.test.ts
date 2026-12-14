import { describe, expect, it } from "vitest";

import { normalizarIdioma } from "@/lib/i18n/idiomas";
import { fusoUtilizavel } from "@/lib/tempo/fusos";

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

  it("(g) ⭐ envio preso para um único destinatário → avisa aparelho desligado, sem reiniciar", () => {
    // Um destinatário sem confirmação não prova que a CONEXÃO ficou muda: pode
    // ser só o aparelho dele desligado. Reiniciar a sessão aqui era o falso
    // positivo apontado no parecer do #5660.
    expect(
      avaliarSessaoTravada(
        evidencias({ enviosSemAckNaJanela: 2, destinatariosComEnvioPreso: 1 }),
      ),
    ).toEqual({ acao: "avisar", motivo: "aparelho_desligado" });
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

  it("(f) o contexto da organização é lido UMA vez, e só no ramo que GRAVA o aviso", async () => {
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
      contextoDaOrganizacao: async () => {
        consultas++;
        return { idioma: "es" as const, fuso: "Europe/Lisbon" };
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
          contextoDaOrganizacao: async () => {
            consultasNoReinicio++;
            return { idioma: "pt-BR" as const, fuso: "America/Sao_Paulo" };
          },
        },
        sessao,
      ),
    ).toBe("reiniciada");
    expect(consultasNoReinicio).toBe(0);
  });
});

/* ────────────────────────────────────────────────────────────────────────────
 * A CONSULTA REAL — o buraco que os casos acima escondiam
 *
 * Todos os casos acima injetam `coletarEvidencias` (o seam). Isso provou a
 * DECISÃO e deixou passar o defeito que o mantenedor mediu: a consulta
 * procurava `sending`/`failed`, e o envio que fica sem ack nasce `sent` com
 * `ack 0` — o CRM grava assim quando o transporte ACEITA a mensagem
 * (`app/api/v1/messages/_handler.ts:1887`) e o watchdog grava assim no reenvio
 * (`session-reconciler.ts:470`). O caso da #5557 é exatamente esse: 21 envios
 * aceitos, ack 0 para sempre, e o detector não os via.
 *
 * Aqui o dublê é um BANCO: guarda linhas e aplica os filtros que a consulta
 * pede (`eq`, `in`, `gte`, `lte`, `like`, `order`, `limit`). O caminho medido é
 * o de produção — nenhum seam injetado.
 * ──────────────────────────────────────────────────────────────────────────── */
type Linha = Record<string, unknown>;

/** Aplica a cadeia do PostgREST sobre um array de linhas. */
class Consulta {
  private readonly filtros: ((l: Linha) => boolean)[] = [];
  private ordem: { coluna: string; ascendente: boolean } | null = null;
  private teto: number | null = null;

  constructor(private readonly linhas: Linha[]) {}

  private resultado(): Linha[] {
    let linhas = this.linhas.filter((l) => this.filtros.every((f) => f(l)));
    if (this.ordem) {
      const { coluna, ascendente } = this.ordem;
      linhas = [...linhas].sort((a, b) => {
        const va = String(a[coluna] ?? "");
        const vb = String(b[coluna] ?? "");
        return (va < vb ? -1 : va > vb ? 1 : 0) * (ascendente ? 1 : -1);
      });
    }
    return this.teto === null ? linhas : linhas.slice(0, this.teto);
  }

  select(_colunas?: string) {
    return this;
  }

  eq(coluna: string, valor: unknown) {
    this.filtros.push((l) => l[coluna] === valor);
    return this;
  }

  in(coluna: string, valores: readonly unknown[]) {
    this.filtros.push((l) => valores.includes(l[coluna]));
    return this;
  }

  gte(coluna: string, valor: string) {
    this.filtros.push((l) => String(l[coluna] ?? "") >= valor);
    return this;
  }

  lte(coluna: string, valor: string) {
    this.filtros.push((l) => String(l[coluna] ?? "") <= valor);
    return this;
  }

  like(coluna: string, padrao: string) {
    const agulha = padrao.replace(/%/g, "");
    this.filtros.push((l) => String(l[coluna] ?? "").includes(agulha));
    return this;
  }

  order(coluna: string, opcoes: { ascending?: boolean } = {}) {
    this.ordem = { coluna, ascendente: opcoes.ascending !== false };
    return this;
  }

  limit(n: number) {
    this.teto = n;
    return this;
  }

  async maybeSingle() {
    return { data: this.resultado()[0] ?? null, error: null };
  }

  then(ok: (v: unknown) => unknown) {
    return ok({ data: this.resultado(), error: null });
  }
}

class BancoDeVerdade {
  readonly escritas: { tabela: string; op: string; payload?: unknown }[] = [];

  constructor(private readonly linhas: Record<string, Linha[]>) {}

  from(tabela: string) {
    return {
      select: (_colunas?: string) => new Consulta(this.linhas[tabela] ?? []),
      insert: (payload: unknown) => {
        this.escritas.push({ tabela, op: "insert", payload });
        return new Consulta([]);
      },
      update: (payload: unknown) => {
        this.escritas.push({ tabela, op: "update", payload });
        return new Consulta([]);
      },
    };
  }
}

const minutosAtras = (min: number) => new Date(AGORA.getTime() - minutos(min)).toISOString();

/** Uma linha de `messages` como o CRM a grava depois que o transporte aceita. */
function mensagem(parcial: Linha = {}): Linha {
  return {
    organization_id: "org-1",
    channel_session_id: "sess-1",
    direction: "outbound",
    status: "sent",
    ack: 0,
    error_code: null,
    created_at: minutosAtras(30),
    ...parcial,
  };
}

const entradaEm = (min: number) =>
  mensagem({ direction: "inbound", status: "received", ack: null, created_at: minutosAtras(min) });

const ORGANIZACAO = [{ id: "org-1", locale: "pt-BR", timezone: "Europe/Lisbon" }];

function banco(linhas: Partial<Record<string, Linha[]>> = {}) {
  return new BancoDeVerdade({
    messages: [],
    api_audit_log: [],
    agent_inbox_items: [],
    organizations: ORGANIZACAO,
    ...linhas,
  });
}

describe("sincronizarSessaoTravada — pela CONSULTA real (sem o seam)", () => {
  it("⭐ 21 envios `sent` com ack 0 e sem entrada há 3 h REINICIAM (o caso da #5557)", async () => {
    const admin = banco({
      messages: [
        entradaEm(180),
        ...Array.from({ length: 21 }, (_, i) => mensagem({ created_at: minutosAtras(30 + i * 5) })),
      ],
    });
    const chamadas: string[] = [];
    const deps = { admin: admin as never, reiniciar: async (n: string) => void chamadas.push(n), agora: AGORA };

    expect(await sincronizarSessaoTravada(deps, sessao)).toBe("reiniciada");
    expect(chamadas).toEqual(["vendas"]);
    const audit = admin.escritas.find((e) => e.tabela === "api_audit_log" && e.op === "insert");
    expect(audit?.payload).toMatchObject({ action: ACAO_DE_AUDIT, resource_id: "sess-1" });
  });

  it("`sent` com ack 1 NÃO é evidência: o servidor confirmou, o aparelho pode estar desligado", async () => {
    const admin = banco({
      messages: [
        entradaEm(180),
        ...Array.from({ length: 21 }, (_, i) =>
          mensagem({ ack: 1, created_at: minutosAtras(30 + i * 5) }),
        ),
      ],
    });
    const chamadas: string[] = [];
    const deps = { admin: admin as never, reiniciar: async (n: string) => void chamadas.push(n), agora: AGORA };

    expect(await sincronizarSessaoTravada(deps, sessao)).toBe("sem_mudanca");
    expect(chamadas).toEqual([]);
  });

  it("o episódio é LIMITADO: envio preso anterior à última confirmação não conta", async () => {
    // Os três presos estão DENTRO da janela de 60 min (50, 45 e 40 min atrás) e
    // o número VOLTOU a entregar 15 min atrás: contar o histórico daria restart
    // num número que acabou de entregar. Só o episódio corta este caso — a
    // janela sozinha não cortaria.
    const admin = banco({
      messages: [
        entradaEm(180),
        mensagem({ created_at: minutosAtras(50) }),
        mensagem({ created_at: minutosAtras(45) }),
        mensagem({ created_at: minutosAtras(40) }),
        mensagem({ ack: 2, created_at: minutosAtras(15) }),
      ],
    });
    const chamadas: string[] = [];
    const deps = { admin: admin as never, reiniciar: async (n: string) => void chamadas.push(n), agora: AGORA };

    expect(await sincronizarSessaoTravada(deps, sessao)).toBe("sem_mudanca");
    expect(chamadas).toEqual([]);
  });

  it("⭐ delivered e read são lidos como confirmação; sent conta, failed/pending não", async () => {
    // `handleAck` grava ack 2 como `delivered` e ack 3 como `read`; a consulta
    // não podia deixar os dois de fora, ou a última confirmação nunca existia.
    for (const [status, ack] of [
      ["delivered", 2],
      ["read", 3],
    ] as const) {
      const admin = banco({
        messages: [
          entradaEm(180),
          mensagem({ contact_id: "contato-a", created_at: minutosAtras(40) }),
          mensagem({ contact_id: "contato-b", created_at: minutosAtras(35) }),
          mensagem({ contact_id: "contato-a", status, ack, created_at: minutosAtras(15) }),
        ],
      });
      const chamadas: string[] = [];
      const deps = {
        admin: admin as never,
        reiniciar: async (n: string) => void chamadas.push(n),
        agora: AGORA,
      };

      expect(await sincronizarSessaoTravada(deps, sessao), status).toBe("sem_mudanca");
      expect(chamadas, status).toEqual([]);
    }

    // `sent` sem confirmação continua sendo evidência de envio preso.
    const adminSent = banco({
      messages: [
        entradaEm(180),
        mensagem({ contact_id: "contato-a", created_at: minutosAtras(30) }),
        mensagem({ contact_id: "contato-b", created_at: minutosAtras(25) }),
      ],
    });
    const chamadasSent: string[] = [];
    const depsSent = {
      admin: adminSent as never,
      reiniciar: async (n: string) => void chamadasSent.push(n),
      agora: AGORA,
    };
    expect(await sincronizarSessaoTravada(depsSent, sessao)).toBe("reiniciada");
    expect(chamadasSent).toEqual(["vendas"]);

    // `failed` sem `send_timeout` e status pendente/queued não são evidência de
    // conexão muda — não podem derrubar a sessão nem virar aviso.
    const adminSemEvidencia = banco({
      messages: [
        entradaEm(180),
        mensagem({
          contact_id: "contato-a",
          status: "failed",
          error_code: "invalid_number",
          created_at: minutosAtras(30),
        }),
        mensagem({ contact_id: "contato-b", status: "queued", ack: 0, created_at: minutosAtras(25) }),
        mensagem({ contact_id: "contato-c", status: "pending", ack: 0, created_at: minutosAtras(20) }),
      ],
    });
    const chamadasSem: string[] = [];
    const depsSem = {
      admin: adminSemEvidencia as never,
      reiniciar: async (n: string) => void chamadasSem.push(n),
      agora: AGORA,
    };
    expect(await sincronizarSessaoTravada(depsSem, sessao)).toBe("sem_mudanca");
    expect(chamadasSem).toEqual([]);
  });

  it("⭐ sessão muda reinicia; celular desligado (um destinatário) avisa sem reiniciar", async () => {
    // Estado 1: sessão MUDA — envios presos para destinatários DIFERENTES.
    const adminMuda = banco({
      messages: [
        entradaEm(180),
        mensagem({ contact_id: "contato-a", created_at: minutosAtras(30) }),
        mensagem({ contact_id: "contato-b", created_at: minutosAtras(25) }),
      ],
    });
    const chamadasMuda: string[] = [];
    const depsMuda = {
      admin: adminMuda as never,
      reiniciar: async (n: string) => void chamadasMuda.push(n),
      agora: AGORA,
    };
    expect(await sincronizarSessaoTravada(depsMuda, sessao)).toBe("reiniciada");
    expect(chamadasMuda).toEqual(["vendas"]);

    // Estado 2: CELULAR DESLIGADO — os envios presos são todos do MESMO
    // destinatário. A sessão está boa: avisa, mas não reinicia.
    const adminCelular = banco({
      messages: [
        entradaEm(180),
        mensagem({ contact_id: "contato-a", created_at: minutosAtras(30) }),
        mensagem({ contact_id: "contato-a", created_at: minutosAtras(25) }),
      ],
    });
    const chamadasCelular: string[] = [];
    const depsCelular = {
      admin: adminCelular as never,
      reiniciar: async (n: string) => void chamadasCelular.push(n),
      agora: AGORA,
    };
    expect(await sincronizarSessaoTravada(depsCelular, sessao)).toBe("avisada");
    expect(chamadasCelular).toEqual([]);
    expect(adminCelular.escritas.some((e) => e.tabela === "api_audit_log")).toBe(false);
    const aviso = adminCelular.escritas.find(
      (e) => e.tabela === "agent_inbox_items" && e.op === "insert",
    );
    expect(aviso?.payload).toMatchObject({
      kind: KIND_DO_AVISO,
      severity: "warn",
      ref_kind: "channel_session",
      ref_id: "sess-1",
    });
    const texto = aviso?.payload as { title?: string; body?: string };
    expect(texto.title).toContain("Aparelho sem confirmação:");
    expect(texto.body).not.toContain("leia o QR");
  });

  it("o aviso sai na hora do FUSO da organização, não na do contêiner (UTC)", async () => {
    // Lisboa em dezembro é UTC+0 e São Paulo é UTC-3: o mesmo instante tem de
    // sair 16:50 no aviso desta organização. Sem `timeZone`, o contêiner em UTC
    // gravaria 16:50 por acidente e o que roda em São Paulo, 13:50 — o defeito
    // some localmente e aparece em produção.
    const admin = banco({
      messages: [
        entradaEm(90),
        ...Array.from({ length: 21 }, (_, i) => mensagem({ created_at: minutosAtras(30 + i * 5) })),
      ],
      api_audit_log: [
        { action: ACAO_DE_AUDIT, resource_type: "channel_session", resource_id: "sess-1", created_at: minutosAtras(20) },
        { action: ACAO_DE_AUDIT, resource_type: "channel_session", resource_id: "sess-1", created_at: minutosAtras(40) },
      ],
    });
    const chamadas: string[] = [];
    const deps = {
      admin: admin as never,
      reiniciar: async (n: string) => void chamadas.push(n),
      agora: AGORA,
      // O mesmo caminho da rota: o fuso sai da LINHA da organização, não de uma
      // constante do teste — é ela que o contêiner em UTC não conhece.
      contextoDaOrganizacao: async () => {
        const { data } = await admin
          .from("organizations")
          .select("locale, timezone")
          .eq("id", "org-1")
          .maybeSingle();
        const linha = data as { locale?: string | null; timezone?: string | null } | null;
        return { idioma: normalizarIdioma(linha?.locale), fuso: fusoUtilizavel(linha?.timezone) };
      },
    };

    expect(await sincronizarSessaoTravada(deps, sessao)).toBe("avisada");
    const aviso = admin.escritas.find((e) => e.tabela === "agent_inbox_items" && e.op === "insert");
    expect((aviso?.payload as { body?: string }).body).toContain("desde 16:50");
  });
});