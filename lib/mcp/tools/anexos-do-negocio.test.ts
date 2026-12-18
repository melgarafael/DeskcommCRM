/**
 * O DOCUMENTO DO CARD PELO MCP (#4544, item 2).
 *
 * O caso real: apólice em PDF anexada no negócio, e o agente sem como descobrir
 * o id nem ler o arquivo — o card ficava sem o número da apólice. Aqui os cinco
 * casos que sustentam a entrega, um por requisito:
 *
 *   (a) a listagem devolve os campos do anexo (id, nome, tipo, tamanho, data);
 *   (b) a leitura devolve o TEXTO do documento — extração real do pdfjs, com a
 *       fixture do repositório, não um mock de extração;
 *   (c) negócio de outra organização e negócio de outro contato do turno são
 *       RECUSADOS (e a query leva `organization_id` — a cerca é do banco);
 *   (d) anexo inexistente recusa com erro legível;
 *   (e) o `attachment_id` que a listagem devolve é aceito pela
 *       `crm_propose_lead_fields_from_document` — a costura que fecha o caso.
 *
 * O que NÃO se mocka de propósito: o caminho de leitura (`extrairTextoDoArquivo`
 * + `isLeadAttachmentPathOwnedBy`) e o schema das ferramentas. Só o Storage
 * (rede) e as bordas que falam com outros módulos (`proporCamposDoNegocio`,
 * `audit`) são dublados.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const proporCampos = vi.fn();

vi.mock("@/lib/leads/proposta-de-campos-por-documento", () => ({
  proporCamposDoNegocio: (...args: unknown[]) => proporCampos(...args),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

/** O Storage é a única borda de rede: `download` devolve os bytes da fixture. */
const baixar = vi.fn();
/** ...e `createSignedUrl` é o link curto — o que o teste confere é o TTL, não a string. */
const assinarUrl = vi.fn();
const bucketPedido: string[] = [];
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    storage: {
      from: (bucket: string) => {
        bucketPedido.push(bucket);
        return { download: baixar, createSignedUrl: assinarUrl };
      },
    },
  }),
}));

import type { McpContext } from "@/lib/mcp/types";
import { VALIDADE_DA_URL_ASSINADA_DO_ANEXO_S } from "@/lib/leads/anexos-do-negocio";

import {
  crmGetLeadAttachment,
  crmListLeadAttachments,
  crmProposeLeadFieldsFromDocument,
} from "./leads";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "99999999-9999-4999-8999-999999999999";
const LEAD = "22222222-2222-4222-8222-222222222222";
const ANEXO = "33333333-3333-4333-8333-333333333333";
const CONTATO = "44444444-4444-4444-8444-444444444444";
const OUTRO_CONTATO = "55555555-5555-4555-8555-555555555555";

type Linha = Record<string, unknown>;

interface Consulta {
  tabela: string;
  filtros: Record<string, unknown>;
}

/**
 * Dublê do client Supabase: honra `eq`/`maybeSingle`/`order` e GUARDA os filtros
 * de cada consulta — é assim que o teste cobra a cerca de organização em vez de
 * confiar que ela está no código.
 */
function bancoFalso(tabelas: Record<string, Linha[]>) {
  const consultas: Consulta[] = [];

  function from(tabela: string) {
    const consulta: Consulta = { tabela, filtros: {} };
    consultas.push(consulta);
    const linhas = () =>
      (tabelas[tabela] ?? []).filter((r) =>
        Object.entries(consulta.filtros).every(([coluna, valor]) => r[coluna] === valor),
      );

    const q = {
      select: () => q,
      eq: (coluna: string, valor: unknown) => {
        consulta.filtros[coluna] = valor;
        return q;
      },
      order: () => q,
      maybeSingle: async () => ({ data: linhas()[0] ?? null, error: null }),
      then: (ok: unknown, ko: unknown) =>
        Promise.resolve({ data: linhas(), error: null }).then(ok as never, ko as never),
    };
    return q;
  }

  return { from, consultas };
}

