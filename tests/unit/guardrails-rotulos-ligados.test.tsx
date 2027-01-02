// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GuardrailsEditor } from "@/components/ai/GuardrailsEditor";
import type { GuardrailItem } from "@/lib/ai/guardrails-schema";

afterEach(cleanup);

const regex: GuardrailItem = { kind: "regex_output_block", pattern: "a", flags: "i", reason: "r" };
const items: GuardrailItem[] = [
  regex,
  { ...regex },
  { kind: "rag_must_hit", min_citations: 1, reason: "r" },
  { kind: "window_check", start_hour: 7, end_hour: 22, timezone: "America/Sao_Paulo", reason: "r" },
];

describe("GuardrailsEditor: rótulos ligados aos campos", () => {
  it("cada rótulo aponta para um campo próprio", () => {
    render(<GuardrailsEditor value={items} onChange={vi.fn()} />);
    const expected: [string, number][] = [
      ["Motivo", 4],
      ["Padrão (regex)", 2],
      ["Opções da regex", 2],
      ["Citações mínimas", 1],
      ["Hora início (0-23)", 1],
      ["Hora fim (0-23)", 1],
      ["Fuso horário", 1],
    ];
    const ids: string[] = [];
    for (const [label, count] of expected) {
      const inputs = screen.getAllByLabelText(label);
      expect(inputs).toHaveLength(count);
      ids.push(...inputs.map((el) => el.id));
    }
    expect(new Set(ids).size).toBe(ids.length);
  });
});
