/**
 * A ESCOLHA DE IDENTIFICADORES POR ETAPA NA TELA (#5391, fatia 5).
 *
 * ─── O que a fatia 3 deixou pronto, e o que este arquivo cobra ──────────────
 *
 * A configuração já existe no banco (`identificadores` e
 * `identificadores_exigidos`), a leitura já a devolve para a tela
 * (`lib/conversoes/regras-meta.ts` e `regras-google.ts`) e as duas server
 * actions já aceitam as chaves. Faltava a SUPERFÍCIE: nenhum componente lia
 * `identificadores`, então a escolha só existia por API — e o pedido da issue
 * #5391 é que a empresa escolha, etapa por etapa, o que vai no envio e qual é
 * o mínimo para o evento sair.
 *
 * ─── Por que teste de TELA, e não só de módulo ──────────────────────────────
 *
 * As três decisões perigosas deste formulário não são funções puras:
 *
 *   1. **desligado/ausente = o payload de hoje.** Se a tela mandar uma lista
 *      mais pobre que o padrão, a regra que sempre funcionou passa a mandar
 *      menos — e o evento sai com 200, sem erro. O caso (a) mede o que a
 *      action RECEBE, não o que o módulo calcula.
 *   2. **o mínimo tem de ser subconjunto do escolhido.** Marcar "exigir" num
 *      dado que a etapa não envia é uma regra impossível: o evento nunca leva
 *      o dado e nunca sai. O caso (c) monta essa combinação (linha gravada por
 *      versão futura/UPDATE manual) e exige RECUSA na tela, não um 500 da
 *      action.
 *   3. **etapa de um provedor não vaza para o outro.** `fbc`/`fbp`/`db` não
 *      existem no Google; `fn`/`ln` a integração do Google não envia (o
 *      `UserIdentifier` dela carrega um campo só). O caso (d) mede que a tela
 *      do Google não oferece nem reenvia o que é da Meta.
 *
 * Roda com: pnpm test:unit tests/unit/conversoes-identificadores-na-tela.test.tsx
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  salvarMeta: vi.fn(),
  salvarGoogle: vi.fn(),
  criarAcao: vi.fn(),
  erro: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    message: vi.fn(),
    error: mock.erro,
  }),
}));
vi.mock("@/app/actions/settings/salvarRegrasDeConversaoMeta", () => ({
  salvarRegrasDeConversaoMeta: mock.salvarMeta,
}));
vi.mock("@/app/actions/settings/salvarRegrasDeConversaoGoogle", () => ({
  salvarRegrasDeConversaoGoogle: mock.salvarGoogle,
}));
vi.mock("@/app/actions/settings/acoesDeConversaoGoogle", () => ({
  criarAcaoDeConversaoGoogle: mock.criarAcao,
}));

import { RegrasDeConversaoGoogle } from "@/app/app/settings/conversoes/_regrasGoogle";
import { RegrasDeConversaoMeta } from "@/app/app/settings/conversoes/_regrasMeta";
import type { EtapaAberta } from "@/app/app/settings/conversoes/_regrasGoogle";
import { identificadoresPadrao } from "@/lib/conversoes/identificadores-da-conversao";
import type { RegraDeConversaoMeta } from "@/lib/conversoes/regras-meta";
import { regraDeConversaoGoogle, regraDeConversaoMeta } from "@/tests/helpers/regra-de-conversao";

const ETAPA: EtapaAberta = {
  id: "et1",
  nome: "Orçamento enviado",
  funil: "Comercial",
  primeira: false,
};

const regraMeta = (parcial: Partial<RegraDeConversaoMeta> = {}): RegraDeConversaoMeta =>
  regraDeConversaoMeta({
    id: "r1",
    stageId: ETAPA.id,
    metaEvent: "InitiateCheckout",
    ...parcial,
  });

function abrirMeta(regras: RegraDeConversaoMeta[] = [regraMeta()]) {
  return render(
    <RegrasDeConversaoMeta etapas={[ETAPA]} regras={regras} idioma="pt-BR" conexaoDireta />,
  );
}

function abrirGoogle(
  regras = [regraDeConversaoGoogle({ id: "g1", stageId: ETAPA.id, googleActionId: "123456" })],
) {
  return render(
    <RegrasDeConversaoGoogle
      etapas={[ETAPA]}
      regras={regras}
      idioma="pt-BR"
      podeCriarAcao
      contaPadraoId="1111111111"
      contaPadraoMcc={null}
    />,
  );
}

const salvar = () => fireEvent.click(screen.getByRole("button", { name: "Salvar regras" }));

/** O primeiro argumento da action: a lista de etapas que a tela mandou. */
async function payloadMeta() {
  await waitFor(() => expect(mock.salvarMeta).toHaveBeenCalled());
  return mock.salvarMeta.mock.calls[0]![0] as Array<Record<string, unknown>>;
}

