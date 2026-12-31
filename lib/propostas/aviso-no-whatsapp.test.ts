// lib/propostas/aviso-no-whatsapp.test.ts
import { describe, expect, it, vi } from "vitest";

import { carregaMundoDoAviso, type MundoDoAviso } from "@/lib/escalacao/membros-do-aviso";

import { aplicaAvisoDeProposta, carregaPropostaDoAviso, montarAvisoDeProposta, type AvisoDePropostaDeps } from "./aviso-no-whatsapp";

const AGORA = new Date("2026-09-26T12:00:00.000Z");

function evento(over: Record<string, unknown> = {}) {
  return {
    id: "e1",
    organization_id: "org-1",
    event_type: "proposal.ready_for_review",
    entity_kind: "proposal",
    entity_id: "prop-1",
    payload: { proposal_id: "prop-1", lead_id: "lead-1" },
    metadata: {},
    consumed_by: [],
    attempts: 0,
    created_at: "2026-09-26T11:59:00.000Z",
    ...over,
  } as never;
}

function deps(over: Partial<{
  preferencia: boolean;
  config: unknown;
  proposta: unknown;
  avisoAberto: boolean;
  canal: unknown;
  urlPublica: string;
  origem: "worker" | "request";
  pacing: unknown;
  enviaFalha: boolean;
  /** Os números (só dígitos) que são conexão ATIVA da organização. */
  conectados: string[];
  mundo: MundoDoAviso;
}> = {}) {
  const envia = vi.fn(async () => {
    if (over.enviaFalha) throw new Error("recusado");
    return { externalId: "ext-1" };
  });
  const audita = vi.fn();
  const registraEnvio = vi.fn(async () => undefined);
  const destinoEhDaPropriaOrganizacao = vi.fn(async (_org: string, telefone: string) =>
    (over.conectados ?? []).includes(telefone.replace(/\D/g, "")),
  );
  const d: AvisoDePropostaDeps = {
    db: {
      preferencia: async () => over.preferencia ?? true,
      carregaConfig: async () =>
        (over.config === undefined
          ? { organization_id: "org-1", channel_session_id: "canal-1", telefone_destino: "+5511999990000", destino_jid: null, ligado: true }
          : over.config) as never,
      carregaProposta: async () =>
        (over.proposta === undefined ? { titulo: "Site catálogo", status: "rascunho", contact_id: "c-1" } : over.proposta) as never,
      avisoAberto: async () => over.avisoAberto ?? true,
      nomeDoContato: async () => "Maria Silva",
      carregaCanal: async () =>
        (over.canal === undefined ? { id: "canal-1", status: "WORKING", archived_at: null, aceitaMensagemLivre: true } : over.canal) as never,
      destinoEhDaPropriaOrganizacao,
      ...(over.mundo ? { carregaMundoDoAviso: async () => over.mundo as MundoDoAviso } : {}),
      registraJidDoAviso: async () => undefined,
      marcaDaOrganizacao: async () => ({ nome: "Acme", idioma: "pt-BR" as const }),
    },
    transporte: {
      configurado: async () => true,
      resolveDestino: async () => "5511999990000@c.us",
      envia,
    },
    pacing: {
      decide: async () => (over.pacing ?? { liberado: true }) as never,
      registraEnvio,
    },
    clock: () => AGORA,
    urlPublica: over.urlPublica ?? "https://crm.exemplo.com.br",
    origemDoDreno: () => over.origem ?? "worker",
    audita,
  };
  return { d, envia, audita, registraEnvio, destinoEhDaPropriaOrganizacao };
}

describe("montarAvisoDeProposta", () => {
  it("marca, título, primeiro nome e link", () => {
    const texto = montarAvisoDeProposta({ marca: "Acme", idioma: "pt-BR", titulo: "Site catálogo", cliente: "Maria Silva", link: "https://x/app/proposals/p" });
    expect(texto).toContain("Acme");
    expect(texto).toContain("Site catálogo");
    expect(texto).toContain("Maria");
    expect(texto).not.toContain("Silva");
    expect(texto).toContain("https://x/app/proposals/p");
  });
});

