/**
 * O marcador de hidratação do login é CONTRATO com o e2e.
 *
 * `tests/e2e/helpers/test.ts` só devolve o `goto` do `/login` quando o
 * formulário tem `data-hidratado`. Sem o atributo no cliente, TODA spec que
 * entra pela tela para no teto da espera; com ele já no HTML do servidor, a
 * espera não espera nada e volta a corrida do run 51798079520 da `main`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { act } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (value: string) => value }));
vi.mock("@/app/actions/auth/signInWithPassword", () => ({ signInWithPassword: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));

import { LoginForm } from "@/components/auth/LoginForm";

const HELPER = readFileSync(join(process.cwd(), "tests/e2e/helpers/test.ts"), "utf8");
const SEM_HIDRATAR = HELPER.match(/LOGIN_SEM_HIDRATAR = "([^"]+)"/)?.[1] ?? "";

describe("o formulário de login anuncia que hidratou", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("o seletor do e2e casa com o HTML do servidor e deixa de casar depois de hidratar", async () => {
    expect(SEM_HIDRATAR, "o helper do e2e perdeu a constante LOGIN_SEM_HIDRATAR").not.toBe("");
    const caixa = document.createElement("div");
    caixa.innerHTML = renderToString(<LoginForm />);
    document.body.append(caixa);
    expect(document.querySelectorAll(SEM_HIDRATAR)).toHaveLength(1);

    const raiz = await act(async () => hydrateRoot(caixa, <LoginForm />));
    expect(document.querySelectorAll(SEM_HIDRATAR)).toHaveLength(0);
    expect(document.querySelectorAll("form[data-formulario-de-login]")).toHaveLength(1);
    await act(async () => raiz.unmount());
  });

  it("a navegação embrulhada da suíte espera o login, e não só a revelação", () => {
    const embrulho = HELPER.match(/embrulharANavegacao\(page, async \(\) => \{([\s\S]*?)\}\);/)?.[1];
    expect(embrulho).toContain("await esperarARevelacao(page)");
    expect(embrulho).toContain("await esperarOLoginHidratar(page)");
  });
});
