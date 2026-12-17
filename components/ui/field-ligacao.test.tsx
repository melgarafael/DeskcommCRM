import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as React from "react";
import { Controller, useForm } from "react-hook-form";
import { describe, expect, it, vi } from "vitest";

import { Button } from "./button";
import { Checkbox, CheckboxField, Radio, RadioField } from "./checkbox";
import { Field, FieldRow, InputAction } from "./field";
import { Input } from "./input";

/** Todo id citado em aria-describedby tem de existir no documento. */
function idsCitadosQueNaoExistem(el: HTMLElement): string[] {
  const citados = (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
  return citados.filter((id) => document.getElementById(id) === null);
}

describe("Field: ligação rótulo, descrição e erro", () => {
  it("só descrição: aria-describedby aponta para a descrição, que existe, e não há aria-invalid", () => {
    render(
      <Field label="Nome" description="Como no documento">
        <Input />
      </Field>,
    );
    const campo = screen.getByLabelText("Nome");
    expect(campo).toHaveAttribute("aria-describedby", `${campo.id}-descricao`);
    expect(idsCitadosQueNaoExistem(campo)).toEqual([]);
    expect(campo).not.toHaveAttribute("aria-invalid");
    expect(screen.getByText("Como no documento")).toHaveAttribute("id", `${campo.id}-descricao`);
  });

  it("sem descrição nem erro: não emite aria-describedby", () => {
    render(
      <Field label="Nome">
        <Input />
      </Field>,
    );
    expect(screen.getByLabelText("Nome")).not.toHaveAttribute("aria-describedby");
  });

  it("só erro: aria-describedby aponta para o erro (role=alert) e o controle fica inválido", () => {
    render(
      <Field label="Nome" error="Obrigatório">
        <Input />
      </Field>,
    );
    const campo = screen.getByLabelText("Nome");
    expect(campo).toHaveAttribute("aria-invalid", "true");
    expect(campo).toHaveAttribute("aria-describedby", `${campo.id}-erro`);
    expect(screen.getByRole("alert")).toHaveTextContent("Obrigatório");
    expect(idsCitadosQueNaoExistem(campo)).toEqual([]);
  });

  // BUG (severidade baixa, acessibilidade): com description E error, o erro substitui
  // a descrição na tela, mas `aria-describedby` continua citando `<id>-descricao`,
  // que deixou de existir. Leitor de tela recebe referência pendente.
  // Corrigir em components/ui/field.tsx (useLigacao: idDescricao só sem erro, ou
  // renderizar as duas). Quando corrigido, trocar `it.fails` por `it`.
  it.fails("erro substituindo a descrição não deixa id pendente em aria-describedby", () => {
    render(
      <Field label="Nome" description="Ajuda" error="Obrigatório">
        <Input />
      </Field>,
    );
    const campo = screen.getByLabelText("Nome");
    expect(idsCitadosQueNaoExistem(campo)).toEqual([]);
  });

  it("com description e error o erro aparece e a descrição some do DOM", () => {
    render(
      <Field label="Nome" description="Ajuda" error="Obrigatório">
        <Input />
      </Field>,
    );
    expect(screen.getByText("Obrigatório")).toBeInTheDocument();
    expect(screen.queryByText("Ajuda")).toBeNull();
  });

  it("junta o aria-describedby que o filho já trazia, sem perdê-lo", () => {
    render(
      <>
        <p id="externo">Dica externa</p>
        <Field label="Nome" description="Ajuda">
          <Input aria-describedby="externo" />
        </Field>
      </>,
    );
    const campo = screen.getByLabelText("Nome");
    const ids = campo.getAttribute("aria-describedby")!.split(" ");
    expect(ids).toContain("externo");
    expect(ids).toContain(`${campo.id}-descricao`);
  });

  it("o id do campo vence o id do filho: rótulo e controle continuam ligados", () => {
    render(
      <Field label="Nome" id="do-campo">
        <Input id="do-filho" />
      </Field>,
    );
    const campo = screen.getByLabelText("Nome");
    expect(campo.id).toBe("do-campo");
  });

  it("preserva aria-invalid que o filho trouxe quando o Field não tem erro", () => {
    render(
      <Field label="Nome">
        <Input aria-invalid />
      </Field>,
    );
    expect(screen.getByLabelText("Nome")).toHaveAttribute("aria-invalid", "true");
  });

  it("preserva props próprias do filho (name, placeholder, value controlado, onChange)", async () => {
    const onChange = vi.fn();
    function Controlado() {
      const [v, setV] = React.useState("a");
      return (
        <Field label="Nome">
          <Input
            name="nome"
            placeholder="digite"
            value={v}
            onChange={(e) => {
              onChange(e.target.value);
              setV(e.target.value);
            }}
          />
        </Field>
      );
    }
    render(<Controlado />);
    const campo = screen.getByLabelText("Nome") as HTMLInputElement;
    expect(campo).toHaveAttribute("name", "nome");
    expect(campo).toHaveAttribute("placeholder", "digite");
    await userEvent.type(campo, "bc");
    expect(campo.value).toBe("abc");
    expect(onChange).toHaveBeenLastCalledWith("abc");
  });

  it("filho disabled continua disabled", () => {
    render(
      <Field label="Nome">
        <Input disabled />
      </Field>,
    );
    expect(screen.getByLabelText("Nome")).toBeDisabled();
  });

  it("função-filha recebe id, describedby e invalid, e o chamador os aplica", () => {
    render(
      <Field label="Escolha" description="Ajuda" error="Erro">
        {(p) => <input data-testid="x" {...p} />}
      </Field>,
    );
    const campo = screen.getByTestId("x");
    expect(screen.getByLabelText("Escolha")).toBe(campo);
    expect(campo).toHaveAttribute("aria-invalid", "true");
    expect(campo.getAttribute("aria-describedby")).toContain("-erro");
  });

  it("sem rótulo: não renderiza label, mas o controle recebe id e a descrição liga", () => {
    const { container } = render(
      <Field description="Só ajuda">
        <Input aria-label="anônimo" />
      </Field>,
    );
    expect(container.querySelector("label")).toBeNull();
    const campo = screen.getByLabelText("anônimo");
    expect(campo.id).not.toBe("");
    expect(campo).toHaveAttribute("aria-describedby", `${campo.id}-descricao`);
  });

  it("dois Fields sem id geram ids distintos", () => {
    render(
      <>
        <Field label="A">
          <Input />
        </Field>
        <Field label="B">
          <Input />
        </Field>
      </>,
    );
    expect(screen.getByLabelText("A").id).not.toBe(screen.getByLabelText("B").id);
  });

  it("Field fora de FieldRow renderiza e liga normalmente (as classes de subgrid só valem sob um grid pai)", () => {
    render(
      <div>
        <Field label="Solto">
          <Input />
        </Field>
      </div>,
    );
    expect(screen.getByLabelText("Solto")).toBeInTheDocument();
  });

  it("FieldRow empilha em uma coluna por padrão (colunas só com prefixo sm:)", () => {
    const { container } = render(
      <FieldRow cols={3} data-testid="fila">
        <Field label="A">
          <Input />
        </Field>
      </FieldRow>,
    );
    const classes = (container.firstElementChild as HTMLElement).className.split(" ");
    expect(classes).toContain("grid-cols-1");
    expect(classes).toContain("sm:grid-cols-3");
    expect(classes.filter((c) => /^grid-cols-[2-4]$/.test(c))).toEqual([]);
    expect(container.firstElementChild).toHaveAttribute("data-testid", "fila");
  });
});

describe("InputAction dentro de form", () => {
  it("botão type=submit continua enviando o formulário, por clique e por Enter no input", async () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <InputAction label="Chave" description="Ajuda" action={<Button type="submit">Salvar</Button>}>
          <Input name="chave" />
        </InputAction>
      </form>,
    );
    const botao = screen.getByRole("button", { name: "Salvar" });
    expect(botao).toHaveAttribute("type", "submit");
    await userEvent.click(botao);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await userEvent.type(screen.getByLabelText("Chave"), "abc{Enter}");
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it("botão type=button NÃO envia o formulário", async () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <InputAction label="Chave" action={<Button type="button">Gerar</Button>}>
          <Input />
        </InputAction>
      </form>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Gerar" }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("botão desabilitado não envia", async () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <InputAction label="Chave" action={<Button type="submit" disabled>Salvar</Button>}>
          <Input />
        </InputAction>
      </form>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("com erro, o input fica inválido e liga ao erro; a ação segue presente", () => {
    render(
      <InputAction label="Chave" error="Curta demais" action={<Button>Salvar</Button>}>
        <Input />
      </InputAction>,
    );
    const campo = screen.getByLabelText("Chave");
    expect(campo).toHaveAttribute("aria-invalid", "true");
    expect(campo).toHaveAttribute("aria-describedby", `${campo.id}-erro`);
    expect(screen.getByRole("button", { name: "Salvar" })).toBeInTheDocument();
  });

  it("sem rótulo não renderiza label e o botão não é clonado (props do botão intactas)", () => {
    const { container } = render(
      <InputAction action={<Button data-x="1" type="submit">Ir</Button>}>
        <Input aria-label="q" />
      </InputAction>,
    );
    expect(container.querySelector("label")).toBeNull();
    expect(screen.getByRole("button", { name: "Ir" })).toHaveAttribute("data-x", "1");
  });
});

describe("Checkbox, Radio e react-hook-form", () => {
  function Formulario({ onValido }: { onValido: (v: unknown) => void }) {
    const { register, handleSubmit } = useForm({
      defaultValues: { aceita: true, extra: false, plano: "b", nome: "" },
    });
    return (
      <form onSubmit={handleSubmit(onValido)}>
        <CheckboxField label="Aceito" {...register("aceita")} />
        <Checkbox aria-label="Extra" {...register("extra")} />
        <RadioField label="Plano A" value="a" {...register("plano")} />
        <RadioField label="Plano B" value="b" {...register("plano")} />
        <Field label="Nome">
          <Input {...register("nome")} />
        </Field>
        <button type="submit">Enviar</button>
      </form>
    );
  }

  it("register encaixa por ref/name/onChange: valores iniciais e alterações chegam ao submit", async () => {
    const onValido = vi.fn();
    render(<Formulario onValido={onValido} />);
    expect(screen.getByLabelText("Aceito")).toBeChecked();
    expect(screen.getByLabelText("Plano B")).toBeChecked();
    await userEvent.click(screen.getByLabelText("Aceito"));
    await userEvent.click(screen.getByLabelText("Extra"));
    await userEvent.click(screen.getByLabelText("Plano A"));
    await userEvent.type(screen.getByLabelText("Nome"), "Ana");
    await userEvent.click(screen.getByRole("button", { name: "Enviar" }));
    expect(onValido).toHaveBeenCalledTimes(1);
    expect(onValido.mock.calls[0][0]).toEqual({
      aceita: false,
      extra: true,
      plano: "a",
      nome: "Ana",
    });
  });

  it("clicar no texto do rótulo alterna o checkbox e o Radio seleciona", async () => {
    render(<Formulario onValido={() => {}} />);
    const caixa = screen.getByLabelText("Extra");
    expect(caixa).not.toBeChecked();
    await userEvent.click(screen.getByLabelText("Plano A"));
    expect(screen.getByLabelText("Plano A")).toBeChecked();
    expect(screen.getByLabelText("Plano B")).not.toBeChecked();
  });

  it("Controller com Field: erro de validação aparece e o campo fica inválido", async () => {
    function Com() {
      const { control, handleSubmit } = useForm({ defaultValues: { cpf: "" } });
      return (
        <form onSubmit={handleSubmit(() => {})}>
          <Controller
            control={control}
            name="cpf"
            rules={{ required: "CPF obrigatório" }}
            render={({ field, fieldState }) => (
              <Field label="CPF" description="Só números" error={fieldState.error?.message}>
                <Input {...field} />
              </Field>
            )}
          />
          <button type="submit">Enviar</button>
        </form>
      );
    }
    render(<Com />);
    await userEvent.click(screen.getByRole("button", { name: "Enviar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("CPF obrigatório");
    expect(screen.getByLabelText("CPF")).toHaveAttribute("aria-invalid", "true");
  });

  it("Checkbox e Radio encaminham ref ao input nativo", () => {
    const refC = React.createRef<HTMLInputElement>();
    const refR = React.createRef<HTMLInputElement>();
    render(
      <>
        <Checkbox ref={refC} aria-label="c" />
        <Radio ref={refR} aria-label="r" />
        <CheckboxField ref={React.createRef()} label="cf" />
      </>,
    );
    expect(refC.current?.type).toBe("checkbox");
    expect(refR.current?.type).toBe("radio");
  });

  it("defaultChecked (não controlado) funciona e alterna", async () => {
    render(<CheckboxField label="Lembrar" defaultChecked name="lembrar" />);
    const c = screen.getByLabelText("Lembrar") as HTMLInputElement;
    expect(c).toBeChecked();
    expect(c.name).toBe("lembrar");
    await userEvent.click(c);
    expect(c).not.toBeChecked();
  });

  it("controlado: onChange recebe o evento e o estado do pai manda", async () => {
    function C() {
      const [on, setOn] = React.useState(false);
      return <CheckboxField label="Liga" checked={on} onChange={(e) => setOn(e.target.checked)} />;
    }
    render(<C />);
    const c = screen.getByLabelText("Liga");
    await userEvent.click(c);
    expect(c).toBeChecked();
  });

  it("disabled: não alterna por clique no rótulo", async () => {
    const onChange = vi.fn();
    render(<CheckboxField label="Travado" disabled onChange={onChange} />);
    await userEvent.click(screen.getByText("Travado"));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Travado")).toBeDisabled();
  });

  it("descrição liga por aria-describedby e usa o id dado pelo chamador como base", () => {
    render(<CheckboxField id="meu" label="Aviso" description="Detalhe" />);
    const c = screen.getByLabelText("Aviso");
    expect(c.id).toBe("meu");
    expect(c).toHaveAttribute("aria-describedby", "meu-descricao");
    expect(document.getElementById("meu-descricao")).toHaveTextContent("Detalhe");
  });

  it("sem descrição não emite aria-describedby", () => {
    render(<CheckboxField label="Aviso" />);
    expect(screen.getByLabelText("Aviso")).not.toHaveAttribute("aria-describedby");
  });

  it("dois CheckboxField sem id têm ids distintos e rótulos independentes", async () => {
    render(
      <>
        <CheckboxField label="Um" />
        <CheckboxField label="Dois" />
      </>,
    );
    await userEvent.click(screen.getByText("Um"));
    expect(screen.getByLabelText("Um")).toBeChecked();
    expect(screen.getByLabelText("Dois")).not.toBeChecked();
  });

  it("Radio de mesmo name: só um fica marcado", async () => {
    render(
      <>
        <RadioField label="A" name="g" value="a" />
        <RadioField label="B" name="g" value="b" />
      </>,
    );
    await userEvent.click(screen.getByLabelText("A"));
    await userEvent.click(screen.getByLabelText("B"));
    expect(screen.getByLabelText("A")).not.toBeChecked();
    expect(screen.getByLabelText("B")).toBeChecked();
  });
});
