import { useState } from "react";

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { FunisDoAgente } from "@/app/app/ai/agents/[id]/_components/FunisDoAgente";
import type { FunilDaResposta } from "@/hooks/pipelines/usePipelines";

/**
 * FUNIL MARCADO NO AGENTE QUE SAIU DA LISTA (issue #6594, o irmão do #774).
 *
 * A página só traz os funis que existem e não estão arquivados. O id marcado
 * em `pipeline_ids` que não está mais lá não tinha caixinha nenhuma:
 *
 *  - funil EXCLUÍDO: o salvar recusa a versão ("Um dos funis marcados não
 *    existe mais nesta organização") e o dono não tinha onde desmarcar. O agente
 *    ficava preso;
 *  - funil ARQUIVADO: passa na validação, mas some da tela. O agente segue com
 *    um funil que ninguém vê.
 *
 * Nos dois casos o id tem de APARECER, com o desmarcar a um clique. Nunca sair
 * da marcação em silêncio.
 */
function funil(id: string, name: string, is_default = false): FunilDaResposta {
  return { id, name, slug: name.toLowerCase(), description: null, position: 1, is_default, is_client_pipeline: false };
}

const PEDIDOS = funil("11111111-1111-4111-8111-111111111111", "Pedidos", true);
const ANDREA = funil("22222222-2222-4222-8222-222222222222", "Comercial - Andrea");
const ARQUIVADO = funil("44444444-4444-4444-8444-444444444444", "Vendas 2023");
const EXCLUIDO_ID = "55555555-5555-4555-8555-555555555555";

/** Bancada com estado de verdade: desmarcar tem que refletir na tela. */
function Bancada({ iniciais, arquivados = [] }: { iniciais: string[]; arquivados?: FunilDaResposta[] }) {
  const [value, setValue] = useState(iniciais);
  return (
    <>
      <FunisDoAgente funis={[PEDIDOS, ANDREA]} arquivados={arquivados} value={value} onChange={setValue} />
      <output data-testid="marcados">{value.join(",")}</output>
    </>
  );
}

describe("funil EXCLUÍDO que ficou marcado", () => {
  it("é avisado: a tela diz que ele impede salvar", () => {
    render(<Bancada iniciais={[ANDREA.id, EXCLUIDO_ID]} />);

    const aviso = screen.getByTestId("agente-funil-excluido");
    expect(aviso.textContent).toMatch(/excluído/i);
    expect(aviso.textContent).toMatch(/salvar/i);
  });

  it("o desmarcar tira só o excluído e destrava o salvamento", () => {
    render(<Bancada iniciais={[ANDREA.id, EXCLUIDO_ID]} />);

    fireEvent.click(screen.getByTestId("agente-funil-excluido-desmarcar"));

    expect(screen.getByTestId("marcados").textContent).toBe(ANDREA.id);
    expect(screen.getByLabelText("Comercial - Andrea")).toBeChecked();
    expect(screen.queryByTestId("agente-funil-excluido")).toBeNull();
  });

  it("organização que ficou sem funil nenhum ainda consegue desmarcar", () => {
    render(
      <FunisDoAgente funis={[]} value={[EXCLUIDO_ID]} onChange={() => {}} />,
    );
    expect(screen.getByTestId("agente-funil-excluido-desmarcar")).toBeInTheDocument();
  });

  it("nada de aviso quando todo marcado está na lista", () => {
    render(<Bancada iniciais={[ANDREA.id]} />);
    expect(screen.queryByTestId("agente-funil-excluido")).toBeNull();
  });
});

describe("funil ARQUIVADO que ficou marcado", () => {
  it("volta à lista, marcado, com selo de arquivado", () => {
    render(<Bancada iniciais={[ARQUIVADO.id]} arquivados={[ARQUIVADO]} />);

    expect(screen.getByLabelText("Vendas 2023")).toBeChecked();
    expect(screen.getByTestId(`funil-${ARQUIVADO.id}-arquivado`)).toBeInTheDocument();
    // Arquivado não é excluído: não cai no aviso de "impede salvar".
    expect(screen.queryByTestId("agente-funil-excluido")).toBeNull();
  });

  it("desmarcado, ele sai da lista sem levar o resto", () => {
    render(<Bancada iniciais={[ANDREA.id, ARQUIVADO.id]} arquivados={[ARQUIVADO]} />);

    fireEvent.click(screen.getByLabelText("Vendas 2023"));

    expect(screen.getByTestId("marcados").textContent).toBe(ANDREA.id);
    expect(screen.queryByLabelText("Vendas 2023")).toBeNull();
  });

  it("arquivado que ninguém marcou não entra na lista", () => {
    render(<Bancada iniciais={[ANDREA.id]} arquivados={[ARQUIVADO]} />);
    expect(screen.queryByLabelText("Vendas 2023")).toBeNull();
  });
});
