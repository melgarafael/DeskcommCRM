/**
 * A ida ao Outlook (#1754): o que se escreve, quando se escreve e, sobretudo,
 * quando NÃO se mexe em nada.
 */
import { describe, expect, it, vi } from "vitest";

import type { AppDaMicrosoft } from "@/lib/agenda/microsoft/config";
import {
  assinaturaDoCompromisso,
  corpoDoEventoNovo,
  mudancaDoEvento,
  type CompromissoParaOutlook,
} from "@/lib/agenda/microsoft/escrita";
import { ErroDoGraph, graphDaMicrosoft } from "@/lib/agenda/microsoft/graph";
import { renovar, temPermissaoDeEscrita, trocarCodigo } from "@/lib/agenda/microsoft/oauth";
import { decidir, type BaseSincronizada, type LadoDoCrm } from "@/lib/agenda/microsoft/reconciliacao";

const compromisso: CompromissoParaOutlook = {
  titulo: "Reunião",
  descricao: null,
  inicio: "2026-11-30T11:00:00-03:00",
  fim: "2026-11-30T12:00:00-03:00",
  situacao: "confirmed",
  local: null,
  emailDoContato: "cliente@exemplo.test",
  emailDoConvidado: "CLIENTE@exemplo.test",
  equipe: [{ email: "colega@exemplo.test", nome: "Colega" }],
};

describe("o evento escrito no Outlook", () => {
  it("vai em UTC, com convidados sem repetição e chave contra duplicado", () => {
    const corpo = corpoDoEventoNovo(compromisso, "tx-1");
    expect(corpo.start).toEqual({ dateTime: "2026-11-30T14:00:00.000", timeZone: "UTC" });
    expect(corpo.attendees.map((a) => a.emailAddress.address)).toEqual([
      "cliente@exemplo.test",
      "colega@exemplo.test",
    ]);
    expect(corpo.transactionId).toBe("tx-1");
    expect(corpo.showAs).toBe("busy");
  });

  it("aguardando confirmação entra como provisório", () => {
    expect(corpoDoEventoNovo({ ...compromisso, situacao: "pending" }, "t").showAs).toBe("tentative");
  });

  it("remarcar não reenvia os convidados", () => {
    const m = mudancaDoEvento(compromisso, { horario: true, texto: false, convidados: false });
    expect(Object.keys(m).sort()).toEqual(["end", "start"]);
  });

  it("a assinatura ignora a ordem dos convidados e o horário", () => {
    const a = assinaturaDoCompromisso(compromisso);
    const b = assinaturaDoCompromisso({ ...compromisso, inicio: "2026-12-01T10:00:00Z" });
    expect(b).toEqual(a);
    expect(assinaturaDoCompromisso({ ...compromisso, titulo: "Outra" }).texto).not.toBe(a.texto);
  });
});

const base: BaseSincronizada = {
  inicio: "2026-11-30T11:00:00Z",
  fim: "2026-11-30T12:00:00Z",
  texto: "t",
  convidados: "c",
};
const crm: LadoDoCrm = { ...base, situacao: "confirmed" };
const igual = { inicio: "2026-11-30T11:00:00.000Z", fim: "2026-11-30T12:00:00.000Z" };
const movido = { inicio: "2026-11-30T13:00:00Z", fim: "2026-11-30T14:00:00Z" };
const outro = { inicio: "2026-11-30T15:00:00Z", fim: "2026-11-30T16:00:00Z" };