/** O caminho que o upload grava no Storage — o que a cerca de posse confere. */
function caminhoDoAnexo(org: string, lead: string, id: string) {
  return `${org}/leads/${lead}/apolice/${id}.pdf`;
}

function anexoDaFixture(over: Linha = {}): Linha {
  return {
    id: ANEXO,
    lead_id: LEAD,
    organization_id: ORG,
    field_key: "apolice",
    file_name: "apolice.pdf",
    file_size: 512,
    mime_type: "application/pdf",
    created_at: "2026-11-02T12:00:00.000Z",
    storage_path: caminhoDoAnexo(ORG, LEAD, ANEXO),
    ...over,
  };
}

function bancoPadrao(over: { leads?: Linha[]; anexos?: Linha[] } = {}) {
  return bancoFalso({
    crm_leads: over.leads ?? [{ id: LEAD, organization_id: ORG, contact_id: CONTATO }],
    crm_lead_attachments: over.anexos ?? [anexoDaFixture()],
    contacts: [],
  });
}

function ctxCom(db: ReturnType<typeof bancoFalso>, extra: Partial<McpContext> = {}): McpContext {
  return {
    organizationId: ORG,
    role: "agent",
    actor: { type: "api_token", id: "tok" },
    requestId: "req-anexos",
    supabase: db,
    ...extra,
  } as unknown as McpContext;
}

beforeEach(() => {
  baixar.mockReset();
  assinarUrl.mockReset();
  // O padrão é a assinatura das URLs curtas funcionando; cada teste que precisa
  // de recusa do Storage sobrescreve com `mockResolvedValueOnce`.
  assinarUrl.mockImplementation(async (caminho: string) => ({
    data: { signedUrl: `https://storage.exemplo/${caminho}?token=curto` },
    error: null,
  }));
  bucketPedido.length = 0;
  proporCampos.mockReset();
});

