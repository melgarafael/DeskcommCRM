import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  metadataDaSessao: null as Record<string, unknown> | null,
  erroLeituraSessao: null as Error | null,
  filtrosDaSessao: [] as Array<[string, unknown]>,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => {
    const builder = {
      select: () => builder,
      eq: (coluna: string, valor: unknown) => {
        h.filtrosDaSessao.push([coluna, valor]);
        return builder;
      },
      is: (coluna: string, valor: unknown) => {
        h.filtrosDaSessao.push([coluna, valor]);
        return builder;
      },
      maybeSingle: async () => {
        if (h.erroLeituraSessao) {
          return { data: null, error: { message: h.erroLeituraSessao.message } };
        }
        return {
          data: h.metadataDaSessao === null ? null : { metadata: h.metadataDaSessao },
          error: null,
        };
      },
    };
    return { from: vi.fn(() => builder) };
  }),
}));

vi.mock("@/lib/email/resend-da-organizacao", () => ({
  carregarContaResend: vi.fn(),
  enviarPelaContaDaOrganizacao: vi.fn(),
  verificarDominioNaResend: vi.fn(),
}));

import {
  carregarContaResend,
  enviarPelaContaDaOrganizacao,
  verificarDominioNaResend,
} from "@/lib/email/resend-da-organizacao";
import { acceptsInboundWebhook } from "@/lib/channels/inbound";
import {
  capabilitiesOf,
  PROVIDERS_DE_MENSAGEM,
  PROVIDERS_DE_TELEFONE,
  transportaMensagem,
} from "@/lib/channels/capabilities";
import { CANAIS_DE_CONVERSA } from "@/lib/channels/canais-de-conversa";
import { origemDoNegocioPeloCanal } from "@/lib/channels/origem-do-negocio";
import { getAdapter, resolveSessionRef } from "@/lib/channels";
import {
  ASSUNTO_SEM_ASSUNTO,
  assuntoDoEmail,
  cabecalhosDoFio,
  emailAdapter,
  normalizarEmail,
  textoEmHtml,
} from "@/lib/channels/adapters/email";
import { driverResend } from "@/lib/channels/email/driver-resend";
import type { ChannelSessionRef, OutboundEnvelope, RecipientInput } from "@/lib/channels";

/**
 * O E-MAIL NO SEAM — provider, matriz, sessão, origem e o adapter de SAÍDA.
 *
 * ## Por que este arquivo existe
 *
 * O e-mail (#1121, fatia T1) nasce como canal pelo caminho de saída. Os riscos
 * que este teste tranca, um por um:
 *
 *   - provider fora da matriz ou sem adapter é canal morto, e provider sem
 *     telefone dentro de `PROVIDERS_DE_TELEFONE` faz o lembrete por telefone
 *     escolher um canal que não disca (#3358/#3364);
 *   - o endereço do contato é o E-MAIL NORMALIZADO, nunca um telefone;
 *   - o remetente é a conta Resend da ORGANIZAÇÃO (com `From:`/`Reply-To:` na
 *     caixa da sessão), não o roteador de e-mail de sistema;
 *   - o fio (`In-Reply-To`/`References`) só sai quando há ids do provedor, e
 *     assunto vazio vira `(sem assunto)`.
 *
 * O que fica FORA desta fatia é afirmado em teste próprio: a entrada ainda não
 * existe (`acceptsInboundWebhook("email")` é falso).
 */

const CONTA = { apiKey: "re_chave_de_teste", fromEmail: "conta@empresa-teste.com" };

function destinatario(over: Partial<RecipientInput>): RecipientInput {
  return { isGroup: false, groupChatId: null, phoneNumber: null, waIdentity: null, ...over };
}

async function sonda(organizationId: string, sessionRef: string) {
  const sondaDaConexao = emailAdapter.checkHealth;
  if (!sondaDaConexao) throw new Error("adapter de e-mail sem checkHealth");
  return sondaDaConexao({ organizationId, sessionRef });
}

