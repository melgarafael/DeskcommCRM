import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { AtendimentoForm, type AtendimentoConfig } from "./_form";

/**
 * O TEXTO DOS MODOS DE VISIBILIDADE DIZ O QUE O MODO **NÃO** ESCONDE (#4381).
 *
 * ## O atrito medido
 *
 * Com `visibility_mode = 'own'` ("Só os seus"), o atendente deixa de ver a
 * conversa e o negócio do colega — mas a lista de Contatos continuava inteira,
 * porque `tenant_isolation_contacts_read` recortava por ORGANIZAÇÃO e não olhava
 * o modo. O texto da tela dizia "vê apenas o que foi direcionado a ele", sem
 * dizer que Contatos, empresas e pessoas seguiam visíveis; quem lê conclui que
 * a permissão falhou.
 *
 * ## O que este arquivo prende
 *
 *   1. os três textos, nos dois idiomas que a interface serve (pt-BR e es);
 *   2. a CONTRADIÇÃO: o texto afirma o padrão (Contatos visíveis) e aponta a
 *      OPÇÃO que recorta; a policy de leitura de `contacts` delega a
 *      `fn_contact_scope()`, que lê o MESMO modo e a MESMA chave — texto e
 *      banco não podem divergir sem este teste pedir revisão;
 *   3. o controle positivo: os TÍTULOS e o valor salvo de cada opção não mudam.
 */

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const fetcher = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetcher);
  fetcher.mockReset();
  fetcher.mockResolvedValue({ ok: true, json: async () => ({ data: {} }) });
});

const inicial: AtendimentoConfig = {
  mode: "manual",
  max_retries: 5,
  backoff_seconds: 60,
  visibility_mode: "all",
  esconder_contatos_de_outros_vendedores: false,
  handoff_return_after_minutes: null,
  conversation_stays_with_attendant: false,
  claim_fills_empty_carteira: false,
  distribuir_contato_fornecedor: false,
  manual_reply_silence_minutes: null,
  // #3804 item 3 — o padrão do produto é DESLIGADO (`null`): a conversa fica na
  // fila da Central. Este arquivo mede o texto dos modos de visibilidade, não a
  // entrega ao dono; o valor entra para o fixture ser um `AtendimentoConfig`
  // inteiro, como o `initial` que a rota devolve para uma empresa sem a caixa
  // marcada — e não para afrouxar o tipo.
  destino_do_handoff: null,
};

function renderizar(locale: "pt-BR" | "es") {
  return render(
    createElement(IdiomaProvider, {
      locale,
      children: createElement(AtendimentoForm, { initial: inicial }),
    }),
  );
}

/** O texto que a opção mostra na tela: título + corpo. */
function textoDaOpcao(valor: string): string {
  return screen.getByTestId(`opcao-visibilidade-${valor}`).textContent ?? "";
}

const MODOS_RESTRITIVOS = ["own_and_unassigned", "own"] as const;

