import { DEFAULT_CHANNEL_PROVIDER, CHANNEL_PROVIDER_WACALLS } from "@/lib/channels/capabilities";
/**
 * LIGAR O LEMBRETE — a superfície que faltava, e as três coisas que ela promete.
 *
 * O cron `agenda-reminder` (`99c33257`) lê `calendar_event_types.reminder_enabled`
 * e `reminder_minutes_before` desde que nasceu. Nenhum dos dois estava no
 * `criarSchema`, no `alterarSchema` nem na projeção do GET desta rota — então a
 * varredura devolvia zero linhas em TODA instalação e ninguém tinha como mudar
 * isso, nem pela tela nem pela API. É o anti-pattern que esta casa nomeia:
 * capacidade que existe e não tem como ser usada.
 *
 * ─── O que cada bloco prende, e por que assim ────────────────────────────────
 *
 * O veredito NUNCA é "o campo aparece no schema" — símbolo presente não é
 * comportamento. O que se mede é o EFEITO em três eixos:
 *
 *  1. **Persiste.** A linha do banco termina com o valor pedido. Um handler que
 *     valida o campo e depois o descarta passa em qualquer teste de símbolo.
 *  2. **Recusa o que não lembra.** A faixa é mais estreita que o CHECK do banco
 *     de propósito (0 min nunca dispara, 30 dias não é lembrete) — e recusar
 *     tem de vir SEM escrita nenhuma.
 *  3. **Não atravessa organização.** O admin client bypassa a RLS; o único
 *     filtro é o `.eq("organization_id", …)` da rota. Um teste que só olhasse o
 *     status 404 passaria com a escrita já emitida — por isso o que se afirma é
 *     sobre a LINHA da outra organização, que tem de continuar intacta.
 *
 * O dublê APLICA os filtros de verdade (não devolve linha fixa): sem isso,
 * apagar o `.eq("organization_id", …)` da rota deixaria o caso de isolamento
 * verde, medindo o dublê em vez do handler.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { candidatosDoServico } from "@/lib/agenda/servicos/regras";

import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import type { AuthUser } from "@/lib/auth/types";
import { listaTiposDeAtendimento } from "@/lib/agenda/consulta";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/agenda/consulta", () => ({ listaTiposDeAtendimento: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));

import { createAdminClient } from "@/lib/supabase/admin";

const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA_ORG = "33333333-3333-4333-8333-333333333333";
const USER = "11111111-1111-4111-8111-111111111111";
const TIPO_DA_ORG = "44444444-4444-4444-8444-444444444444";
const TIPO_DA_OUTRA = "55555555-5555-4555-8555-555555555555";

interface Linha {
  id: string;
  organization_id: string;
  name: string;
  slug: string;
  reminder_enabled: boolean;
  reminder_minutes_before: number;
  [k: string]: unknown;
}

function linha(over: Partial<Linha> & { id: string; organization_id: string }): Linha {
  return {
    name: "Consulta",
    slug: `slug-${over.id}`,
    // Como o banco entrega desde a 0194: desligado, 1440 min guardados.
    reminder_enabled: false,
    reminder_minutes_before: 1440,
    ...over,
  };
}

/** Toda escrita que chegou ao banco, com os filtros que a acompanharam. */
interface Escrita {
  op: "insert" | "update";
  campos: Record<string, unknown>;
  filtros: Record<string, unknown>;
}