function envelope(over: Partial<OutboundEnvelope> = {}): OutboundEnvelope {
  return {
    organizationId: "org-email-teste",
    sessionRef: "caixa@empresa-teste.com",
    to: "Cliente@Empresa-Teste.com",
    kind: "text",
    body: "Olá <cliente>",
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.metadataDaSessao = null;
  h.erroLeituraSessao = null;
  h.filtrosDaSessao.length = 0;
});

describe("capability do e-mail", () => {
  it("a matriz conhece o provider — sem isto o canal não aparece em lugar nenhum", () => {
    expect(() => capabilitiesOf("email")).not.toThrow();
    const cap = capabilitiesOf("email");
    // E-mail é texto livre a qualquer hora: não há janela de 24h nem modelo.
    expect(cap.freeformOutsideWindow).toBe(true);
    expect(cap.requiresTemplates).toBe(false);
    expect(cap.canManageTemplates).toBe(false);
    // Sem grupo e sem nota de voz nesta fatia.
    expect(cap.groups).toBe("none");
    expect(cap.voiceNote).toBe("none");
    // Não é bloqueio de número por QR: risco de reputação é do domínio.
    expect(cap.banRisk).toBe(false);
    expect(cap.minIntervalMs).toBeNull();
    // Sem cobrança por mensagem declarada pela plataforma.
    expect(cap.costPerMessage).toBe(false);
  });

  it("está em PROVIDERS_DE_MENSAGEM e FORA de PROVIDERS_DE_TELEFONE", () => {
    expect(PROVIDERS_DE_MENSAGEM).toContain("email");
    expect(PROVIDERS_DE_TELEFONE).not.toContain("email");
    expect(transportaMensagem("email")).toBe(true);
  });

  it("o adapter está registrado — provider na matriz e sem adapter é canal morto", () => {
    const adapter = getAdapter("email");
    expect(adapter.provider).toBe("email");
    expect(adapter.isConfigured()).toBe(true);
  });

  it("o canal da conversa existe na lista derivada", () => {
    expect(CANAIS_DE_CONVERSA).toContain("email");
  });

  it("a origem do negócio é própria — senão todo lead de e-mail conta como WhatsApp", () => {
    const origem = origemDoNegocioPeloCanal("email");
    expect(origem.source).toBe("email");
    expect(origem.rotulo).toBe("E-mail");
  });

  it("a ENTRADA ainda não existe nesta fatia (fail-closed declarado)", () => {
    expect(acceptsInboundWebhook("email")).toBe(false);
  });
});

describe("sessão e destinatário do e-mail", () => {
  it("resolveSessionRef devolve o endereço da caixa", () => {
    const sessao: ChannelSessionRef = {
      provider: "email",
      email_address: "atendimento@empresa-teste.com",
    };
    expect(resolveSessionRef(sessao)).toBe("atendimento@empresa-teste.com");
  });

  it("resolveRecipient normaliza o e-mail do contato", () => {
    expect(emailAdapter.resolveRecipient(destinatario({ email: "  Cliente@Empresa.COM " }))).toBe(
      "cliente@empresa.com",
    );
  });

  it("resolveRecipient devolve null sem e-mail e para grupo", () => {
    expect(emailAdapter.resolveRecipient(destinatario({}))).toBeNull();
    expect(emailAdapter.resolveRecipient(destinatario({ email: null }))).toBeNull();
    expect(emailAdapter.resolveRecipient(destinatario({ email: "não-é-endereço" }))).toBeNull();
    expect(
      emailAdapter.resolveRecipient(destinatario({ isGroup: true, email: "cliente@empresa.com" })),
    ).toBeNull();
  });

  it("normalizarEmail recusa caractere de cabeçalho e espaço", () => {
    expect(normalizarEmail("a@b.com\r\nBcc: x@y.com")).toBeNull();
    expect(normalizarEmail("a b@c.com")).toBeNull();
    expect(normalizarEmail("sem-arroba")).toBeNull();
    expect(normalizarEmail("  Pessoa@Dominio.com.br ")).toBe("pessoa@dominio.com.br");
  });
});

