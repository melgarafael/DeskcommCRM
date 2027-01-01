import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { useTitulo } from "@/components/trabalhadores/pecas";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

const Titulo = ({ de }: { de: string }) => <p>{useTitulo()(de)}</p>;

afterEach(cleanup);

it("traduz o título que o sistema grava e não mexe no que uma pessoa escreveu", async () => {
  render(
    <IdiomaProvider locale="es">
      <Titulo de="Resultado depois da mudança" />
      <Titulo de="Resultado da medição" />
      <Titulo de="Tarefas" />
    </IdiomaProvider>,
  );
  expect(await screen.findByText("Resultado después del cambio")).toBeTruthy();
  expect(screen.getByText("Resultado de la medición")).toBeTruthy();
  // "Tarefas" está no dicionário como "Tareas", mas aqui é o nome que alguém deu.
  expect(screen.getByText("Tarefas")).toBeTruthy();
});
