/**
 * A CLASSIFICAÇÃO ÚNICA DE "CONFIGURAÇÃO QUE FALTA" (#5862).
 *
 * O predicado é a régua que decide entre desfecho terminal e nova tentativa.
 * Ele não importa `credentials.ts` (que arrasta pg, zod, cofre AES e o client
 * do Supabase para dentro do cron do event_log) e compara pelo `name` do erro.
 * Este arquivo é o que amarra o `name` à CLASSE de verdade: se alguém renomear
 * `LlmNotConfiguredError`, o primeiro caso fica vermelho e o predicado não
 * passa a classificar nada em silêncio.
 */
import { describe, expect, it } from "vitest";

import { LlmNotConfiguredError } from "@/lib/agent-engine/edge/llm/credentials";
import {
  DETALHE_CREDENCIAL_AUSENTE,
  erroDeConfiguracao,
} from "@/lib/event-log/erro-de-configuracao";

describe("erroDeConfiguracao", () => {
  it("reconhece a instância REAL de LlmNotConfiguredError", () => {
    expect(erroDeConfiguracao(new LlmNotConfiguredError())).toBe(true);
  });

  it("reconhece o mesmo erro quando ele atravessa outra cópia do módulo", () => {
    // `instanceof` mente entre o worker (tsx) e o app (Next); o `name` não.
    expect(erroDeConfiguracao({ name: "llm_not_configured", message: "org sem credencial" })).toBe(
      true,
    );
  });

  it.each([
    ["erro de rede", new Error("503 Service Unavailable")],
    ["erro de banco", Object.assign(new Error("db fora"), { name: "PostgrestError" })],
    ["orçamento estourado", { name: "llm_budget_exceeded" }],
    // Os irmãos de configuração ficam de fora de propósito: a fila os retenta
    // porque quem corrige a configuração no intervalo salva o turno
    // (`run-model-call.ts`). Classificá-los aqui mudaria essa decisão.
    ["modelo fora de enabled_models", { name: "llm_model_not_enabled" }],
    ["provedor desconhecido", { name: "llm_provider_unknown" }],
    ["endereço sem chave da empresa", { name: "llm_endereco_exige_chave_da_empresa" }],
    ["nulo", null],
    ["indefinido", undefined],
    ["texto", "llm_not_configured"],
  ])("não classifica %s", (_rotulo, erro) => {
    expect(erroDeConfiguracao(erro)).toBe(false);
  });

  it("o recibo do desfecho terminal é um código estável, não frase", () => {
    expect(DETALHE_CREDENCIAL_AUSENTE).toBe("credencial_ausente");
  });
});
