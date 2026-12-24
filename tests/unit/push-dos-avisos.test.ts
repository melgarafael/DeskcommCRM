/**
 * Os avisos que pedem gente vão ao CELULAR, no idioma da organização.
 *
 * O som da Central só toca com o CRM aberto. Os mesmos momentos que têm som
 * (passagem para pessoa, IA sem saldo no provedor, proposta rascunhada pela IA,
 * negócio que entrou numa etapa que avisa) viram push; o resto da Central não.
 *
 * Push sem nome de cliente é a regra (ele aparece na tela bloqueada), com UMA
 * exceção que é decisão do dono do produto: o aviso de proposta rascunhada
 * espelha o cartão da tela, e o `title` da Central nomeia a proposta e a
 * contraparte. Os casos abaixo medem as duas coisas — a exceção tem de dizer o
 * que o cartão diz, e nenhum outro ramo pode reintroduzir dado de cliente.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/notifications/vapid", () => ({ vapidPronto: () => true, vapidPublica: () => "pub", vapidSubject: async () => "mailto:x@y" }));
vi.mock("@/lib/notifications/web_push", () => ({
  enviarPushDaOrg: vi.fn().mockResolvedValue({ sent: 1, gone: 0 }),
  enviarPushAoUsuario: vi.fn().mockResolvedValue({ sent: 1, gone: 0 }),
  enviarPushDaEtapaAQuemVeONegocio: vi.fn().mockResolvedValue({ sent: 1, gone: 0 }),
}));

import { createAdminClient } from "@/lib/supabase/admin";
import { enviarPushDaEtapaAQuemVeONegocio, enviarPushDaOrg } from "@/lib/notifications/web_push";
import { webPushInboundHandler } from "@/lib/notifications/push.handler";
import { dispatchEvent, registerHandler, type EventRow } from "@/lib/event-log/dispatcher";
import { corpoDoAvisoDeEtapa, tituloDoAvisoDeEtapa } from "@/lib/leads/aviso-de-etapa";
import { PAPEL_MINIMO_DA_CENTRAL } from "@/lib/ai/inbox-destino";

const ORG = "11111111-1111-4111-8111-111111111111";

const filtros: Array<[string, string, unknown]> = [];
const chamadas: Array<[string, Record<string, unknown>]> = [];

function banco(
  linhas: Record<string, Record<string, unknown> | null>,
  erros: Record<string, { message: string; code: string }> = {},
  listas: Record<string, Array<Record<string, unknown>>> = {},
  veem: { data: Array<{ user_id: string }> | null; error: { message: string } | null } = { data: [], error: null },
) {
  return {
    rpc: async (funcao: string, args: Record<string, unknown>) => {
      chamadas.push([funcao, args]);
      return veem;
    },
    from(tabela: string) {
      const q = {
        select: () => q,
        eq: (coluna: string, valor: unknown) => {
          filtros.push([tabela, coluna, valor]);
          return q;
        },
        maybeSingle: async () => ({ data: linhas[tabela] ?? null, error: erros[tabela] ?? null }),
        // A leitura de lista termina no `await` da própria consulta, sem `maybeSingle`.
        then: (resolver: (r: { data: unknown; error: unknown }) => unknown) =>
          resolver({ data: listas[tabela] ?? [], error: erros[tabela] ?? null }),
      };
      return q;
    },
  };
}

const evento = (event_type: string, payload: Record<string, unknown>): EventRow => ({
  id: "evt", organization_id: ORG, event_type, entity_kind: "agent_inbox_item", entity_id: null,
  payload, metadata: {}, consumed_by: [], attempts: 0, created_at: new Date().toISOString(),
});

beforeEach(() => {
  vi.mocked(enviarPushDaOrg).mockClear();
  vi.mocked(enviarPushDaEtapaAQuemVeONegocio).mockClear();
  filtros.length = 0;
  chamadas.length = 0;
});

describe("aviso da Central → celular", () => {
  it("escuta o anúncio do aviso (migration 0442)", () => {
    expect(webPushInboundHandler.events).toContain("central.aviso_criado");
  });

  it("etapa que avisa: o texto do aviso, sem o nome do cliente, abrindo o negócio no funil", async () => {
    vi.mocked(createAdminClient).mockReturnValue(banco({
      agent_inbox_items: {
        id: "i1", kind: "other", ref_kind: "lead", ref_id: "l1",
        title: tituloDoAvisoDeEtapa("Pedido confirmado", "es"),
        body: corpoDoAvisoDeEtapa("es"),
      },
      organizations: { locale: "es" },
      crm_leads: { title: "Maria Souza +5511999990000", pipeline_id: "p1" },
    }) as never);
    const r = await webPushInboundHandler.handle(evento("central.aviso_criado", { item_id: "i1" }));
    expect(r.status).toBe("ok");
    // A etapa sai por destinatário (#3981): sem valor e sem resumo do dia, os
    // três textos são o mesmo — e nenhum deles nomeia o cliente.
    const [, leadId, textos] = vi.mocked(enviarPushDaEtapaAQuemVeONegocio).mock.calls[0]!;
    expect(leadId).toBe("l1");
    expect(textos.daCarteira).toEqual(textos.ampla);
    expect(textos.semValor).toEqual(textos.ampla);
    const payload = textos.ampla;
    expect(payload).toEqual({
      title: "Negocio entró en «Pedido confirmado»",
      body: "Abre el negocio para dar el siguiente paso. Este aviso se pidió en la configuración de la etapa.",
      // Frase fixa, sem dado de cliente: pode aparecer no modo "só quem mandou".
      corpoSemPrevia: "Abre el negocio para dar el siguiente paso. Este aviso se pidió en la configuración de la etapa.",
      tag: "aviso:i1",
      href: "/app/pipelines/p1?lead=l1",
      // O tipo que o aparelho pode calar (`push_subscriptions.tipos_calados`).
      tipo: "stage_alert",
    });
    expect(JSON.stringify(payload)).not.toContain("Maria");
    // O aviso e o negócio são lidos com o filtro da organização do evento.
    expect(filtros).toContainEqual(["agent_inbox_items", "organization_id", ORG]);
    expect(filtros).toContainEqual(["crm_leads", "organization_id", ORG]);
  });

  it("passagem para pessoa: em espanhol, abrindo a conversa", async () => {
    vi.mocked(createAdminClient).mockReturnValue(banco({
      agent_inbox_items: { id: "i2", kind: "handoff", ref_kind: "conversation", ref_id: "c1", title: "Handoff humano solicitado — assumir a conversa", body: null },
      organizations: { locale: "es" },
    }) as never);
    await webPushInboundHandler.handle(evento("central.aviso_criado", { item_id: "i2" }));
    expect(vi.mocked(enviarPushDaOrg).mock.calls[0]![1]).toEqual({
      title: "La IA pasó una conversación al equipo",
      body: "Abre la conversación para responder al cliente.",
      // Frase fixa, sem dado de cliente: pode aparecer no modo "só quem mandou".
      corpoSemPrevia: "Abre la conversación para responder al cliente.",
      tag: "aviso:i2",
      href: "/app/inbox/c1",
      tipo: "handoff",
    });
  });

  it("passagem de clone antigo (ref no contato) abre o contato", async () => {
    vi.mocked(createAdminClient).mockReturnValue(banco({
      agent_inbox_items: { id: "i3", kind: "handoff", ref_kind: "contact", ref_id: "k1", title: "Handoff", body: null },
      organizations: { locale: "pt-BR" },
    }) as never);
    await webPushInboundHandler.handle(evento("central.aviso_criado", { item_id: "i3" }));
    expect(vi.mocked(enviarPushDaOrg).mock.calls[0]![1]).toMatchObject({
      title: "A IA passou uma conversa para a equipe",
      href: "/app/contacts/k1",
    });
  });

  it("IA sem saldo: o título da Central e o remédio, levando às credenciais", async () => {
    vi.mocked(createAdminClient).mockReturnValue(banco({
      agent_inbox_items: {
        id: "i4", kind: "other", ref_kind: "ai_provider_credential", ref_id: "cred-1",
        title: "La IA se quedó sin saldo en el proveedor", body: "…",
      },
      organizations: { locale: "es" },
    }) as never);
    await webPushInboundHandler.handle(evento("central.aviso_criado", { item_id: "i4" }));
    expect(vi.mocked(enviarPushDaOrg).mock.calls[0]![1]).toEqual({
      title: "La IA se quedó sin saldo en el proveedor",
      body: "Recarga el saldo en la cuenta del proveedor: las respuestas salen solas cuando vuelva.",
      // Frase fixa, sem dado de cliente: pode aparecer no modo "só quem mandou".
      corpoSemPrevia: "Recarga el saldo en la cuenta del proveedor: las respuestas salen solas cuando vuelva.",
      tag: "aviso:i4",
      href: "/app/ai/credentials",
    });
  });

  it("proposta rascunhada pela IA: vai ao celular ABRINDO A PROPOSTA, com o título do aviso e a frase do CARTÃO", async () => {
    vi.mocked(createAdminClient).mockReturnValue(banco({
      agent_inbox_items: {
        id: "i7", kind: "proposta_pronta_para_revisao", ref_kind: "proposal", ref_id: "prop-1",
        title: "Proposta «Site» de Maria Souza está pronta para revisão",
        body: "A IA rascunhou esta proposta. Confirme o modelo e confira os preços antes de enviar.",
      },
      organizations: { locale: "pt-BR" },
    }) as never);
    const r = await webPushInboundHandler.handle(evento("central.aviso_criado", { item_id: "i7" }));
    expect(r.status).toBe("ok");
    // O destino é o mesmo que a Central daria ao aviso (`proposal`): um push
    // que abre a Central obriga quem atende a procurar a proposta de novo.
    expect(vi.mocked(enviarPushDaOrg).mock.calls[0]![1]).toEqual({
      // O título é o `title` do aviso — o mesmo que o cartão da tela mostra
      // (`AvisoDePropostaEmDestaque`), que já diz de quem é o orçamento.
      title: "Proposta «Site» de Maria Souza está pronta para revisão",
      // E o corpo é a MESMA frase do cartão: o que fazer, não o que a Central
      // escreveu por extenso. Antes, este aviso caía no ramo `pessoa` e saía
      // como "A IA passou uma conversa para a equipe" — falso, e mandava quem
      // atendia procurar uma conversa que não existe.
      body: "A IA preparou uma proposta. Confira antes de enviar.",
      // Frase fixa, sem dado de cliente: pode aparecer no modo "só quem mandou".
      corpoSemPrevia: "A IA preparou uma proposta. Confira antes de enviar.",
      tag: "aviso:i7",
      href: "/app/proposals/prop-1",
    });
  });

  it("proposta rascunhada: no idioma da ORGANIZAÇÃO, e sem vestígio do texto de handoff", async () => {
    vi.mocked(createAdminClient).mockReturnValue(banco({
      agent_inbox_items: {
        id: "i8", kind: "proposta_pronta_para_revisao", ref_kind: "proposal", ref_id: "prop-2",
        title: "La propuesta «Sitio» de María Souza está lista para revisión",
        body: "…",
      },
      organizations: { locale: "es" },
    }) as never);
    await webPushInboundHandler.handle(evento("central.aviso_criado", { item_id: "i8" }));
    const payload = vi.mocked(enviarPushDaOrg).mock.calls[0]![1];
    expect(payload.body).toBe("La IA preparó una propuesta. Revísala antes de enviar.");
    // A prova: nenhum resto do texto de passagem para pessoa.
    expect(JSON.stringify(payload)).not.toMatch(/conversación|equipo|responder al cliente/i);
  });

  describe("o aviso de proposta vai a quem vê a proposta", () => {
    const AVISO = { id: "i30", kind: "proposta_pronta_para_revisao", ref_kind: "proposal", ref_id: "prop-1", title: "Proposta", body: null, para_user_id: null };
    const proposta = (campos: Record<string, unknown>) => ({ lead_id: null, contact_id: "k1", conversation_id: null, ...campos });
    const entregar = (
      linhas: Record<string, Record<string, unknown> | null>,
      veem?: Parameters<typeof banco>[3],
      erros?: Parameters<typeof banco>[1],
    ) => {
      vi.mocked(createAdminClient).mockReturnValue(
        banco({ agent_inbox_items: AVISO, organizations: { locale: "pt-BR" }, ...linhas }, erros, {}, veem) as never,
      );
      return webPushInboundHandler.handle(evento("central.aviso_criado", { item_id: "i30" }));
    };
    const destinos = () => vi.mocked(enviarPushDaOrg).mock.calls.map((c) => c[2]);
    const so = (...soUsuarios: string[]) => [{ papelMinimo: PAPEL_MINIMO_DA_CENTRAL, soUsuarios }];
    const DOIS_APARELHOS = { data: [{ user_id: "u-dono" }, { user_id: "u-dono" }, { user_id: "u-gestora" }], error: null };

    it("com negócio, só quem vê o negócio, mesmo havendo conversa", async () => {
      await entregar({ crm_proposals: proposta({ lead_id: "l1", conversation_id: "c1" }) }, DOIS_APARELHOS);
      expect(chamadas).toEqual([["fn_push_inscricoes_que_veem_o_negocio", { p_org: ORG, p_lead: "l1" }]]);
      expect(destinos()).toEqual(so("u-dono", "u-gestora"));
      expect(filtros).toEqual(expect.arrayContaining([["crm_proposals", "organization_id", ORG], ["contacts", "organization_id", ORG]]));
    });

    it("sem negócio, só quem vê a conversa", async () => {
      await entregar({ crm_proposals: proposta({ conversation_id: "c1" }) }, DOIS_APARELHOS);
      expect(chamadas).toEqual([["fn_push_inscricoes_que_veem_a_conversa", { p_org: ORG, p_conversation: "c1" }]]);
      expect(destinos()).toEqual(so("u-dono", "u-gestora"));
    });

    it("sem negócio nem conversa, o time", async () => {
      await entregar({ crm_proposals: proposta({}) });
      expect(destinos()).toEqual([{ papelMinimo: PAPEL_MINIMO_DA_CENTRAL }]);
    });

    it("contato pessoal: só quem o marcou, e se vê o negócio; sem dono, ninguém", async () => {
      const comDono = (personal_owner_user_id: string | null) =>
        entregar({ crm_proposals: proposta({ lead_id: "l1" }), contacts: { is_personal: true, personal_owner_user_id } }, DOIS_APARELHOS);
      await comDono("u-dono");
      await comDono("u-fora-do-negocio");
      await comDono(null);
      expect(destinos()).toEqual([...so("u-dono"), ...so(), ...so()]);
    });

    it("contato pessoal sem negócio nem conversa: só quem o marcou", async () => {
      await entregar({ crm_proposals: proposta({}), contacts: { is_personal: true, personal_owner_user_id: "u-dono" } });
      expect(destinos()).toEqual(so("u-dono"));
    });

    it("proposta apagada não vai a ninguém", async () => {
      await entregar({ crm_proposals: null }, DOIS_APARELHOS);
      expect(destinos()).toEqual(so());
    });

    it.each(["crm_proposals", "contacts"])("falha ao ler %s não envia: a retentativa do dreno decide", async (tabela) => {
      const erros = { [tabela]: { message: "fora do ar", code: "XX000" } };
      await expect(entregar({ crm_proposals: proposta({ lead_id: "l1" }) }, DOIS_APARELHOS, erros)).rejects.toThrow("fora do ar");
      expect(destinos()).toEqual([]);
    });

    it("falha ao perguntar quem vê não envia", async () => {
      await expect(entregar({ crm_proposals: proposta({ lead_id: "l1" }) }, { data: null, error: { message: "fora do ar" } })).rejects.toThrow("fora do ar");
      expect(destinos()).toEqual([]);
    });
  });

  it("aviso que não pede gente fica só na tela", async () => {
    vi.mocked(createAdminClient).mockReturnValue(banco({
      agent_inbox_items: { id: "i5", kind: "channel_template_review", ref_kind: null, ref_id: null, title: "Modelo aprovado", body: null },
      organizations: { locale: "es" },
    }) as never);
    const r = await webPushInboundHandler.handle(evento("central.aviso_criado", { item_id: "i5" }));
    expect(r.status).toBe("skipped");
    expect(enviarPushDaOrg).not.toHaveBeenCalled();
  });

  it("o espelho de etapa recusado (também `other` + negócio) NÃO vira push de etapa", async () => {
    vi.mocked(createAdminClient).mockReturnValue(banco({
      agent_inbox_items: {
        id: "i6", kind: "other", ref_kind: "lead", ref_id: "l1",
        title: "O assistente quis mover um negócio — o funil exige campos antes", body: "…",
      },
      organizations: { locale: "pt-BR" },
    }) as never);
    const r = await webPushInboundHandler.handle(evento("central.aviso_criado", { item_id: "i6" }));
    expect(r.status).toBe("skipped");
    expect(enviarPushDaOrg).not.toHaveBeenCalled();
  });

  it("o push segue o papel de quem recebe: aviso da empresa vai a quem vê a Central", async () => {
    vi.mocked(createAdminClient).mockReturnValue(banco({
      agent_inbox_items: { id: "i9", kind: "handoff", ref_kind: "conversation", ref_id: "c1", title: "Handoff", body: null, para_user_id: null },
      organizations: { locale: "pt-BR" },
    }) as never);
    await webPushInboundHandler.handle(evento("central.aviso_criado", { item_id: "i9" }));
    expect(PAPEL_MINIMO_DA_CENTRAL).toBe("agent");
    expect(vi.mocked(enviarPushDaOrg).mock.calls[0]![2]).toEqual({ papelMinimo: PAPEL_MINIMO_DA_CENTRAL });
  });

  describe("passagem com responsável vai só a ele", () => {
    const AVISO = { id: "i20", kind: "handoff", ref_kind: "conversation", ref_id: "c1", title: "Handoff", body: null, para_user_id: null };
    const DO_TIME = { papelMinimo: PAPEL_MINIMO_DA_CENTRAL };
    const conversa = (campos: Record<string, unknown>) => ({ assigned_to_user_id: null, contact_id: "k1", is_group: false, ...campos });
    const entregar = (conv: Record<string, unknown> | null, negocios: Array<Record<string, unknown>> = []) => {
      vi.mocked(createAdminClient).mockReturnValue(banco(
        { agent_inbox_items: AVISO, organizations: { locale: "pt-BR" }, conversations: conv },
        {},
        { crm_leads: negocios },
      ) as never);
      return webPushInboundHandler.handle(evento("central.aviso_criado", { item_id: "i20" }));
    };
    const destinos = () => vi.mocked(enviarPushDaOrg).mock.calls.map((c) => c[2]);

    it("conversa atribuída: só o atendente, e o dono do negócio não entra", async () => {
      await entregar(conversa({ assigned_to_user_id: "u-atende" }), [{ owner_user_id: "u-dono" }]);
      expect(destinos()).toEqual([{ papelMinimo: PAPEL_MINIMO_DA_CENTRAL, soUsuarios: ["u-atende"] }]);
      expect(filtros).toContainEqual(["conversations", "organization_id", ORG]);
    });

    it("conversa na fila com negócio aberto de dono: só o dono", async () => {
      await entregar(conversa({}), [{ owner_user_id: "u-dono" }, { owner_user_id: null }]);
      expect(destinos()).toEqual([{ papelMinimo: PAPEL_MINIMO_DA_CENTRAL, soUsuarios: ["u-dono"] }]);
      expect(filtros).toEqual(expect.arrayContaining([
        ["crm_leads", "organization_id", ORG],
        ["crm_leads", "contact_id", "k1"],
        ["crm_leads", "status", "open"],
      ]));
    });

    it("dois negócios abertos com donos diferentes: os dois, sem repetir", async () => {
      await entregar(conversa({}), [{ owner_user_id: "u-a" }, { owner_user_id: "u-b" }, { owner_user_id: "u-a" }]);
      expect(destinos()).toEqual([{ papelMinimo: PAPEL_MINIMO_DA_CENTRAL, soUsuarios: ["u-a", "u-b"] }]);
    });

    it("sem responsável, o aviso segue indo ao time", async () => {
      await entregar(conversa({}), [{ owner_user_id: null }]);
      expect(destinos()).toEqual([DO_TIME]);
    });

    it("grupo é do time, mesmo com atendente", async () => {
      await entregar(conversa({ is_group: true, assigned_to_user_id: "u-atende" }));
      expect(destinos()).toEqual([DO_TIME]);
    });

    it("responsável sem celular inscrito: o aviso volta ao time, uma vez", async () => {
      vi.mocked(enviarPushDaOrg).mockResolvedValueOnce({ sent: 0, gone: 0 });
      const r = await entregar(conversa({ assigned_to_user_id: "u-atende" }));
      expect(destinos()).toEqual([{ papelMinimo: PAPEL_MINIMO_DA_CENTRAL, soUsuarios: ["u-atende"] }, DO_TIME]);
      expect(r.detail).toBe("sent:1");
    });

    it("responsável recebeu: o time não é avisado", async () => {
      await entregar(conversa({ assigned_to_user_id: "u-atende" }));
      expect(destinos()).toHaveLength(1);
    });

    it("falha ao ler a conversa não envia a ninguém: a retentativa do dreno decide", async () => {
      vi.mocked(createAdminClient).mockReturnValue(banco(
        { agent_inbox_items: AVISO, organizations: { locale: "pt-BR" } },
        { conversations: { message: "fora do ar", code: "XX000" } },
      ) as never);
      await expect(webPushInboundHandler.handle(evento("central.aviso_criado", { item_id: "i20" }))).rejects.toThrow("fora do ar");
      expect(destinos()).toEqual([]);
    });

    it("aviso de proposta ligado a conversa não muda: só a passagem restringe", async () => {
      vi.mocked(createAdminClient).mockReturnValue(banco({
        agent_inbox_items: { ...AVISO, kind: "proposta_pronta_para_revisao" },
        organizations: { locale: "pt-BR" },
        conversations: conversa({ assigned_to_user_id: "u-atende" }),
      }) as never);
      await webPushInboundHandler.handle(evento("central.aviso_criado", { item_id: "i20" }));
      expect(destinos()).toEqual([DO_TIME]);
      expect(filtros.some(([tabela]) => tabela === "conversations")).toBe(false);
    });
  });

  it("aviso com destinatário vai só a ele, com o mesmo papel mínimo da Central", async () => {
    vi.mocked(createAdminClient).mockReturnValue(banco({
      agent_inbox_items: { id: "i10", kind: "handoff", ref_kind: "conversation", ref_id: "c1", title: "Handoff", body: null, para_user_id: "u-dono" },
      organizations: { locale: "pt-BR" },
    }) as never);
    await webPushInboundHandler.handle(evento("central.aviso_criado", { item_id: "i10" }));
    expect(vi.mocked(enviarPushDaOrg).mock.calls[0]![2]).toEqual({
      papelMinimo: PAPEL_MINIMO_DA_CENTRAL,
      soUsuario: "u-dono",
    });
  });

  it("aviso de etapa com destinatário vai só a ele e SEM valor: não passou pela régua de quem vê o negócio", async () => {
    vi.mocked(createAdminClient).mockReturnValue(banco({
      agent_inbox_items: {
        id: "i11", kind: "other", ref_kind: "lead", ref_id: "l1",
        title: tituloDoAvisoDeEtapa("Pago", "pt-BR"), body: corpoDoAvisoDeEtapa("pt-BR"), para_user_id: "u-dono",
      },
      organizations: { locale: "pt-BR" },
      crm_leads: { pipeline_id: "p1", value_cents: 125000, currency: "BRL" },
    }) as never);
    await webPushInboundHandler.handle(evento("central.aviso_criado", { item_id: "i11" }));
    expect(enviarPushDaEtapaAQuemVeONegocio).not.toHaveBeenCalled();
    const [, payload, para] = vi.mocked(enviarPushDaOrg).mock.calls[0]!;
    expect(para).toEqual({ papelMinimo: PAPEL_MINIMO_DA_CENTRAL, soUsuario: "u-dono" });
    expect(payload.title).toBe(tituloDoAvisoDeEtapa("Pago", "pt-BR"));
    expect(JSON.stringify(payload)).not.toContain("R$");
  });

  it("aviso que sumiu antes do dreno não manda nada", async () => {
    vi.mocked(createAdminClient).mockReturnValue(banco({ agent_inbox_items: null }) as never);
    const r = await webPushInboundHandler.handle(evento("central.aviso_criado", { item_id: "ausente" }));
    expect(r.status).toBe("skipped");
    expect(enviarPushDaOrg).not.toHaveBeenCalled();
  });

  it.each([
    { code: "57014", message: "canceling statement due to statement timeout" },
    { code: "PGRST002", message: "Could not query the database for the schema cache" },
  ])("falha $code ao ler o aviso não vira descarte definitivo", async (erro) => {
    vi.mocked(createAdminClient).mockReturnValue(banco({}, { agent_inbox_items: erro }) as never);
    registerHandler(webPushInboundHandler);
    const resultado = await dispatchEvent(evento("central.aviso_criado", { item_id: "i1" }), {
      orgParada: false, soHandlers: [webPushInboundHandler.key],
    });

    // O dreno só põe ok/skipped em consumed_by. Error conserva este consumidor
    // para a retentativa existente, antes de qualquer envio ao provedor.
    expect(resultado).toEqual([{
      consumer_key: webPushInboundHandler.key, status: "error",
      detail: expect.stringContaining(erro.message),
    }]);
    expect(enviarPushDaOrg).not.toHaveBeenCalled();
    expect(filtros).toContainEqual(["agent_inbox_items", "organization_id", ORG]);
    expect(filtros).toContainEqual(["agent_inbox_items", "id", "i1"]);
  });

  it("a leitura recuperada na tentativa seguinte entrega o aviso uma vez", async () => {
    vi.mocked(createAdminClient).mockReturnValue(banco({}, {
      agent_inbox_items: { code: "57014", message: "statement timeout" },
    }) as never);
    const row = evento("central.aviso_criado", { item_id: "i1" });
    await expect(webPushInboundHandler.handle(row)).rejects.toThrow("statement timeout");
    expect(enviarPushDaOrg).not.toHaveBeenCalled();

    vi.mocked(createAdminClient).mockReturnValue(banco({
      agent_inbox_items: {
        id: "i1", kind: "handoff", ref_kind: "conversation", ref_id: "c1",
        title: "Handoff", body: null, para_user_id: "u-dono",
      },
      organizations: { locale: "pt-BR" },
    }) as never);
    await expect(webPushInboundHandler.handle({ ...row, attempts: 1 })).resolves.toMatchObject({
      status: "ok", detail: "sent:1",
    });
    expect(enviarPushDaOrg).toHaveBeenCalledTimes(1);
    expect(enviarPushDaOrg).toHaveBeenCalledWith(ORG, expect.objectContaining({
      tag: "aviso:i1", href: "/app/inbox/c1",
    }), { papelMinimo: PAPEL_MINIMO_DA_CENTRAL, soUsuario: "u-dono" });
  });
});
