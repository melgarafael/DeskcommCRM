/**
 * O AVISO DO CAMPO DE PALAVRAS DE PASSAGEM (#6233).
 *
 * A palavra configurada em `handoff_keywords` casa por substring simples e
 * dispara a passagem também quando quem responde é o menu de um robô do outro
 * lado — ex.: `desconto` em "plano de saúde ou cartão desconto?". O campo não
 * avisava nada disso e o operador só descobria depois de a conversa passar.
 *
 * Saídas 1 e 2 da issue: a tela do campo e a doc do agente repetem a mesma nota.
 * Saída 3 (#6390, doc 520): a palavra configurada passou a obedecer à guarda de
 * robô, e o aviso diz o que ela cobre (robô que se identifica) e o que não cobre
 * (robô que não se identifica ainda pode disparar), sem prometer mais.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));

import { HandoffKeywordsInput } from "@/app/app/ai/agents/[id]/_components/HandoffKeywordsInput";

function ler(caminho: string): string {
  return readFileSync(join(process.cwd(), caminho), "utf8");
}

afterEach(cleanup);

describe("aviso do campo de palavras de passagem", () => {
  it("a tela do campo mostra que a palavra casa por trecho e que só o robô que não se identifica ainda dispara", () => {
    render(<HandoffKeywordsInput value={[]} onChange={vi.fn()} />);
    const aviso = screen.getByTestId("aviso-palavras-de-passagem");
    expect(aviso).toHaveTextContent(/casam por trecho/i);
    expect(aviso).toHaveTextContent(/atendente também casa atendentes/i);
    expect(aviso).toHaveTextContent(/o agente lê a mensagem em vez de passar a conversa/i);
    expect(aviso).toHaveTextContent(/robô que não se identifica ainda pode disparar a passagem/i);
    expect(aviso).toHaveTextContent(/desconto, responsável ou dono/i);
  });

  it("o editor do agente monta o campo com o aviso", () => {
    const fonte = ler("app/app/ai/agents/[id]/_components/AgentForm.tsx");
    expect(fonte).toContain("<HandoffKeywordsInput");
  });

  it("a doc do agente repete a mesma nota", () => {
    const doc = ler("docs/specs/12-spec-ai-agents-ui.md");
    expect(doc).toContain("casam por trecho");
    expect(doc).toContain("robô que não se identifica ainda pode disparar");
    expect(doc).toContain("desconto");
  });
});