function makeAdmin(
  linhas: Linha[],
  canais: Array<Record<string, unknown>> = [],
  modelos: Array<Record<string, unknown>> = [],
) {
  const escritas: Escrita[] = [];

  function builder() {
    const filtros: Record<string, unknown> = {};
    let op: "insert" | "update" | null = null;
    let campos: Record<string, unknown> = {};

    function resolver(): { data: unknown; error: null } {
      if (op === "insert") {
        escritas.push({ op, campos, filtros });
        const nova = linha({
          id: "66666666-6666-4666-8666-666666666666",
          organization_id: String(campos.organization_id),
          ...(campos as Partial<Linha>),
        });
        linhas.push(nova);
        return { data: { id: nova.id, slug: nova.slug }, error: null };
      }
      // O update APLICA os filtros — é o que faz o caso de isolamento medir a
      // rota. E a escrita é registrada de qualquer jeito: uma tentativa que não
      // casou linha nenhuma é informação, não silêncio.
      escritas.push({ op: "update", campos, filtros });
      const alvo = linhas.filter((l) =>
        Object.entries(filtros).every(([k, v]) => (l as Record<string, unknown>)[k] === v),
      );
      for (const l of alvo) Object.assign(l, campos);
      return { data: alvo[0] ? { id: alvo[0].id } : null, error: null };
    }

    const api = {
      insert(v: Record<string, unknown>) {
        op = "insert";
        campos = v;
        return api;
      },
      update(v: Record<string, unknown>) {
        op = "update";
        campos = v;
        return api;
      },
      eq(coluna: string, valor: unknown) {
        filtros[coluna] = valor;
        return api;
      },
      select() {
        return api;
      },
      single: async () => resolver(),
      maybeSingle: async () => resolver(),
    };
    return api;
  }

  vi.mocked(createAdminClient).mockReturnValue({
    from: (tabela: string) => {
      if (tabela === "channel_sessions") {
        const filtros: Record<string, unknown> = {};
        const c = {
          select: () => c,
          eq(k: string, v: unknown) { filtros[k] = v; return c; },
          maybeSingle: async () => ({ data: canais.find((r) => Object.entries(filtros).every(([k,v]) => r[k] === v)) ?? null, error: null }),
        };
        return c;
      }
      if (tabela === "meta_templates") {
        const filtros: Record<string, unknown> = {};
        const c = {
          select: () => c,
          eq(k: string, v: unknown) { filtros[k] = v; return c; },
          maybeSingle: async () => ({ data: modelos.find((r) => Object.entries(filtros).every(([k,v]) => r[k] === v)) ?? null, error: null }),
        };
        return c;
      }
      expect(tabela, "a rota mexeu em outra tabela").toBe("calendar_event_types");
      return builder();
    },
  } as unknown as ReturnType<typeof createAdminClient>);

  return { escritas };
}

function authOk(role: "manager" | "admin" = "manager"): void {
  const user: AuthUser = {
    id: USER,
    email: "manager@example.com",
    full_name: null,
    avatar_url: null,
    is_platform_admin: false,
    idioma: "pt-BR" as const,
    organizations: [{ organization_id: ORG, organization_name: "Org", role }],
  };
  vi.mocked(requireRole).mockResolvedValue({ ok: true, user, org: { orgId: ORG, name: "Org", role } });
}

