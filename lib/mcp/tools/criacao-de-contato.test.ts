/**
 * `crm_create_contact` — cadastrar contato SEM mensagem, SEM card e SEM conversa (#5900).
 *
 * O conector MCP sabia buscar, ler, editar e propor campo de contato, mas não
 * criar. As duas portas indiretas não serviam: `crm_start_conversation_and_send`
 * manda mensagem ao cliente, e o webhook de captação cria contato E card.
 *
 * Este arquivo prova o recorte da ferramenta nova, com o `createContactHandler`
 * da rota REST MOCKADO (a prova de integração com o banco é outra):
 *
 *   (a) criação com nome+telefone grava uma vez, pela porta que NÃO abre
 *       conversa, e a resposta não carrega negócio nem conversa;
 *   (b) duplicado (409 do índice único) NÃO é erro: devolve criado=false,
 *       motivo=ja_existe e o contato existente, sem lançar;
 *   (c) sem telefone e sem e-mail é recusado antes de qualquer escrita;
 *   (d) em conversa de atendimento, cadastrar terceiro é recusado;
 *   (e) a ferramenta declara escrita, papel `agent` e escopo `mcp:write`.
 *
 * O spike de "nenhum envio, nenhum lead" é estrutural: o ÚNICO ponto de efeito
 * de escrita desta ferramenta é `createContactHandler`, chamado com a porta
 * `prospeccao` — a porta cuja regra (`ABRE_CONVERSA`) é NÃO abrir conversa. A
 * ferramenta não importa nem chama envio de mensagem, criação de negócio ou
 * abertura de conversa; a resposta também não devolve essas chaves.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { McpContext } from "@/lib/mcp/types";
import { ApiError } from "@/lib/api/types";

const h = vi.hoisted(() => ({
  criar: vi.fn(),
  obter: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/audit", () => ({ audit: (...a: unknown[]) => h.audit(...a) }));

vi.mock("@/app/api/v1/contacts/_handler", () => ({
  createContactHandler: (...a: unknown[]) => h.criar(...a),
  getContactHandler: (...a: unknown[]) => h.obter(...a),
  listContactsHandler: vi.fn(),
  patchContactHandler: vi.fn(),
}));

import { crmCreateContact } from "./contacts";

const ORG = "22222222-2222-4222-8222-222222222222";
const CONTATO = "33333333-3333-4333-8333-333333333333";
const OUTRO = "44444444-4444-4444-8444-444444444444";
const TELEFONE = "+5511999997777";
const EMAIL = "ana@loja.test";

/** Token de integração COM o escopo fino; o padrão do caso feliz. */
function ctx(extra: Partial<McpContext> = {}): McpContext {
  return {
    organizationId: ORG,
    role: "agent",
    actor: { type: "user", id: "u-1" },
    apiTokenId: "tok-1",
    tokenScopes: ["mcp:write", "contacts:write"],
    requestId: "req-1",
    supabase: {} as never,
    ...extra,
  };
}

const FICHA = {
  id: CONTATO,
  name: "Ana",
  display_name: "Ana",
  email: EMAIL,
  phone_number: TELEFONE,
  source: "monde",
};

beforeEach(() => {
  h.criar.mockReset();
  h.obter.mockReset();
  h.audit.mockReset().mockResolvedValue(undefined);
});

describe("crm_create_contact — criação", () => {
  it("(a) cria com nome+telefone UMA vez, pela porta sem conversa, e não devolve negócio", async () => {
    h.criar.mockResolvedValue({
      contact: FICHA,
      action: "created",
      conversa: { aberta: false, motivo: "porta_nao_abre" },
    });

    const contexto = ctx();
    const r = (await crmCreateContact.handler(
      { name: "Ana", phone_number: TELEFONE, source: "monde" },
      contexto,
    )) as { criado: boolean; contato: { id: string } };

    expect(r.criado).toBe(true);
    expect(r.contato.id).toBe(CONTATO);

    // Um único efeito de escrita, e ele é o handler da rota.
    expect(h.criar).toHaveBeenCalledTimes(1);
    const [banco, ctxDoHandler, alvo, leadVinculado, opcoes] = h.criar.mock.calls[0]!;
    expect(banco).toBe(contexto.supabase);
    expect(ctxDoHandler).toEqual({
      organization_id: ORG,
      actor: { type: "user", id: "u-1" },
      requestId: "req-1",
    });
    expect(alvo).toMatchObject({ name: "Ana", phone_number: TELEFONE, source: "monde" });
    // Sem negócio vinculado: o handler NÃO entra no caminho que cria card.
    expect(leadVinculado).toBeUndefined();
    // A porta `prospeccao` é a que NÃO abre conversa (ABRE_CONVERSA = false).
    expect(opcoes).toEqual({ porta: "prospeccao" });

    // A leitura do existente é só do caminho de duplicado: não aconteceu.
    expect(h.obter).not.toHaveBeenCalled();
    // A resposta fala de cadastro e de nada mais: nada de envio nem de negócio.
    expect(Object.keys(r as object).sort()).toEqual(["contato", "criado"]);
  });

  it("sem source, a porta fica gravada como mcp (não finge que foi manual)", async () => {
    h.criar.mockResolvedValue({ contact: FICHA, action: "created", conversa: { aberta: false } });

    await crmCreateContact.handler({ name: "Ana", email: EMAIL }, ctx());

    expect(h.criar.mock.calls[0]![2]).toMatchObject({ email: EMAIL, source: "mcp" });
  });

  it("(e) declara escrita, papel agent e escopo mcp:write", () => {
    expect(crmCreateContact.category).toBe("write");
    expect(crmCreateContact.requiresRole).toBe("agent");
    expect(crmCreateContact.requiresScope).toBe("mcp:write");
  });
});

