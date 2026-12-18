/**
 * O aviso do canal mudo abre uma vez e fecha sozinho.
 *
 * Os dois casos que mais importam são os do LAÇO DE RETORNO: o aviso tem de
 * sumir quando deixa de ser verdade (o canal ganhou número, saiu do modo de
 * teste ou foi arquivado). Sem isso, a Central acumula avisos que mentem — o
 * canal já responde e a lista diz que não —, e lista que mente ninguém lê.
 *
 * O último caso guarda a régua da auditoria: rodada que não abriu nem fechou
 * nada não é mutação. Uma varredura diária que audita incondicionalmente põe
 * 365 linhas por ano dizendo que nada aconteceu.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: { INTERNAL_SECRET: "segredo", INTERNAL_CRON_SECRET: "" } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";

import { GET } from "./route";

const ORG = "11111111-1111-4111-8111-111111111111";
const CANAL = "22222222-2222-4222-8222-222222222222";
const diasAtras = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

interface Capturado {
  avisos: Array<Record<string, unknown>>;
  resolucoes: Array<{ patch: Record<string, unknown>; filtros: Array<[string, unknown]> }>;
}

/**
 * O estado de atendimento do canal (#4909, saída 2): as versões publicadas, os
 * agentes donos delas e os roteadores. Vazio é o mundo de antes desta fatia —
 * nenhum agente, nenhum roteador.
 */
interface Mundo {
  versoes?: Array<Record<string, unknown>>;
  agentes?: Array<Record<string, unknown>>;
  roteadores?: Array<Record<string, unknown>>;
  /** Simula a leitura que falha (banco fora, coluna ausente). */
  quebra?: boolean;
}

/** A consulta de leitura dos dublês: `select().eq().in()` devolve as linhas. */
function leitura(linhas: Array<Record<string, unknown>>) {
  const c: Record<string, unknown> = {
    select: () => c,
    eq: () => c,
    in: async () => ({ data: linhas, error: null }),
  };
  return c;
}

function admin(
  canais: Array<Record<string, unknown>>,
  abertos: Array<{ id: string; ref_id: string | null }>,
  cap: Capturado,
  mundo: Mundo = {},
) {
  return {
    from(tabela: string) {
      if (tabela === "channel_sessions") {
        const c: Record<string, unknown> = {
          select: () => c,
          is: () => c,
          limit: async () => ({ data: canais, error: null }),
        };
        return c;
      }
      if (tabela === "ai_agent_versions" || tabela === "ai_agents" || tabela === "ai_routers") {
        if (mundo.quebra) throw new Error("leitura do atendimento indisponível");
        return leitura(
          tabela === "ai_agent_versions"
            ? (mundo.versoes ?? [])
            : tabela === "ai_agents"
              ? (mundo.agentes ?? [])
              : (mundo.roteadores ?? []),
        );
      }
      // agent_inbox_items
      return {
        select: () => {
          const c: Record<string, unknown> = {
            eq: () => c,
            limit: async () => ({ data: abertos, error: null }),
            maybeSingle: async () => ({ data: { id: "novo" } }),
          };
          return c;
        },
        insert: (linha: Record<string, unknown>) => {
          cap.avisos.push(linha);
          const c: Record<string, unknown> = {
            select: () => c,
            maybeSingle: async () => ({ data: { id: "novo" } }),
          };
          return c;
        },
        update: (patch: Record<string, unknown>) => {
          const filtros: Array<[string, unknown]> = [];
          const c: Record<string, unknown> = {
            eq: (col: string, val: unknown) => {
              filtros.push([col, val]);
              return c;
            },
            select: () => c,
            maybeSingle: async () => {
              cap.resolucoes.push({ patch, filtros: [...filtros] });
              return { data: { id: "resolvido" } };
            },
          };
          return c;
        },
      };
    },
  };
}

