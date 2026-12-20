import { confirmedRuntime } from "@/tests/helpers/runtime-confirmation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { loadAuthUser } from "@/lib/auth/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { audit } from "@/lib/audit";

vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: vi.fn(),
  mfaEmDivida: vi.fn(async () => false),
  mfaEmDividaEstrita: vi.fn(async () => false),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
// A escrita da instalação passa por requirePlatformAdminEscrita (scope 'full' +
// MFA em dia): o dublê entrega a linha REAL de `platform_admins`, para que a
// regra rode de verdade em vez de ser encenada.
const pa = vi.hoisted(() => ({ row: null as Record<string, unknown> | null }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } } }),
    },
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        is: () => q,
        maybeSingle: async () => ({ data: pa.row }),
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
// A leitura do agendamento é controlada por caso; `agendamentoDaTela` (o recorte que a
// tela recebe) roda de verdade.
const agendamento = vi.hoisted(() => ({
  ler: vi.fn(async (): Promise<unknown> => null),
}));
vi.mock("@/lib/system/agendamento", async (original) => ({
  ...(await original<typeof import("@/lib/system/agendamento")>()),
  lerAgendamentoAtivo: agendamento.ler,
}));
const resend = vi.hoisted(() => ({ configurada: false }));
vi.mock("@/lib/email/resend", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  isEmailConfigured: async () => resend.configurada,
}));

const OWNER = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "dono@x.com",
  is_platform_admin: true,
};
const MEMBRO = { ...OWNER, id: "22222222-2222-4222-8222-222222222222", is_platform_admin: false };

let versionRow: Record<string, unknown>;
let runRow: Record<string, unknown> | null;
let inserted: Record<string, unknown> | null;
/**
 * Patch aplicado por um `.update(...)` em `system_update_runs` — usado para
 * provar que um run "dispatched" vencido (agente morto no meio) é fechado
 * como `failed` pelo PRÓPRIO POST, em vez de travar o botão pra sempre.
 */
let runUpdatePatch: Record<string, unknown> | null;
/**
 * Patch aplicado por um `.update(...)` em `system_version` — usado para provar
 * que o POST NÃO mantém um segundo estado de "alguém pediu" fora do run.
 */
let versionUpdatePatch: Record<string, unknown> | null;
/**
 * Erro que o INSERT em `system_update_runs` deve devolver neste caso — usado
 * para simular a corrida entre dois cliques quase simultâneos batendo no
 * índice único parcial `uniq_system_update_runs_dispatched` (migration 0090).
 */
let insertError: { code: string; message: string } | null;
/** Erro que a leitura (`maybeSingle`) de `system_version` deve devolver neste caso. */
let versionSelectError: { message: string } | null;
/** Erro que a leitura (`maybeSingle`) de `system_update_runs` deve devolver neste caso. */
let runSelectError: { message: string } | null;
/**
 * A linha de `platform_smtp_settings` que o dublê devolve — é ela que decide se
 * a instalação TEM SMTP, e portanto se o painel mostra o aviso (#2755).
 */
let smtpRow: Record<string, unknown> | null;
/** Erro que a leitura (`maybeSingle`) de `platform_smtp_settings` deve devolver. */
let smtpSelectError: { message: string } | null;

beforeEach(() => {
  vi.clearAllMocks();
  pa.row = {
    user_id: "11111111-1111-4111-8111-111111111111",
    scope: "full",
    mfa_required: false,
    revoked_at: null,
  };
  inserted = null;
  runRow = null;
  runUpdatePatch = null;
  versionUpdatePatch = null;
  insertError = null;
  versionSelectError = null;
  runSelectError = null;
  smtpRow = null;
  resend.configurada = false;
  smtpSelectError = null;
  versionRow = {
    id: 1,
    current_version: "1.0.0",
    latest_version: "1.1.0",
    off_release: false,
    // A seção da versão INSTALADA precisa estar aqui: sem ela, todo caso
    // exercitaria o caminho "faixa incompleta" e o caminho feliz nasceria sem
    // cobertura nenhuma.
    changelog_raw:
      "## [1.1.0] — 2026-08-02\n\n**⚠️ Requer atenção**\n\nreconecte o número.\n\n### Adicionado\n\n- botão.\n\n## [1.0.0] — 2026-08-01\n\n- primeira versão.\n",
    agent_last_seen_at: new Date().toISOString(),
    compare_failed: false,
    update_requested_at: null,
  };

  vi.mocked(createAdminClient).mockReturnValue({
    from: (table: string) => {
      // O double espelha o banco: `system_version` é sempre buscado por
      // `.eq("id", 1)`; `system_update_runs` é buscado tanto por
      // `.order().limit().maybeSingle()` (GET, pega o run mais recente,
      // qualquer status) quanto por `.eq("status","dispatched").order()
      // .limit().maybeSingle()` (POST, checa run em andamento). O `eq()`
      // do double PRECISA encadear para `order()` — se ele só devolvesse
      // `maybeSingle` direto, a chamada real do POST (`eq().order()...`)
      // quebraria com TypeError, e o teste "melhoraria" o mock em vez do
      // double refletir a query de verdade.
      const maybeSingle = async () => ({
        data:
          table === "system_version"
            ? versionRow
            : table === "platform_smtp_settings"
              ? smtpRow
              : runRow,
        error:
          table === "system_version"
            ? versionSelectError
            : table === "platform_smtp_settings"
              ? smtpSelectError
              : runSelectError,
      });
      return {
        select: () => ({
          eq: () => ({
            maybeSingle,
            order: () => ({ limit: () => ({ maybeSingle }) }),
          }),
          order: () => ({ limit: () => ({ maybeSingle }) }),
        }),
        insert: (row: Record<string, unknown>) => ({
          select: () => ({
            single: async () => {
              if (insertError) return { data: null, error: insertError };
              inserted = row;
              return { data: { id: "44444444-4444-4444-8444-444444444444", ...row }, error: null };
            },
          }),
        }),
        // Encadeável (`.update(patch).eq(...).eq(...)`, quantas vezes for) e
        // "thenable" só no fim — reflete a query real de expirar um run
        // ("...eq('id', x).eq('status','dispatched')") sem exigir um double
        // por chamada.
        update: (patch: Record<string, unknown>) => {
          const chain: { eq: () => typeof chain; then: Promise<{ error: null }>["then"] } = {
            eq: () => chain,
            then: (onFulfilled, onRejected) => {
              if (table === "system_update_runs") runUpdatePatch = patch;
              if (table === "system_version") versionUpdatePatch = patch;
              return Promise.resolve({ error: null }).then(onFulfilled, onRejected);
            },
          };
          return chain;
        },
      };
    },
  } as never);
});