function req(metodo: "POST" | "PATCH", body: unknown) {
  return new NextRequest("http://localhost/api/v1/agenda/tipos", {
    method: metodo,
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

async function corpoDeErro(res: Response) {
  return (await res.json()) as { error: { code: string; message: string } };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("appointment type slot interval", () => {
  const novoTipo = { name: "Consultation", category: "consulta", duration_minutes: 60, location_kind: "in_person" };

  it.each([5, 1440, null])("persists a creation interval of %s", async (intervalo) => {
    authOk();
    const db = makeAdmin([]);
    const { POST } = await import("./route");

    const res = await POST(req("POST", { ...novoTipo, slot_interval_minutes: intervalo }));

    expect(res.status).toBe(201);
    expect(db.escritas[0]?.campos).toHaveProperty("slot_interval_minutes", intervalo);
  });

  it("keeps an omitted interval, then updates and clears it in the availability calculation", async () => {
    authOk();
    const tipo = linha({ id: TIPO_DA_ORG, organization_id: ORG, duration_minutes: 60, slot_interval_minutes: 720 });
    const db = makeAdmin([tipo]);
    const { PATCH } = await import("./route");
    const horarios = () => candidatosDoServico({
      booking_mode: "individual",
      service_capacity: null,
      service_timezone: "UTC",
      duration_minutes: Number(tipo.duration_minutes),
      slot_interval_minutes: tipo.slot_interval_minutes as number | null,
    }, [{ on_date: "2026-12-28", timing_kind: "window", start_minute: 540, end_minute: 780, capacity_rule: "inherit" }],
    new Date("2026-12-28T09:00:00Z"), new Date("2026-12-28T13:00:00Z")).map((slot) => slot.starts_at.slice(11, 16));

    expect((await PATCH(req("PATCH", { id: tipo.id, duration_minutes: 60 }))).status).toBe(200);
    expect(db.escritas[0]?.campos).not.toHaveProperty("slot_interval_minutes");
    expect(horarios()).toEqual(["09:00"]);
    expect((await PATCH(req("PATCH", { id: tipo.id, slot_interval_minutes: 30 }))).status).toBe(200);
    expect(horarios()).toEqual(["09:00", "09:30", "10:00", "10:30", "11:00", "11:30", "12:00"]);
    expect((await PATCH(req("PATCH", { id: tipo.id, slot_interval_minutes: null }))).status).toBe(200);
    expect(horarios()).toEqual(["09:00", "10:00", "11:00", "12:00"]);
  });

  it.each([4, 1441, 7.5, "30"])("rejects an invalid interval of %s without writing", async (intervalo) => {
    authOk();
    const db = makeAdmin([linha({ id: TIPO_DA_ORG, organization_id: ORG })]);
    const { POST, PATCH } = await import("./route");

    expect((await POST(req("POST", { ...novoTipo, slot_interval_minutes: intervalo }))).status).toBe(422);
    expect((await PATCH(req("PATCH", { id: TIPO_DA_ORG, duration_minutes: 60, slot_interval_minutes: intervalo }))).status).toBe(422);
    expect(db.escritas).toEqual([]);
  });

  it("reads saved and cleared intervals through the actual type projection", async () => {
    authOk();
    const real = await vi.importActual<{ listaTiposDeAtendimento: typeof listaTiposDeAtendimento }>("@/lib/agenda/consulta");
    vi.mocked(listaTiposDeAtendimento).mockImplementationOnce(real.listaTiposDeAtendimento);
    const linhas = [
      linha({ id: TIPO_DA_ORG, organization_id: ORG, ...novoTipo, slot_interval_minutes: 720 }),
      linha({ id: TIPO_DA_OUTRA, organization_id: ORG, ...novoTipo, slot_interval_minutes: null }),
    ];
    const admin = createClient("https://agenda.example.invalid", "test-key", {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { fetch: async (input) => {
        const url = new URL(String(input));
        if (!url.pathname.endsWith("/calendar_event_types")) return Response.json([]);
        const colunas = new Set(url.searchParams.get("select")?.split(","));
        return Response.json(linhas.map((l) => Object.fromEntries(Object.entries(l).filter(([k]) => colunas.has(k)))));
      } },
    });
    vi.mocked(createAdminClient).mockReturnValue(admin as ReturnType<typeof createAdminClient>);
    const { GET } = await import("./route");

    const res = await GET(new NextRequest("http://localhost/api/v1/agenda/tipos"));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: [
      { id: TIPO_DA_ORG, slot_interval_minutes: 720 },
      { id: TIPO_DA_OUTRA, slot_interval_minutes: null },
    ] });
  });
});

describe("POST /api/v1/agenda/tipos — o lembrete no nascimento do tipo", () => {
  it("liga o lembrete pedido, e o valor CHEGA ao banco", async () => {
    authOk();
    const linhas: Linha[] = [];
    makeAdmin(linhas);
    const { POST } = await import("./route");

    const res = await POST(
      req("POST", {
        name: "Retorno",
        category: "retorno",
        duration_minutes: 15,
        location_kind: "in_person",
        reminder_enabled: true,
        reminder_minutes_before: 60,
      }),
    );

    expect(res.status).toBe(201);
    // A LINHA, não o schema: um handler que validasse e descartasse o campo
    // devolveria 201 igual.
    expect(linhas[0]?.reminder_enabled).toBe(true);
    expect(linhas[0]?.reminder_minutes_before).toBe(60);
  });

  /**
   * O DEFAULT DA 0194 CONTINUA VALENDO — e é isto que impede a entrega inteira
   * de virar uma regressão: nenhuma instalação passa a mandar mensagem por ter
   * atualizado.
   *
   * O que se prende é a AUSÊNCIA do campo no INSERT, não `reminder_enabled ===
   * false` na linha: um `.default(false)` no Zod produziria a mesma linha e
   * sobrescreveria a coluna do banco em toda criação, tirando do dono da
   * instalação a única decisão que a 0194 deixou reservada para ele.
   */
  it("sem o campo, o INSERT não o menciona — quem decide segue sendo o default do banco", async () => {
    authOk();
    const linhas: Linha[] = [];
    const db = makeAdmin(linhas);
    const { POST } = await import("./route");

    await POST(
      req("POST", {
        name: "Consulta",
        category: "consulta",
        duration_minutes: 30,
        location_kind: "in_person",
      }),
    );

    expect(Object.keys(db.escritas[0]?.campos ?? {})).not.toContain("reminder_enabled");
    expect(Object.keys(db.escritas[0]?.campos ?? {})).not.toContain("reminder_minutes_before");
  });
});

describe("PATCH /api/v1/agenda/tipos — ligar e desligar depois", () => {
  it("liga o lembrete de um tipo que já existia", async () => {
    authOk();
    const linhas = [linha({ id: TIPO_DA_ORG, organization_id: ORG })];
    makeAdmin(linhas);
    const { PATCH } = await import("./route");

    const res = await PATCH(
      req("PATCH", { id: TIPO_DA_ORG, reminder_enabled: true, reminder_minutes_before: 120 }),
    );

    expect(res.status).toBe(200);
    expect(linhas[0]?.reminder_enabled).toBe(true);
    expect(linhas[0]?.reminder_minutes_before).toBe(120);
  });

  it("desligar NÃO apaga a antecedência guardada", async () => {
    // A tela desabilita o campo de minutos quando o aviso está desligado, e
    // campo desabilitado não entra no FormData — então o PATCH chega só com
    // `reminder_enabled: false`. Se o handler zerasse os minutos por conta
    // própria, religar amanhã perderia a escolha de hoje.
    authOk();
    const linhas = [
      linha({ id: TIPO_DA_ORG, organization_id: ORG, reminder_enabled: true, reminder_minutes_before: 90 }),
    ];
    makeAdmin(linhas);
    const { PATCH } = await import("./route");

    await PATCH(req("PATCH", { id: TIPO_DA_ORG, reminder_enabled: false }));

    expect(linhas[0]?.reminder_enabled).toBe(false);
    expect(linhas[0]?.reminder_minutes_before).toBe(90);
  });

  it("grava o texto próprio, e string em branco VOLTA ao padrão", async () => {
    authOk();
    const linhas = [linha({ id: TIPO_DA_ORG, organization_id: ORG })];
    const db = makeAdmin(linhas);
    const { PATCH } = await import("./route");

    const gravou = await PATCH(
      req("PATCH", { id: TIPO_DA_ORG, reminder_body: "  Oi {{nome}}, te espero {{hora}}.  " }),
    );
    expect(gravou.status).toBe(200);
    expect(linhas[0]?.reminder_body).toBe("Oi {{nome}}, te espero {{hora}}.");

    const limpou = await PATCH(req("PATCH", { id: TIPO_DA_ORG, reminder_body: "   " }));
    expect(limpou.status).toBe(200);
    expect(linhas[0]?.reminder_body).toBeNull();
    expect(db.escritas.at(-1)?.campos).toMatchObject({ reminder_body: null });
  });

  it("grava a mensagem do Meet por tipo, e string em branco volta ao padrão", async () => {
    // #5062: o texto da entrega do link sai do tipo. Antes deste campo, a rota
    // descartava a chave em silêncio e a tela dizia "Tipo alterado." sem ter
    // gravado nada — o mesmo defeito que o `is_active` já teve aqui.
    authOk();
    const linhas = [linha({ id: TIPO_DA_ORG, organization_id: ORG })];
    const db = makeAdmin(linhas);
    const { PATCH } = await import("./route");

    const gravou = await PATCH(
      req("PATCH", {
        id: TIPO_DA_ORG,
        meeting_delivery_body: "  Seu diagnóstico é {{data}} às {{hora}}.  ",
        meeting_rescheduled_body: "Mudou para {{data}} às {{hora}}.",
      }),
    );
    expect(gravou.status).toBe(200);
    expect(linhas[0]?.meeting_delivery_body).toBe("Seu diagnóstico é {{data}} às {{hora}}.");
    expect(linhas[0]?.meeting_rescheduled_body).toBe("Mudou para {{data}} às {{hora}}.");

    const limpou = await PATCH(req("PATCH", { id: TIPO_DA_ORG, meeting_delivery_body: "   " }));
    expect(limpou.status).toBe(200);
    expect(linhas[0]?.meeting_delivery_body).toBeNull();
    expect(db.escritas.at(-1)?.campos).toMatchObject({ meeting_delivery_body: null });
  });

  it("recusa texto maior que 1000 caracteres sem escrever", async () => {
    authOk();
    const linhas = [linha({ id: TIPO_DA_ORG, organization_id: ORG })];
    const db = makeAdmin(linhas);
    const { PATCH } = await import("./route");

    const res = await PATCH(req("PATCH", { id: TIPO_DA_ORG, reminder_body: "x".repeat(1001) }));

    expect(res.status).toBe(422);
    const corpo = await corpoDeErro(res);
    expect(corpo.error.message).toMatch(/1000/);
    expect(db.escritas).toEqual([]);
  });

  it("grava um texto por extra, e aceita mais de 3 extras", async () => {
    authOk();
    const linhas = [linha({ id: TIPO_DA_ORG, organization_id: ORG })];
    const db = makeAdmin(linhas);
    const { PATCH } = await import("./route");

    const extras = [180, 120, 60, 30];
    const res = await PATCH(
      req("PATCH", {
        id: TIPO_DA_ORG,
        reminder_enabled: true,
        reminder_minutes_before: 1440,
        reminder_extra_offsets_minutes: extras,
        reminder_body: "Amanhã",
        reminder_bodies: { "180": "Falta pouco", "60": "Tô chegando" },
      }),
    );

    expect(res.status).toBe(200);
    expect(linhas[0]?.reminder_extra_offsets_minutes).toEqual(extras);
    expect(linhas[0]?.reminder_bodies).toEqual({ "180": "Falta pouco", "60": "Tô chegando" });
    expect(db.escritas.at(-1)?.campos).toMatchObject({
      reminder_extra_offsets_minutes: extras,
      reminder_bodies: { "180": "Falta pouco", "60": "Tô chegando" },
    });
  });

  it("grava quais degraus saem SEM o link (#5154)", async () => {
    authOk();
    const linhas = [linha({ id: TIPO_DA_ORG, organization_id: ORG })];
    const db = makeAdmin(linhas);
    const { PATCH } = await import("./route");

    const res = await PATCH(
      req("PATCH", {
        id: TIPO_DA_ORG,
        reminder_enabled: true,
        reminder_minutes_before: 1440,
        reminder_extra_offsets_minutes: [60],
        reminder_sem_link_offsets_minutes: [60],
      }),
    );

    expect(res.status).toBe(200);
    expect(linhas[0]?.reminder_sem_link_offsets_minutes).toEqual([60]);
    expect(db.escritas.at(-1)?.campos).toMatchObject({
      reminder_sem_link_offsets_minutes: [60],
    });

    // Desmarcar tudo volta ao padrão: lista vazia, todos levam o link.
    const limpou = await PATCH(
      req("PATCH", { id: TIPO_DA_ORG, reminder_sem_link_offsets_minutes: [] }),
    );
    expect(limpou.status).toBe(200);
    expect(linhas[0]?.reminder_sem_link_offsets_minutes).toEqual([]);
  });

  it("recusa o 21º extra — teto de segurança, não de produto", async () => {
    authOk();
    const linhas = [linha({ id: TIPO_DA_ORG, organization_id: ORG })];
    const db = makeAdmin(linhas);
    const { PATCH } = await import("./route");

    const extras = Array.from({ length: 21 }, (_, i) => 15 + i * 15);
    const res = await PATCH(
      req("PATCH", { id: TIPO_DA_ORG, reminder_extra_offsets_minutes: extras }),
    );

    expect(res.status).toBe(422);
    expect(db.escritas).toEqual([]);
  });
});

describe("a faixa aceita — mais estreita que o CHECK do banco, de propósito", () => {
  /**
   * `0` e `43200` são as bordas do CHECK (`between 0 and 43200`) e as duas
   * produzem lembrete que não lembra: o de 0 min é descartado por `estaNaHora`
   * em toda rodada, e o de 30 dias é um convite, não um lembrete.
   */
  it.each([
    ["0 minutos — nunca dispara", 0],
    ["14 minutos — abaixo de três ciclos do cron", 14],
    ["10 dias — mais que o teto de 7", 14_400],
    ["30 dias — a borda do CHECK do banco", 43_200],
  ])("recusa %s com 422, em português, e SEM escrita", async (_nome, minutos) => {
    authOk();
    const linhas = [linha({ id: TIPO_DA_ORG, organization_id: ORG })];
    const db = makeAdmin(linhas);
    const { PATCH } = await import("./route");

    const res = await PATCH(req("PATCH", { id: TIPO_DA_ORG, reminder_minutes_before: minutos }));

    expect(res.status).toBe(422);
    const corpo = await corpoDeErro(res);
    expect(corpo.error.code).toBe("validation_failed");
    expect(corpo.error.message, "a recusa saiu em inglês, do default do Zod").toMatch(/lembrete/i);
    expect(db.escritas, "recusou e escreveu mesmo assim").toEqual([]);
    expect(linhas[0]?.reminder_minutes_before).toBe(1440);
  });

  it.each([
    ["o piso", 15],
    ["o teto", 10_080],
  ])("aceita %s da faixa", async (_nome, minutos) => {
    authOk();
    const linhas = [linha({ id: TIPO_DA_ORG, organization_id: ORG })];
    makeAdmin(linhas);
    const { PATCH } = await import("./route");

    const res = await PATCH(req("PATCH", { id: TIPO_DA_ORG, reminder_minutes_before: minutos }));

    expect(res.status).toBe(200);
    expect(linhas[0]?.reminder_minutes_before).toBe(minutos);
  });

  it("recusa valor que não é número inteiro", async () => {
    authOk();
    const linhas = [linha({ id: TIPO_DA_ORG, organization_id: ORG })];
    const db = makeAdmin(linhas);
    const { PATCH } = await import("./route");

    const res = await PATCH(req("PATCH", { id: TIPO_DA_ORG, reminder_minutes_before: "60" }));

    expect(res.status).toBe(422);
    expect(db.escritas).toEqual([]);
  });
});

describe("isolamento entre organizações", () => {
  /**
   * ⭐ O tipo EXISTE — só que na outra organização. O veredito não é o status:
   * é a linha da organização B, que tem de terminar exatamente como começou.
   * O admin client bypassa a RLS, então o `.eq("organization_id", …)` da rota é
   * a única coisa entre a organização A e o cadastro da B.
   */
  it("a organização A não liga o lembrete de um tipo da B", async () => {
    authOk();
    const daOutra = linha({ id: TIPO_DA_OUTRA, organization_id: OUTRA_ORG });
    const linhas = [daOutra];
    makeAdmin(linhas);
    const { PATCH } = await import("./route");

    const res = await PATCH(
      req("PATCH", { id: TIPO_DA_OUTRA, reminder_enabled: true, reminder_minutes_before: 30 }),
    );

    expect(res.status).toBe(404);
    expect(daOutra.reminder_enabled, "a organização A ligou o lembrete da B").toBe(false);
    expect(daOutra.reminder_minutes_before).toBe(1440);
  });

  it("alterar exige manager", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: false,
      response: fail("forbidden", "sem permissão", 403, {}),
    });
    const linhas = [linha({ id: TIPO_DA_ORG, organization_id: ORG })];
    const db = makeAdmin(linhas);
    const { PATCH } = await import("./route");

    const res = await PATCH(req("PATCH", { id: TIPO_DA_ORG, reminder_enabled: true }));

    expect(res.status).toBe(403);
    expect(db.escritas).toEqual([]);
    // O teste acima recusaria igual se a rota pedisse `viewer` — quem prende o
    // papel é a asserção sobre o argumento.
    expect(vi.mocked(requireRole).mock.calls[0]?.[0]).toBe("manager");
  });
});