const canalMudo = (over: Record<string, unknown> = {}) => ({
  id: CANAL,
  organization_id: ORG,
  status: "WORKING",
  archived_at: null,
  last_status_change_at: diasAtras(5),
  metadata: { ai_gate: "allowlist", ai_test_phone_numbers: [] },
  ...over,
});

const vazio = (): Capturado => ({ avisos: [], resolucoes: [] });
const req = () =>
  new NextRequest("http://localhost/x", { headers: { authorization: "Bearer segredo" } });

beforeEach(() => vi.clearAllMocks());

describe("canal-mudo-watcher", () => {
  it("abre o aviso apontando para o canal, com kind e referência certos", async () => {
    const cap = vazio();
    vi.mocked(createAdminClient).mockReturnValue(admin([canalMudo()], [], cap) as never);

    const r = await GET(req());
    const corpo = (await r.json()) as { data: { avisados: number; resolvidos: number } };

    expect(r.status).toBe(200);
    expect(corpo.data).toMatchObject({ avisados: 1, resolvidos: 0 });
    expect(cap.avisos).toHaveLength(1);
    expect(cap.avisos[0]).toMatchObject({
      organization_id: ORG,
      kind: "canal_mudo_sem_numero",
      severity: "warn",
      ref_kind: "channel_session",
      ref_id: CANAL,
    });
    // O corpo diz a SAÍDA, não só o diagnóstico: quem lê precisa saber o que fazer.
    // Sem agente no canal (o mundo vazio abaixo), a saída é ligar um agente.
    expect(String(cap.avisos[0]!.body)).toMatch(/IA › Agentes/);
  });

  it("não abre um segundo aviso enquanto o primeiro está aberto", async () => {
    const cap = vazio();
    vi.mocked(createAdminClient).mockReturnValue(
      admin([canalMudo()], [{ id: "aviso-1", ref_id: CANAL }], cap) as never,
    );

    await GET(req());

    expect(cap.avisos).toHaveLength(0);
    expect(cap.resolucoes).toHaveLength(0);
  });

  it("canal que ganhou número tem o aviso RESOLVIDO, com o motivo no corpo", async () => {
    const cap = vazio();
    vi.mocked(createAdminClient).mockReturnValue(
      admin(
        [canalMudo({ metadata: { ai_gate: "allowlist", ai_test_phone_numbers: ["+5511999990000"] } })],
        [{ id: "aviso-1", ref_id: CANAL }],
        cap,
      ) as never,
    );

    const r = await GET(req());
    const corpo = (await r.json()) as { data: { resolvidos: number } };

    expect(corpo.data.resolvidos).toBe(1);
    expect(cap.resolucoes[0]!.patch.status).toBe("resolved");
    expect(String(cap.resolucoes[0]!.patch.body)).toMatch(/ganhou número autorizado/);
    // O filtro por `status=open` é a trava contra duas rodadas simultâneas.
    expect(cap.resolucoes[0]!.filtros).toContainEqual(["status", "open"]);
  });

  it("canal que saiu do modo de teste também resolve", async () => {
    const cap = vazio();
    vi.mocked(createAdminClient).mockReturnValue(
      admin([canalMudo({ metadata: { ai_gate: "open" } })], [{ id: "aviso-1", ref_id: CANAL }], cap) as never,
    );

    await GET(req());

    expect(cap.resolucoes).toHaveLength(1);
    expect(String(cap.resolucoes[0]!.patch.body)).toMatch(/saiu do modo de teste/);
  });

  it("aviso de canal que sumiu da varredura (arquivado) também fecha", async () => {
    // A varredura só lê conexões não arquivadas. Sem este fechamento, arquivar
    // um canal deixaria o aviso dele aberto para sempre.
    const cap = vazio();
    vi.mocked(createAdminClient).mockReturnValue(
      admin([], [{ id: "aviso-orfao", ref_id: "33333333-3333-4333-8333-333333333333" }], cap) as never,
    );

    const r = await GET(req());
    const corpo = (await r.json()) as { data: { resolvidos: number } };

    expect(corpo.data.resolvidos).toBe(1);
    expect(String(cap.resolucoes[0]!.patch.body)).toMatch(/arquivado/);
  });

  it("canal recém-ligado não vira aviso — e a rodada não audita", async () => {
    const cap = vazio();
    vi.mocked(createAdminClient).mockReturnValue(
      admin([canalMudo({ last_status_change_at: diasAtras(1) })], [], cap) as never,
    );

    const r = await GET(req());
    const corpo = (await r.json()) as { data: { avisados: number; resolvidos: number } };

    expect(corpo.data).toMatchObject({ avisados: 0, resolvidos: 0 });
    expect(cap.avisos).toHaveLength(0);
    expect(audit).not.toHaveBeenCalled();
  });

  it("rodada com efeito audita uma vez, com os números", async () => {
    const cap = vazio();
    vi.mocked(createAdminClient).mockReturnValue(admin([canalMudo()], [], cap) as never);

    await GET(req());

    expect(audit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(audit).mock.calls[0]![0]).toMatchObject({
      action: "channel.canal_mudo_watcher_run",
      metadata: { avisados: 1, resolvidos: 0 },
    });
  });

  // #4909: com dois canais, "este canal" fazia o operador pensar no principal —
  // que respondia normalmente — e concluir que o aviso era falso.
  it("o título diz QUAL canal, pelo nome dado em Conexões", async () => {
    const cap = vazio();
    vi.mocked(createAdminClient).mockReturnValue(
      admin([canalMudo({ display_name: "instagram · loja", phone_number: null })], [], cap) as never,
    );

    await GET(req());

    expect(cap.avisos[0]!.title).toBe(
      "O canal «instagram · loja» está em modo de teste — a IA não responde ninguém nele",
    );
  });

  it("sem nome, o título usa o número; sem nenhum dos dois, a frase de antes", async () => {
    const cap = vazio();
    vi.mocked(createAdminClient).mockReturnValue(
      admin(
        [
          canalMudo({ display_name: "  ", phone_number: "+5511999990000" }),
          canalMudo({ id: "44444444-4444-4444-8444-444444444444", display_name: null, phone_number: null }),
        ],
        [],
        cap,
      ) as never,
    );

    await GET(req());

    expect(cap.avisos.map((a) => a.title)).toEqual([
      "O canal «+5511999990000» está em modo de teste — a IA não responde ninguém nele",
      "Este canal está em modo de teste — a IA não responde ninguém",
    ]);
  });

  // #4909, saída 1: o CORPO é onde está a instrução — se ele diz "este canal",
  // com dois canais o operador mexe no principal (que responde normalmente) e o
  // aviso continua sem efeito. O nome vem da mesma consulta que o título usa.
  it("o corpo nomeia o canal, e cai na frase de antes quando não há nome", async () => {
    const cap = vazio();
    vi.mocked(createAdminClient).mockReturnValue(
      admin(
        [
          canalMudo({ display_name: "instagram · loja", phone_number: null }),
          canalMudo({
            id: "55555555-5555-4555-8555-555555555555",
            display_name: null,
            phone_number: null,
          }),
        ],
        [],
        cap,
        // Com agente no ar, a saída é a de sempre — é este o caso em que
        // "autorize os números de teste" resolve, e a frase não pode mudar.
        {
          versoes: [{ id: "v1", agent_id: "a1", channel_session_id: CANAL, status: "published" }],
          agentes: [
            { id: "a1", archived_at: null, paused_at: null, published_version_id: "v1" },
          ],
        },
      ) as never,
    );

    await GET(req());

    const corpos = cap.avisos.map((a) => a.body);
    expect(corpos[0]).toContain(
      "O canal «instagram · loja» está em modo de teste e não tem nenhum número autorizado",
    );
    expect(corpos[0]).toContain("Em Conexões, autorize os números de teste ou abra o canal ao público.");
    expect(corpos[1]).toContain("Este canal está em modo de teste e não tem nenhum número autorizado");
  });

  it("canal de Instagram fala em contas de teste, não em números", async () => {
    const social = {
      metadata: { ai_gate: "allowlist", social_platform: "instagram", ai_test_phone_numbers: [] },
    };
    const cap = vazio();
    vi.mocked(createAdminClient).mockReturnValue(
      admin([canalMudo({ display_name: "instagram · loja", ...social })], [], cap) as never,
    );

    await GET(req());

    const corpo = String(cap.avisos[0]!.body);
    expect(corpo).toMatch(/nenhuma conta de teste autorizada/);
    // Sem agente, a saída é a de ligar agente — mas o vocabulário da lista
    // continua sendo o de CONTA, que é o campo que esta conexão tem.
    expect(corpo).toMatch(/autorizar contas de teste/);
    expect(corpo).not.toMatch(/número/);
  });

  it("canal de Instagram que ganhou conta de teste resolve dizendo conta", async () => {
    const cap = vazio();
    vi.mocked(createAdminClient).mockReturnValue(
      admin(
        [
          canalMudo({
            metadata: {
              ai_gate: "allowlist",
              social_platform: "instagram",
              ai_test_social_identities: ["instagram:0123456789abcdef01234567:fulano"],
            },
          }),
        ],
        [{ id: "aviso-1", ref_id: CANAL }],
        cap,
      ) as never,
    );

    await GET(req());

    expect(String(cap.resolucoes[0]!.patch.body)).toMatch(/ganhou conta de teste autorizada/);
    expect(String(cap.resolucoes[0]!.patch.body)).not.toMatch(/número/);
  });

  // #4909, saída 2: quem lê precisa saber QUAL bloqueio existe. "Autorize os
  // números de teste" é clique errado quando não há agente publicado no canal.
  it("agente publicado e pausado: o corpo nomeia o agente e manda retomá-lo", async () => {
    const cap = vazio();
    vi.mocked(createAdminClient).mockReturnValue(
      admin([canalMudo({ display_name: "instagram · loja" })], [], cap, {
        versoes: [{ id: "v1", agent_id: "a1", channel_session_id: CANAL, status: "published" }],
        agentes: [
          {
            id: "a1",
            archived_at: null,
            paused_at: "2026-12-01T00:00:00.000Z",
            published_version_id: "v1",
          },
        ],
      }) as never,
    );

    await GET(req());

    const corpo = String(cap.avisos[0]!.body);
    expect(corpo).toMatch(/está pausado/);
    expect(corpo).toMatch(/IA › Agentes/);
    // O diagnóstico de antes continua: o aviso não mente sobre o modo de teste.
    expect(corpo).toContain("O canal «instagram · loja» está em modo de teste");
  });

  it("nenhum agente nem roteador: o corpo diz que falta agente, não testador", async () => {
    const cap = vazio();
    vi.mocked(createAdminClient).mockReturnValue(admin([canalMudo()], [], cap) as never);

    await GET(req());

    const corpo = String(cap.avisos[0]!.body);
    expect(corpo).toContain("Nenhum agente publicado atende este canal");
    // A saída de "autorizar testador" NÃO pode aparecer: é o clique errado
    // quando não há quem responda (#4909).
    expect(corpo).not.toMatch(/Em Conexões, autorize/);
  });

  // #4909, o defeito inteiro numa asserção: o aviso tem de dizer QUAL canal e
  // QUAL clique resolve. Um Instagram em modo de teste, sem agente e ao lado de
  // um WhatsApp que responde: sem o nome e com "autorize os números", o
  // operador mexe no canal principal e o aviso continua verdadeiro.
  it("canal sem agente: o título nomeia o canal e o corpo manda ligar um agente", async () => {
    const cap = vazio();
    vi.mocked(createAdminClient).mockReturnValue(
      admin([canalMudo({ display_name: "instagram · loja" })], [], cap) as never,
    );

    await GET(req());

    const aviso = cap.avisos[0]!;
    expect(aviso.title).toBe(
      "O canal «instagram · loja» está em modo de teste — a IA não responde ninguém nele",
    );
    const corpo = String(aviso.body);
    expect(corpo).toContain("O canal «instagram · loja» está em modo de teste");
    expect(corpo).toContain("Nenhum agente publicado atende este canal");
    expect(corpo).toContain("publique a versão");
    expect(corpo).not.toMatch(/Em Conexões, autorize/);
  });

  it("roteador existente e inativo: o corpo manda ligar o roteador", async () => {
    const cap = vazio();
    vi.mocked(createAdminClient).mockReturnValue(
      admin([canalMudo()], [], cap, {
        roteadores: [{ channel_session_id: CANAL, is_active: false }],
      }) as never,
    );

    await GET(req());

    const corpo = String(cap.avisos[0]!.body);
    expect(corpo).toMatch(/roteador deste canal está inativo/);
    expect(corpo).toMatch(/IA › Roteadores/);
  });

  it("canal com agente no ar: o corpo é o de antes, sem alarme de agente", async () => {
    // A régua das saídas 1 e 3 não muda quando está tudo ligado: nada de frase
    // nova, nada de mandar procurar agente em canal que já responde.
    const cap = vazio();
    vi.mocked(createAdminClient).mockReturnValue(
      admin([canalMudo({ display_name: "WhatsApp loja" })], [], cap, {
        versoes: [{ id: "v1", agent_id: "a1", channel_session_id: CANAL, status: "published" }],
        agentes: [
          { id: "a1", archived_at: null, paused_at: null, published_version_id: "v1" },
        ],
      }) as never,
    );

    await GET(req());

    const corpo = String(cap.avisos[0]!.body);
    expect(corpo).not.toMatch(/Nenhum agente|pausado|roteador/i);
    expect(corpo).toContain(
      "O canal «WhatsApp loja» está em modo de teste e não tem nenhum número autorizado",
    );
  });

  it("canal social sem agente fala em CONTAS de teste, não em números", async () => {
    const cap = vazio();
    vi.mocked(createAdminClient).mockReturnValue(
      admin(
        [
          canalMudo({
            metadata: { ai_gate: "allowlist", social_platform: "instagram", ai_test_phone_numbers: [] },
          }),
        ],
        [],
        cap,
      ) as never,
    );

    await GET(req());

    const corpo = String(cap.avisos[0]!.body);
    expect(corpo).toContain("Nenhum agente publicado atende este canal");
    expect(corpo).not.toMatch(/número/i);
  });

  it("leitura do atendimento que falha NÃO derruba a rodada: vale a régua de antes", async () => {
    // Um deploy com a tabela nova fora, ou o banco recusando a consulta, não
    // pode calar o aviso que já existia — o motivo novo é aditivo.
    const cap = vazio();
    vi.mocked(createAdminClient).mockReturnValue(
      admin([canalMudo()], [], cap, { quebra: true }) as never,
    );

    const r = await GET(req());

    expect(r.status).toBe(200);
    expect(cap.avisos).toHaveLength(1);
    expect(String(cap.avisos[0]!.body)).not.toMatch(/Nenhum agente|pausado|roteador/i);
  });

  it("sem o segredo, 403 e não lê nada", async () => {
    const cap = vazio();
    const cliente = vi.fn();
    vi.mocked(createAdminClient).mockImplementation(cliente as never);

    const r = await GET(new NextRequest("http://localhost/x"));

    expect(r.status).toBe(403);
    expect(cliente).not.toHaveBeenCalled();
    expect(cap.avisos).toHaveLength(0);
  });
});