// `SINGLE_SERVER` entra e sai por caso (o estado do SMTP depende dele): sem esta
// limpeza, o primeiro caso que o liga contaminaria todos os seguintes.
afterEach(() => {
  vi.unstubAllEnvs();
});

function get() {
  return new NextRequest("http://localhost/api/v1/system/version");
}
function post() {
  return new NextRequest("http://localhost/api/v1/system/update", { method: "POST" });
}

describe("GET /api/v1/system/version", () => {
  it("exige sessão", async () => {
    vi.mocked(loadAuthUser).mockResolvedValue(null as never);
    const { GET } = await import("../version/route");
    const res = await GET(get());
    expect(res.status).toBe(401);
    // `unauthenticated`, não `unauthorized`: o catálogo (lib/api/errors.ts)
    // reserva `unauthorized` ao segredo interno das rotas host↔app. Um
    // frontend que decide por `error.code` (ex.: redirecionar pro login só em
    // `unauthenticated`) não reagiria a um código trocado — a asserção é o
    // que teria pego essa troca antes da revisão.
    const body = await res.json();
    expect(body.error.code).toBe("unauthenticated");
  });

  it("quando a leitura de system_version falha, devolve 500", async () => {
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    versionSelectError = { message: "conexão caiu" };
    const { GET } = await import("../version/route");
    expect((await GET(get())).status).toBe(500);
  });

  it("quando a leitura do run mais recente falha, devolve 500", async () => {
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    runSelectError = { message: "conexão caiu" };
    const { GET } = await import("../version/route");
    expect((await GET(get())).status).toBe(500);
  });

  it("entrega só a versão para quem não é dono do servidor", async () => {
    vi.mocked(loadAuthUser).mockResolvedValue(MEMBRO as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.current_version).toBe("1.0.0");
    expect(body.data.is_owner).toBe(false);
    expect(body.data.update_available).toBeUndefined();
    expect(body.data.notes).toBeUndefined();
  });

  it("entrega o estado completo e a faixa do CHANGELOG para o dono", async () => {
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.update_available).toBe(true);
    expect(body.data.notes.sections.map((s: { version: string }) => s.version)).toEqual(["1.1.0"]);
    expect(body.data.notes.sections[0].body).toContain("botão");
    expect(body.data.notes.requires_attention).toEqual([
      { version: "1.1.0", texto: expect.stringContaining("reconecte o número") },
    ]);
    expect(body.data.notes.complete).toBe(true);
  });

  it("entrega TODAS as seções entre a instalada e a alvo, com o aviso do meio nomeado", async () => {
    // O defeito que esta faixa conserta: quem pula versões via só a seção-alvo,
    // e o aviso de ação manual da versão do meio desaparecia (commit ac9472c5).
    versionRow.current_version = "1.0.0";
    versionRow.latest_version = "1.2.0";
    versionRow.changelog_raw = [
      "## [1.2.0] — 2026-08-03",
      "",
      "### Adicionado",
      "",
      "- coisa nova.",
      "",
      "## [1.1.0] — 2026-08-02",
      "",
      "**⚠️ Requer atenção**",
      "",
      "reconecte o número.",
      "",
      "## [1.0.0] — 2026-08-01",
      "",
      "- primeira versão.",
      "",
    ].join("\n");
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.notes.sections.map((s: { version: string }) => s.version)).toEqual([
      "1.2.0",
      "1.1.0",
    ]);
    expect(body.data.notes.requires_attention.map((a: { version: string }) => a.version)).toEqual([
      "1.1.0",
    ]);
    expect(body.data.notes.complete).toBe(true);
  });

  it("declara faixa INCOMPLETA quando o texto não alcança a versão que está no ar", async () => {
    // O agente manda o CHANGELOG cortado em bytes. Um corpo truncado no meio da
    // frase é indistinguível de um corpo inteiro — sem este sinal, a tela
    // afirmaria completude que não tem.
    versionRow.changelog_raw = "## [1.1.0] — 2026-08-02\n\n### Adicionado\n\n- botão.\n";
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.notes.complete).toBe(false);
  });

  it("depois de um rollback a faixa parte da versão que VOLTOU AO AR, não da que quebrou", async () => {
    // `current_version` nomeia a versão que quebrou (o `git checkout` deu
    // certo; quem não subiu foi o container). Usar esse campo deixaria a faixa
    // vazia justamente para quem mais precisa lê-la.
    versionRow.current_version = "1.1.0";
    versionRow.latest_version = "1.1.0";
    runRow = {
      id: "run-1",
      status: "failed_rolled_back",
      from_version: "1.0.0",
      to_version: "1.1.0",
      last_step: null,
      log_tail: "",
      dispatched_at: new Date().toISOString(),
    } as never;
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.current_version).toBe("1.0.0");
    expect(body.data.notes.sections.map((s: { version: string }) => s.version)).toEqual(["1.1.0"]);
  });

  it("entrega compare_failed para a tela poder dizer 'não sei' em vez de 'está em dia'", async () => {
    versionRow.latest_version = "";
    versionRow.compare_failed = true;
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.compare_failed).toBe(true);
    // E não pode virar "há atualização": não sabemos que há.
    expect(body.data.update_available).toBe(false);
  });

  it("entrega has_known_release=false para distinguir 'nunca houve release' de 'à frente da publicada'", async () => {
    versionRow.latest_version = "";
    versionRow.off_release = true;
    versionRow.has_known_release = false;
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.has_known_release).toBe(false);
  });

  it("has_known_release default true quando a coluna nunca foi tocada por um heartbeat", async () => {
    delete versionRow.has_known_release;
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.has_known_release).toBe(true);
  });

  it("marca o agente como offline quando o heartbeat é velho", async () => {
    versionRow.agent_last_seen_at = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.agent_online).toBe(false);
  });

  /**
   * #3488 — A IDADE DO RETRATO CHEGA À TELA.
   *
   * Produção, 26/10: o host parou de gravar às 11h45, a v1.90.0 saiu às 14h07 e
   * às 16h a tela dizia "É a mais recente". `agent_online` não alcança o caso —
   * ele só abre às 24h. O que faltava era o retrato carregar a própria idade:
   * `latest_version` vazio + `compare_failed` falso + `has_known_release`
   * verdadeiro é, ao mesmo tempo, "conferi agora" e "parei de conferir há
   * horas". Os dois lados abaixo são o ponto: 4h de silêncio marca o retrato
   * como velho; 5 min (uma batida normal) NÃO marca.
   */
  it("⭐ retrato velho: 4h de silêncio marcam o retrato como velho, mesmo com o agente ainda 'online'", async () => {
    versionRow.agent_last_seen_at = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString();
    // O estado exato da janela: nada de versão nova ANUNCIADA, sem falha de
    // comparação declarada — o host simplesmente parou de falar.
    versionRow.latest_version = null;
    versionRow.compare_failed = false;
    versionRow.has_known_release = true;
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();

    expect(body.data.agent_online).toBe(true);
    expect(body.data.agent_stale).toBe(true);
    // A hora da última notícia vai junto: a tela diz DESDE QUANDO não sabe.
    expect(body.data.agent_last_seen_at).toBe(versionRow.agent_last_seen_at);
    expect(body.data.update_available).toBe(false);
  });

  it("⭐ CONTROLE — retrato fresco (batida de 5 min) não é marcado como velho", async () => {
    versionRow.agent_last_seen_at = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    versionRow.latest_version = null;
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();

    expect(body.data.agent_stale).toBe(false);
  });

  it.each([
    { idade: 30 * 60_000 - 1, velho: false, online: true },
    { idade: 30 * 60_000, velho: false, online: true },
    { idade: 30 * 60_000 + 1, velho: true, online: true },
    { idade: 24 * 60 * 60_000 - 1, velho: true, online: true },
    { idade: 24 * 60 * 60_000, velho: true, online: false },
  ])(
    "idade $idade ms: retrato velho=$velho e agente online=$online",
    async ({ idade, velho, online }) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const agora = new Date("2026-10-26T19:00:00.000Z");
        vi.setSystemTime(agora);
        versionRow.agent_last_seen_at = new Date(agora.getTime() - idade).toISOString();
        vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
        const { GET } = await import("../version/route");
        const body = await (await GET(get())).json();

        expect(body.data.agent_stale).toBe(velho);
        expect(body.data.agent_online).toBe(online);
        expect(body.data.agent_last_seen_at).toBe(versionRow.agent_last_seen_at);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("entrega as versões do run e o log da tentativa (o diagnóstico da falha)", async () => {
    // `current_version` é o `git describe` do HOST e, numa falha, já aponta
    // para a versão que QUEBROU (o checkout acontece antes de o app subir).
    // Quem sabe de onde saiu e para onde tentou ir é o run — e o log é o
    // único diagnóstico que o dono tem sem abrir um terminal.
    versionRow.current_version = "1.1.0";
    runRow = {
      id: "55555555-5555-4555-8555-555555555555",
      status: "failed_rolled_back",
      last_step: "banco",
      dispatched_at: new Date().toISOString(),
      from_version: "1.0.0",
      to_version: "1.1.0",
      log_tail: "✖ o app não respondeu ok",
    };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.run.from_version).toBe("1.0.0");
    expect(body.data.run.to_version).toBe("1.1.0");
    expect(body.data.run.log_tail).toContain("não respondeu ok");
    // A versão exibida é a do APP que está no ar (a que voltou), não o
    // checkout do host — que aponta para a que acabou de quebrar.
    expect(body.data.current_version).toBe("1.0.0");
    expect(body.data.update_available).toBe(true);
    expect(body.data.run.superseded).toBe(false);
  });

  /**
   * O ESTADO PERSISTIDO DA RODADA CHEGANDO À TELA — o coração do #1040.
   *
   * O kit grava disputa/retentativas/passada nas três colunas do run; quem
   * conta isso para quem clicou é ESTA rota. Se ela devolvesse só
   * sucesso/falha (o `status`), a tela continuaria contando uma história mais
   * simples que a acontecida — o aviso morreria no `.update.log`, no disco da
   * VPS, exatamente como o issue descreve.
   */
  it("⭐ devolve a rodada do banco do run — disputa, retentativas e passada", async () => {
    versionRow.current_version = "1.0.0";
    runRow = {
      id: "55555555-5555-4555-8555-555555555555",
      status: "success",
      last_step: "app",
      dispatched_at: new Date().toISOString(),
      from_version: "1.0.0",
      to_version: "1.1.0",
      log_tail: "deadlock detected … 2ª passada fechou",
      disputa_de_banco: true,
      retentativas_do_banco: 1,
      passada_do_banco: 2,
    };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();

    expect(body.data.run.status).toBe("success");
    expect(body.data.run.rodada_do_banco).toEqual({
      disputa: true,
      retentativas: 1,
      passada: 2,
    });
  });

  it("coluna nula é 'não medido': a rota devolve null, não zero", async () => {
    // Rodada que não passou pelo banco (atualização só de código) deixa as três
    // colunas nulas. `null` é o que mantém a tela calada; `0` viraria a frase
    // "não houve disputa" para uma disputa que ninguém mediu.
    versionRow.current_version = "1.0.0";
    runRow = {
      id: "55555555-5555-4555-8555-555555555555",
      status: "success",
      last_step: "codigo",
      dispatched_at: new Date().toISOString(),
      from_version: "1.0.0",
      to_version: "1.1.0",
      log_tail: "",
      disputa_de_banco: null,
      retentativas_do_banco: null,
      passada_do_banco: null,
    };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();

    expect(body.data.run.rodada_do_banco).toBeNull();
  });

  it("depois de um rollback, quem não é dono também vê a versão que está no ar", async () => {
    versionRow.current_version = "1.1.0";
    runRow = {
      id: "55555555-5555-4555-8555-555555555555",
      status: "failed_rolled_back",
      last_step: "banco",
      dispatched_at: new Date().toISOString(),
      from_version: "1.0.0",
      to_version: "1.1.0",
      log_tail: "",
    };
    vi.mocked(loadAuthUser).mockResolvedValue(MEMBRO as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    // O rodapé da sidebar é o mesmo componente para todo mundo: se as duas
    // respostas divergissem, dois usuários da mesma instalação leriam versões
    // diferentes na mesma tela.
    expect(body.data.current_version).toBe("1.0.0");
  });

  it("um rollback que já foi SUPERADO por um deploy posterior não decide mais a versão", async () => {
    // Medido em produção: um run `failed_rolled_back` de 28/08 fazia o rodapé
    // anunciar `3414a2df` em 05/09, oito dias e vários deploys depois. A
    // heurística de rollback estava certa — ela existe porque, no instante da
    // falha, o checkout do host já é a versão nova e o contêiner voltou para a
    // velha — mas não tinha fim de validade, e o app troca por caminhos que não
    // criam run nenhum (`docker compose up -d`, deploy por CI, `update.sh` no
    // terminal). O desempate é temporal: se o agente do host gravou
    // `system_version` DEPOIS de o run terminar, ele viu o mundo mais recente.
    versionRow.current_version = "1.2.0";
    versionRow.updated_at = "2026-09-05T15:35:02.000Z";
    runRow = {
      id: "66666666-6666-4666-8666-666666666666",
      status: "failed_rolled_back",
      last_step: "banco",
      dispatched_at: "2026-08-28T01:47:53.000Z",
      finished_at: "2026-08-28T01:51:52.000Z",
      from_version: "1.0.0",
      to_version: "1.1.0",
      log_tail: "",
    };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.current_version).toBe("1.2.0");
    // O run continua na resposta: ele é o diagnóstico daquela falha. O que ele
    // deixa de fazer é NOMEAR a versão no ar — e prender a tela no aviso dele.
    expect(body.data.run.from_version).toBe("1.0.0");
    expect(body.data.run.superseded).toBe(true);
  });

  it("uma falha superada não prende a tela: sai versão nova e o botão volta", async () => {
    // Medido em produção: rollback de 13/09 (1.20.0), 1.23.0 subida pelo
    // `update.sh` no terminal em 14/09, 1.27.2 publicada em 15/09. A tela
    // mostrava o aviso de 13/09 SEM botão — e só um clique nesse botão criaria
    // o run novo que tiraria o aviso dali. A resposta precisa dizer que a
    // falha não é mais o estado do servidor, para a tela cair na oferta normal.
    versionRow.current_version = "1.23.0";
    versionRow.latest_version = "1.27.2";
    versionRow.updated_at = "2026-09-15T20:00:00.000Z";
    runRow = {
      id: "88888888-8888-4888-8888-888888888888",
      status: "failed_rolled_back",
      last_step: "codigo",
      dispatched_at: "2026-09-13T15:40:00.000Z",
      finished_at: "2026-09-13T15:43:00.000Z",
      from_version: "1c9a46a1",
      to_version: "1.20.0",
      log_tail: "",
    };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.current_version).toBe("1.23.0");
    expect(body.data.update_available).toBe(true);
    expect(body.data.run.superseded).toBe(true);
  });

  it("`failed` superado por deploy posterior também solta a tela", async () => {
    versionRow.current_version = "1.2.0";
    versionRow.updated_at = "2026-09-05T15:35:02.000Z";
    runRow = {
      id: "99999999-9999-4999-8999-999999999999",
      status: "failed",
      last_step: "app",
      dispatched_at: "2026-08-28T01:47:53.000Z",
      finished_at: "2026-08-28T01:51:52.000Z",
      from_version: "1.0.0",
      to_version: "1.1.0",
      log_tail: "",
    };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.run.superseded).toBe(true);
  });

  it("`failed` com o host ainda na versão que quebrou continua valendo", async () => {
    // O host bater depois do fim do run não basta: reportando a versão que o
    // run tentou instalar, é o app preso nela — o aviso e o comando de volta
    // são exatamente o que o dono precisa ver.
    versionRow.current_version = "1.1.0";
    versionRow.updated_at = "2026-09-05T15:35:02.000Z";
    runRow = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      status: "failed",
      last_step: "app",
      dispatched_at: "2026-08-28T01:47:53.000Z",
      finished_at: "2026-08-28T01:51:52.000Z",
      from_version: "1.0.0",
      to_version: "1.1.0",
      log_tail: "",
    };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.run.superseded).toBe(false);
  });

  it("reinstalar a MESMA versão que falhou: confirmação posterior de todos os serviços solta a tela", async () => {
    // O caso que a prova temporal não alcança por construção — o host reporta
    // `to_version`, que é uma das duas do run. Medido em produção (18/09): a
    // 1.33.0 falhou porque as imagens ainda não estavam publicadas, meia hora
    // depois o mesmo `update.sh --force` instalou a 1.33.0 e o app voltou
    // saudável nela; a tela seguiu anunciando a falha e, sem botão, bloqueou a
    // 1.35.0 já publicada. Quem desmente é a imagem deste contêiner.
    // A versão vem de DENTRO da imagem (`APP_VERSION`, gravada no build), não
    // do `APP_IMAGE` do `.env` — ver o caso do rollback do agente, abaixo.
    vi.stubEnv("APP_VERSION", "1.33.0");
    versionRow.runtime_confirmation = confirmedRuntime("1.33.0");
    versionRow.agent_last_seen_at = new Date().toISOString();
    // `v1.33.0` como o `git describe` do host escreve — igual ao `to_version`
    // do run, que é o que faz a prova temporal empatar.
    versionRow.current_version = "v1.33.0";
    versionRow.latest_version = "1.35.0";
    versionRow.updated_at = "2026-09-18T22:20:02.000Z";
    runRow = {
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      status: "failed_rolled_back",
      last_step: "app",
      dispatched_at: "2026-09-18T03:13:07.000Z",
      finished_at: "2026-09-18T03:23:24.000Z",
      from_version: "v1.32.1",
      to_version: "v1.33.0",
      log_tail: "",
    };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.run.superseded).toBe(true);
    // E a versão no ar deixa de ser a `from_version` do rollback.
    expect(body.data.current_version).toBe("1.33.0");
    expect(body.data.update_available).toBe(true);
    vi.unstubAllEnvs();
  });

  it("rollback do agente: `APP_IMAGE` ainda nomeia a versão que falhou, e o aviso FICA", async () => {
    // O estado que o `agent.sh` PRODUZ, e que nenhum outro caso cobre: o
    // `update.sh` grava `APP_IMAGE=…:<alvo>` no `.env` antes de puxar e subir
    // (`update.sh:291,307,343`), e o rollback passa a imagem anterior só pelo
    // shell (`agent.sh:313-316`), corrigindo o `.env` depois (`:323`). Como o
    // compose usa `env_file: .env` (`docker-compose.prod.yml:38`), o contêiner
    // revertido responde com `APP_IMAGE` apontando para a versão que FALHOU.
    // Ler dali daria o rollback por desmentido bem quando ele é real: o aviso
    // sumiria e a tela anunciaria como no ar a versão que quebrou.
    vi.stubEnv("APP_IMAGE", "ghcr.io/org/app:1.33.0");
    vi.stubEnv("APP_VERSION", "1.32.1");
    versionRow.current_version = "v1.33.0";
    versionRow.updated_at = "2026-09-18T22:20:02.000Z";
    runRow = {
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      status: "failed_rolled_back",
      last_step: "app",
      dispatched_at: "2026-09-18T03:13:07.000Z",
      finished_at: "2026-09-18T03:23:24.000Z",
      from_version: "v1.32.1",
      to_version: "v1.33.0",
      log_tail: "",
    };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.run.superseded).toBe(false);
    expect(body.data.current_version).toBe("v1.32.1");
    vi.unstubAllEnvs();
  });

  it("rollback de verdade: o app roda a versão anterior e o aviso continua de pé", async () => {
    vi.stubEnv("APP_VERSION", "1.32.1");
    versionRow.current_version = "v1.33.0";
    versionRow.updated_at = "2026-09-18T22:20:02.000Z";
    runRow = {
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      status: "failed_rolled_back",
      last_step: "app",
      dispatched_at: "2026-09-18T03:13:07.000Z",
      finished_at: "2026-09-18T03:23:24.000Z",
      from_version: "v1.32.1",
      to_version: "v1.33.0",
      log_tail: "",
    };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.run.superseded).toBe(false);
    expect(body.data.current_version).toBe("v1.32.1");
    vi.unstubAllEnvs();
  });

  it("volta automática (#2757): sem autor e fechada no instante em que nasceu", async () => {
    const agora = "2026-10-16T17:10:00.000Z";
    runRow = {
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      status: "failed_rolled_back",
      last_step: null,
      dispatched_at: agora,
      finished_at: agora,
      from_version: "1.0.0",
      to_version: "1.1.0",
      log_tail: "o site não respondeu",
      requested_by: null,
    };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.run.volta_automatica).toBe(true);
    expect(body.data.run.finished_at).toBe(agora);
  });

  it("CONTROLE — run pedido por alguém que saiu (requested_by nulo pela FK) não vira 'voltou sozinho'", async () => {
    runRow = {
      id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      status: "failed_rolled_back",
      last_step: "app",
      dispatched_at: "2026-10-16T17:00:00.000Z",
      finished_at: "2026-10-16T17:08:00.000Z",
      from_version: "1.0.0",
      to_version: "1.1.0",
      log_tail: "",
      requested_by: null,
    };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.run.volta_automatica).toBe(false);
  });

  it("terminou BEM e o host ainda não bateu: a tela diz que o pedido terminou — sem afirmar a versão nova", async () => {
    // O defeito: `run_result` com sucesso fecha o run e NÃO toca
    // `current_version` — quem escreve essa coluna é o heartbeat do host, de 5
    // em 5 minutos. Nessa janela `latest !== current` continuava verdadeiro e a
    // tela voltava do reinício oferecendo "Atualizar agora" para a versão que
    // acabou de ser instalada. Para tapar isso a rota PROMOVIA o `to_version` do
    // run a versão em execução — e é essa promoção que a issue 1101 mediu: com
    // o host calado (agente morto, cron removido, token vencido), a tela
    // anunciava `1.32.0` indefinidamente com o container rodando `1.23.0`.
    //
    // Agora a rota conta o que sabe: o pedido terminou (`just_updated`), a
    // versão em execução continua sendo a última que o HOST confirmou, e o alvo
    // viaja no run para a tela nomeá-lo como pedido. O botão continua escondido
    // enquanto a janela vale — reoferecer era o outro defeito.
    //
    // Datas relativas ao relógio de parede desta suíte: o caso é "o host está
    // calado desde antes do fim do run", e a janela de `sucessoJaInstalado` tem
    // prazo — data fixa viraria caso vencido sozinha, com o tempo real.
    const agora = Date.now();
    versionRow.current_version = "1.0.0";
    versionRow.latest_version = "1.1.0";
    versionRow.updated_at = new Date(agora - 6 * 60 * 1000).toISOString();
    runRow = {
      id: "77777777-7777-4777-8777-777777777777",
      status: "success",
      last_step: "banco",
      dispatched_at: new Date(agora - 7 * 60 * 1000).toISOString(),
      finished_at: new Date(agora - 5 * 60 * 1000).toISOString(),
      from_version: "1.0.0",
      to_version: "1.1.0",
      log_tail: "",
    };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(
      body.data.current_version,
      "versão que o host não confirmou não vira versão instalada",
    ).toBe("1.0.0");
    expect(
      body.data.run.to_version,
      "o alvo continua viajando no run — é assim que a tela nomeia o pedido",
    ).toBe("1.1.0");
    expect(
      body.data.update_available,
      "a tela voltaria oferecendo a versão que acabou de ser instalada",
    ).toBe(false);
    expect(body.data.just_updated).toBe(true);
  });

  it("passado o prazo da janela, o host calado volta a falar pela versão em execução", async () => {
    // O outro lado da mesma regra, e o fim do defeito: a assunção da janela
    // NÃO é eterna. Depois de `RUN_STALE_AFTER_MS` do fim do run sem nenhuma
    // batida, quem afirma a versão instalada é a última que o host confirmou —
    // e a versão-alvo volta a ser um pedido em aberto, com o botão de volta.
    const agora = Date.now();
    versionRow.current_version = "1.0.0";
    versionRow.latest_version = "1.1.0";
    versionRow.updated_at = new Date(agora - 40 * 60 * 1000).toISOString();
    runRow = {
      id: "77777777-7777-4777-8777-777777777777",
      status: "success",
      last_step: "banco",
      dispatched_at: new Date(agora - 20 * 60 * 1000).toISOString(),
      finished_at: new Date(agora - 16 * 60 * 1000).toISOString(),
      from_version: "1.0.0",
      to_version: "1.1.0",
      log_tail: "",
    };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.just_updated).toBe(false);
    expect(body.data.current_version).toBe("1.0.0");
    expect(body.data.update_available).toBe(true);
  });

  it("o host confirmou: a janela se fecha sozinha, sem ninguém limpar nada", async () => {
    // O fim de validade. Depois da batida, quem manda volta a ser o host —
    // senão um run de sucesso nomearia a versão no ar para sempre, que é
    // exatamente o defeito que o `rollbackFoiSuperado` já pagou uma vez.
    versionRow.current_version = "1.1.0";
    versionRow.latest_version = "1.1.0";
    versionRow.updated_at = "2026-09-11T14:05:00.000Z";
    runRow = {
      id: "77777777-7777-4777-8777-777777777777",
      status: "success",
      last_step: "banco",
      dispatched_at: "2026-09-11T13:58:00.000Z",
      finished_at: "2026-09-11T14:00:00.000Z",
      from_version: "1.0.0",
      to_version: "1.1.0",
      log_tail: "",
    };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.current_version).toBe("1.1.0");
    expect(body.data.just_updated).toBe(false);
  });

  it("o pedido em espera carrega `dispatched_at` — é o relógio da tela", async () => {
    // Entre o clique e o agente pegar o pedido passam até 5 minutos, e nesse
    // tempo `last_step` é nulo: a tela mostrava quatro círculos vazios, imóveis,
    // sem nada que distinguisse "esperando" de "travou". Sem esta data não há
    // como contar o tempo — e recarregar a página não pode zerar a conta, então
    // ela vem do servidor, nunca de quando a aba abriu.
    runRow = {
      id: "88888888-8888-4888-8888-888888888888",
      status: "dispatched",
      last_step: null,
      dispatched_at: "2026-09-11T13:58:00.000Z",
      finished_at: null,
      from_version: "1.0.0",
      to_version: "1.1.0",
      log_tail: "",
    };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.run.dispatched_at).toBe("2026-09-11T13:58:00.000Z");
    expect(body.data.run.last_step).toBeNull();
    expect(body.data.just_updated).toBe(false);
  });

  it("sem `finished_at`, o run velho ainda decide — ausência de prova não é prova de deploy", async () => {
    // A guarda acima só pode agir quando existe o par de datas. Um run gravado
    // por uma versão antiga do agente não tem `finished_at`, e aí o
    // comportamento anterior é o seguro: o rollback é a informação mais
    // específica que a instalação tem sobre o que está no ar.
    versionRow.current_version = "1.1.0";
    versionRow.updated_at = "2026-09-05T15:35:02.000Z";
    runRow = {
      id: "77777777-7777-4777-8777-777777777777",
      status: "failed_rolled_back",
      last_step: "banco",
      dispatched_at: "2026-08-28T01:47:53.000Z",
      finished_at: null,
      from_version: "1.0.0",
      to_version: "1.1.0",
      log_tail: "",
    };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.current_version).toBe("1.0.0");
    expect(body.data.run.superseded).toBe(false);
  });

  it("deriva unknown num run parado há muito tempo", async () => {
    runRow = {
      id: "55555555-5555-4555-8555-555555555555",
      status: "dispatched",
      last_step: "banco",
      dispatched_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.run.status).toBe("unknown");
  });

  it("run agendado pela janela de manutenção não vira unknown e devolve a hora (#4334)", async () => {
    const agendado = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();
    runRow = {
      id: "55555555-5555-4555-8555-555555555555",
      status: "dispatched",
      last_step: null,
      dispatched_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      scheduled_for: agendado,
    };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("../version/route");
    const body = await (await GET(get())).json();
    expect(body.data.run.status).toBe("dispatched");
    expect(body.data.run.scheduled_for).toBe(agendado);
  });
});