describe("GET /api/v1/agenda/tipos", () => {
  it("publica o estado do lembrete — sem ele, a tela só sabe pedir, nunca saber", async () => {
    authOk();
    makeAdmin([]);
    vi.mocked(listaTiposDeAtendimento).mockResolvedValue({
      ok: true,
      tipos: [
        {
          id: TIPO_DA_ORG,
          nome: "Consulta",
          slug: "consulta",
          descricao: null,
          categoria: "consulta",
          duracaoMin: 30,
          intervaloMin: null,
          localKind: "in_person",
          localDetalhes: null,
          precisaConfirmacao: false,
          ativo: true,
          donoPadraoId: USER,
          bufferAntesMin: 0,
          bufferDepoisMin: 0,
          antecedenciaMinimaMin: 120,
          janelaDeAgendamentoDias: 60,
          lembreteLigado: true,
          levarDadosDoNegocio: true,
          lembreteAntecedenciaMin: 180,
          lembreteDegrausExtras: [],
          lembreteDegrausSemLink: [180],
          lembreteMensagem: "Oi {{nome}}, te espero {{dia}} às {{hora}}.",
          lembreteMensagens: {},
          precoPadraoCents: null,
          professionals: [],
        },
      ],
    });

    const { GET } = await import("./route");
    const res = await GET(new NextRequest("http://localhost/api/v1/agenda/tipos"));

    expect(res.status).toBe(200);
    const corpo = (await res.json()) as {
      data: Array<{
        reminder_enabled: boolean;
        reminder_minutes_before: number;
        reminder_body: string | null;
        reminder_bodies: Record<string, string>;
        reminder_sem_link_offsets_minutes: number[];
        levar_dados_do_negocio: boolean;
      }>;
    };
    expect(corpo.data[0]?.reminder_enabled).toBe(true);
    expect(corpo.data[0]?.levar_dados_do_negocio).toBe(true);
    expect(corpo.data[0]?.reminder_minutes_before).toBe(180);
    expect(corpo.data[0]?.reminder_body).toBe("Oi {{nome}}, te espero {{dia}} às {{hora}}.");
    expect(corpo.data[0]?.reminder_bodies).toEqual({});
    expect(corpo.data[0]?.reminder_sem_link_offsets_minutes).toEqual([180]);
  });

  /**
   * QUEM ATENDE O TIPO (#5291). A visão Quadro da agenda desenha uma linha por
   * pessoa e, sem esta lista no wire, só sabia desenhar os membros da
   * ORGANIZAÇÃO inteira — vendedor, gerente e administrador nas linhas de quem
   * atende serviço. A lista mora em `calendar_service_professionals`; o que se
   * prende aqui é que ela ATRAVESSA a projeção da rota, porque campo que o
   * coletor lê e a borda esquece é a mesma tela sem como decidir.
   */
  it("publica os profissionais habilitados do tipo", async () => {
    const OUTRO_USUARIO = "88888888-8888-4888-8888-888888888888";
    authOk();
    makeAdmin([]);
    vi.mocked(listaTiposDeAtendimento).mockResolvedValue({
      ok: true,
      tipos: [
        {
          id: TIPO_DA_ORG,
          nome: "Consulta",
          slug: "consulta",
          descricao: null,
          categoria: "consulta",
          duracaoMin: 30,
          intervaloMin: null,
          localKind: "in_person",
          localDetalhes: null,
          precisaConfirmacao: false,
          ativo: true,
          donoPadraoId: USER,
          bufferAntesMin: 0,
          bufferDepoisMin: 0,
          antecedenciaMinimaMin: 120,
          janelaDeAgendamentoDias: 60,
          lembreteLigado: false,
          levarDadosDoNegocio: false,
          lembreteAntecedenciaMin: 1440,
          lembreteDegrausExtras: [],
          lembreteDegrausSemLink: [],
          lembreteMensagem: null,
          lembreteMensagens: {},
          precoPadraoCents: null,
          professionals: [USER, OUTRO_USUARIO],
        },
      ],
    });

    const { GET } = await import("./route");
    const res = await GET(new NextRequest("http://localhost/api/v1/agenda/tipos"));

    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: Array<{ professionals?: string[] }> };
    expect(corpo.data[0]?.professionals).toEqual([USER, OUTRO_USUARIO]);
  });
});