async function payloadGoogle() {
  await waitFor(() => expect(mock.salvarGoogle).toHaveBeenCalled());
  return mock.salvarGoogle.mock.calls[0]![0] as Array<Record<string, unknown>>;
}

const enviar = (idBase: string, valor: string) => screen.getByTestId(`enviar-${idBase}-${valor}`);
const exigir = (idBase: string, valor: string) => screen.getByTestId(`exigir-${idBase}-${valor}`);

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  mock.salvarMeta.mockResolvedValue({ ok: true });
  mock.salvarGoogle.mockResolvedValue({ ok: true });
});

describe("(a) desligado/ausente continua sendo o payload de hoje", () => {
  it("⭐ etapa intocada manda o padrão da plataforma e nenhum mínimo", async () => {
    abrirMeta();
    // Não vacuidade: a tela é a das regras da Meta e a etapa está ligada.
    expect(screen.getByTestId("regras-meta-por-etapa")).toBeInTheDocument();
    expect(screen.getByTestId("enviar-meta-et1-ph")).toBeChecked();

    salvar();
    const [primeira] = await payloadMeta();
    expect(primeira?.identificadores).toEqual(identificadoresPadrao("meta"));
    expect(primeira?.identificadores_exigidos).toEqual([]);
  });

  it("a tela diz, na etapa intocada, que nada muda até a pessoa marcar mais", () => {
    abrirMeta();
    const aviso = screen.getByTestId("hoje-meta-et1");
    expect(aviso.textContent ?? "").toMatch(/como hoje/i);
  });
});

describe("(b) a escolha por etapa chega à action", () => {
  it("⭐ marcar e-mail acrescenta `em` à lista enviada", async () => {
    abrirMeta();
    fireEvent.click(enviar("meta-et1", "em"));
    expect(enviar("meta-et1", "em")).toBeChecked();

    salvar();
    const [primeira] = await payloadMeta();
    expect(primeira?.identificadores).toContain("em");
    // E o que já saía continua saindo: acrescentar não remove.
    expect(primeira?.identificadores).toContain("ph");
  });

  it("⭐ marcar o mínimo manda `identificadores_exigidos` com o mesmo dado", async () => {
    abrirMeta();
    fireEvent.click(enviar("meta-et1", "em"));
    fireEvent.click(exigir("meta-et1", "em"));
    expect(exigir("meta-et1", "em")).toBeChecked();

    salvar();
    const [primeira] = await payloadMeta();
    expect(primeira?.identificadores_exigidos).toEqual(["em"]);
  });

  it("desmarcar um dado exigido o tira também do mínimo — não fica exigência órfã", async () => {
    abrirMeta();
    fireEvent.click(enviar("meta-et1", "em"));
    fireEvent.click(exigir("meta-et1", "em"));
    fireEvent.click(enviar("meta-et1", "em"));
    expect(exigir("meta-et1", "em")).toBeDisabled();

    salvar();
    const [primeira] = await payloadMeta();
    expect(primeira?.identificadores).not.toContain("em");
    expect(primeira?.identificadores_exigidos).toEqual([]);
  });

  it("não dá para exigir o que a etapa não envia: a caixa fica travada", () => {
    abrirMeta();
    expect(exigir("meta-et1", "em")).toBeDisabled();
  });

  it("⭐ o país pode ser enviado, mas Exigir fica travado com o motivo ao lado", () => {
    abrirMeta();
    fireEvent.click(enviar("meta-et1", "country"));
    expect(enviar("meta-et1", "country")).toBeChecked();
    expect(exigir("meta-et1", "country")).toBeDisabled();
    expect(exigir("meta-et1", "country").getAttribute("title") ?? "").toMatch(/país do contato/);
  });

  it("exigência de país já gravada continua desmarcável", async () => {
    abrirMeta([
      regraMeta({ identificadores: ["ph", "country"], identificadoresExigidos: ["country"] }),
    ]);
    expect(exigir("meta-et1", "country")).toBeEnabled();
    fireEvent.click(exigir("meta-et1", "country"));
    expect(exigir("meta-et1", "country")).toBeDisabled();

    salvar();
    const [primeira] = await payloadMeta();
    expect(primeira?.identificadores_exigidos).toEqual([]);
  });
});