describe("crm_list_lead_attachments — o documento do card", () => {
  it("lista devolve os campos do anexo (id, nome, tipo, tamanho, criado em)", async () => {
    const db = bancoPadrao();

    const r = (await crmListLeadAttachments.handler(
      { lead_id: LEAD },
      ctxCom(db),
    )) as { anexos: Array<Record<string, unknown>>; total: number };

    expect(r.total).toBe(1);
    expect(r.anexos[0]).toMatchObject({
      id: ANEXO,
      nome: "apolice.pdf",
      tipo: "application/pdf",
      tamanho_bytes: 512,
      criado_em: "2026-11-02T12:00:00.000Z",
      campo: "apolice",
    });
    // A listagem não toca no Storage: listar é metadado.
    expect(baixar).not.toHaveBeenCalled();
    expect(assinarUrl).not.toHaveBeenCalled();
  });

  it("lê o conteúdo do documento anexado pelo MESMO caminho de extração do acervo", async () => {
    const pdf = readFileSync(join(process.cwd(), "tests/fixtures/sample-text.pdf"));
    baixar.mockResolvedValue({
      data: new Blob([pdf], { type: "application/pdf" }),
      error: null,
    });

    const r = (await crmGetLeadAttachment.handler(
      { lead_id: LEAD, attachment_id: ANEXO },
      ctxCom(bancoPadrao()),
    )) as { anexo: Record<string, unknown> };

    expect(r.anexo.legivel_como_texto).toBe(true);
    // O texto sai do PDF de verdade (fixture do repo), não de um mock de extração.
    expect(r.anexo.conteudo).toMatch(/RAG fixture/);
    expect(r.anexo.motivo).toBeNull();
    // Baixou do bucket dos anexos, pelo caminho que o negócio possui.
    expect(baixar).toHaveBeenCalledWith(caminhoDoAnexo(ORG, LEAD, ANEXO));
    expect(bucketPedido).toContain("internal-media");
  });

  it("recusa anexo de negócio de outra organização e negócio fora do escopo do turno", async () => {
    // O negócio existe — na OUTRA organização.
    const dbOutra = bancoPadrao({
      leads: [{ id: LEAD, organization_id: OUTRA_ORG, contact_id: CONTATO }],
      anexos: [anexoDaFixture({ organization_id: OUTRA_ORG })],
    });

    const deOutra = (await crmGetLeadAttachment.handler(
      { lead_id: LEAD, attachment_id: ANEXO },
      ctxCom(dbOutra),
    )) as { erro: { codigo: string; mensagem: string } };

    expect(deOutra.erro.codigo).toBe("negocio_nao_encontrado");
    // A cerca é do BANCO: a consulta do negócio levou a organização de quem pede.
    expect(dbOutra.consultas[0]?.filtros).toMatchObject({ organization_id: ORG });
    // ...e nada foi baixado antes das cercas.
    expect(baixar).not.toHaveBeenCalled();

    // Mesma organização, contato DIFERENTE do turno: recusa nomeada.
    const foraDaConversa = await crmGetLeadAttachment.handler(
      { lead_id: LEAD, attachment_id: ANEXO },
      ctxCom(bancoPadrao(), { contatoDoTurno: OUTRO_CONTATO }),
    );

    expect(foraDaConversa).toMatchObject({ permitido: false, motivo: "fora_da_conversa" });
    expect(baixar).not.toHaveBeenCalled();
  });

  it("recusa anexo inexistente com erro legível", async () => {
    const db = bancoPadrao({ anexos: [] });

    const r = (await crmGetLeadAttachment.handler(
      { lead_id: LEAD, attachment_id: ANEXO },
      ctxCom(db),
    )) as { erro: { codigo: string; mensagem: string } };

    expect(r.erro.codigo).toBe("anexo_nao_encontrado");
    expect(r.erro.mensagem.length).toBeGreaterThan(20);
    expect(r.erro.mensagem).toMatch(/anexo/i);
  });

  it("o attachment_id da listagem é aceito por crm_propose_lead_fields_from_document", async () => {
    proporCampos.mockResolvedValue({
      criadas: [{ id: "prop-1", campo: "apolice", valorProposto: "AP-9981", valorAnterior: null }],
      recusadas: [],
    });

    const ctx = ctxCom(bancoPadrao());
    const lista = (await crmListLeadAttachments.handler({ lead_id: LEAD }, ctx)) as {
      anexos: Array<{ id: string }>;
    };
    const attachmentId = lista.anexos[0]!.id;

    // O id que a listagem devolve passa pelo schema da ferramenta de proposta...
    const entrada = z.object(crmProposeLeadFieldsFromDocument.inputSchema).parse({
      lead_id: LEAD,
      attachment_id: attachmentId,
      campos: [{ campo: "apolice", valor: "AP-9981", trecho: "Apólice nº AP-9981" }],
    });

    const r = (await crmProposeLeadFieldsFromDocument.handler(entrada, ctx)) as {
      propostas_criadas: unknown[];
    };

    // ...e chega à régua de proposta como `attachmentId` — a costura do caso real.
    // Primeiro argumento é o client do banco; o que interessa é o payload.
    expect(proporCampos).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ attachmentId, leadId: LEAD, organizationId: ORG }),
    );
    expect(r.propostas_criadas).toHaveLength(1);
  });
});

/**
 * O LINK CURTO DO ANEXO — a metade que faltava depois que listar/ler entraram.
 *
 * O caso real: o cliente pede o voucher, e o agente não tem o arquivo — tem o
 * `caminho_da_midia`, que só abre com sessão no produto. A leitura passa a
 * devolver `url_assinada` de vida curta. O que estes testes cobram:
 *
 *   (a) o card com DOIS anexos lista dois, e o card sem anexo lista ZERO (não
 *       é erro) — o formato que o agente consome;
 *   (b) a URL assinada sai com o TTL da constante (afirmado pelo valor, nunca
 *       pela string), e `url_expira_em` diz QUANDO ela morre;
 *   (c) quem não vê o card não vê o anexo: recusa clara e NADA assinado;
 *   (d) Storage que não assina não derruba a leitura — o texto continua vindo,
 *       com `url_assinada: null` (o link é conveniência, não condição).
 */