describe("assunto e cabeçalhos do fio", () => {
  it("assunto vazio ou ausente vira o literal (sem assunto); quebras viram espaço", () => {
    expect(assuntoDoEmail(null)).toBe(ASSUNTO_SEM_ASSUNTO);
    expect(assuntoDoEmail("   ")).toBe(ASSUNTO_SEM_ASSUNTO);
    expect(assuntoDoEmail("Proposta\r\nurgente")).toBe("Proposta urgente");
  });

  it("sem ids do provedor não inventa cabeçalho de fio", () => {
    expect(cabecalhosDoFio({})).toEqual({});
    expect(cabecalhosDoFio({ replyToExternalId: null, providerConversationId: null })).toEqual({});
  });

  it("monta In-Reply-To e References a partir dos ids do fio", () => {
    expect(
      cabecalhosDoFio({
        providerConversationId: "raiz@msg",
        replyToExternalId: "pai@msg",
      }),
    ).toEqual({
      "In-Reply-To": "<pai@msg>",
      References: "<raiz@msg> <pai@msg>",
    });
  });

  it("com só o id da conversa, usa-o nos dois cabeçalhos", () => {
    expect(cabecalhosDoFio({ providerConversationId: "raiz@msg" })).toEqual({
      "In-Reply-To": "<raiz@msg>",
      References: "<raiz@msg>",
    });
  });

  it("id inválido é ignorado em vez de recusar o envio", () => {
    expect(cabecalhosDoFio({ replyToExternalId: "tem espaço\r\nevil" })).toEqual({});
  });
});

describe("driver do e-mail escolhido pela conexão", () => {
  it("sessão sem o campo driver usa o Resend como primeiro driver", async () => {
    h.metadataDaSessao = { pre_go_live: true };
    vi.mocked(carregarContaResend).mockResolvedValue(CONTA);
    vi.mocked(enviarPelaContaDaOrganizacao).mockResolvedValue({ ok: true, id: "re_sem_driver" });

    const resultado = await emailAdapter.send(envelope());

    expect(resultado).toEqual({ externalId: "re_sem_driver" });
    expect(h.filtrosDaSessao).toEqual(
      expect.arrayContaining([
        ["organization_id", "org-email-teste"],
        ["provider", "email"],
        ["email_address", "caixa@empresa-teste.com"],
      ]),
    );
    expect(enviarPelaContaDaOrganizacao).toHaveBeenCalledTimes(1);
  });

  it("driver desconhecido recusa com erro explícito e NÃO chama o envio", async () => {
    h.metadataDaSessao = { driver: "smtp-legado" };
    vi.mocked(carregarContaResend).mockResolvedValue(CONTA);
    const envio = vi.spyOn(driverResend, "enviar");
    try {
      await expect(emailAdapter.send(envelope())).rejects.toThrow(
        /email_driver_unknown:.*smtp-legado/,
      );
      expect(envio).not.toHaveBeenCalled();
      expect(enviarPelaContaDaOrganizacao).not.toHaveBeenCalled();
      expect(carregarContaResend).not.toHaveBeenCalled();
    } finally {
      envio.mockRestore();
    }
  });

  it("checkHealth também recusa driver desconhecido sem sondar a Resend", async () => {
    h.metadataDaSessao = { driver: "microsoft365" };
    await expect(sonda("org-email-teste", "caixa@empresa-teste.com")).rejects.toThrow(
      /email_driver_unknown:.*microsoft365/,
    );
    expect(verificarDominioNaResend).not.toHaveBeenCalled();
    expect(carregarContaResend).not.toHaveBeenCalled();
  });

  it("send usa o driver escolhido pela sessão (dublê do driver, sem rede)", async () => {
    h.metadataDaSessao = { driver: "resend" };
    const envio = vi.spyOn(driverResend, "enviar").mockResolvedValue({ externalId: "dub_send" });
    try {
      const resultado = await emailAdapter.send(envelope());
      expect(resultado).toEqual({ externalId: "dub_send" });
      expect(envio).toHaveBeenCalledTimes(1);
      expect(envio).toHaveBeenCalledWith(
        expect.objectContaining({
          admin: expect.anything(),
          envelope: expect.objectContaining({
            organizationId: "org-email-teste",
            sessionRef: "caixa@empresa-teste.com",
          }),
          destinatario: "cliente@empresa-teste.com",
          corpo: "Olá <cliente>",
        }),
      );
      expect(carregarContaResend).not.toHaveBeenCalled();
      expect(enviarPelaContaDaOrganizacao).not.toHaveBeenCalled();
    } finally {
      envio.mockRestore();
    }
  });

  it("checkHealth usa o driver escolhido pela sessão (dublê do driver, sem rede)", async () => {
    h.metadataDaSessao = { driver: "resend" };
    const saude = vi.spyOn(driverResend, "verificarSaude").mockResolvedValue({
      reachable: true,
      status: "WORKING",
      detail: null,
    });
    try {
      expect(await sonda("org-email-teste", "caixa@empresa-teste.com")).toEqual({
        reachable: true,
        status: "WORKING",
        detail: null,
      });
      expect(saude).toHaveBeenCalledWith({
        admin: expect.anything(),
        organizationId: "org-email-teste",
        sessionRef: "caixa@empresa-teste.com",
      });
      expect(carregarContaResend).not.toHaveBeenCalled();
      expect(verificarDominioNaResend).not.toHaveBeenCalled();
    } finally {
      saude.mockRestore();
    }
  });

  it("falha ao ler a sessão recusa explicitamente em vez de cair no Resend", async () => {
    h.erroLeituraSessao = new Error("db fora");
    vi.mocked(carregarContaResend).mockResolvedValue(CONTA);
    await expect(emailAdapter.send(envelope())).rejects.toThrow(/email_driver_lookup_failed/);
    expect(enviarPelaContaDaOrganizacao).not.toHaveBeenCalled();
  });
});

