import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as React from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { PhoneInput } from "@/components/ui/phone-input";

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

function Campo({
  inicial = "",
  defaultCountry,
  aoMudar,
}: {
  inicial?: string;
  defaultCountry?: string;
  aoMudar?: (v: string) => void;
}) {
  const [v, setV] = React.useState(inicial);
  return (
    <>
      <PhoneInput
        id="tel"
        value={v}
        defaultCountry={defaultCountry}
        onChange={(e164) => {
          setV(e164);
          aoMudar?.(e164);
        }}
      />
      <output data-testid="saida">{v}</output>
    </>
  );
}

const input = () => document.getElementById("tel") as HTMLInputElement;
const combo = () => screen.getByRole("button", { name: "País do telefone" });

describe("PhoneInput", () => {
  it("começa no Brasil e grava o celular brasileiro como sempre", async () => {
    const user = userEvent.setup();
    render(<Campo />);
    expect(combo().textContent).toContain("BR");
    expect(combo().textContent).toContain("+55");
    await user.type(input(), "19998765432");
    expect(screen.getByTestId("saida").textContent).toBe("+5519998765432");
  });

  it("escolher o Paraguai e digitar 0981 123 456 grava +595981123456", async () => {
    const user = userEvent.setup();
    render(<Campo />);
    await user.click(combo());
    await user.click(await screen.findByRole("option", { name: /Paraguai/ }));
    expect(combo().textContent).toContain("PY");
    await user.type(input(), "0981123456");
    expect(screen.getByTestId("saida").textContent).toBe("+595981123456");
  });

  it("busca por 595 acha o Paraguai", async () => {
    const user = userEvent.setup();
    render(<Campo />);
    await user.click(combo());
    await user.type(screen.getByRole("combobox", { name: "Buscar país ou DDI" }), "595");
    const opcoes = await screen.findAllByRole("option");
    expect(opcoes.some((o) => /Paraguai/.test(o.textContent ?? ""))).toBe(true);
    expect(opcoes.some((o) => /Brasil/.test(o.textContent ?? ""))).toBe(false);
  });

  it("Brasil e Paraguai ficam no topo da lista", async () => {
    const user = userEvent.setup();
    render(<Campo />);
    await user.click(combo());
    const opcoes = await screen.findAllByRole("option");
    expect(opcoes[0]!.textContent).toMatch(/Brasil/);
    expect(opcoes[1]!.textContent).toMatch(/Paraguai/);
    expect(opcoes.length).toBeGreaterThan(200);
  });

  it("o país padrão da organização vem primeiro", async () => {
    const user = userEvent.setup();
    render(<Campo defaultCountry="PT" />);
    expect(combo().textContent).toContain("PT");
    await user.click(combo());
    const opcoes = await screen.findAllByRole("option");
    expect(opcoes[0]!.textContent).toMatch(/Portugal/);
  });

  it("colar +595 981 123456 troca o combo para PY e tira o DDI do campo", async () => {
    const user = userEvent.setup();
    render(<Campo />);
    await user.click(input());
    await user.paste("+595 981 123456");
    expect(combo().textContent).toContain("PY");
    expect(input().value.replace(/\D/g, "")).toBe("981123456");
    expect(input().value).not.toContain("+");
    expect(screen.getByTestId("saida").textContent).toBe("+595981123456");
  });

  it("colar 00595… também troca o país", async () => {
    const user = userEvent.setup();
    render(<Campo />);
    await user.click(input());
    await user.paste("00595981123456");
    expect(combo().textContent).toContain("PY");
    expect(screen.getByTestId("saida").textContent).toBe("+595981123456");
  });

  it("digitar + e o DDI aos poucos não perde o +", async () => {
    const user = userEvent.setup();
    render(<Campo />);
    await user.type(input(), "+59");
    expect(input().value).toBe("+59");
    await user.type(input(), "5981123456");
    expect(combo().textContent).toContain("PY");
    expect(screen.getByTestId("saida").textContent).toBe("+595981123456");
  });

  it("número incompleto emite vazio e, ao sair do campo, mostra o exemplo do país", async () => {
    const user = userEvent.setup();
    const aoMudar = vi.fn();
    render(<Campo aoMudar={aoMudar} />);
    await user.click(combo());
    await user.click(await screen.findByRole("option", { name: /Paraguai/ }));
    await user.type(input(), "0981");
    expect(screen.getByTestId("saida").textContent).toBe("");
    await user.tab();
    const aviso = await screen.findByRole("alert");
    expect(aviso.textContent).toMatch(/Número inválido para Paraguai\. Exemplo: /);
    expect(input().getAttribute("aria-invalid")).toBe("true");
  });

  it("com valor já gravado, mostra o país e o número nacional", () => {
    render(<Campo inicial="+595981123456" />);
    expect(combo().textContent).toContain("PY");
    expect(input().value.replace(/\D/g, "")).toBe("981123456");
  });

  it("valor que muda por fora é refletido no campo", async () => {
    function Pai() {
      const [v, setV] = React.useState("+5519998765432");
      return (
        <>
          <PhoneInput id="tel" value={v} onChange={setV} />
          <button type="button" onClick={() => setV("+351912345678")}>
            trocar
          </button>
        </>
      );
    }
    const user = userEvent.setup();
    render(<Pai />);
    await user.click(screen.getByRole("button", { name: "trocar" }));
    expect(combo().textContent).toContain("PT");
    expect(input().value.replace(/\D/g, "")).toBe("912345678");
  });

  it("apagar um separador não prende o campo", async () => {
    const user = userEvent.setup();
    render(<Campo />);
    await user.type(input(), "1999876");
    await user.keyboard("{Backspace}{Backspace}{Backspace}");
    expect(input().value.replace(/\D/g, "")).toBe("1999");
  });

  it("é navegável por teclado: seta e Enter escolhem o país", async () => {
    const user = userEvent.setup();
    render(<Campo />);
    await user.click(combo());
    const busca = screen.getByRole("combobox", { name: "Buscar país ou DDI" });
    await user.type(busca, "595");
    await user.keyboard("{ArrowDown}{ArrowUp}{Enter}");
    expect(combo().textContent).toContain("PY");
  });

});

describe("PhoneInput — número digitado que não fecha", () => {
  it("avisa o formulário, para que telefone opcional errado não seja salvo como ausente", async () => {
    const user = userEvent.setup();
    const avisos: boolean[] = [];
    function Pai() {
      const [v, setV] = React.useState("");
      return <PhoneInput id="tel" value={v} onChange={setV} onInvalidChange={(i) => avisos.push(i)} />;
    }
    render(<Pai />);
    await user.type(document.getElementById("tel")!, "19");
    expect(avisos.at(-1)).toBe(true);
    await user.type(document.getElementById("tel")!, "998765432");
    expect(avisos.at(-1)).toBe(false);
  });
});