describe("crm_create_contact — duplicado é resposta, não exceção", () => {
  it("(b) 409 contact_exists devolve criado=false, motivo ja_existe e o contato existente", async () => {
    h.criar.mockRejectedValue(
      new ApiError(409, "contact_exists", { contact_id: CONTATO }, "req-1", "Já existe um contato com este telefone."),
    );
    h.obter.mockResolvedValue(FICHA);

    const r = (await crmCreateContact.handler(
      { name: "Ana", phone_number: TELEFONE },
      ctx(),
    )) as { criado: boolean; motivo: string; contato: { id: string; phone_number: string } };

    expect(r.criado).toBe(false);
    expect(r.motivo).toBe("ja_existe");
    expect(r.contato).toMatchObject({ id: CONTATO, phone_number: TELEFONE });
    // Uma tentativa de criação; depois, uma leitura do existente — e nada mais.
    expect(h.criar).toHaveBeenCalledTimes(1);
    expect(h.obter).toHaveBeenCalledTimes(1);
    expect(h.obter.mock.calls[0]![2]).toEqual({ contactId: CONTATO, decryptPurpose: null });
  });

  it("existente marcado como pessoal: responde ja_existe sem devolver a ficha", async () => {
    h.criar.mockRejectedValue(
      new ApiError(409, "contact_exists", { contact_id: CONTATO }, "req-1", "Já existe."),
    );
    h.obter.mockResolvedValue({ ...FICHA, is_personal: true });

    const r = (await crmCreateContact.handler(
      { name: "Ana", phone_number: TELEFONE },
      ctx(),
    )) as Record<string, unknown>;

    expect(r).toMatchObject({ criado: false, motivo: "ja_existe" });
    expect(r).not.toHaveProperty("contato");
    expect(JSON.stringify(r)).not.toContain(CONTATO);
  });

  it("409 sem o id: responde ja_existe sem ficha e sem procurar por ela", async () => {
    h.criar.mockRejectedValue(new ApiError(409, "contact_exists", undefined, "req-1", "Já existe."));

    const r = (await crmCreateContact.handler(
      { name: "Ana", phone_number: TELEFONE },
      ctx(),
    )) as Record<string, unknown>;

    expect(r).toMatchObject({ criado: false, motivo: "ja_existe" });
    expect(r).not.toHaveProperty("contato");
    expect(r.mensagem).not.toContain("contato devolvido");
    expect(h.obter).not.toHaveBeenCalled();
  });

  it("se a ficha do existente não abrir, ainda devolve o id (perder o id seria pior)", async () => {
    h.criar.mockRejectedValue(
      new ApiError(409, "contact_exists", { contact_id: CONTATO }, "req-1", "Já existe."),
    );
    h.obter.mockRejectedValue(new ApiError(403, "forbidden", undefined, "req-1", "anonimizado"));

    const r = (await crmCreateContact.handler(
      { name: "Ana", email: EMAIL },
      ctx(),
    )) as { criado: boolean; motivo: string; contato: { id: string } };

    expect(r).toMatchObject({ criado: false, motivo: "ja_existe", contato: { id: CONTATO } });
  });
});

describe("crm_create_contact — recusas antes da escrita", () => {
  it("(c) sem telefone e sem e-mail recusa com mensagem, sem chamar o handler", async () => {
    const r = (await crmCreateContact.handler({ name: "Ana" }, ctx())) as {
      criado: boolean;
      motivo: string;
      mensagem: string;
    };

    expect(r.criado).toBe(false);
    expect(r.motivo).toBe("sem_identificacao");
    expect(r.mensagem).toMatch(/phone_number|email/i);
    expect(h.criar).not.toHaveBeenCalled();
  });

  it("(d) em conversa de atendimento, cadastrar um terceiro é fora_da_conversa", async () => {
    const r = (await crmCreateContact.handler(
      { name: "Ana", phone_number: TELEFONE },
      ctx({ contatoDoTurno: OUTRO }),
    )) as { criado: boolean; motivo: string };

    expect(r.criado).toBe(false);
    expect(r.motivo).toBe("fora_da_conversa");
    expect(h.criar).not.toHaveBeenCalled();
  });

  it("sem o escopo fino contacts:write recusa — o poder vem do consentimento", async () => {
    const r = (await crmCreateContact.handler(
      { name: "Ana", phone_number: TELEFONE },
      ctx({ tokenScopes: ["mcp:write"] }),
    )) as { criado: boolean; motivo: string; mensagem: string };

    expect(r).toMatchObject({ criado: false, motivo: "sem_escopo_de_escrita" });
    expect(r.mensagem).toMatch(/contacts:write/);
    expect(h.criar).not.toHaveBeenCalled();
  });

  it("o agente da casa (sem tokenScopes) também não cadastra pela ferramenta", async () => {
    const r = (await crmCreateContact.handler(
      { name: "Ana", phone_number: TELEFONE },
      ctx({ tokenScopes: undefined }),
    )) as { criado: boolean; motivo: string };

    expect(r).toMatchObject({ criado: false, motivo: "sem_escopo_de_escrita" });
    expect(h.criar).not.toHaveBeenCalled();
  });
});