describe("POST /api/v1/system/update", () => {
  it("exige sessão", async () => {
    vi.mocked(loadAuthUser).mockResolvedValue(null as never);
    const { POST } = await import("../update/route");
    const res = await POST(post());
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error.code).toBe("unauthenticated");
  });

  it("nega para quem não é dono do servidor", async () => {
    pa.row = null;
    vi.mocked(loadAuthUser).mockResolvedValue(MEMBRO as never);
    const { POST } = await import("../update/route");
    expect((await POST(post())).status).toBe(403);
    expect(inserted).toBeNull();
  });

  it("nega o platform admin somente leitura (support_readonly) com forbidden_scope", async () => {
    pa.row = { ...pa.row, scope: "support_readonly" };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { POST } = await import("../update/route");
    const res = await POST(post());
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("forbidden_scope");
    expect(inserted).toBeNull();
  });

  it("quando a leitura de system_version falha, devolve 500 e não 409", async () => {
    // Sem checar o erro do select, `current`/`latest` viram "" e o fluxo cai
    // no 409 otimista de "você já está em dia" — a pior mensagem possível
    // bem na hora de uma falha de infraestrutura real.
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    versionSelectError = { message: "conexão caiu" };
    const { POST } = await import("../update/route");
    const res = await POST(post());
    expect(res.status).toBe(500);
    expect(inserted).toBeNull();
  });

  it("cria o run como ÚNICA ordem — sem um segundo estado em system_version", async () => {
    // O run insere e o flag `update_requested_at` marcava a mesma coisa em
    // outra tabela, sem transação e sem checar erro: falhando o segundo write,
    // a rota respondia 200, a tela mostrava a barra de passos e o agente nunca
    // pegava o pedido. Quem pediu e quando vive no run e no audit log.
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { POST } = await import("../update/route");
    expect((await POST(post())).status).toBe(200);
    expect(inserted).toMatchObject({
      from_version: "1.0.0",
      to_version: "1.1.0",
      status: "dispatched",
      requested_by: OWNER.id,
    });
    expect(versionUpdatePatch).toBeNull();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "system.update_requested" }),
    );
  });

  it("recusa um segundo pedido enquanto há run em andamento", async () => {
    runRow = {
      id: "55555555-5555-4555-8555-555555555555",
      status: "dispatched",
      dispatched_at: new Date().toISOString(),
    };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { POST } = await import("../update/route");
    expect((await POST(post())).status).toBe(409);
    // Run recente: não é expirado — nenhum UPDATE de expiração deve rolar.
    expect(runUpdatePatch).toBeNull();
  });

  it("expira um run 'dispatched' abandonado (agente morto há mais de 15min) e aceita o pedido novo", async () => {
    // Sem isto, o botão travaria PRA SEMPRE: o índice único parcial (migration
    // 0090) recusa qualquer novo run enquanto existir um "dispatched", e nada
    // nunca expirava um sozinho — só o agente reportando (que é justamente
    // quem morreu) fechava o run.
    runRow = {
      id: "55555555-5555-4555-8555-555555555555",
      status: "dispatched",
      dispatched_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(), // 1h atrás > 15min (RUN_STALE_AFTER_MS)
    };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { POST } = await import("../update/route");
    const res = await POST(post());
    expect(res.status).toBe(200);
    expect(runUpdatePatch).toMatchObject({ status: "failed" });
    expect(inserted).toMatchObject({
      from_version: "1.0.0",
      to_version: "1.1.0",
      status: "dispatched",
    });
  });

  it("recusa quando já está na última versão", async () => {
    versionRow.latest_version = "1.0.0";
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { POST } = await import("../update/route");
    expect((await POST(post())).status).toBe(409);
  });

  it("converte a violação do índice único (corrida de dois cliques) em 409, não 500", async () => {
    // O check "já existe run em andamento" é só otimização — não é exclusão
    // mútua. Sob corrida, os dois requests passam por ele (runRow === null
    // pros dois) e só o segundo INSERT bate no índice único parcial
    // `uniq_system_update_runs_dispatched`. O Postgres devolve 23505; a rota
    // precisa tratar isso como o MESMO estado de negócio do check acima, não
    // deixar vazar como 500.
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    insertError = {
      code: "23505",
      message:
        'duplicate key value violates unique constraint "uniq_system_update_runs_dispatched"',
    };
    const { POST } = await import("../update/route");
    const res = await POST(post());
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error.code).toBe("state_conflict");
    expect(body.error.message).toBe("Já existe uma atualização em andamento.");
  });
});

