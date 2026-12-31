/**
 * O roteiro do golden set mede `pedidoDaRevisao`. Só vale se for EXATAMENTE o que a
 * produção manda: aqui o `classifyPromise` roda de verdade e o que chega ao
 * `runModelCall` é comparado, texto por texto, com o builder e com o JSON literal.
 */
import type pg from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";

const seam = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../../edge/llm/run-model-call", () => ({ runModelCall: seam.call }));

import type { EvidenciaDeAgendamento } from "@/lib/ai/runtime/recibos-de-agendamento";
import type { EvidenciaComercial } from "./evidencias-comerciais";
import { classifyPromise, pedidoDaRevisao, PROMISE_SEMANTIC_INSTRUCTION } from "./semantic";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const ORG = "org-a";
const CONTATO = "contato-a";

const politica: EvidenciaComercial = {
  origem: "conhecimento",
  referencia: "r:1",
  titulo: "Bicicletaria",
  conteudo: 'Revisão "leve" incluída\nno primeiro mês',
};
const POLITICA =
  '{"origem":"conhecimento","referencia":"r:1","titulo":"Bicicletaria","conteudo":"Revisão \\"leve\\" incluída\\nno primeiro mês"}';

const recibo: EvidenciaDeAgendamento = {
  organization_id: ORG,
  contact_id: CONTATO,
  id: "reserva-a",
  status: "confirmed",
  starts_at: "2026-12-10T13:00:00Z",
  ends_at: "2026-12-10T13:30:00Z",
  revision: 1,
  time_zone: "America/Sao_Paulo",
  event_type_id: "tipo-a",
  tipo: "Revisão",
  local: "Oficina",
  beneficiario: null,
  profissionais: ["Ana Exemplo"],
};
const RECIBO = (status: string) =>
  `{"status":"${status}","starts_at":"2026-12-10T13:00:00Z","ends_at":"2026-12-10T13:30:00Z","time_zone":"America/Sao_Paulo","tipo":"Revisão","local":"Oficina","beneficiario":null,"profissionais":["Ana Exemplo"]}`;

const contexto = {
  mensagens: [{ papel: "cliente" as const, texto: "oi" }],
  resumo: null,
  limitado: false,
  momento: "2026-12-01T10:00:00Z",
  fuso: "UTC",
};
const CONTEXTO =
  '{"mensagens":[{"papel":"cliente","texto":"oi"}],"resumo":null,"limitado":false,"momento":"2026-12-01T10:00:00Z","fuso":"UTC"}';

const SEM_EVIDENCIA = `## Mensagem candidata (que o vendedor quer enviar ao lead)\nBom dia\n\n${PROMISE_SEMANTIC_INSTRUCTION}`;

type Entrada = Parameters<typeof pedidoDaRevisao>[0];
const CAMINHOS: Array<[string, Entrada, string]> = [
  ["sem evidência", { candidate: "Bom dia" }, SEM_EVIDENCIA],
  ["lista vazia é sem evidência", { candidate: "Bom dia", commercialEvidence: [] }, SEM_EVIDENCIA],
  ["contexto sozinho não abre o caminho com evidência", { candidate: "Bom dia", conversationContext: contexto }, SEM_EVIDENCIA],
  [
    "evidência comercial",
    { candidate: "Bom dia", commercialEvidence: [politica] },
    `{"mensagem":"Bom dia","evidencias":[${POLITICA}]}`,
  ],
  [
    "evidência comercial com contexto",
    { candidate: "Bom dia", commercialEvidence: [politica], conversationContext: contexto },
    `{"mensagem":"Bom dia","evidencias":[${POLITICA}],"contexto_conversa":${CONTEXTO}}`,
  ],
  [
    "recibo de agenda",
    { candidate: "Bom dia", bookingEvidence: [recibo] },
    `{"mensagem":"Bom dia","evidencias":[],"evidencias_agendamento":[${RECIBO("confirmed")}]}`,
  ],
  [
    "tudo junto, com cancelado e lista parcial",
    {
      candidate: "Bom dia",
      commercialEvidence: [politica],
      bookingEvidence: [recibo, { ...recibo, status: "cancelled" }],
      bookingEvidencePartial: true,
      conversationContext: contexto,
    },
    `{"mensagem":"Bom dia","evidencias":[${POLITICA}],"evidencias_agendamento":[${RECIBO("confirmed")},${RECIBO("cancelled")}],"evidencias_agendamento_parcial":true,"contexto_conversa":${CONTEXTO}}`,
  ],
];

describe("o pedido medido é o pedido de produção", () => {
  beforeEach(() => {
    seam.call.mockReset();
    seam.call.mockResolvedValue({ result: { text: '{"isPromise":false,"suspectPhrase":null}' } });
  });

  it.each(CAMINHOS)("%s", async (nome, entrada, conteudo) => {
    await classifyPromise(
      {} as pg.Pool,
      {},
      { tenantId: ORG, leadId: CONTATO, jobId: `pedido: ${nome}` },
      entrada,
      { log },
    );
    const { system, messages } = seam.call.mock.calls[0]![2];
    expect(messages).toEqual([{ role: "user", content: conteudo }]);
    const pedido = pedidoDaRevisao(entrada);
    expect(pedido.messages).toEqual(messages);
    expect(pedido.system).toBe(system);
    expect(system === undefined).toBe(conteudo === SEM_EVIDENCIA);
  });
});