describe("aplicaAvisoDeProposta", () => {
  it("caminho feliz: envia ao número da equipe, conta no pacing e audita com destino mascarado", async () => {
    const { d, envia, audita, registraEnvio } = deps();
    const r = await aplicaAvisoDeProposta(d, evento());
    expect(r.status).toBe("ok");
    expect(envia).toHaveBeenCalledWith("org-1", expect.anything(), "5511999990000@c.us", expect.stringContaining("/app/proposals/prop-1"));
    expect(registraEnvio).toHaveBeenCalled();
    expect(audita).toHaveBeenCalledWith(
      expect.objectContaining({ action: "proposal.aviso_whatsapp_enviado", metadata: expect.objectContaining({ destino_mascarado: "••••0000" }) }),
    );
  });

  it("organização sem Aviso no WhatsApp configurado: pula sem rede", async () => {
    const { d, envia } = deps({ config: null });
    expect(await aplicaAvisoDeProposta(d, evento())).toMatchObject({ status: "skipped", detail: "sem_configuracao" });
    expect(envia).not.toHaveBeenCalled();
  });

  it("aviso configurado mas desligado: pula", async () => {
    const { d } = deps({ config: { organization_id: "org-1", channel_session_id: "canal-1", telefone_destino: "+55", destino_jid: null, ligado: false } });
    expect((await aplicaAvisoDeProposta(d, evento())).detail).toBe("sem_configuracao");
  });

  it("chave desligada em Configurações › Propostas: pula", async () => {
    const { d, envia } = deps({ preferencia: false });
    expect((await aplicaAvisoDeProposta(d, evento())).detail).toBe("desligado_em_propostas");
    expect(envia).not.toHaveBeenCalled();
  });

  it("proposta que saiu de rascunho: não envia", async () => {
    const { d, envia } = deps({ proposta: { titulo: "x", status: "enviada", contact_id: null } });
    expect((await aplicaAvisoDeProposta(d, evento())).detail).toBe("proposta_fora_de_rascunho");
    expect(envia).not.toHaveBeenCalled();
  });

  it("aviso da Central já resolvido: não envia", async () => {
    const { d, envia } = deps({ avisoAberto: false });
    expect((await aplicaAvisoDeProposta(d, evento())).detail).toBe("aviso_ja_resolvido");
    expect(envia).not.toHaveBeenCalled();
  });

  it("evento com mais de 30 minutos: não envia", async () => {
    const { d, envia } = deps();
    const r = await aplicaAvisoDeProposta(d, evento({ created_at: "2026-09-26T11:00:00.000Z" }));
    expect(r.detail).toBe("evento_velho");
    expect(envia).not.toHaveBeenCalled();
  });

  it("dreno dentro de requisição: adia sem tocar a rede", async () => {
    const { d, envia } = deps({ origem: "request" });
    expect((await aplicaAvisoDeProposta(d, evento())).status).toBe("retry");
    expect(envia).not.toHaveBeenCalled();
  });

  it("canal desconectado: tenta de novo; na 6ª tentativa desiste e audita a falha", async () => {
    const canal = { id: "canal-1", status: "STOPPED", archived_at: null, aceitaMensagemLivre: true };
    const primeira = deps({ canal });
    expect((await aplicaAvisoDeProposta(primeira.d, evento())).status).toBe("retry");
    const ultima = deps({ canal });
    const r = await aplicaAvisoDeProposta(ultima.d, evento({ attempts: 5 }));
    expect(r).toMatchObject({ status: "skipped", detail: "canal_desconectado" });
    expect(ultima.audita).toHaveBeenCalledWith(expect.objectContaining({ action: "proposal.aviso_whatsapp_falhou" }));
  });

  it("canal PAUSADO pelo operador: não envia, não tenta de novo e audita a falha (#2318)", async () => {
    const canal = { id: "canal-1", status: "WORKING", archived_at: null, aceitaMensagemLivre: true, desativado: true };
    const { d, envia, audita } = deps({ canal });
    expect(await aplicaAvisoDeProposta(d, evento())).toMatchObject({ status: "skipped", detail: "canal_desativado" });
    expect(envia).not.toHaveBeenCalled();
    expect(audita).toHaveBeenCalledWith(expect.objectContaining({ action: "proposal.aviso_whatsapp_falhou" }));
  });

  it("espaçamento anti-bloqueio: tenta de novo quando o pacing libera", async () => {
    const liberaEm = new Date("2026-09-26T12:00:07.000Z");
    const { d, envia } = deps({ pacing: { liberado: false, motivo: "espacamento", liberaEm } });
    expect(await aplicaAvisoDeProposta(d, evento())).toMatchObject({ status: "retry", retry_at: liberaEm.toISOString() });
    expect(envia).not.toHaveBeenCalled();
  });

  it("envio recusado: tenta de novo; na 3ª desiste e audita", async () => {
    expect((await aplicaAvisoDeProposta(deps({ enviaFalha: true }).d, evento())).status).toBe("retry");
    const ultima = deps({ enviaFalha: true });
    expect((await aplicaAvisoDeProposta(ultima.d, evento({ attempts: 2 }))).status).toBe("skipped");
    expect(ultima.audita).toHaveBeenCalledWith(expect.objectContaining({ action: "proposal.aviso_whatsapp_falhou" }));
  });

  it("o WhatsApp do responsável é um número conectado da organização: não envia e audita (#3803)", async () => {
    const VENDEDOR = "11111111-1111-4111-8111-111111111111";
    const { d, envia, audita, destinoEhDaPropriaOrganizacao } = deps({
      config: {
        organization_id: "org-1",
        channel_session_id: "canal-1",
        telefone_destino: "+5511999990000",
        destino_jid: null,
        ligado: true,
        destino_modo: "responsavel",
      },
      mundo: {
        conversa: { assigned_to_user_id: VENDEDOR, assignee_kind: "human" },
        negocio: null,
        contato: null,
        whatsapps: new Map([[VENDEDOR, "+5531988887777"]]),
      },
      conectados: ["5531988887777"],
    });
    expect(await aplicaAvisoDeProposta(d, evento())).toMatchObject({
      status: "skipped",
      detail: "destino_da_propria_organizacao",
    });
    // A pergunta é feita sobre o número RESOLVIDO, não o da empresa.
    expect(destinoEhDaPropriaOrganizacao).toHaveBeenCalledWith("org-1", "+5531988887777");
    expect(envia).not.toHaveBeenCalled();
    expect(audita).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "proposal.aviso_whatsapp_falhou",
        metadata: expect.objectContaining({ codigo: "destino_da_propria_organizacao" }),
      }),
    );
  });

  describe("de quem é o aviso, no modo responsável", () => {
    const DA_CONVERSA = "11111111-1111-4111-8111-111111111111";
    const DO_NEGOCIO = "22222222-2222-4222-8222-222222222222";
    const DE_OUTRO_NEGOCIO = "33333333-3333-4333-8333-333333333333";
    const config = {
      organization_id: "org-1",
      channel_session_id: "canal-1",
      telefone_destino: "+5511999990000",
      destino_jid: null,
      ligado: true,
      destino_modo: "responsavel",
    };

    /** Um banco em memória que aplica os filtros `eq`/`in` e a ordem que a leitura pedir. */
    function banco(
      donoDoNegocio: string | null,
      proposta: Record<string, unknown> = {},
      pessoal = false,
      { tipoDoDono = "human", saiu = false, falha = "" } = {},
    ) {
      const tabelas: Record<string, Array<Record<string, unknown>>> = {
        conversations: [{ id: "conv-1", organization_id: "org-1", assigned_to_user_id: DA_CONVERSA, assignee_kind: "human" }],
        contacts: [{ id: "c-1", organization_id: "org-1", carteira_user_id: DA_CONVERSA, is_personal: pessoal }],
        crm_proposals: [
          { id: "prop-1", organization_id: "org-2", titulo: "de outra", status: "rascunho", contact_id: null, conversation_id: null, lead_id: null },
          { id: "prop-1", organization_id: "org-1", titulo: "x", status: "rascunho", contact_id: "c-1", conversation_id: "conv-1", ...proposta },
        ],
        crm_leads: [
          { id: "lead-1", organization_id: "org-2", contact_id: "c-1", status: "open", owner_user_id: DE_OUTRO_NEGOCIO, owner_kind: "human" },
          { id: "lead-2", organization_id: "org-1", contact_id: "c-1", status: "open", owner_user_id: DE_OUTRO_NEGOCIO, owner_kind: "human" },
          { id: "lead-1", organization_id: "org-1", contact_id: "c-1", status: "open", owner_user_id: donoDoNegocio, owner_kind: tipoDoDono },
        ],
        user_organizations: [
          { organization_id: "org-1", user_id: DA_CONVERSA, whatsapp_e164: "+5531911111111", revoked_at: null },
          { organization_id: "org-1", user_id: DO_NEGOCIO, whatsapp_e164: "+5531922222222", revoked_at: saiu ? "2026-09-01T00:00:00Z" : null },
          { organization_id: "org-1", user_id: DE_OUTRO_NEGOCIO, whatsapp_e164: "+5531933333333", revoked_at: null },
        ],
      };
      return {
        from(tabela: string) {
          let linhas = tabelas[tabela] ?? [];
          const q = {
            select: () => q,
            order: () => q,
            limit: () => q,
            eq: (c: string, v: unknown) => ((linhas = linhas.filter((l) => l[c] === v)), q),
            is: (c: string, v: unknown) => ((linhas = linhas.filter((l) => l[c] === v)), q),
            in: (c: string, v: unknown[]) => ((linhas = linhas.filter((l) => v.includes(l[c]))), q),
            maybeSingle: async () =>
              tabela === falha ? { data: null, error: { message: "fora do ar" } } : { data: linhas[0] ?? null, error: null },
            then: (ok: (r: unknown) => unknown) => Promise.resolve({ data: linhas, error: null }).then(ok),
          };
          return q;
        },
      } as never;
    }

    /** Lê a proposta e o mundo pelas funções de produção. */
    async function destino(
      proposta: Record<string, unknown>,
      donoDoNegocio: string | null = DO_NEGOCIO,
      pessoal = false,
      extras: { tipoDoDono?: string; saiu?: boolean; falha?: string } = {},
    ) {
      const m = deps({ config });
      const db = banco(donoDoNegocio, proposta, pessoal, extras);
      m.d.db.carregaProposta = (org, id) => carregaPropostaDoAviso(db, org, id);
      m.d.db.carregaMundoDoAviso = (entrada) => carregaMundoDoAviso(db, entrada);
      const r = await aplicaAvisoDeProposta(m.d, evento());
      return { r, envia: m.envia, telefone: m.destinoEhDaPropriaOrganizacao.mock.calls[0]?.[1] };
    }

    it("com negócio, vai ao responsável por ELE, e não a quem está com a conversa ou com outro negócio", async () => {
      expect((await destino({ lead_id: "lead-1" })).telefone).toBe("+5531922222222");
    });

    it("negócio sem responsável: vai ao número da empresa, e não a quem está com a conversa", async () => {
      expect((await destino({ lead_id: "lead-1" }, null)).telefone).toBe("+5511999990000");
    });

    it.each([
      ["é um agente de IA", DO_NEGOCIO, { tipoDoDono: "agent" }],
      ["saiu da equipe", DO_NEGOCIO, { saiu: true }],
      ["não cadastrou o WhatsApp", "44444444-4444-4444-8444-444444444444", {}],
    ])("o responsável pelo negócio %s: vai ao número da empresa", async (_caso, dono, extras) => {
      expect((await destino({ lead_id: "lead-1" }, dono, false, extras)).telefone).toBe("+5511999990000");
    });

    it.each(["crm_proposals", "contacts"])("falha ao ler %s: lança antes de enviar, e o dreno tenta de novo", async (falha) => {
      const m = deps({ config });
      const db = banco(DO_NEGOCIO, { lead_id: "lead-1" }, false, { falha });
      m.d.db.carregaProposta = (org, id) => carregaPropostaDoAviso(db, org, id);
      await expect(aplicaAvisoDeProposta(m.d, evento())).rejects.toThrow("fora do ar");
      expect(m.envia).not.toHaveBeenCalled();
    });

    it("sem negócio, vai a quem está com a conversa", async () => {
      expect((await destino({ lead_id: null })).telefone).toBe("+5531911111111");
    });

    it("contato pessoal: o aviso não vai ao WhatsApp", async () => {
      const { r, envia } = await destino({ lead_id: "lead-1" }, DO_NEGOCIO, true);
      expect(r).toMatchObject({ status: "skipped", detail: "contato_pessoal" });
      expect(envia).not.toHaveBeenCalled();
    });
  });

  it("o número fixo virou conexão ativa depois de configurado: também não envia", async () => {
    const { d, envia } = deps({ conectados: ["5511999990000"] });
    expect((await aplicaAvisoDeProposta(d, evento())).detail).toBe("destino_da_propria_organizacao");
    expect(envia).not.toHaveBeenCalled();
  });

  it("instalação sem endereço público: não envia link que não abre", async () => {
    const { d, envia } = deps({ urlPublica: "http://localhost:3000" });
    expect((await aplicaAvisoDeProposta(d, evento())).detail).toBe("sem_endereco_publico");
    expect(envia).not.toHaveBeenCalled();
  });
});