describe("envio do e-mail pela conta Resend da organização", () => {
  it("recusa mídia nomeando a fatia que falta", async () => {
    await expect(emailAdapter.send(envelope({ kind: "image" }))).rejects.toThrow(
      /email_media_not_supported/,
    );
  });

  it("recusa corpo vazio", async () => {
    await expect(emailAdapter.send(envelope({ body: "   " }))).rejects.toThrow(/email_empty_body/);
  });

  it("recusa destinatário sem e-mail válido", async () => {
    await expect(emailAdapter.send(envelope({ to: "sem-email" }))).rejects.toThrow(
      /email_invalid_recipient/,
    );
  });

  it("sem conta Resend conectada, lança email_not_configured (para o handler enfileirar)", async () => {
    vi.mocked(carregarContaResend).mockResolvedValue(null);
    await expect(emailAdapter.send(envelope())).rejects.toThrow(/^email_not_configured:/);
    expect(enviarPelaContaDaOrganizacao).not.toHaveBeenCalled();
  });

  it("envia pela conta da organização com From/Reply-To na caixa, fio e HTML escapado", async () => {
    vi.mocked(carregarContaResend).mockResolvedValue(CONTA);
    vi.mocked(enviarPelaContaDaOrganizacao).mockResolvedValue({ ok: true, id: "re_msg_1" });

    const resultado = await emailAdapter.send(
      envelope({
        subject: null,
        providerConversationId: "raiz@msg",
        replyToExternalId: "pai@msg",
      }),
    );

    expect(resultado).toEqual({ externalId: "re_msg_1" });
    expect(enviarPelaContaDaOrganizacao).toHaveBeenCalledTimes(1);
    const [conta, args] = vi.mocked(enviarPelaContaDaOrganizacao).mock.calls[0] ?? [];
    expect(conta).toEqual(CONTA);
    expect(args).toMatchObject({
      to: "cliente@empresa-teste.com",
      subject: ASSUNTO_SEM_ASSUNTO,
      text: "Olá <cliente>",
      replyTo: "caixa@empresa-teste.com",
      fromEmail: "caixa@empresa-teste.com",
      headers: {
        "In-Reply-To": "<pai@msg>",
        References: "<raiz@msg> <pai@msg>",
      },
    });
    expect(args?.html).toContain("&lt;cliente&gt;");
    expect(args?.html).not.toContain("<cliente>");
  });

  it("usa o assunto da conversa quando existe", async () => {
    vi.mocked(carregarContaResend).mockResolvedValue(CONTA);
    vi.mocked(enviarPelaContaDaOrganizacao).mockResolvedValue({ ok: true, id: "re_msg_2" });
    await emailAdapter.send(envelope({ subject: "  Re: Proposta  " }));
    const args = vi.mocked(enviarPelaContaDaOrganizacao).mock.calls[0]?.[1];
    expect(args?.subject).toBe("Re: Proposta");
  });

  it("caixa inválida na sessão cai no fromEmail da conta em vez de montar From quebrado", async () => {
    vi.mocked(carregarContaResend).mockResolvedValue(CONTA);
    vi.mocked(enviarPelaContaDaOrganizacao).mockResolvedValue({ ok: true, id: "re_msg_3" });
    await emailAdapter.send(envelope({ sessionRef: "caixa inválida\r\n" }));
    const args = vi.mocked(enviarPelaContaDaOrganizacao).mock.calls[0]?.[1];
    expect(args?.fromEmail).toBe(CONTA.fromEmail);
    expect(args?.replyTo).toBe(CONTA.fromEmail);
  });

  it("falha do provedor vira erro nomeado, não sucesso silencioso", async () => {
    vi.mocked(carregarContaResend).mockResolvedValue(CONTA);
    vi.mocked(enviarPelaContaDaOrganizacao).mockResolvedValue({
      ok: false,
      error: "send_failed",
      details: "domínio recusou",
    });
    await expect(emailAdapter.send(envelope())).rejects.toThrow(/email_error: domínio recusou/);
  });

  it("provedor aceitar sem id também é erro — não grava sent sem rastro", async () => {
    vi.mocked(carregarContaResend).mockResolvedValue(CONTA);
    vi.mocked(enviarPelaContaDaOrganizacao).mockResolvedValue({ ok: true });
    await expect(emailAdapter.send(envelope())).rejects.toThrow(/email_send_without_id/);
  });

  it("textoEmHtml escapa o conteúdo do cliente", () => {
    const html = textoEmHtml(`<script>alert("x")</script> & 'd'`);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&amp;");
  });
});

