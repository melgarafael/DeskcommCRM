import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Saida from "@/lib/branding/saida";

const mocks = vi.hoisted(() => ({
  moduloLigado: vi.fn(),
  enviar: vi.fn(),
  audit: vi.fn(),
  admin: undefined as unknown,
}));

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: mocks.moduloLigado }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => mocks.admin }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/email/envio-da-organizacao", () => ({ enviarEmailDaOrganizacao: mocks.enviar }));
vi.mock("@/lib/email/idioma-da-organizacao", () => ({
  idiomaDoEmailDaOrganizacao: async () => "pt-BR",
}));
vi.mock("@/lib/branding/saida", async (original) => ({
  ...(await original<typeof Saida>()),
  marcaDaSaida: async () => ({
    nome: "Acme",
    logoUrl: null,
    accent: "#506d48",
    accentFg: "#ffffff",
    origens: { nome: "instalacao", cor: "instalacao" },
  }),
}));

import { dispatchEvent, type EventRow } from "@/lib/event-log/dispatcher";
import { ensureHandlersRegistered } from "@/lib/event-log/register-handlers";
import { lerManifestacao } from "@/lib/ouvidoria/leitura";
import { registrarManifestacao } from "@/lib/ouvidoria/registro";
import { OUTRA_ORG, ORG_ID, makeDb } from "@/tests/helpers/stages-db-double";

const EVENTO = "ouvidoria.manifestacao_registrada";
const DESTINO = "ouvidoria@empresa.test";
const COM_EMAIL = { ouvidoria: { ativa: true, email_do_aviso: DESTINO } };
const RELATO = "O gerente Fulano gritou comigo na loja.";
const CONTATO = "55555555-5555-4555-8555-555555555555";
const ID = "66666666-6666-4666-8666-666666666666";

function deps(db: ReturnType<typeof makeDb>) {
  return { supabase: db.client as unknown as SupabaseClient, organizationId: ORG_ID };
}

function linha(over: Record<string, unknown> = {}) {
  return {
    id: ID,
    organization_id: ORG_ID,
    protocolo: "OUV-20261231-ABCD1234",
    canal: "whatsapp",
    texto: RELATO,
    contact_id: CONTATO,
    status: "recebida",
    created_at: "2026-12-31T12:00:00.000Z",
    updated_at: "2026-12-31T12:00:00.000Z",
    aviso_status: "pendente",
    aviso_em: null,
    ...over,
  };
}

function evento(over: Partial<EventRow> = {}): EventRow {
  return {
    id: "77777777-7777-4777-8777-777777777777",
    organization_id: ORG_ID,
    event_type: EVENTO,
    entity_kind: "ouvidoria_manifestacao",
    entity_id: ID,
    payload: {},
    metadata: {},
    consumed_by: [],
    attempts: 0,
    ...over,
  };
}

function banco(opts: Parameters<typeof makeDb>[0]) {
  const db = makeDb(opts);
  mocks.admin = db.client;
  return db;
}

const despachar = (row = evento()) => {
  ensureHandlersRegistered();
  return dispatchEvent(row, { orgParada: false });
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.moduloLigado.mockResolvedValue(true);
  mocks.enviar.mockResolvedValue({ ok: true, via: "smtp" });
});

describe("registrar com e-mail configurado", () => {
  it("grava o aviso como pendente e emite um evento só com o id", async () => {
    const db = banco({ organizationSettings: COM_EMAIL });

    const resultado = await registrarManifestacao(deps(db), { texto: RELATO, canal: "whatsapp" });

    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;
    expect(db.tabelas.ouvidoria_manifestacoes[0]).toMatchObject({ aviso_status: "pendente" });
    expect(db.rpcs).toEqual([
      {
        nome: "emit_event",
        args: {
          p_event_type: EVENTO,
          p_entity_kind: "ouvidoria_manifestacao",
          p_entity_id: resultado.manifestacao.id,
          p_payload: {},
          p_organization_id: ORG_ID,
        },
      },
    ]);
    expect(mocks.enviar).not.toHaveBeenCalled();
  });

  it("evento que não nasce não derruba o registro, e o aviso fica como falhou", async () => {
    for (const falha of ["erro", "excecao"] as const) {
      const db = banco({
        organizationSettings: COM_EMAIL,
        rpcResult: () => {
          if (falha === "excecao") throw new Error("rede");
          return { data: null, error: { message: "banco" } };
        },
      });

      const resultado = await registrarManifestacao(deps(db), { texto: RELATO, canal: "whatsapp" });

      expect(resultado.ok).toBe(true);
      expect(db.tabelas.ouvidoria_manifestacoes[0]).toMatchObject({ aviso_status: "falhou" });
    }
  });

  it("sem e-mail, vazio ou torto: nenhum evento e nenhuma coluna do aviso", async () => {
    for (const email_do_aviso of [undefined, null, "", "não é e-mail", 42]) {
      const db = banco({ organizationSettings: { ouvidoria: { ativa: true, email_do_aviso } } });

      const resultado = await registrarManifestacao(deps(db), { texto: RELATO, canal: "whatsapp" });

      expect(resultado.ok).toBe(true);
      expect(db.rpcs).toHaveLength(0);
      expect(db.escritas).toHaveLength(1);
      expect(db.escritas[0]!.patch).not.toHaveProperty("aviso_status");
    }
  });
});