/**
 * O BLOCO DO NEGÓCIO no evento do Google (#4006, doc 272 = B): desligado de
 * fábrica, e a tela do tipo é a porta para ligar. O que se prende no POST é a
 * AUSÊNCIA do campo no INSERT — quem decide o padrão é o default da coluna
 * (false, migration 9209), não um `.default()` do Zod.
 */
describe("levar os dados do negócio ao Google — a chave do tipo", () => {
  it("sem o campo, o INSERT não o menciona", async () => {
    authOk();
    const db = makeAdmin([]);
    const { POST } = await import("./route");
    await POST(req("POST", { name: "Reunião", category: "reuniao", duration_minutes: 30, location_kind: "google_meet" }));
    expect(Object.keys(db.escritas[0]?.campos ?? {})).not.toContain("levar_dados_do_negocio");
  });

  it("PATCH liga e desliga, e o valor CHEGA à linha", async () => {
    authOk();
    const linhas = [linha({ id: TIPO_DA_ORG, organization_id: ORG, levar_dados_do_negocio: false })];
    makeAdmin(linhas);
    const { PATCH } = await import("./route");
    expect((await PATCH(req("PATCH", { id: TIPO_DA_ORG, levar_dados_do_negocio: true }))).status).toBe(200);
    expect(linhas[0]?.levar_dados_do_negocio).toBe(true);
    expect((await PATCH(req("PATCH", { id: TIPO_DA_ORG, levar_dados_do_negocio: false }))).status).toBe(200);
    expect(linhas[0]?.levar_dados_do_negocio).toBe(false);
  });

  it("recusa valor que não é booleano sem escrever", async () => {
    authOk();
    const linhas = [linha({ id: TIPO_DA_ORG, organization_id: ORG, levar_dados_do_negocio: false })];
    const db = makeAdmin(linhas);
    const { PATCH } = await import("./route");
    expect((await PATCH(req("PATCH", { id: TIPO_DA_ORG, levar_dados_do_negocio: "sim" }))).status).toBe(422);
    expect(db.escritas).toHaveLength(0);
    expect(linhas[0]?.levar_dados_do_negocio).toBe(false);
  });
});