describe("#4381 — o texto dos modos diz o que fica de fora E o que continua visível", () => {
  it("em português, as três opções avisam que Contatos, empresas e pessoas continuam visíveis", () => {
    renderizar("pt-BR");

    expect(textoDaOpcao("all")).toContain("Contatos, empresas e pessoas continuam visíveis");
    for (const modo of MODOS_RESTRITIVOS) {
      expect(
        textoDaOpcao(modo),
        `${modo}: o texto tem de dizer que o cadastro de base NÃO é recortado pelo modo`,
      ).toContain("Contatos, empresas e pessoas continuam visíveis");
    }
  });

  it("em português, o que cada modo esconde fica limitado a conversas e negócios", () => {
    renderizar("pt-BR");

    // O modo estrito continua dizendo o que some (conversa e negócio) e o
    // preço de combiná-lo com distribuição manual.
    const estrito = textoDaOpcao("own");
    expect(estrito).toContain("conversas e os negócios direcionados a ele");
    expect(estrito).toContain("nem a fila");
    expect(estrito).toContain("rodízio");
    // #4381 saída 2: Contatos só somem se o admin LIGAR a opção — o texto tem
    // de dizer isso, e não prometer ocultação incondicional.
    expect(estrito).toContain("opção abaixo");
    expect(estrito).toContain("Contatos, empresas e pessoas continuam visíveis");

    // Nos modos amplos nenhum texto promete esconder o cadastro.
    for (const modo of ["all", "own_and_unassigned"] as const) {
      expect(
        textoDaOpcao(modo),
        `${modo}: não pode prometer ocultação de contatos que a policy não faz`,
      ).not.toMatch(/contatos?[^.]{0,40}(não vê|não enxerga|esconde|oculta)/i);
    }
  });

  it("em espanhol, as três opções saem traduzidas e dizem a mesma coisa", () => {
    renderizar("es");

    for (const modo of ["all", ...MODOS_RESTRITIVOS] as const) {
      const texto = textoDaOpcao(modo);
      expect(texto, `${modo} caiu no português por falta de tradução`).toContain(
        "Los contactos, las empresas y las personas siguen visibles",
      );
      expect(texto).not.toContain("continuam visíveis");
    }
  });

  it("a opção do texto casa com a policy: a leitura de contacts passa por fn_contact_scope", () => {
    const pasta = join(__dirname, "..", "..", "..", "..", "supabase", "migrations");
    const comAPolicy = readdirSync(pasta)
      .filter((arquivo) => arquivo.endsWith(".sql"))
      .sort()
      .filter((arquivo) =>
        readFileSync(join(pasta, arquivo), "utf8").includes(
          "create policy tenant_isolation_contacts_read",
        ),
      );
    expect(comAPolicy.length, "nenhuma migration declara a leitura de contacts").toBeGreaterThan(0);

    const ultima = comAPolicy[comAPolicy.length - 1]!;
    const corpo = readFileSync(join(pasta, ultima), "utf8");
    const trecho = corpo.slice(corpo.indexOf("create policy tenant_isolation_contacts_read"));
    const policy = trecho.slice(0, trecho.indexOf(";", trecho.indexOf("for select")) + 1);

    // #4381 saída 2: a policy delega o recorte à função, e é ela que lê o MODO
    // e a OPÇÃO. Se alguém voltar a leitura para org-wide sem tocar no texto
    // (ou o contrário), este teste pede a revisão dos DOIS lados.
    expect(policy, `${ultima}: a leitura de contacts não usa a régua de visibilidade`).toContain(
      "fn_contact_scope",
    );

    const funcao = corpo.slice(corpo.indexOf("create or replace function public.fn_contact_scope"));
    expect(funcao, `${ultima}: a função não olha o visibility_mode`).toContain("visibility_mode");
    expect(funcao, `${ultima}: a função não olha a opção de esconder contatos`).toContain(
      "esconder_contatos_de_outros_vendedores",
    );
    // A opção é opt-in: só o `true` explícito recorta.
    expect(funcao).toContain("'false') = 'true'");
  });

  it("controle positivo: os títulos das opções não mudaram", () => {
    renderizar("pt-BR");
    expect(screen.getByText("Todos veem tudo")).toBeInTheDocument();
    expect(screen.getByText("Os seus, mais os que ainda não têm dono")).toBeInTheDocument();
    expect(screen.getByText("Só os seus")).toBeInTheDocument();
  });

  it("controle positivo: escolher cada opção continua salvando o mesmo valor", async () => {
    renderizar("pt-BR");

    for (const modo of ["own_and_unassigned", "own"] as const) {
      // A rodada ANTERIOR tem de ter TERMINADO antes da próxima interação.
      // `waitFor(fetcher chamado)` espera o PATCH sair, não o salvamento
      // terminar: enquanto ele está em voo, `isPending` desabilita o formulário
      // inteiro e o botão se chama "Salvando…". Medido no CI (runner lento): o
      // segundo clique caía nesse estado e o teste acusava "Unable to find the
      // role button and name Salvar" — o botão estava lá, desabilitado e com o
      // rótulo de salvamento em curso. Esperar o rótulo ocioso não afrouxa
      // nenhuma asserção: o valor salvo continua sendo conferido abaixo.
      await screen.findByRole("button", { name: "Salvar" });
      fetcher.mockClear();
      // A transição do `startTransition` anterior pode ainda estar de pé quando
      // a volta seguinte começa — e aí a tela inteira está `disabled` e o botão
      // lê "Salvando…". Medido em `verify-parte (6)` do CI e reproduzido aqui
      // com um `fetch` de 40 ms: `:150` não achava o botão "Salvar". Esperar o
      // nome voltar é SINCRONIZAR, não afrouxar: o valor salvo de cada modo
      // continua sendo a asserção que importa.
      await screen.findByRole("button", { name: "Salvar" });
      fireEvent.click(screen.getByTestId(`opcao-visibilidade-${modo}`));
      fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
      await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
      const corpo = JSON.parse(fetcher.mock.calls[0]![1].body as string) as Record<
        string,
        unknown
      >;
      expect(corpo.visibility_mode, `${modo} não foi salvo`).toBe(modo);
    }
  });
});