describe("o que fazer com os dois lados", () => {
  it.each([
    ["sem vínculo, vivo", null, crm, null, "criar"],
    ["sem vínculo, cancelado", null, { ...crm, situacao: "cancelled" as const }, null, "nada"],
    ["nada mudou", base, crm, igual, "nada"],
    ["só o CRM remarcou", base, { ...crm, ...movido }, igual, "atualizar"],
    ["só o Outlook remarcou", base, crm, movido, "aplicar_remarcacao"],
    ["só o Outlook excluiu", base, crm, null, "aplicar_cancelamento"],
    ["os dois para o mesmo horário", base, { ...crm, ...movido }, movido, "registrar"],
    ["os dois para horários diferentes", base, { ...crm, ...movido }, outro, "conflito"],
    ["CRM mudou e Outlook excluiu", base, { ...crm, texto: "x" }, null, "conflito"],
    ["CRM cancelou", base, { ...crm, situacao: "cancelled" as const }, igual, "remover"],
    ["CRM cancelou e Outlook remarcou", base, { ...crm, situacao: "cancelled" as const }, movido, "conflito"],
    ["os dois cancelaram", base, { ...crm, situacao: "cancelled" as const }, null, "encerrar"],
    ["já realizado não se mexe", base, { ...crm, situacao: "completed" as const }, null, "nada"],
  ])("%s → %s", (_nome, b, c, o, acao) => {
    expect(decidir(b, c, o).acao).toBe(acao);
  });

  it("título mudado aqui não impede a remarcação feita lá", () => {
    expect(decidir(base, { ...crm, texto: "x" }, movido)).toEqual({
      acao: "aplicar_remarcacao",
      horario: movido,
    });
  });
});

const resposta = (status: number, corpo: unknown = {}) =>
  ({ ok: status < 300, status, json: async () => corpo }) as unknown as Response;

describe("a escrita no Graph", () => {
  it("só o 404 vira «não existe»; outra recusa lança", async () => {
    const buscar = vi.fn().mockResolvedValueOnce(resposta(404)).mockResolvedValue(resposta(503));
    const graph = graphDaMicrosoft("t", buscar as unknown as typeof fetch);
    await expect(graph.lerEvento("e")).resolves.toBeNull();
    await expect(graph.lerEvento("e")).rejects.toBeInstanceOf(ErroDoGraph);
  });

  it("excluir o que já sumiu é sucesso; 403 não é", async () => {
    const buscar = vi.fn().mockResolvedValueOnce(resposta(404)).mockResolvedValue(resposta(403));
    const graph = graphDaMicrosoft("t", buscar as unknown as typeof fetch);
    await expect(graph.excluirEvento("e")).resolves.toBeUndefined();
    await expect(graph.excluirEvento("e")).rejects.toBeInstanceOf(ErroDoGraph);
  });

  it("cria com id imutável e o id escapado no endereço", async () => {
    const buscar = vi.fn().mockResolvedValue(resposta(201, { id: "novo" }));
    await graphDaMicrosoft("t", buscar as unknown as typeof fetch).criarEvento("a/b=", {});
    const [url, init] = buscar.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/me/calendars/a%2Fb%3D/events");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).prefer).toContain('IdType="ImmutableId"');
  });
});

describe("permissão de escrita", () => {
  const app: AppDaMicrosoft = {
    clientId: "id",
    clientSecret: "s",
    tenant: "common",
    redirectUri: "https://crm.example/cb",
  };

  it("só a conexão com ReadWrite escreve", () => {
    expect(temPermissaoDeEscrita(["https://graph.microsoft.com/Calendars.Read"])).toBe(false);
    expect(temPermissaoDeEscrita(["Calendars.ReadWrite"])).toBe(true);
  });

  it("a troca do código pede os escopos; a renovação NÃO — a conexão só-leitura sobrevive", async () => {
    const buscar = vi.fn().mockResolvedValue(resposta(200, { access_token: "a" }));
    const opcoes = { agora: new Date(), buscar: buscar as unknown as typeof fetch };
    await trocarCodigo(app, "c", opcoes);
    await renovar(app, "r", opcoes);
    const corpos = buscar.mock.calls.map((c) => new URLSearchParams(String((c[1] as RequestInit).body)));
    expect(corpos[0]!.get("scope")).toContain("Calendars.ReadWrite");
    expect(corpos[1]!.has("scope")).toBe(false);
  });
});