/**
 * #2755 (item 3): O PAINEL DE ATUALIZAÇÃO PRECISA SABER — E SÓ O DONO PRECISA.
 *
 * O aviso de "sem SMTP" no painel lê este campo. Ele nasce do caminho de leitura
 * que já existe (`lerSmtp`, o mesmo que a tela /admin/email usa) e da régua da
 * ação que sofre com o problema (`semSmtpNaInstalacao`): host E remetente, só no
 * servidor único, e só quando o BANCO respondeu — um soluço dele não é falta de
 * configuração. Quem não é dono não recebe o campo: aviso sem ação disponível é
 * só ansiedade.
 */
describe("GET /api/v1/system/version — o estado do SMTP da instalação", () => {
  const LINHA_COM_SMTP = {
    smtp_host: "smtp.revenda.com.br",
    smtp_port: 587,
    smtp_security: "starttls",
    smtp_username: "nao-responda@revenda.com.br",
    smtp_password_encrypted: null,
    from_email: "nao-responda@revenda.com.br",
    from_name: "Revenda",
  };

  async function corpo() {
    const { GET } = await import("../version/route");
    return (await GET(get())).json();
  }

  it("⭐ servidor único sem SMTP: o dono recebe smtp_configured: false", async () => {
    vi.stubEnv("SINGLE_SERVER", "1");
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);

    const body = await corpo();

    expect(body.data.smtp_configured).toBe(false);
  });

  it("⭐ CONTROLE — com SMTP salvo na tela: smtp_configured: true e o painel fica calado", async () => {
    vi.stubEnv("SINGLE_SERVER", "1");
    smtpRow = LINHA_COM_SMTP;
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);

    const body = await corpo();

    expect(body.data.smtp_configured).toBe(true);
  });

  it("⭐ servidor único sem SMTP, com a Resend: smtp_configured: true — o kit a leva ao login (#3039)", async () => {
    vi.stubEnv("SINGLE_SERVER", "1");
    resend.configurada = true;
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);

    const body = await corpo();

    expect(body.data.smtp_configured).toBe(true);
  });

  it("banco que NÃO respondeu não vira 'sem SMTP' — soluço não é falta de configuração", async () => {
    // Quem lê o aviso vai configurar uma coisa que talvez já esteja lá: "não sei"
    // não pode sair da rota disfarçado de "não tem".
    vi.stubEnv("SINGLE_SERVER", "1");
    smtpSelectError = { message: "relation does not exist" };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);

    const body = await corpo();

    expect(body.data.smtp_configured).toBe(true);
  });

  it("fora do servidor único o login tem e-mail próprio: não há o que avisar", async () => {
    vi.stubEnv("SINGLE_SERVER", "");
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);

    const body = await corpo();

    expect(body.data.smtp_configured).toBe(true);
  });

  it("quem não é dono não recebe o campo — é ele quem configura, e aviso sem ação é ansiedade", async () => {
    vi.stubEnv("SINGLE_SERVER", "1");
    vi.mocked(loadAuthUser).mockResolvedValue(MEMBRO as never);

    const body = await corpo();

    expect(body.data.smtp_configured).toBeUndefined();
  });
});