describe("canal do lembrete na API de tipos", () => {
  const CANAL = "77777777-7777-4777-8777-777777777777";
  it("PATCH persiste canal da organização e permite limpar para automático", async () => {
    authOk();
    const rows = [linha({ id: TIPO_DA_ORG, organization_id: ORG })];
    makeAdmin(rows, [{ id: CANAL, organization_id: ORG, provider: DEFAULT_CHANNEL_PROVIDER, archived_at: null }]);
    const { PATCH } = await import("./route");
    expect((await PATCH(req("PATCH", { id: TIPO_DA_ORG, reminder_channel_session_id: CANAL }))).status).toBe(200);
    expect(rows[0]?.reminder_channel_session_id).toBe(CANAL);
    expect((await PATCH(req("PATCH", { id: TIPO_DA_ORG, reminder_channel_session_id: null }))).status).toBe(200);
    expect(rows[0]?.reminder_channel_session_id).toBeNull();
  });
  it.each([
    { organization_id: OUTRA_ORG }, { archived_at: "2026-10-01T00:00:00Z" }, { provider: CHANNEL_PROVIDER_WACALLS },
  ])("recusa canal %j antes de escrever", async (patch) => {
    authOk();
    const { escritas } = makeAdmin([linha({ id: TIPO_DA_ORG, organization_id: ORG })], [
      { id: CANAL, organization_id: ORG, provider: DEFAULT_CHANNEL_PROVIDER, archived_at: null, ...patch },
    ]);
    const { PATCH } = await import("./route");
    expect((await PATCH(req("PATCH", { id: TIPO_DA_ORG, reminder_channel_session_id: CANAL }))).status).toBe(422);
    expect(escritas).toHaveLength(0);
  });
  it("POST valida e persiste a configuração no nascimento", async () => {
    authOk(); const rows: Linha[] = [];
    makeAdmin(rows, [{ id: CANAL, organization_id: ORG, provider: DEFAULT_CHANNEL_PROVIDER, archived_at: null }]);
    const { POST } = await import("./route");
    expect((await POST(req("POST", { name: "Design", category: "procedimento", duration_minutes: 30, location_kind: "in_person", reminder_channel_session_id: CANAL }))).status).toBe(201);
    expect(rows[0]?.reminder_channel_session_id).toBe(CANAL);
  });
});

