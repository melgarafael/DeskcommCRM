// @vitest-environment node
//
// Os casos leem o texto de DENTRO do PDF gerado, pelo mesmo motivo de
// `lib/propostas/documento/pdf-do-documento.test.ts`: em jsdom o pdfjs-dist
// quebra ("Bad FCHECK in flate stream"). O render é o MESMO de
// `lib/propostas/pdf-da-proposta.ts`, então a prova aqui é a prova do produto:
// texto extraído do arquivo que o operador vai baixar.
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { extractPdfText } from "@/lib/ai/rag/extractors/pdf";
import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { nomesDosAtendentes } from "@/lib/users/nome-do-atendente";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/users/nome-do-atendente", () => ({ nomesDosAtendentes: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(), isServiceRoleConfigured: () => true }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: vi.fn() }));
vi.mock("@/lib/i18n/dicionario", () => ({ traduzir: (texto: string) => texto }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
// A marca da ORGANIZAÇÃO vem do settings em produção; aqui devolve uma fixa,
// para o cabeçalho ser determinístico e nenhum teste depender de logo externo.
vi.mock("@/lib/propostas/marca-da-organizacao-para-pdf", () => ({
  marcaDaOrganizacaoParaPdf: vi.fn(async () => ({
    appName: "Clínica Bem Viver",
    accentHex: "#0f766e",
    logoUrl: null,
  })),
}));

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { audit } from "@/lib/audit";

import { IDIOMA_PADRAO, type Idioma } from "@/lib/i18n/idiomas";

import {
  LIMITE_DE_MENSAGENS,
  linhasDoHistorico,
  montarPdfDaConversa,
  type ConversaParaPdf,
  type MensagemParaPdf,
} from "./exporta-pdf";

const ORG_ID = "22222222-2222-4222-8222-222222222222";
const CONV_ID = "33333333-3333-4333-8333-333333333333";
const CONTATO_ID = "44444444-4444-4444-8444-444444444444";
const ATENDENTE_ID = "11111111-1111-4111-8111-111111111111";

/** A tradução da suíte é a identidade: a frase fixa sai igual no PDF. */
const t = (texto: string) => texto;

const conversa: ConversaParaPdf = {
  id: CONV_ID,
  channel: "whatsapp",
  status: "open",
  created_at: "2026-08-31T10:00:00.000Z",
  contato: { name: "José da Silva", display_name: null, phone_number: "+5511999990000" },
};

/**
 * A conversa fake de 3 mensagens — entregue EMBARALHADA de propósito: o PDF
 * promete ordem cronológica, e ordem lida do banco não é promessa de nada
 * (a rota lê do fim para o começo, é assim que o `limit` corta).
 *
 * 12:00Z/12:02Z/12:05Z = 09:00/09:02/09:05 no fuso da organização.
 */
function mensagensDe3(): MensagemParaPdf[] {
  const base = { type: "text", media_derived_text: null, edited_at: null, revoked_at: null, metadata: {} };
  return [
    {
      ...base,
      id: "m3",
      direction: "outbound",
      body: "Terceira mensagem do atendente",
      sent_via: "user",
      sent_by_user_id: ATENDENTE_ID,
      sent_at: "2026-09-01T12:05:00.000Z",
      created_at: "2026-09-01T12:05:00.000Z",
    },
    {
      ...base,
      id: "m1",
      direction: "inbound",
      body: "Primeira mensagem do cliente",
      sent_via: "external_device",
      sent_by_user_id: null,
      sent_at: "2026-09-01T12:00:00.000Z",
      created_at: "2026-09-01T12:00:00.000Z",
    },
    {
      ...base,
      id: "m2",
      direction: "inbound",
      body: "Segunda mensagem do cliente",
      sent_via: "external_device",
      sent_by_user_id: null,
      sent_at: "2026-09-01T12:02:00.000Z",
      created_at: "2026-09-01T12:02:00.000Z",
    },
  ];
}

const nomesDosUsuarios: Map<string, string | null> = new Map([[ATENDENTE_ID, "Ana Souza"]]);

type Linha = Record<string, unknown>;

/**
 * The fake applies the server row cap after filtering and sorting. The
 * exact count covers the full result, independent of the requested range.
 */
function clienteFalso(
  ajustar: (tabelas: Record<string, Linha[]>) => void = () => {},
  erroEm: string | null = null,
  aposLeitura?: (tabela: string, filtros: ReadonlyArray<[string, unknown]>) => void,
  maxRows = 1_000,
): SupabaseClient {
  const tabelas: Record<string, Linha[]> = {
    organizations: [
      {
        id: ORG_ID,
        legal_name: "Clínica Bem Viver LTDA",
        display_name: "Clínica Bem Viver",
        timezone: "America/Sao_Paulo",
      },
    ],
    conversations: [
      {
        id: CONV_ID,
        organization_id: ORG_ID,
        contact_id: CONTATO_ID,
        channel: "whatsapp",
        status: "open",
        created_at: "2026-08-31T10:00:00.000Z",
      },
    ],
    contacts: [
      {
        id: CONTATO_ID,
        organization_id: ORG_ID,
        name: "José da Silva",
        display_name: null,
        phone_number: "+5511999990000",
      },
    ],
    messages: [
      {
        id: "m3",
        organization_id: ORG_ID,
        conversation_id: CONV_ID,
        direction: "outbound",
        type: "text",
        body: "Terceira mensagem do atendente",
        sent_via: "user",
        sent_by_user_id: ATENDENTE_ID,
        sent_at: "2026-09-01T12:05:00.000Z",
        created_at: "2026-09-01T12:05:00.000Z",
        metadata: {},
      },
      {
        id: "m2",
        organization_id: ORG_ID,
        conversation_id: CONV_ID,
        direction: "inbound",
        type: "text",
        body: "Segunda mensagem do cliente",
        sent_via: "external_device",
        sent_by_user_id: null,
        sent_at: "2026-09-01T12:02:00.000Z",
        created_at: "2026-09-01T12:02:00.000Z",
        metadata: {},
      },
      {
        id: "m1",
        organization_id: ORG_ID,
        conversation_id: CONV_ID,
        direction: "inbound",
        type: "text",
        body: "Primeira mensagem do cliente",
        sent_via: "external_device",
        sent_by_user_id: null,
        sent_at: "2026-09-01T12:00:00.000Z",
        created_at: "2026-09-01T12:00:00.000Z",
        metadata: {},
      },
    ],
  };

  ajustar(tabelas);

  const criar = (tabela: string) => {
    const filtros: Array<[string, unknown]> = [];
    const negados: Array<[string, unknown]> = [];
    const ordenar: Array<{ campo: string; asc: boolean }> = [];
    let limite: number | null = null;
    let inicio = 0;
    let count: number | null = null;
    let contar = false;

    const selecionar = (): Linha[] => {
      let saida = (tabelas[tabela] ?? []).filter(
        (l) => filtros.every(([c, v]) => l[c] === v) && negados.every(([c, v]) => l[c] !== v),
      );
      if (ordenar.length > 0) {
        saida = [...saida].sort((a, b) => {
          for (const ordem of ordenar) {
            const x = String(a[ordem.campo] ?? "");
            const y = String(b[ordem.campo] ?? "");
            const diferenca = ordem.asc ? x.localeCompare(y) : y.localeCompare(x);
            if (diferenca !== 0) return diferenca;
          }
          return 0;
        });
      }
      if (contar) count = saida.length;
      const pagina = saida.slice(inicio, inicio + Math.min(maxRows, limite ?? maxRows));
      const copia = pagina.map((linha) => ({ ...linha }));
      aposLeitura?.(tabela, filtros);
      return copia;
    };

    const cadeia = {
      select: (_columns: string, options?: { count?: string }) => {
        contar = options?.count === "exact";
        return cadeia;
      },
      eq: (coluna: string, valor: unknown) => {
        filtros.push([coluna, valor]);
        return cadeia;
      },
      is: (coluna: string, valor: unknown) => {
        filtros.push([coluna, valor]);
        return cadeia;
      },
      not: (coluna: string, operador: string, valor: unknown) => {
        if (operador !== "is") throw new Error(`Operador não implementado no dublê: ${operador}`);
        negados.push([coluna, valor]);
        return cadeia;
      },
      order: (campo: string, opts?: { ascending?: boolean }) => {
        ordenar.push({ campo, asc: opts?.ascending ?? true });
        return cadeia;
      },
      limit: (n: number) => {
        limite = n;
        return cadeia;
      },
      range: (de: number, ate: number) => {
        inicio = de;
        limite = ate - de + 1;
        return cadeia;
      },
      maybeSingle: async () =>
        tabela === erroEm
          ? { data: null, error: { message: "falha simulada" } }
          : { data: selecionar()[0] ?? null, error: null },
      then: (
        aoDar: ((v: unknown) => unknown) | null | undefined,
        aoFalhar: ((e: unknown) => unknown) | null | undefined,
      ) =>
        Promise.resolve(
          tabela === erroEm
            ? { data: null, error: { message: "falha simulada" } }
            : { data: selecionar(), error: null, count },
        ).then(aoDar, aoFalhar),
    };
    return cadeia;
  };

  return { from: (tabela: string) => criar(tabela) } as unknown as SupabaseClient;
}

function requisicao(query = "formato=pdf"): NextRequest {
  return new NextRequest(`http://localhost/api/v1/conversations/${CONV_ID}/export?${query}`);
}

function ctx(id = CONV_ID): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

function permitir(): void {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: ATENDENTE_ID, idioma: "pt-BR", full_name: "Carlos Supervisor", email: "carlos@clinicabr.com" },
    org: { orgId: ORG_ID, name: "Clínica Bem Viver", role: "agent" },
  } as never);
}

