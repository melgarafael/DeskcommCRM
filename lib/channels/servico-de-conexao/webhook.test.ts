/**
 * A assinatura e o desembrulho da entrega do serviço de conexão.
 *
 * O vetor fixo foi calculado FORA deste código (`openssl dgst -sha256 -hmac`), sobre
 * uma entrega no formato que o serviço documenta. Sem ele, um teste que assina com a
 * mesma função que confere ficaria verde mesmo se os dois lados errassem juntos.
 */
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { lerEnvelopeMeta } from "@/lib/channels/meta/envelope";
import { parseMetaWebhook } from "@/lib/channels/meta/webhook";

import { envelopeDaMeta, TOLERANCIA_DO_RELOGIO_S, verificarAssinaturaDoServico } from "./webhook";

const SEGREDO = "whsec_segredo-de-teste-000000000000";
const T = 1_798_500_000;
const WABA = "102290129340398";

const CORPO =
  '{"id":"5b0c9a52-7a53-4b57-9f0e-0d3f6f1f6a11","event":"messages","received_at":"2026-12-29T12:00:00.000Z",' +
  '"connection":{"id":"9f1d","phone":"+55 11 99999-0000","phone_number_id":"106540352242922","waba_id":"102290129340398","external_ref":null},' +
  '"value":{"messaging_product":"whatsapp","metadata":{"display_phone_number":"5511999990000","phone_number_id":"106540352242922"},' +
  '"contacts":[{"profile":{"name":"Ana"},"wa_id":"5511988887777"}],' +
  '"messages":[{"from":"5511988887777","id":"wamid.TESTE1","timestamp":"1798500000","type":"text","text":{"body":"Olá, tudo bem?"}}]}}';
const VETOR = "aedb236910b24b6c0c3276fcf94a775dd57a69ee4997be4b2978214ec2be0a62";

const assinar = (corpo: string, t = T, segredo = SEGREDO) =>
  `t=${t},v1=${createHmac("sha256", segredo).update(`${t}.${corpo}`).digest("hex")}`;
const conferir = (extra: Partial<Parameters<typeof verificarAssinaturaDoServico>[0]> = {}) =>
  verificarAssinaturaDoServico({
    rawBody: CORPO,
    header: `t=${T},v1=${VETOR}`,
    segredo: SEGREDO,
    agoraMs: T * 1000,
    ...extra,
  });

describe("verificarAssinaturaDoServico", () => {
  it("aceita o vetor calculado por fora", () => {
    expect(conferir()).toEqual({ ok: true });
  });

  it("um byte a mais no corpo já não confere", () => {
    expect(conferir({ rawBody: `${CORPO} ` })).toEqual({ ok: false, motivo: "nao_confere" });
  });

  it("o segredo de outro número não confere", () => {
    expect(conferir({ segredo: "whsec_de-outro-numero-00000000000" })).toEqual({ ok: false, motivo: "nao_confere" });
  });

  it("trocar o `t` sem assinar de novo não confere — é ele que impede repetir a entrega", () => {
    expect(conferir({ header: `t=${T + 1},v1=${VETOR}` })).toEqual({ ok: false, motivo: "nao_confere" });
  });

  it("entrega velha ou do futuro é recusada; no limite passa", () => {
    const depois = (s: number) => conferir({ agoraMs: (T + s) * 1000 });
    expect(depois(TOLERANCIA_DO_RELOGIO_S)).toEqual({ ok: true });
    expect(depois(TOLERANCIA_DO_RELOGIO_S + 1)).toEqual({ ok: false, motivo: "fora_do_prazo" });
    expect(depois(-TOLERANCIA_DO_RELOGIO_S - 1)).toEqual({ ok: false, motivo: "fora_do_prazo" });
  });

  it("sem segredo, ou com o que não é segredo do serviço, falha fechada", () => {
    // `null` é a cifra ilegível; `EAAG…` é o que a coluna guarda nas outras portas.
    for (const segredo of [null, "", "EAAG-token-da-meta"]) {
      expect(conferir({ segredo, header: assinar(CORPO, T, segredo || "x") })).toEqual({
        ok: false,
        motivo: "sem_segredo",
      });
    }
  });

  it.each([null, "", "v1=abc", `t=${T}`, `t=${T},v1=zz`, `t=abc,v1=${"a".repeat(64)}`, `sha256=${"a".repeat(64)}`])(
    "cabeçalho %j é malformado, e não uma exceção",
    (header) => {
      expect(conferir({ header })).toEqual({ ok: false, motivo: "malformada" });
    },
  );
});

describe("envelopeDaMeta", () => {
  it("devolve o que a Meta mandou: o parser do canal lê a mensagem sem saber do serviço", () => {
    const leitura = lerEnvelopeMeta(envelopeDaMeta(CORPO)!);
    expect(leitura.ok).toBe(true);
    if (!leitura.ok) return;
    expect(parseMetaWebhook(leitura.envelope)).toEqual([
      expect.objectContaining({
        kind: "inbound_message",
        wabaId: WABA,
        phoneNumberId: "106540352242922",
        externalId: "wamid.TESTE1",
        from: "5511988887777",
        profileName: "Ana",
        text: "Olá, tudo bem?",
      }),
    ]);
  });

  it("a reentrega vira o MESMO corpo: é pelo conteúdo que o arquivo a reconhece", () => {
    const reentrega = JSON.stringify({ ...JSON.parse(CORPO), id: "outro", received_at: "2026-12-29T18:00:00.000Z" });
    expect(envelopeDaMeta(reentrega)).toBe(envelopeDaMeta(CORPO));
  });

  it("corpo que não é objeto JSON é `null`", () => {
    for (const cru of ["", "{", "[]", "42", "null"]) expect(envelopeDaMeta(cru), cru).toBeNull();
  });

  it("miolo torto passa adiante para o contrato do canal recusar e arquivar", () => {
    const torto = envelopeDaMeta('{"event":7,"value":"x"}');
    expect(torto).not.toBeNull();
    expect(lerEnvelopeMeta(torto!)).toMatchObject({ ok: false });
  });
});