describe("saúde da conexão de e-mail", () => {
  it("domínio verificado → WORKING", async () => {
    vi.mocked(carregarContaResend).mockResolvedValue(CONTA);
    vi.mocked(verificarDominioNaResend).mockResolvedValue({ ok: true });
    expect(await sonda("org-email-teste", "caixa@empresa-teste.com")).toEqual({
      reachable: true,
      status: "WORKING",
      detail: null,
    });
    expect(verificarDominioNaResend).toHaveBeenCalledWith(CONTA.apiKey, "caixa@empresa-teste.com");
  });

  it("domínio recusado → FAILED com o motivo, sem credencial", async () => {
    vi.mocked(carregarContaResend).mockResolvedValue(CONTA);
    vi.mocked(verificarDominioNaResend).mockResolvedValue({
      ok: false,
      motivo: "dominio_nao_verificado",
      dominio: "empresa-teste.com",
    });
    expect(await sonda("org-email-teste", "caixa@empresa-teste.com")).toEqual({
      reachable: true,
      status: "FAILED",
      detail: "dominio_nao_verificado",
    });
  });

  it("consulta indisponível → reachable false, sem status inventado", async () => {
    vi.mocked(carregarContaResend).mockResolvedValue(CONTA);
    vi.mocked(verificarDominioNaResend).mockResolvedValue({
      ok: false,
      motivo: "consulta_indisponivel",
    });
    expect(await sonda("org-email-teste", "caixa@empresa-teste.com")).toEqual({
      reachable: false,
      status: null,
      detail: "consulta_indisponivel",
    });
  });

  it("sem conta Resend → reachable false nomeando a ausência", async () => {
    vi.mocked(carregarContaResend).mockResolvedValue(null);
    expect(await sonda("org-email-teste", "caixa@empresa-teste.com")).toEqual({
      reachable: false,
      status: null,
      detail: "sem_conta_resend",
    });
  });
});