describe("(c) mínimo fora do escolhido é recusado na tela", () => {
  /**
   * Uma combinação que a action recusaria e o banco também (CHECK `<@`): o
   * exigido `em` numa etapa que só envia `ph`. Ela não nasce da tela; nasce de
   * versão futura ou de UPDATE manual. A tela não pode mandar assim mesmo.
   */
  const invalida: RegraDeConversaoMeta = {
    ...regraMeta(),
    identificadores: ["ph"],
    identificadoresExigidos: ["em"],
  };

  it("⭐ recusa o envio, avisa na etapa e não chama a action", () => {
    abrirMeta([invalida]);
    salvar();

    expect(
      mock.salvarMeta,
      "mandou para a action uma combinação impossível",
    ).not.toHaveBeenCalled();
    expect(mock.erro).toHaveBeenCalled();
    const aviso = screen.getByTestId("aviso-dados-meta-et1");
    expect(aviso).toHaveAttribute("role", "alert");
    expect(aviso.textContent ?? "").toMatch(/exig/i);
  });
});

describe("(d) etapa de outro provedor não vaza configuração", () => {
  it("⭐ a tela do Google não oferece nem reenvia identificador que só a Meta envia", async () => {
    abrirGoogle([
      regraDeConversaoGoogle({
        id: "g1",
        stageId: ETAPA.id,
        googleActionId: "123456",
        identificadores: ["ph", "em", "fn"],
      }),
    ]);

    // A integração do Google manda telefone e e-mail; nome não sai.
    expect(screen.getByTestId("enviar-google-g1-ph")).toBeInTheDocument();
    expect(screen.getByTestId("enviar-google-g1-em")).toBeInTheDocument();
    expect(screen.queryByTestId("enviar-google-g1-fn")).toBeNull();
    expect(screen.queryByTestId("enviar-google-g1-fbc")).toBeNull();

    salvar();
    const [primeira] = await payloadGoogle();
    expect(primeira?.identificadores).toEqual(["ph", "em"]);
    expect(primeira?.identificadores).not.toContain("fn");
  });

  it("a regra pausada também mostra a escolha, para preparar antes de ligar", () => {
    abrirGoogle([
      regraDeConversaoGoogle({ id: "g1", stageId: ETAPA.id, googleActionId: "123456", enabled: false }),
    ]);
    expect(screen.getByTestId("dados-google-g1")).toBeInTheDocument();
    expect(screen.getByTestId("enviar-google-g1-em")).toBeInTheDocument();
  });

  it("a tela da Meta não oferece o que não existe lá", () => {
    abrirMeta();
    expect(screen.getByTestId("enviar-meta-et1-fbc")).toBeInTheDocument();
    expect(screen.getByTestId("enviar-meta-et1-db")).toBeInTheDocument();
  });
});

it("explains which contact fields Meta receives and requires in English", () => {
  render(<RegrasDeConversaoMeta etapas={[ETAPA]} regras={[regraMeta()]} idioma="en" conexaoDireta />);

  const fields = screen.getByTestId("dados-meta-et1");
  expect(fields).toHaveTextContent("Contact data sent at this stage");
  expect(fields).toHaveTextContent("No fields are required");
  expect(enviar("meta-et1", "ph")).toHaveAccessibleName("Send: Contact phone number");
  expect(exigir("meta-et1", "country")).toHaveAttribute("title", expect.stringContaining("country"));
  const city = exigir("meta-et1", "ct");
  expect(city).toHaveAccessibleName("Require: Contact city");
  expect(city).toHaveAttribute("title", "Select Send before requiring this field.");
  fireEvent.click(enviar("meta-et1", "ct"));
  expect(city).toBeEnabled();
  fireEvent.click(city);
  expect(city).toBeChecked();
});