describe("runtime identity through native routes", () => {
  it("reports a customized verified base instead of an old checkout and keeps updates separate", async () => {
    versionRow.current_version = "deadbeef";
    versionRow.off_release = true;
    versionRow.latest_version = "v1.89.0";
    versionRow.runtime_confirmation = confirmedRuntime("1.89.0", new Date().toISOString(), true);
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("./route");
    let data = (await (await GET(get())).json()).data;
    expect(data.current_version).toBe("1.89.0");
    expect(data.identity).toMatchObject({ status: "confirmed", customized: true });
    expect(data.update_available).toBe(false);
    versionRow.latest_version = "v1.90.0";
    data = (await (await GET(get())).json()).data;
    expect(data.update_available).toBe(true);
    expect(data.manual_reconciliation_required).toBe(true);
    const { POST } = await import("../update/route");
    expect((await POST(post())).status).toBe(409);
    expect(inserted).toBeNull();
  });

  it("allows a later official release from a verified official runtime", async () => {
    versionRow.current_version = "old-checkout";
    versionRow.latest_version = "v1.90.0";
    versionRow.runtime_confirmation = confirmedRuntime("1.89.0");
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("./route");
    const data = (await (await GET(get())).json()).data;
    expect(data.identity.customized).toBe(false);
    expect(data.update_available).toBe(true);
    const { POST } = await import("../update/route");
    expect((await POST(post())).status).toBe(200);
    expect(inserted).toMatchObject({ from_version: "1.89.0", to_version: "v1.90.0" });
  });

  it("does not clear a failure or offer deployment from a divergent snapshot", async () => {
    vi.stubEnv("APP_VERSION", "1.89.0");
    const snapshot = confirmedRuntime("1.89.0");
    snapshot.services[1]!.revision = "c".repeat(40);
    versionRow.runtime_confirmation = snapshot;
    versionRow.current_version = "1.89.0";
    runRow = {
      status: "failed_rolled_back",
      from_version: "1.88.0",
      to_version: "1.89.0",
      finished_at: "2026-10-20T11:00:00.000Z",
    };
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("./route");
    const data = (await (await GET(get())).json()).data;
    expect(data.identity.status).toBe("divergent");
    expect(data.current_version).toBe("");
    expect(data.run.superseded).toBe(false);
    expect(data.update_available).toBe(false);
    const { POST } = await import("../update/route");
    expect((await POST(post())).status).toBe(409);
    expect(inserted).toBeNull();
  });
});