/**
 * O MODELO DO LEMBRETE FORA DA JANELA (migration 9092). A tela oferece só o que
 * serve; a rota recusa o resto ANTES de escrever — um modelo que o cron nunca
 * mandaria, gravado, seria a configuração que existe e não faz nada.
 */
describe("modelo do lembrete fora da janela na API de tipos", () => {
  const CANAL = "77777777-7777-4777-8777-777777777777";
  const OUTRO_CANAL = "88888888-8888-4888-8888-888888888888";
  const MODELO = "99999999-9999-4999-8999-999999999999";
  const modelo = (over: Record<string, unknown> = {}) => ({
    id: MODELO,
    organization_id: ORG,
    channel_session_id: CANAL,
    name: "lembrete_da_consulta",
    language: "pt_BR",
    parameter_format: "POSITIONAL",
    components: [{ type: "BODY", text: "Oi {{1}}, sua consulta: {{2}}." }],
    ...over,
  });
  const canalDaOrg = { id: CANAL, organization_id: ORG, provider: DEFAULT_CHANNEL_PROVIDER, archived_at: null };

  it("PATCH persiste o modelo da organização e permite voltar a nenhum", async () => {
    authOk();
    const rows = [linha({ id: TIPO_DA_ORG, organization_id: ORG })];
    makeAdmin(rows, [canalDaOrg], [modelo()]);
    const { PATCH } = await import("./route");
    expect((await PATCH(req("PATCH", { id: TIPO_DA_ORG, reminder_meta_template_id: MODELO }))).status).toBe(200);
    expect(rows[0]?.reminder_meta_template_id).toBe(MODELO);
    // Com o número do mesmo pedido, sendo o dono do modelo: aceita.
    expect(
      (await PATCH(req("PATCH", { id: TIPO_DA_ORG, reminder_channel_session_id: CANAL, reminder_meta_template_id: MODELO }))).status,
    ).toBe(200);
    expect((await PATCH(req("PATCH", { id: TIPO_DA_ORG, reminder_meta_template_id: null }))).status).toBe(200);
    expect(rows[0]?.reminder_meta_template_id).toBeNull();
  });

  it.each([
    ["de outra organização", { organization_id: OUTRA_ORG }],
    ["com variável nomeada", { parameter_format: "NAMED", components: [{ type: "BODY", text: "Oi {{nome}}" }] }],
    ["com mídia no cabeçalho", { components: [{ type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "Oi {{1}}" }] }],
    ["com mais de quatro variáveis", { components: [{ type: "BODY", text: "{{1}} {{2}} {{3}} {{4}} {{5}}" }] }],
  ])("recusa modelo %s antes de escrever", async (_caso, over) => {
    authOk();
    const { escritas } = makeAdmin([linha({ id: TIPO_DA_ORG, organization_id: ORG })], [canalDaOrg], [modelo(over)]);
    const { PATCH } = await import("./route");
    const res = await PATCH(req("PATCH", { id: TIPO_DA_ORG, reminder_meta_template_id: MODELO }));
    expect(res.status).toBe(422);
    expect((await corpoDeErro(res)).error.code).toBe("validation_failed");
    expect(escritas).toHaveLength(0);
  });

  it("recusa modelo de OUTRO número que o escolhido no mesmo pedido — o lembrete nunca troca de número", async () => {
    authOk();
    const { escritas } = makeAdmin(
      [linha({ id: TIPO_DA_ORG, organization_id: ORG })],
      [canalDaOrg],
      [modelo({ channel_session_id: OUTRO_CANAL })],
    );
    const { PATCH } = await import("./route");
    const res = await PATCH(
      req("PATCH", { id: TIPO_DA_ORG, reminder_channel_session_id: CANAL, reminder_meta_template_id: MODELO }),
    );
    expect(res.status).toBe(422);
    expect((await corpoDeErro(res)).error.message).toMatch(/outro número/);
    expect(escritas).toHaveLength(0);
  });

  it("POST valida e persiste o modelo no nascimento do tipo", async () => {
    authOk();
    const rows: Linha[] = [];
    makeAdmin(rows, [canalDaOrg], [modelo()]);
    const { POST } = await import("./route");
    const res = await POST(
      req("POST", { name: "Retorno", category: "retorno", duration_minutes: 15, location_kind: "in_person", reminder_meta_template_id: MODELO }),
    );
    expect(res.status).toBe(201);
    expect(rows[0]?.reminder_meta_template_id).toBe(MODELO);
  });
});