describe("o link curto do anexo — a URL que o agente consegue entregar", () => {
  it("lista os DOIS anexos do card, cada um com o seu id", async () => {
    const outroAnexo = {
      ...anexoDaFixture(),
      id: "66666666-6666-4666-8666-666666666666",
      file_name: "voucher.jpg",
      mime_type: "image/jpeg",
      field_key: "voucher",
    };

    const r = (await crmListLeadAttachments.handler(
      { lead_id: LEAD },
      ctxCom(bancoPadrao({ anexos: [anexoDaFixture(), outroAnexo] })),
    )) as { anexos: Array<{ id: string; nome: string }>; total: number };

    expect(r.total).toBe(2);
    expect(r.anexos.map((a) => a.id)).toEqual([ANEXO, outroAnexo.id]);
    expect(r.anexos.map((a) => a.nome)).toEqual(["apolice.pdf", "voucher.jpg"]);
  });

  it("card SEM anexo devolve lista vazia — vazio é informação, não erro", async () => {
    const r = (await crmListLeadAttachments.handler(
      { lead_id: LEAD },
      ctxCom(bancoPadrao({ anexos: [] })),
    )) as { anexos: unknown[]; total: number; erro?: unknown };

    expect(r.erro).toBeUndefined();
    expect(r.anexos).toEqual([]);
    expect(r.total).toBe(0);
  });

  it("a leitura assina o arquivo com TTL curto e diz quando a URL expira", async () => {
    const pdf = readFileSync(join(process.cwd(), "tests/fixtures/sample-text.pdf"));
    baixar.mockResolvedValue({ data: new Blob([pdf], { type: "application/pdf" }), error: null });

    const antes = Date.now();
    const r = (await crmGetLeadAttachment.handler(
      { lead_id: LEAD, attachment_id: ANEXO },
      ctxCom(bancoPadrao()),
    )) as { anexo: { url_assinada: string | null; url_expira_em: string | null } };

    // O TTL é o da constante — afirmado pelo VALOR, nunca pela string da URL.
    expect(assinarUrl).toHaveBeenCalledWith(
      caminhoDoAnexo(ORG, LEAD, ANEXO),
      VALIDADE_DA_URL_ASSINADA_DO_ANEXO_S,
    );
    // "Curta" é requisito: nada acima de dez minutos passa por link de turno.
    expect(VALIDADE_DA_URL_ASSINADA_DO_ANEXO_S).toBeLessThanOrEqual(600);

    expect(r.anexo.url_assinada).toContain(caminhoDoAnexo(ORG, LEAD, ANEXO));
    expect(r.anexo.url_expira_em).not.toBeNull();
    // `url_expira_em` é o TTL da constante contado do instante da assinatura —
    // a tolerância é do relógio do teste, não do contrato.
    const validade = new Date(r.anexo.url_expira_em as string).getTime() - antes;
    expect(Math.abs(validade - VALIDADE_DA_URL_ASSINADA_DO_ANEXO_S * 1000)).toBeLessThanOrEqual(5_000);
  });

  it("imagem (voucher, foto de documento): o link é o caminho, e o motivo avisa que expira", async () => {
    const r = (await crmGetLeadAttachment.handler(
      { lead_id: LEAD, attachment_id: ANEXO },
      ctxCom(
        bancoPadrao({
          anexos: [anexoDaFixture({ file_name: "voucher.jpg", mime_type: "image/jpeg" })],
        }),
      ),
    )) as {
      anexo: { conteudo: string | null; url_assinada: string | null; motivo: string };
    };

    // Imagem não é transcrita (a régua de antes continua valendo)...
    expect(r.anexo.conteudo).toBeNull();
    // ...mas agora há o que entregar, e o motivo diz que o link morre.
    expect(r.anexo.url_assinada).toContain(caminhoDoAnexo(ORG, LEAD, ANEXO));
    expect(r.anexo.motivo).toMatch(/expira em 5 minutos/);
    expect(r.anexo.motivo).toMatch(/não invente/);
    // Nada foi baixado para extrair texto de imagem.
    expect(baixar).not.toHaveBeenCalled();
  });

  it("quem não vê o card não vê o anexo — recusa clara e NADA assinado", async () => {
    // Negócio de OUTRA organização: a listagem recusa pelo mesmo portão.
    const daOutraOrg = bancoPadrao({
      leads: [{ id: LEAD, organization_id: OUTRA_ORG, contact_id: CONTATO }],
      anexos: [anexoDaFixture({ organization_id: OUTRA_ORG })],
    });
    const lista = (await crmListLeadAttachments.handler(
      { lead_id: LEAD },
      ctxCom(daOutraOrg),
    )) as { erro: { codigo: string; mensagem: string } };

    expect(lista.erro.codigo).toBe("negocio_nao_encontrado");
    expect(lista.erro.mensagem).toMatch(/não encontrei esse negócio nesta conta/);

    // Mesma organização, contato DIFERENTE do turno.
    const foraDoTurno = (await crmListLeadAttachments.handler(
      { lead_id: LEAD },
      ctxCom(bancoPadrao(), { contatoDoTurno: OUTRO_CONTATO }),
    )) as { permitido: false; motivo: string };

    expect(foraDoTurno).toMatchObject({ permitido: false, motivo: "fora_da_conversa" });

    // A LEITURA é quem assina — então é ela que tem de recusar sem assinar.
    const leituraDaOutraOrg = (await crmGetLeadAttachment.handler(
      { lead_id: LEAD, attachment_id: ANEXO },
      ctxCom(daOutraOrg),
    )) as { erro: { codigo: string } };
    expect(leituraDaOutraOrg.erro.codigo).toBe("negocio_nao_encontrado");

    const leituraForaDoTurno = await crmGetLeadAttachment.handler(
      { lead_id: LEAD, attachment_id: ANEXO },
      ctxCom(bancoPadrao(), { contatoDoTurno: OUTRO_CONTATO }),
    );
    expect(leituraForaDoTurno).toMatchObject({ permitido: false, motivo: "fora_da_conversa" });

    // O anexo NUNCA foi assinado — nem para quem vê o negócio de outra conta.
    expect(assinarUrl).not.toHaveBeenCalled();
  });

  it("caminho fora do negócio responde como inexistente — nada baixado, NADA assinado", async () => {
    // A linha é deste negócio, mas o objeto mora sob OUTRA organização: a cerca de
    // posse é a última antes do Storage, e o link não pode sair sem ela.
    const r = (await crmGetLeadAttachment.handler(
      { lead_id: LEAD, attachment_id: ANEXO },
      ctxCom(bancoPadrao({ anexos: [anexoDaFixture({ storage_path: caminhoDoAnexo(OUTRA_ORG, LEAD, ANEXO) })] })),
    )) as { erro: { codigo: string }; anexo?: unknown };

    expect(r.erro.codigo).toBe("anexo_nao_encontrado");
    expect(r.anexo).toBeUndefined();
    expect(baixar).not.toHaveBeenCalled();
    expect(assinarUrl).not.toHaveBeenCalled();
  });

  it("Storage que não assina não derruba a leitura: texto vem, url_assinada fica nula", async () => {
    const pdf = readFileSync(join(process.cwd(), "tests/fixtures/sample-text.pdf"));
    baixar.mockResolvedValue({ data: new Blob([pdf], { type: "application/pdf" }), error: null });
    assinarUrl.mockResolvedValueOnce({ data: null, error: { message: "storage fora" } });

    const r = (await crmGetLeadAttachment.handler(
      { lead_id: LEAD, attachment_id: ANEXO },
      ctxCom(bancoPadrao()),
    )) as {
      anexo: { conteudo: string | null; url_assinada: string | null; url_expira_em: string | null };
    };

    expect(r.anexo.conteudo).toMatch(/RAG fixture/);
    expect(r.anexo.url_assinada).toBeNull();
    expect(r.anexo.url_expira_em).toBeNull();
  });
});