describe("capacidade de força apresentada ao dono", () => {
  it("expõe o anúncio apenas com a observação oficial recente", async () => {
    const snapshot = { ...confirmedRuntime("1.89.0"), supports_forced_update: true };
    versionRow.runtime_confirmation = snapshot;
    versionRow.agent_last_seen_at = snapshot.collected_at;
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("./route");
    expect((await (await GET(get())).json()).data.force_update_supported).toBe(true);
    snapshot.services[1]!.healthy = false;
    expect((await (await GET(get())).json()).data.force_update_supported).toBe(false);
  });
  it("confirmação antiga sem anúncio não autoriza a tela a prometer força", async () => {
    versionRow.runtime_confirmation = confirmedRuntime("1.89.0");
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("./route");
    expect((await (await GET(get())).json()).data.force_update_supported).toBe(false);
  });
});

/**
 * #4955 — A RELEASE QUE SAIU E O HOST AINDA NÃO PÔDE OFERECER.
 *
 * O batimento carrega DUAS verdades sobre a mesma pergunta: `latest_version`
 * (o que o host ANUNCIA, e o que o botão instala) e
 * `runtime_confirmation.published_release` (o que ele VIU publicado). Nos dois
 * primeiros minutos de uma release — ou enquanto o run de publicação está pela
 * metade — elas divergem de propósito: a etiqueta existe, a imagem ainda não.
 *
 * Medido na instalação 1.116.0: `published_release: v1.118.0` com
 * `latest_version` vazio saía da rota como `update_available: false` +
 * `official_latest_version: v1.118.0`, e a tela dizia "É a mais recente. Não há
 * nada a fazer." logo abaixo de "Última release oficial: 1.118.0".
 *
 * A rota passa a nomear o preparo (`pending_release_version`) — e só quando a
 * comparação foi feita de verdade. O CONTROLE importa tanto quanto o caso: sem
 * ele, marcar tudo como "preparando" passaria, e a tela voltaria a mentir pelo
 * outro lado.
 */
