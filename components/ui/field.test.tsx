import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Button } from "./button";
import { Checkbox, CheckboxField, RadioField } from "./checkbox";
import { Field, FieldRow, InputAction } from "./field";
import { Input } from "./input";

describe("Field", () => {
  it("liga o rótulo ao controle sem o chamador nomear id", () => {
    render(
      <Field label="Nome">
        <Input />
      </Field>,
    );
    const campo = screen.getByLabelText("Nome");
    expect(campo.tagName).toBe("INPUT");
    expect(campo.id).not.toBe("");
  });

  it("respeita o id que o controle já tem", () => {
    render(
      <Field label="Nome">
        <Input id="meu-id" />
      </Field>,
    );
    expect(screen.getByLabelText("Nome").id).toBe("meu-id");
  });

  it("liga a descrição por aria-describedby", () => {
    render(
      <Field label="Chave" description="Fica cifrada no servidor.">
        <Input />
      </Field>,
    );
    const campo = screen.getByLabelText("Chave");
    const descricao = screen.getByText("Fica cifrada no servidor.");
    expect(campo.getAttribute("aria-describedby")).toBe(descricao.id);
    expect(campo.getAttribute("aria-invalid")).toBeNull();
  });

  it("marca o controle como inválido e anuncia o erro", () => {
    render(
      <Field label="Chave" description="Ajuda" error="Chave curta demais.">
        <Input />
      </Field>,
    );
    const campo = screen.getByLabelText("Chave");
    const erro = screen.getByRole("alert");
    expect(erro.textContent).toBe("Chave curta demais.");
    expect(campo.getAttribute("aria-invalid")).toBe("true");
    expect(campo.getAttribute("aria-describedby")).toContain(erro.id);
    // com erro, a ajuda cede o lugar
    expect(screen.queryByText("Ajuda")).toBeNull();
  });

  it("aceita função como filho para controles que repassam o id a um filho", () => {
    render(
      <Field label="Moeda" id="moeda">
        {({ id }) => (
          <button id={id} type="button">
            BRL
          </button>
        )}
      </Field>,
    );
    expect(screen.getByLabelText("Moeda").id).toBe("moeda");
  });

  it("o marcador de posição do campo sem rótulo nasce escondido (sem linha fantasma fora de FieldRow)", () => {
    const { container } = render(
      <Field description="Ajuda">
        <Input />
      </Field>,
    );
    const vazio = container.querySelector('[data-slot="field-vazio"]') as HTMLElement;
    expect(vazio).not.toBeNull();
    expect(vazio.className).toContain("hidden");
    // sem descrição não há marcador nenhum na 3ª linha
    expect(container.querySelectorAll('[data-slot="field-vazio"]')).toHaveLength(1);
  });

  it("alinha o topo (content-start) para irmãos com e sem descrição", () => {
    const { container } = render(
      <Field label="A">
        <Input />
      </Field>,
    );
    expect((container.firstElementChild as HTMLElement).className).toContain("content-start");
  });
});

describe("FieldRow", () => {
  it("usa subgrid em cada campo para dividir as linhas entre colunas", () => {
    const { container } = render(
      <FieldRow cols={3}>
        <Field label="A">
          <Input />
        </Field>
        <Field label="B">
          <Input />
        </Field>
      </FieldRow>,
    );
    const linha = container.firstElementChild as HTMLElement;
    expect(linha.className).toContain("sm:grid-cols-3");
    expect(linha.className).toContain("grid-cols-1");
    // O subgrid vem da fileira e só alcança os Field filhos diretos.
    expect(linha.className).toContain("sm:*:data-[slot=field]:row-span-3");
    expect(linha.className).toContain("sm:*:data-[slot=field]:grid-rows-subgrid");
    for (const campo of Array.from(linha.children)) {
      expect(campo.getAttribute("data-slot")).toBe("field");
    }
  });

  it("Field sozinho, fora de FieldRow, não vira subgrid e mantém o espaço entre rótulo e controle", () => {
    const { container } = render(
      <Field label="Sozinho">
        <Input />
      </Field>,
    );
    const campo = container.firstElementChild as HTMLElement;
    expect(campo.className).toContain("gap-2");
    expect(campo.className).not.toContain("subgrid");
    expect(campo.className).not.toContain("gap-y-[normal]");
  });

  it("a FieldRow é quem exibe o marcador de posição, a partir do breakpoint", () => {
    const { container } = render(<FieldRow desde="md" cols={3} />);
    const linha = container.firstElementChild as HTMLElement;
    expect(linha.className).toContain("md:grid-cols-3");
    expect(linha.className).toContain("md:*:data-[slot=field]:*:data-[slot=field-vazio]:block");
    expect(linha.className).not.toContain("sm:grid-cols");
  });
});

