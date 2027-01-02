import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import {
  agenteAtendeChamadasLigado,
  comAgenteAtendeChamadas,
} from "@/lib/organizacao/agente-atende-chamadas";
import {
  atenderChamadaRecebidaPeloAgente,
  clienteDoAgente,
  decidirAtendimentoPeloAgente,
  type ChamadaRecebidaParaAtendimento,
  type ContatoParaAtendimento,
  type OrganizacaoParaAtendimento,
  type RepositorioDeAtendimento,
} from "@/lib/wacalls/atendimento-por-agente";

const ORG = "org-1";
const SESSAO = "sessao-wacalls-1";
const CHAMADA = "call-wacalls-1";
const AGENTE = "agente-voz-1";

const diario = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

const chamadaRecebida = (
  p: Partial<ChamadaRecebidaParaAtendimento> = {},
): ChamadaRecebidaParaAtendimento => ({
  id: "linha-1",
  direction: "inbound",
  status: "ringing",
  contactId: "contato-1",
  handledBy: null,
  ownerUserId: null,
  ...p,
});

const contato = (p: Partial<ContatoParaAtendimento> = {}): ContatoParaAtendimento => ({
  bloqueado: false,
  pessoal: false,
  anonimizado: false,
  ...p,
});

function repositorio(overrides: Partial<RepositorioDeAtendimento> = {}) {
  const org: OrganizacaoParaAtendimento = { settings: { calls: { agent_answers: true } }, operante: true };
  const repo: RepositorioDeAtendimento = {
    lerOrganizacao: vi.fn().mockResolvedValue(org),
    lerChamada: vi.fn().mockResolvedValue(chamadaRecebida()),
    lerContato: vi.fn().mockResolvedValue(contato()),
    buscarAgenteDeVozAtivo: vi.fn().mockResolvedValue(AGENTE),
    marcarAtendidaPeloAgente: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
  return repo;
}

describe("opção 'Agente de voz atende ligações do WhatsApp' — organização", () => {
  it("vem desligada quando ausente, malformada ou com outro valor", () => {
    expect(agenteAtendeChamadasLigado(undefined)).toBe(false);
    expect(agenteAtendeChamadasLigado(null)).toBe(false);
    expect(agenteAtendeChamadasLigado({})).toBe(false);
    expect(agenteAtendeChamadasLigado({ calls: {} })).toBe(false);
    expect(agenteAtendeChamadasLigado({ calls: { agent_answers: "true" } })).toBe(false);
    expect(agenteAtendeChamadasLigado({ calls: { agent_answers: false } })).toBe(false);
    expect(agenteAtendeChamadasLigado({ calls: { agent_answers: true } })).toBe(true);
  });

  it("grava a chave preservando o resto de settings e de calls", () => {
    const antes = { security: { mfa_required: true }, calls: { block_incoming: true } };
    const depois = comAgenteAtendeChamadas(antes, true);
    expect(depois).toEqual({
      security: { mfa_required: true },
      calls: { block_incoming: true, agent_answers: true },
    });
    expect(agenteAtendeChamadasLigado(depois)).toBe(true);
    expect(agenteAtendeChamadasLigado(comAgenteAtendeChamadas(depois, false))).toBe(false);
    expect(comAgenteAtendeChamadas(undefined, true)).toEqual({ calls: { agent_answers: true } });
  });
});

describe("ligação recebida pelo WaCalls → agente de voz", () => {
  it("com a opção desligada, não toca em nada: o caminho do humano fica idêntico", async () => {
    const repo = repositorio({
      lerOrganizacao: vi.fn().mockResolvedValue({ settings: {}, operante: true }),
    });
    const acceptCall = vi.fn().mockResolvedValue(undefined);
    const log = diario();

    const r = await atenderChamadaRecebidaPeloAgente({
      repositorio: repo,
      acceptCall,
      organizationId: ORG,
      wacallsSessionId: SESSAO,
      wacallsCallId: CHAMADA,
      log,
    });

    expect(r).toEqual({ atendeu: false, motivo: "opcao_desligada" });
    expect(acceptCall).not.toHaveBeenCalled();
    expect(repo.lerChamada).not.toHaveBeenCalled();
    expect(repo.lerContato).not.toHaveBeenCalled();
    expect(repo.buscarAgenteDeVozAtivo).not.toHaveBeenCalled();
    expect(repo.marcarAtendidaPeloAgente).not.toHaveBeenCalled();
  });

  it("com a opção ligada e agente ativo, aceita a chamada sem humano e marca como atendida pela IA", async () => {
    const repo = repositorio();
    const acceptCall = vi.fn().mockResolvedValue(undefined);
    const log = diario();

    const r = await atenderChamadaRecebidaPeloAgente({
      repositorio: repo,
      acceptCall,
      organizationId: ORG,
      wacallsSessionId: SESSAO,
      wacallsCallId: CHAMADA,
      log,
    });

    expect(r).toEqual({ atendeu: true, agenteId: AGENTE, marcada: true });
    expect(acceptCall).toHaveBeenCalledTimes(1);
    expect(acceptCall).toHaveBeenCalledWith(SESSAO, CHAMADA, `ia:${AGENTE}`);
    expect(repo.buscarAgenteDeVozAtivo).toHaveBeenCalledWith(ORG);
    expect(repo.marcarAtendidaPeloAgente).toHaveBeenCalledWith(ORG, CHAMADA, AGENTE);
  });

  it("sem agente de voz ativo, deixa a ligação tocando para o humano", async () => {
    const repo = repositorio({
      buscarAgenteDeVozAtivo: vi.fn().mockResolvedValue(null),
    });
    const acceptCall = vi.fn().mockResolvedValue(undefined);

    const r = await atenderChamadaRecebidaPeloAgente({
      repositorio: repo,
      acceptCall,
      organizationId: ORG,
      wacallsSessionId: SESSAO,
      wacallsCallId: CHAMADA,
      log: diario(),
    });

    expect(r).toEqual({ atendeu: false, motivo: "sem_agente_de_voz" });
    expect(acceptCall).not.toHaveBeenCalled();
    expect(repo.marcarAtendidaPeloAgente).not.toHaveBeenCalled();
  });

  it.each([
    ["bloqueado", { bloqueado: true }],
    ["pessoal", { pessoal: true }],
    ["anonimizado", { anonimizado: true }],
  ] as const)("respeita a recusa de contato %s", async (_nome, flags) => {
    const repo = repositorio({ lerContato: vi.fn().mockResolvedValue(contato(flags)) });
    const acceptCall = vi.fn().mockResolvedValue(undefined);

    const r = await atenderChamadaRecebidaPeloAgente({
      repositorio: repo,
      acceptCall,
      organizationId: ORG,
      wacallsSessionId: SESSAO,
      wacallsCallId: CHAMADA,
      log: diario(),
    });

    expect(r).toEqual({ atendeu: false, motivo: "contato_recusado" });
    expect(acceptCall).not.toHaveBeenCalled();
    expect(repo.marcarAtendidaPeloAgente).not.toHaveBeenCalled();
  });

  it("não atende organização não operante", async () => {
    const repo = repositorio({
      lerOrganizacao: vi
        .fn()
        .mockResolvedValue({ settings: { calls: { agent_answers: true } }, operante: false }),
    });
    const acceptCall = vi.fn().mockResolvedValue(undefined);

    const r = await atenderChamadaRecebidaPeloAgente({
      repositorio: repo,
      acceptCall,
      organizationId: ORG,
      wacallsSessionId: SESSAO,
      wacallsCallId: CHAMADA,
      log: diario(),
    });

    expect(r).toEqual({ atendeu: false, motivo: "organizacao_nao_operante" });
    expect(acceptCall).not.toHaveBeenCalled();
  });

  it.each([
    ["saída", { direction: "outbound" }],
    ["já encerrada", { status: "ended" }],
    ["já atendida por humano", { handledBy: "human" }],
    ["com dono humano na linha", { ownerUserId: "usuario-1" }],
  ] as const)("não atropela chamada %s", async (_nome, patch) => {
    const repo = repositorio({
      lerChamada: vi.fn().mockResolvedValue(chamadaRecebida(patch)),
    });
    const acceptCall = vi.fn().mockResolvedValue(undefined);

    const r = await atenderChamadaRecebidaPeloAgente({
      repositorio: repo,
      acceptCall,
      organizationId: ORG,
      wacallsSessionId: SESSAO,
      wacallsCallId: CHAMADA,
      log: diario(),
    });

    expect(r).toEqual({ atendeu: false, motivo: "chamada_nao_elegivel" });
    expect(acceptCall).not.toHaveBeenCalled();
  });

  it("se o aceite no upstream falhar, não marca e a chamada segue para o humano", async () => {
    const repo = repositorio();
    const acceptCall = vi.fn().mockRejectedValue(new Error("wacalls 502"));
    const log = diario();

    const r = await atenderChamadaRecebidaPeloAgente({
      repositorio: repo,
      acceptCall,
      organizationId: ORG,
      wacallsSessionId: SESSAO,
      wacallsCallId: CHAMADA,
      log,
    });

    expect(r.atendeu).toBe(false);
    expect(r.motivo).toBe("falha_ao_aceitar");
    expect(repo.marcarAtendidaPeloAgente).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalled();
  });

  it("o X-Client-Id da IA não tem forma de UUID (não vira owner_user_id)", () => {
    const cliente = clienteDoAgente(AGENTE);
    expect(cliente).toBe("ia:agente-voz-1");
    expect(cliente).not.toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  });

  it("a decisão pura cobre o caso sem linha (incoming ainda não gravado)", () => {
    expect(
      decidirAtendimentoPeloAgente({
        opcaoLigada: true,
        organizacaoOperante: true,
        chamada: null,
        contato: null,
        agenteId: AGENTE,
      }),
    ).toEqual({ atender: false, motivo: "sem_linha" });
  });

  it("o fio da ponte chama o atendimento dentro do evento `incoming`", () => {
    const fonte = readFileSync(`${process.cwd()}/lib/wacalls/events-bridge.ts`, "utf8");
    const inicio = fonte.indexOf("case 'incoming':");
    const fim = fonte.indexOf("case 'auth-state':", inicio);
    expect(inicio).toBeGreaterThan(-1);
    expect(fim).toBeGreaterThan(inicio);
    expect(fonte.slice(inicio, fim)).toContain("deps.atenderChamadaRecebida");
  });
});