describe("#4955 — release publicada que ainda não pode ser oferecida", () => {
  async function estado() {
    vi.mocked(loadAuthUser).mockResolvedValue(OWNER as never);
    const { GET } = await import("./route");
    return (await (await GET(get())).json()).data;
  }

  it("⭐ published_release preenchido com latest_version vazio: o preparo tem nome", async () => {
    versionRow.current_version = "old-checkout";
    versionRow.latest_version = "";
    versionRow.runtime_confirmation = {
      ...confirmedRuntime("1.116.0"),
      published_release: "v1.118.0",
    };

    const data = await estado();

    expect(data.current_version).toBe("1.116.0");
    expect(data.official_latest_version).toBe("v1.118.0");
    expect(data.pending_release_version).toBe("v1.118.0");
    // O botão continua fora: sem imagem, clicar pararia o sistema para instalar
    // o que não existe. O que muda é a tela poder DIZER por que ele não está aí.
    expect(data.update_available).toBe(false);
  });

  it("os dois formatos preenchidos: há atualização e NADA pendente", async () => {
    versionRow.current_version = "old-checkout";
    versionRow.latest_version = "v1.118.0";
    versionRow.runtime_confirmation = {
      ...confirmedRuntime("1.116.0"),
      published_release: "v1.118.0",
    };

    const data = await estado();

    expect(data.update_available).toBe(true);
    expect(data.pending_release_version).toBeNull();
  });

  it("CONTROLE — published_release igual à versão em execução não vira 'preparando'", async () => {
    versionRow.current_version = "old-checkout";
    versionRow.latest_version = "";
    versionRow.runtime_confirmation = {
      ...confirmedRuntime("1.116.0"),
      published_release: "v1.116.0",
    };

    const data = await estado();

    expect(data.pending_release_version).toBeNull();
    expect(data.update_available).toBe(false);
  });

  it("CONTROLE — host que não conseguiu comparar diz 'não sei', não 'está sendo preparada'", async () => {
    versionRow.current_version = "old-checkout";
    versionRow.latest_version = "";
    versionRow.compare_failed = true;
    versionRow.runtime_confirmation = {
      ...confirmedRuntime("1.116.0"),
      published_release: "v1.118.0",
    };

    const data = await estado();

    expect(data.compare_failed).toBe(true);
    expect(data.pending_release_version).toBeNull();
  });

  it("CONTROLE — batimento antigo, sem published_release: uma fonte só, sem contradição", async () => {
    // Kit velho continua entendido: sem `published_release`, `official_latest_version`
    // cai no MESMO `latest_version` que `update_available` usa — as duas frases da
    // tela nunca podem divergir, porque são a mesma.
    versionRow.current_version = "1.116.0";
    versionRow.latest_version = "";
    versionRow.runtime_confirmation = null;

    const data = await estado();

    expect(data.official_latest_version).toBe("");
    expect(data.pending_release_version).toBeNull();
    expect(data.update_available).toBe(false);
  });
});

