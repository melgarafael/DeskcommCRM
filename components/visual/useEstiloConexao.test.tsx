import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useEstiloConexao } from "./useEstiloConexao";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

it("os dois editores compartilham a preferência, inclusive ao reabrir", () => {
  const primeiro = renderHook(useEstiloConexao);
  const segundo = renderHook(useEstiloConexao);
  expect(primeiro.result.current[0]).toBe("angular");
  act(() => primeiro.result.current[1]());
  expect(segundo.result.current[0]).toBe("suave");
  primeiro.unmount();
  segundo.unmount();
  expect(renderHook(useEstiloConexao).result.current[0]).toBe("suave");
});

it("ignora uma preferência inválida e mantém o controle utilizável com armazenamento bloqueado", () => {
  localStorage.setItem("canvas.estilo-conexao", "desconhecido");
  const editor = renderHook(useEstiloConexao);
  expect(editor.result.current[0]).toBe("angular");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("bloqueado"); });
  act(() => editor.result.current[1]());
  expect(editor.result.current[0]).toBe("suave");
  vi.restoreAllMocks();
  act(() => editor.result.current[1]());
});