describe("InputAction", () => {
  it("põe rótulo, input e botão e liga a descrição ao input", async () => {
    const aoClicar = vi.fn();
    render(
      <InputAction
        label="Chave da Apify"
        description="Fica cifrada."
        action={<Button onClick={aoClicar}>Salvar chave</Button>}
      >
        <Input type="password" />
      </InputAction>,
    );
    const campo = screen.getByLabelText("Chave da Apify");
    expect(campo.getAttribute("aria-describedby")).toBe(screen.getByText("Fica cifrada.").id);
    await userEvent.click(screen.getByRole("button", { name: "Salvar chave" }));
    expect(aoClicar).toHaveBeenCalledTimes(1);
  });

  it("desce o botão abaixo de sm e o põe na coluna auto de sm em diante", () => {
    const { container } = render(
      <InputAction label="Arquivo" action={<Button onClick={() => {}}>Conferir</Button>}>
        <Input />
      </InputAction>,
    );
    const raiz = container.firstElementChild as HTMLElement;
    expect(raiz.className).toContain("grid-cols-1");
    expect(raiz.className).toContain("sm:grid-cols-[minmax(0,1fr)_auto]");
    const acao = screen.getByRole("button", { name: "Conferir" }).parentElement as HTMLElement;
    expect(acao.className).toContain("sm:self-stretch");
  });

  it("anuncia o erro e marca o input inválido", () => {
    render(
      <InputAction label="Contato" error="Informe o contato." action={<Button onClick={() => {}}>Buscar</Button>}>
        <Input />
      </InputAction>,
    );
    expect(screen.getByLabelText("Contato").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toBe("Informe o contato.");
  });
});

describe("Checkbox, CheckboxField e RadioField", () => {
  it("Checkbox é um input checkbox com tamanho fixo e foco visível", () => {
    render(<Checkbox aria-label="Aceito" />);
    const caixa = screen.getByRole("checkbox", { name: "Aceito" });
    expect(caixa.className).toContain("size-4");
    expect(caixa.className).toContain("focus-visible:ring-2");
  });

  it("CheckboxField liga o rótulo, alterna ao clicar no texto e centraliza na primeira linha", async () => {
    const aoMudar = vi.fn();
    const { container } = render(
      <CheckboxField
        label="Enriquecer com e-mails"
        description="Consome crédito."
        onChange={aoMudar}
      />,
    );
    const caixa = screen.getByRole("checkbox", { name: "Enriquecer com e-mails" });
    expect(caixa.getAttribute("aria-describedby")).toBe(screen.getByText("Consome crédito.").id);
    expect(container.querySelector(".h-\\[1lh\\]")).not.toBeNull();
    // o rótulo herda o tamanho do contêiner e a área clicável cobre a linha
    const rotulo = screen.getByText("Enriquecer com e-mails");
    expect(rotulo.className).toContain("text-[length:inherit]");
    expect(rotulo.className).toContain("max-md:after:inset-0");
    expect((container.firstElementChild as HTMLElement).className).toContain("max-md:min-h-11");
    await userEvent.click(screen.getByText("Enriquecer com e-mails"));
    expect(aoMudar).toHaveBeenCalledTimes(1);
    expect((caixa as HTMLInputElement).checked).toBe(true);
  });

  it("CheckboxField deixa links do rótulo acima da camada de toque do celular", () => {
    render(
      <CheckboxField
        label={
          <>
            Li e aceito os <a href="/legal/terms">Termos de Uso</a>
          </>
        }
      />,
    );
    const link = screen.getByRole("link", { name: "Termos de Uso" });
    const rotulo = link.closest("label") as HTMLElement;
    // A camada `::after` cobre o rótulo inteiro no celular (alvo de 44 px); sem
    // subir os links, tocar em «Termos de Uso» marcaria a caixa em vez de abrir.
    expect(rotulo.className).toContain("max-md:after:inset-0");
    expect(rotulo.className).toContain("max-md:[&_:is(a,button)]:relative");
    expect(rotulo.className).toContain("max-md:[&_:is(a,button)]:z-10");
  });

  it("CheckboxField mescla o aria-describedby do chamador com o da descrição", () => {
    render(<CheckboxField label="Opção" description="Ajuda" aria-describedby="externo" />);
    const ids = screen.getByRole("checkbox", { name: "Opção" }).getAttribute("aria-describedby");
    expect(ids).toContain(screen.getByText("Ajuda").id);
    expect(ids).toContain("externo");
  });

  it("CheckboxField repassa ref, name e disabled ao input", () => {
    const ref = { current: null as HTMLInputElement | null };
    render(<CheckboxField ref={ref} name="x" disabled label="Opção" />);
    expect(ref.current?.name).toBe("x");
    expect(screen.getByRole("checkbox", { name: "Opção" }).hasAttribute("disabled")).toBe(true);
  });

  it("RadioField renderiza radio agrupado por name", async () => {
    render(
      <fieldset>
        <RadioField name="tipo" value="texto" label="Texto" defaultChecked />
        <RadioField name="tipo" value="audio" label="Áudio" />
      </fieldset>,
    );
    await userEvent.click(screen.getByRole("radio", { name: "Áudio" }));
    expect((screen.getByRole("radio", { name: "Áudio" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("radio", { name: "Texto" }) as HTMLInputElement).checked).toBe(false);
  });
});