async function rota() {
  return import("@/app/api/v1/conversations/[id]/export/route");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(nomesDosAtendentes).mockResolvedValue(new Map(nomesDosUsuarios));
  vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true, count: 1, limit: 5, window_sec: 60 });
});

describe("conversas/exporta-pdf", () => {
  it("coloca as 3 mensagens da conversa fake em ordem cronológica, com autor e horário", async () => {
    const pdf = await montarPdfDaConversa(clienteFalso(), ORG_ID, conversa, mensagensDe3(), {
      t,
      exportadoPor: "Carlos Supervisor",
      nomesDosUsuarios,
      geradoEm: "2026-10-03T15:30:00.000Z",
    });

    expect(pdf.ok).toBe(true);
    if (!pdf.ok) throw new Error(pdf.motivo);
    expect(pdf.nomeDoArquivo).toBe("historico-conversa-jose-da-silva-2026-10-03.pdf");

    const texto = await extractPdfText(pdf.buffer);

    // As 3 estão, e estão NA ORDEM — a ordem é a do tempo, não a de entrada.
    const p1 = texto.indexOf("Primeira mensagem do cliente");
    const p2 = texto.indexOf("Segunda mensagem do cliente");
    const p3 = texto.indexOf("Terceira mensagem do atendente");
    expect([p1, p2, p3].every((p) => p >= 0)).toBe(true);
    expect(p1).toBeLessThan(p2);
    expect(p2).toBeLessThan(p3);

    // Autor + horário, na MESMA linha, acima do corpo da mensagem.
    expect(texto).toContain("José da Silva · 01/09/2026 09:00 · recebida");
    expect(texto).toContain("José da Silva · 01/09/2026 09:02 · recebida");
    expect(texto).toContain("Ana Souza · 01/09/2026 09:05 · enviada");

    // Cabeçalho datado, com quem baixou e o controlador no rodapé.
    expect(texto).toContain("Histórico da conversa");
    expect(texto).toContain("José da Silva · whatsapp");
    expect(texto).toContain("Mensagens: 3");
    expect(texto).toContain("Exportado por: Carlos Supervisor em 03/10/2026 12:30");
    expect(texto).toContain("Clínica Bem Viver LTDA");
  });

  it("linhasDoHistorico ordena pelo tempo, com autor, horário e direção em cada linha", () => {
    const linhas = linhasDoHistorico(conversa, mensagensDe3(), { t, nomesDosUsuarios });

    expect(linhas.map((l) => l.id)).toEqual(["m1", "m2", "m3"]);
    expect(linhas.map((l) => l.horario)).toEqual([
      "01/09/2026 09:00",
      "01/09/2026 09:02",
      "01/09/2026 09:05",
    ]);
    expect(linhas.map((l) => l.autor)).toEqual(["José da Silva", "José da Silva", "Ana Souza"]);
    expect(linhas.map((l) => l.direcao)).toEqual(["inbound", "inbound", "outbound"]);
    expect(linhas.map((l) => l.texto)).toEqual([
      "Primeira mensagem do cliente",
      "Segunda mensagem do cliente",
      "Terceira mensagem do atendente",
    ]);
  });

  it("a data do documento segue quem BAIXA — o idioma entra pela camada, sem etiqueta fixa aqui", () => {
    const horariosDe = (idioma: Idioma) =>
      linhasDoHistorico(conversa, mensagensDe3(), { t, nomesDosUsuarios, idioma }).map((l) => l.horario);

    // Medido: pt-BR e es devolvem o MESMO dd/mm/aaaa hh:mm (a mesma razão que
    // `lib/money.ts` registra para número). O que se ganha passando o idioma é
    // a etiqueta BCP-47 sair da camada de data — nenhuma "pt-BR" escrita neste
    // arquivo, que é o que a cerca `i18n-a-data-segue-o-idioma` reprovava.
    expect(horariosDe("es")).toEqual(horariosDe("pt-BR"));

    // Sem idioma declarado, o default continua o de antes: português.
    expect(horariosDe(IDIOMA_PADRAO)).toEqual([
      "01/09/2026 09:00",
      "01/09/2026 09:02",
      "01/09/2026 09:05",
    ]);
  });

  it("mensagem apagada pelo autor fica como linha, sem o texto que saiu do ar", () => {
    const apagada = mensagensDe3()[0] as MensagemParaPdf;
    const linhas = linhasDoHistorico(conversa, [
      { ...apagada, body: "o texto que a pessoa apagou", revoked_at: "2026-09-01T12:10:00.000Z" },
    ], { t });

    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.texto).toBe("Mensagem apagada pelo autor.");
    expect(linhas[0]?.texto).not.toContain("o texto que a pessoa apagou");
  });

  it("GET com papel errado (viewer) devolve 403 e não toca no banco", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: false,
      response: fail("forbidden_role", "Permissão insuficiente. Requer role >= agent.", 403, {
        requestId: "req-403",
      }),
    } as never);

    const { GET } = await rota();
    const res = await GET(requisicao(), ctx());

    expect(res.status).toBe(403);
    // Gate antes de qualquer leitura: sem papel não há client, não há query,
    // não há render — nada do histórico chega a ser buscado.
    expect(createClient).not.toHaveBeenCalled();
  });

  it("GET com papel certo devolve o PDF baixável, datado no nome, e audita sem PII", async () => {
    permitir();
    vi.mocked(createClient).mockResolvedValue(clienteFalso() as never);

    const { GET } = await rota();
    const res = await GET(requisicao(), ctx());

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/pdf");
    expect(res.headers.get("Content-Disposition")).toMatch(
      /^attachment; filename="historico-conversa-jose-da-silva-\d{4}-\d{2}-\d{2}\.pdf"$/,
    );
    expect(res.headers.get("Cache-Control")).toBe("no-store");

    const texto = await extractPdfText(Buffer.from(await res.arrayBuffer()));
    expect(texto).toContain("Primeira mensagem do cliente");
    expect(texto).toContain("José da Silva · 01/09/2026 09:00 · recebida");
    expect(texto).toContain("Ana Souza · 01/09/2026 09:05 · enviada");

    // Audit: quem, qual conversa e QUANTAS linhas — nunca o corpo da mensagem.
    expect(audit).toHaveBeenCalledWith({
      action: "conversation.exported",
      actorUserId: ATENDENTE_ID,
      organizationId: ORG_ID,
      resourceType: "conversation",
      resourceId: CONV_ID,
      requestId: expect.any(String),
      metadata: { mensagens: 3, formato: "pdf" },
    });
  });

  it("GET pedindo outro formato não devolve PDF em silêncio: 422", async () => {
    permitir();

    const { GET } = await rota();
    const res = await GET(requisicao("formato=csv"), ctx());

    expect(res.status).toBe(422);
    expect(createClient).not.toHaveBeenCalled();
  });
  it("contato anonimizado: o PDF e o nome do arquivo saem com o rótulo anônimo, nunca o nome antigo", async () => {
    permitir();
    // O estado que `fn_lgpd_cascade_redact_contact` deixa no banco: nome e
    // display_name viram o rótulo, telefone some, corpo e metadata redigidos.
    vi.mocked(createClient).mockResolvedValue(
      clienteFalso((tabelas) => {
        tabelas.contacts = [
          {
            id: CONTATO_ID,
            organization_id: ORG_ID,
            name: "Cliente Anonimizado #7",
            display_name: "Cliente Anonimizado #7",
            phone_number: null,
          },
        ];
        tabelas.messages = (tabelas.messages ?? []).map((m) => ({ ...m, body: "[mensagem anonimizada]", metadata: {} }));
      }) as never,
    );

    const { GET } = await rota();
    const res = await GET(requisicao(), ctx());

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toMatch(/filename="historico-conversa-cliente-anonimizado-7-/);
    const texto = await extractPdfText(Buffer.from(await res.arrayBuffer()));
    expect(texto).toContain("Cliente Anonimizado #7");
    expect(texto).toContain("[mensagem anonimizada]");
    expect(texto).not.toContain("José");
    expect(texto).not.toContain("99999");
    expect(texto).not.toContain("Primeira mensagem do cliente");
  });

  it("o rodapé e o 'em' do cabeçalho passam pela tradução, sem frase fixa em português", async () => {
    // Um `t` que TRADUZ de fato: com a identidade, uma frase escrita fixa no
    // render sairia igual e o caso passaria sem provar nada.
    const emIngles: Record<string, string> = {
      "página {atual} de {total}": "page {atual} of {total}",
      "{quem} em {quando}": "{quem} on {quando}",
    };
    const pdf = await montarPdfDaConversa(clienteFalso(), ORG_ID, conversa, mensagensDe3(), {
      t: (texto: string) => emIngles[texto] ?? texto,
      exportadoPor: "Carlos Supervisor",
      geradoEm: "2026-10-03T15:30:00.000Z",
    });
    expect(pdf.ok).toBe(true);
    if (!pdf.ok) return;
    const texto = await extractPdfText(pdf.buffer);
    expect(texto).toContain("page 1 of 1");
    expect(texto).not.toContain("página 1 de 1");
    expect(texto).toContain("Carlos Supervisor on 03/10/2026 12:30");
    expect(texto).not.toContain("Carlos Supervisor em");
  });

  it("GET além do teto de exportações devolve 429 com Retry-After e não lê o banco", async () => {
    permitir();
    vi.mocked(checkRateLimit).mockResolvedValueOnce({ allowed: false, count: 6, limit: 5, window_sec: 60 });

    const { GET } = await rota();
    const res = await GET(requisicao(), ctx());

    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    // Pedido já barrado pela pessoa não gasta o minuto da organização.
    expect(checkRateLimit).toHaveBeenCalledTimes(1);
    expect(createClient).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("GET com a pessoa dentro do teto mas a organização fora devolve 429 pelo teto da organização", async () => {
    permitir();
    vi.mocked(checkRateLimit)
      .mockResolvedValueOnce({ allowed: true, count: 1, limit: 5, window_sec: 60 })
      .mockResolvedValueOnce({ allowed: false, count: 21, limit: 20, window_sec: 60 });

    const { GET } = await rota();
    const res = await GET(requisicao(), ctx());

    expect(res.status).toBe(429);
    expect(res.headers.get("X-RateLimit-Limit")).toBe("20");
    expect(vi.mocked(checkRateLimit).mock.calls[1]?.[0]).toBe(`conversa-export-org:${ORG_ID}`);
    expect(createClient).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("GET com falha ao ler o contato devolve 500 em vez de um PDF sem nome", async () => {
    permitir();
    vi.mocked(createClient).mockResolvedValue(clienteFalso(() => {}, "contacts") as never);

    const { GET } = await rota();
    const res = await GET(requisicao(), ctx());

    expect(res.status).toBe(500);
    expect(audit).not.toHaveBeenCalled();
  });
  it.each([true, false])("includes every short page in the PDF (sent_at present: %s)", async (sent) => {
    permitir();
    vi.mocked(createClient).mockResolvedValue(clienteFalso(
      (tables) => {
        if (!sent) {
          for (const row of tables.messages!) row.sent_at = null;
        }
      },
      null,
      undefined,
      2,
    ) as never);
    const { GET } = await rota();

    const res = await GET(requisicao(), ctx());
    expect(res.status).toBe(200);
    const text = await extractPdfText(Buffer.from(await res.arrayBuffer()));
    expect(text).toContain("Primeira mensagem do cliente");
    expect(text).toContain("Terceira mensagem do atendente");
    expect(text).not.toContain("esta conversa ultrapassa o limite");
    expect(vi.mocked(audit).mock.calls.at(-1)?.[0]).toMatchObject({ metadata: { mensagens: 3 } });
  });

  it("does not issue a partial PDF when the read budget runs out", async () => {
    permitir();
    vi.mocked(createClient).mockResolvedValue(clienteFalso((tables) => {
      const row = tables.messages![0]!;
      tables.messages = Array.from({ length: 20 }, (_, i) => ({ ...row, id: String(i) }));
    }, null, undefined, 1) as never);

    const { GET } = await rota();
    const res = await GET(requisicao(), ctx());
    expect(res.status).toBe(500);
    expect(audit).not.toHaveBeenCalled();
  });

  it("o aviso de corte aparece só quando a conversa PASSA do limite, e as mais antigas é que saem", async () => {
    const AVISO = "Atenção: esta conversa ultrapassa o limite de mensagens por arquivo";
    const conversaCom = (n: number) =>
      clienteFalso((tabelas) => {
        tabelas.messages = Array.from({ length: n }, (_, i) => ({
          id: `g${String(i).padStart(4, "0")}`,
          organization_id: ORG_ID,
          conversation_id: CONV_ID,
          direction: "inbound",
          type: "text",
          body: `mensagem numero ${i}`,
          sent_via: "external_device",
          sent_by_user_id: null,
          sent_at: new Date(Date.parse("2026-09-01T12:00:00.000Z") + i * 60_000).toISOString(),
          created_at: new Date(Date.parse("2026-09-01T12:00:00.000Z") + i * 60_000).toISOString(),
          metadata: {},
        }));
      }, null, undefined, 100);
    const { GET } = await rota();
    permitir();

    // Exatamente no limite: a conversa inteira cabe, e o PDF não pode dizer que cortou.
    vi.mocked(createClient).mockResolvedValue(conversaCom(LIMITE_DE_MENSAGENS) as never);
    const cheia = await GET(requisicao(), ctx());
    expect(cheia.status).toBe(200);
    expect(await extractPdfText(Buffer.from(await cheia.arrayBuffer()))).not.toContain(AVISO);

    // Uma a mais: avisa, leva as LIMITE mais recentes e a mais antiga fica de fora.
    vi.mocked(audit).mockClear();
    vi.mocked(createClient).mockResolvedValue(conversaCom(LIMITE_DE_MENSAGENS + 1) as never);
    const cortada = await GET(requisicao(), ctx());
    const texto = await extractPdfText(Buffer.from(await cortada.arrayBuffer()));
    expect(texto).toContain(AVISO);
    expect(texto).toContain(`mensagem numero ${LIMITE_DE_MENSAGENS}`);
    expect(texto).not.toContain("mensagem numero 0");
    expect(vi.mocked(audit).mock.calls[0]?.[0]).toMatchObject({ metadata: { mensagens: LIMITE_DE_MENSAGENS } });
  }, 60_000);

  it("a importação tardia conserva o atendimento recente e a mensagem sem data de envio", async () => {
    permitir();
    vi.mocked(createClient).mockResolvedValue(clienteFalso((tabelas) => {
      const comum = {
        organization_id: ORG_ID,
        conversation_id: CONV_ID,
        direction: "inbound",
        type: "text",
        sent_via: "external_device",
        sent_by_user_id: null,
        media_derived_text: null,
        edited_at: null,
        revoked_at: null,
      };
      tabelas.messages = [
        ...Array.from({ length: LIMITE_DE_MENSAGENS }, (_, i) => ({
          ...comum,
          id: `importada-${i}`,
          body: `Mensagem antiga importada ${i}`,
          sent_at: new Date(Date.parse("2026-01-01T12:00:00.000Z") + i * 60_000).toISOString(),
          created_at: "2026-11-12T12:00:00.000Z",
          metadata: { historico_importado: "true" },
        })),
        {
          ...comum,
          id: "recente",
          body: "ATENDIMENTO MAIS RECENTE SINTETICO",
          sent_at: "2026-11-11T12:00:00.000Z",
          created_at: "2026-11-11T12:00:00.000Z",
          metadata: {},
        },
        {
          ...comum,
          id: "sem-envio",
          body: "AGUARDANDO ENVIO SINTETICO",
          sent_at: null,
          created_at: "2026-11-12T13:00:00.000Z",
          metadata: {},
        },
      ];
    }) as never);
    const { GET } = await rota();

    const res = await GET(requisicao(), ctx());
    expect(res.status).toBe(200);
    const texto = await extractPdfText(Buffer.from(await res.arrayBuffer()));

    expect(texto).toContain("ATENDIMENTO MAIS RECENTE SINTETICO");
    expect(texto).toContain("AGUARDANDO ENVIO SINTETICO");
    expect(texto).not.toContain("Mensagem antiga importada 0");
    expect(texto).toContain("esta conversa ultrapassa o limite");
    expect(vi.mocked(audit).mock.calls.at(-1)?.[0]).toMatchObject({
      metadata: { mensagens: LIMITE_DE_MENSAGENS },
    });
  }, 60_000);

  it("a confirmação de envio entre as leituras entra uma vez, com o instante confirmado", async () => {
    permitir();
    let pendente: Linha;
    vi.mocked(createClient).mockResolvedValue(clienteFalso(
      (tabelas) => {
        pendente = tabelas.messages![1]!;
        pendente.sent_at = null;
      },
      null,
      (tabela, filtros) => {
        if (tabela === "messages" && filtros.some(([coluna, valor]) => coluna === "sent_at" && valor === null)) {
          pendente.sent_at = "2026-09-01T12:06:00.000Z";
        }
      },
    ) as never);
    const { GET } = await rota();

    const res = await GET(requisicao(), ctx());
    const texto = await extractPdfText(Buffer.from(await res.arrayBuffer()));

    expect(res.status).toBe(200);
    expect(texto.match(/Segunda mensagem do cliente/g)).toHaveLength(1);
    expect(texto.indexOf("Segunda mensagem do cliente")).toBeGreaterThan(
      texto.indexOf("Terceira mensagem do atendente"),
    );
    expect(vi.mocked(audit).mock.calls.at(-1)?.[0]).toMatchObject({
      metadata: { mensagens: 3 },
    });
  });

});