describe("GET /api/v1/system/version — o agendamento (`schedule`)", () => {
  async function estado(usuario: typeof OWNER = OWNER) {
    vi.mocked(loadAuthUser).mockResolvedValue(usuario as never);
    const { GET } = await import("./route");
    return (await (await GET(get())).json()).data;
  }
  const retrato = (parcial: Record<string, unknown> = {}) => ({
    agendamento: {
      id: "ag-1",
      status: "scheduled",
      scheduled_at: new Date(Date.now() + 3 * 3_600_000).toISOString(),
      created_at: new Date().toISOString(),
      to_version: "1.1.0",
      deferred_reason: null,
      run_id: null,
      ...parcial,
    },
    run: null,
  });

  it("sem agendamento: `schedule` é null", async () => {
    expect((await estado()).schedule).toBeNull();
  });

  it("o admin recebe o agendamento com versão travada, motivo do adiamento e os dois sinais", async () => {
    agendamento.ler.mockResolvedValueOnce(retrato({ deferred_reason: "extension_preparing" }));
    versionRow.latest_version = "1.2.0";
    const { schedule } = await estado();
    expect(schedule).toMatchObject({
      id: "ag-1",
      to_version: "1.1.0",
      status: "scheduled",
      deferred_reason: "extension_preparing",
      overdue: false,
      newer_version_available: true,
    });
    expect(Object.keys(schedule).sort()).toEqual([
      "deferred_reason",
      "id",
      "newer_version_available",
      "overdue",
      "scheduled_at",
      "status",
      "to_version",
    ]);
  });

  it("agendamento vencido além da tolerância sem despacho vem como `overdue`", async () => {
    agendamento.ler.mockResolvedValueOnce(
      retrato({ scheduled_at: new Date(Date.now() - 45 * 60_000).toISOString() }),
    );
    expect((await estado()).schedule.overdue).toBe(true);
  });

  it("quem não é admin NÃO recebe `schedule` (nem a leitura é feita)", async () => {
    const data = await estado(MEMBRO as never);
    expect(data).not.toHaveProperty("schedule");
    expect(agendamento.ler).not.toHaveBeenCalled();
  });

  it("falha ao ler o agendamento não derruba a tela da atualização: `schedule` null", async () => {
    agendamento.ler.mockRejectedValueOnce(
      new Error('relation "system_update_schedules" does not exist'),
    );
    const data = await estado();
    expect(data.schedule).toBeNull();
    expect(data.is_owner).toBe(true);
    expect(data.latest_version).toBe("1.1.0");
  });
});