describe("o envio, fora do registro", () => {
  it("manda protocolo e link, sem relato, nome ou telefone, e grava enviado", async () => {
    const db = banco({
      organizationSettings: COM_EMAIL,
      manifestacoes: [linha()],
      contacts: [{ id: CONTATO, organization_id: ORG_ID, display_name: "Maria Queixosa", phone_number: "5511999990000" }],
    });

    await expect(despachar()).resolves.toMatchObject([{ status: "ok" }]);

    expect(mocks.enviar).toHaveBeenCalledOnce();
    const [, org, pedido] = mocks.enviar.mock.calls[0]!;
    expect(org).toBe(ORG_ID);
    expect(pedido.to).toBe(DESTINO);
    expect(pedido.subject).toContain("OUV-20261231-ABCD1234");
    for (const corpo of [pedido.html, pedido.text]) {
      expect(corpo).toContain("OUV-20261231-ABCD1234");
      expect(corpo).toContain(`/app/ouvidoria/${ID}`);
    }
    const tudo = JSON.stringify(pedido);
    for (const sigiloso of [RELATO, "Fulano", "Maria", "5511999990000", CONTATO]) {
      expect(tudo).not.toContain(sigiloso);
    }
    expect(db.tabelas.ouvidoria_manifestacoes[0]).toMatchObject({
      aviso_status: "enviado",
      aviso_em: expect.any(String),
      updated_at: "2026-12-31T12:00:00.000Z",
    });
    expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain(DESTINO);
  });

  it("o mesmo evento de novo, ou dois ao mesmo tempo, mandam um e-mail só", async () => {
    banco({ organizationSettings: COM_EMAIL, manifestacoes: [linha()] });

    await Promise.all([despachar(), despachar()]);
    await despachar();

    expect(mocks.enviar).toHaveBeenCalledOnce();
  });

  it("reserva sem desfecho gravado não vira segundo e-mail", async () => {
    banco({ organizationSettings: COM_EMAIL, manifestacoes: [linha({ aviso_status: "enviando" })] });

    await despachar();

    expect(mocks.enviar).not.toHaveBeenCalled();
  });

  it("falha, exceção e servidor sem e-mail viram resultado gravado, sem repetir", async () => {
    const casos = [
      [() => mocks.enviar.mockResolvedValueOnce({ ok: false, error: "send_failed" }), "falhou"],
      [() => mocks.enviar.mockRejectedValueOnce(new Error("rede")), "falhou"],
      [() => mocks.enviar.mockResolvedValueOnce({ ok: false, error: "not_configured" }), "sem_servidor"],
    ] as const;
    for (const [prepara, esperado] of casos) {
      const db = banco({ organizationSettings: COM_EMAIL, manifestacoes: [linha()] });
      prepara();

      await expect(despachar()).resolves.toMatchObject([{ status: "ok" }]);

      expect(db.tabelas.ouvidoria_manifestacoes[0]).toMatchObject({ aviso_status: esperado });
    }
  });

  it("evento de uma organização não alcança a manifestação de outra", async () => {
    const db = banco({ organizationSettings: COM_EMAIL, manifestacoes: [linha({ organization_id: OUTRA_ORG })] });

    await despachar();

    expect(mocks.enviar).not.toHaveBeenCalled();
    expect(db.tabelas.ouvidoria_manifestacoes[0]).toMatchObject({ aviso_status: "pendente" });
  });

  it("e-mail apagado da configuração antes do envio: ninguém recebe", async () => {
    const db = banco({ organizationSettings: { ouvidoria: { ativa: true } }, manifestacoes: [linha()] });

    await despachar();

    expect(mocks.enviar).not.toHaveBeenCalled();
    expect(db.tabelas.ouvidoria_manifestacoes[0]).toMatchObject({ aviso_status: null });
  });
});

describe("o resultado na leitura da manifestação", () => {
  const ler = async (over: Record<string, unknown>, agora = "2026-12-31T12:05:00.000Z") => {
    const r = await lerManifestacao(deps(banco({ manifestacoes: [linha(over)] })), ID, new Date(agora));
    return r.ok ? r.manifestacao.avisoPorEmail : r;
  };

  it("mostra cada resultado, e nada quando não havia aviso a mandar", async () => {
    const em = "2026-12-31T12:01:00.000Z";
    await expect(ler({ aviso_status: null })).resolves.toBeNull();
    await expect(ler({})).resolves.toEqual({ situacao: "pendente", em: null });
    for (const situacao of ["enviado", "falhou", "sem_servidor"]) {
      await expect(ler({ aviso_status: situacao, aviso_em: em })).resolves.toEqual({ situacao, em });
    }
  });

  it("espera de mais de uma hora não segue dizendo que está na fila", async () => {
    for (const aviso_status of ["pendente", "enviando"]) {
      await expect(ler({ aviso_status }, "2026-12-31T13:00:01.000Z")).resolves.toMatchObject({
        situacao: "sem_confirmacao",
      });
    }
  });
});
