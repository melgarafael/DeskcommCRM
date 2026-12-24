/**
 * OS RÓTULOS DOS FILTROS DA AUDITORIA APONTAM PARA O CAMPO (#7090).
 *
 * Os quatro filtros da tela Auditoria ("Ação contém", "Tipo de recurso", "De" e
 * "Até") tinham o nome escrito em cima, mas o `<label>` não estava ligado ao
 * `Input`: o leitor de tela não anunciava o campo pelo nome e clicar no nome
 * não levava o cursor ao campo.
 *
 * O teste pega cada campo PELO RÓTULO (`getByLabelText`), que só acha o campo
 * quando o `htmlFor` do `<label>` casa com o `id` do `Input`, e confere que o
 * `<label>` da tela é mesmo o dono do `for`. Sabotagem: tire o `htmlFor` (ou o
 * `id`) de qualquer um dos quatro que o teste reprova de novo.
 *
 * (jsdom não repassa o clique do `<label>` ao campo — o foco por clique é
 * comportamento de navegador, não do DOM — por isso o vínculo é provado pelo
 * emparelhamento `for`/`id` que o navegador usa para isso.)
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));

import { AuditClient } from "@/app/app/audit/_client";

const RESPOSTA_VAZIA = { data: [], meta: { cursor: null, has_more: false } };

const FILTROS = [
  { rotulo: "Ação contém", id: "auditoria_acao" },
  { rotulo: "Tipo de recurso", id: "auditoria_tipo_recurso" },
  { rotulo: "De", id: "auditoria_de" },
  { rotulo: "Até", id: "auditoria_ate" },
];

function abrirAuditoria() {
  api.get.mockResolvedValue(RESPOSTA_VAZIA);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AuditClient />
    </QueryClientProvider>,
  );
}

describe("Auditoria: os rótulos dos filtros apontam para o campo", () => {
  it.each(FILTROS.map(({ rotulo }) => rotulo))(
    'o campo "%s" é anunciado pelo próprio rótulo',
    (rotulo) => {
      abrirAuditoria();
      expect(screen.getByLabelText(rotulo)).toBeInstanceOf(HTMLInputElement);
    },
  );

  it.each(FILTROS)(
    'o rótulo de "$rotulo" é um <label for> que aponta para o campo "$id"',
    ({ rotulo, id }) => {
      const { container } = abrirAuditoria();
      const rotuloNoDom = container.querySelector(`label[for="${id}"]`);
      expect(rotuloNoDom).toHaveTextContent(rotulo);
      expect(screen.getByLabelText(rotulo)).toHaveAttribute("id", id);
    },
  );
});
