/**
 * A TELA DO TRAÇO DO TURNO (#3201) — a fatia que faltava.
 *
 * O expurgo e o leitor entraram nos PRs #3516/#3540; o que não existia era
 * quem LÊ o leitor. Estes casos exercitam a tela CONTRA a rota de verdade
 * (`GET /api/v1/ai/turn-traces`), com um banco de mentira que APLICA os
 * filtros: assim o caso de organização cruzada mede o caminho inteiro —
 * banco → recibo → payload → DOM — e não uma promessa no comentário.
 *
 * O que cada caso prova:
 *   • a lista mostra o turno com o desfecho e o resumo das ferramentas;
 *   • o detalhe mostra o rastro ENCADEADO, na ordem em que aconteceu;
 *   • nada de telefone/e-mail chega à tela, mesmo quando a linha do banco os
 *     tem (a tela lê campo a campo, não espalha o objeto);
 *   • a organização da sessão é a única que aparece, e turno fora da janela de
 *     retenção não aparece;
 *   • lista vazia diz POR QUE está vazia;
 *   • a porta da tela é a aba `?tab=traco` de Execuções de IA.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { GET } from "@/app/api/v1/ai/turn-traces/route";
import { ExecucoesDeIa } from "@/app/app/ai/runs/_components/ExecucoesDeIa";
import { TracosDoTurno } from "@/app/app/ai/runs/_components/TracosDoTurno";
import { DICIONARIO } from "@/lib/i18n/dicionario";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { AI_TELEMETRY_RETENTION_DAYS: undefined } }));

/** A aba em vigor — o mesmo dublê de `ExecucoesDeIa.test.tsx`. */
let busca = "";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/app/ai/runs",
  useSearchParams: () => new URLSearchParams(busca),
}));

const ORG_A = "aaaaaaaa-0000-4000-8000-00000000000a";
const ORG_B = "bbbbbbbb-0000-4000-8000-00000000000b";
const TURNO_A1 = "11111111-1111-4111-8111-111111111111";
const TURNO_A2 = "22222222-2222-4222-8222-222222222222";
const TURNO_B = "33333333-3333-4333-8333-333333333333";
const TURNO_VELHO = "44444444-4444-4444-8444-444444444444";
const SKILL = "55555555-5555-4555-8555-555555555555";
const FONTE = "66666666-6666-4666-8666-666666666666";

const AGORA = () => new Date(Date.now() - 3_600_000).toISOString();
const VELHO = () => new Date(Date.now() - 500 * 86_400_000).toISOString();

/**
 * Banco de mentira que APLICA os filtros da consulta. Um dublê que devolve
 * sempre a mesma lista esconderia justamente o defeito que o caso (d) cobra:
 * com ele, apagar o filtro de organização na rota não mudaria nada.
 */
function banco(linhas: Array<Record<string, unknown>>) {
  let atual = [...linhas];
  const organizacoesPedidas: string[] = [];
  const consulta: Record<string, unknown> = {};
  consulta.select = () => consulta;
  consulta.eq = (coluna: string, valor: unknown) => {
    if (coluna === "organization_id") organizacoesPedidas.push(String(valor));
    atual = atual.filter((linha) => linha[coluna] === valor);
    return consulta;
  };
  consulta.gte = (coluna: string, valor: string) => {
    atual = atual.filter((linha) => String(linha[coluna]) >= valor);
    return consulta;
  };
  consulta.lt = (coluna: string, valor: string) => {
    atual = atual.filter((linha) => String(linha[coluna]) < valor);
    return consulta;
  };
  consulta.order = () => consulta;
  consulta.limit = (n: number) => {
    atual = atual.slice(0, n);
    return consulta;
  };
  consulta.then = (resolver: (valor: unknown) => unknown) =>
    Promise.resolve({ data: atual, error: null }).then(resolver);
  return { organizacoesPedidas, client: { from: () => consulta } };
}

function linha(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: TURNO_A1,
    organization_id: ORG_A,
    job_id: "9f1c2b7ad4e84ee1a0c5b6d7e8f90123",
    preview_run_id: null,
    conversation_id: "77777777-7777-4777-8777-777777777777",
    contact_id: "88888888-8888-4888-8888-888888888888",
    agent_id: "99999999-9999-4999-8999-999999999999",
    agent_version_id: "a1a1a1a1-1111-4111-8111-111111111111",
    is_dry_run: false,
    status: "completed",
    abort_reason: null,
    error_code: null,
    error_message: null,
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    messages_sent: 1,
    historico_mensagens: 4,
    tokens_in: 1200,
    tokens_out: 180,
    cost_cents: 12,
    latency_ms: 2400,
    skills: [{ nome: "objecao-de-preco", versao_id: SKILL, gatilho: "tom" }],
    ferramentas: [
      { nome: "crm_get_contact", estado: "ok", erro: null, duracao_ms: 30 },
      { nome: "send_message", estado: "falhou", erro: "internal_error", duracao_ms: 12 },
    ],
    ferramentas_truncadas: false,
    kb_sources: [{ id: FONTE, versao: SKILL, hash: "d".repeat(64), ligada: true }],
    created_at: AGORA(),
    ...over,
  };
}

let pedidos: string[] = [];

/** A tela fala com a ROTA de verdade; o banco é o único dublê do caminho. */
function servirRota() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      pedidos.push(String(url));
      return GET(new NextRequest(`http://localhost${url}`));
    }),
  );
}

beforeEach(() => {
  pedidos = [];
  busca = "";
  vi.clearAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "usuario-da-org-a", idioma: "pt-BR" },
    org: { orgId: ORG_A, role: "manager" },
  } as never);
  servirRota();
});

afterEach(() => vi.unstubAllGlobals());

describe("a tela do traço do turno lê o leitor que já existia", () => {
  it("a lista mostra os turnos com o desfecho e o resumo das ferramentas", async () => {
    vi.mocked(createClient).mockResolvedValue(
      banco([
        linha(),
        linha({
          id: TURNO_A2,
          job_id: "ab12cd34ef5678901234567890abcdef",
          status: "aborted",
          abort_reason: "handoff_tool",
          ferramentas: [],
          kb_sources: [],
          skills: [],
        }),
      ]).client as never,
    );

    render(<TracosDoTurno />);

    const primeiro = await screen.findByTestId(`traco-${TURNO_A1}`);
    expect(primeiro).toHaveTextContent("9f1c2b7a");
    expect(primeiro).toHaveTextContent("completo");
    expect(primeiro).toHaveTextContent("2 ferramentas");
    expect(primeiro).toHaveTextContent("1 falhou");
    expect(primeiro).toHaveTextContent("anthropic · claude-sonnet-4-6");

    const segundo = await screen.findByTestId(`traco-${TURNO_A2}`);
    expect(segundo).toHaveTextContent("adiado");

    // A tela pede ao leitor só a janela — nunca `organization_id` no query:
    // a organização vem do portão, não do cliente.
    expect(pedidos).toEqual(["/api/v1/ai/turn-traces?limite=50"]);
  });

  it("com uma ferramenta só, o resumo fala no singular (#6251)", async () => {
    // O resumo era montado por concatenação e escrevia «1 ferramentas» / «1 tools».
    vi.mocked(createClient).mockResolvedValue(
      banco([
        linha({
          ferramentas: [
            { nome: "send_message", estado: "falhou", erro: "internal_error", duracao_ms: 12 },
          ],
        }),
        linha({
          id: TURNO_A2,
          job_id: "ab12cd34ef5678901234567890abcdef",
          ferramentas: [
            { nome: "crm_get_contact", estado: "bloqueada", erro: null, duracao_ms: 0 },
          ],
        }),
      ]).client as never,
    );

    render(<TracosDoTurno />);

    const primeiro = await screen.findByTestId(`traco-${TURNO_A1}`);
    expect(primeiro).toHaveTextContent("1 ferramenta ·");
    expect(primeiro).toHaveTextContent("1 falhou");
    expect(primeiro).not.toHaveTextContent("1 ferramentas");
    expect(primeiro).not.toHaveTextContent("1 falharam");

    const segundo = await screen.findByTestId(`traco-${TURNO_A2}`);
    expect(segundo).toHaveTextContent("1 bloqueada");
    expect(segundo).not.toHaveTextContent("1 bloqueadas");
  });

  it("o detalhe mostra o rastro encadeado, na ordem em que aconteceu", async () => {
    vi.mocked(createClient).mockResolvedValue(banco([linha()]).client as never);

    render(<TracosDoTurno />);
    fireEvent.click(await screen.findByTestId(`abrir-rastro-${TURNO_A1}`));

    const detalhe = await screen.findByTestId(`detalhe-${TURNO_A1}`);
    const passos = detalhe.querySelectorAll("li");
    // ferramenta 1 → ferramenta 2 → habilidade → fonte
    expect(passos).toHaveLength(4);

    expect(passos[0]).toHaveTextContent("1.");
    expect(passos[0]).toHaveTextContent("crm_get_contact");
    expect(passos[0]).toHaveTextContent("deu certo");
    expect(passos[0]).toHaveTextContent("30 ms");

    expect(passos[1]).toHaveTextContent("send_message");
    expect(passos[1]).toHaveTextContent("falhou");
    expect(passos[1]).toHaveTextContent("internal_error");
    expect(passos[1]).toHaveTextContent("12 ms");

    expect(passos[2]).toHaveTextContent("habilidade carregada");
    expect(passos[2]).toHaveTextContent("55555555");

    expect(passos[3]).toHaveTextContent("fonte de conhecimento ligada ao agente");
    expect(passos[3]).toHaveTextContent("66666666");
    expect(passos[3]).toHaveTextContent("dddddddddddd");

    expect(detalhe).toHaveTextContent("Desfecho: completo");
  });

  it("turno sem ferramenta ainda mostra as habilidades e as fontes", async () => {
    // A resposta simples é o turno mais comum: nenhuma ferramenta, mas a
    // habilidade e a fonte ligada são gravadas mesmo assim.
    vi.mocked(createClient).mockResolvedValue(
      banco([linha({ ferramentas: [] })]).client as never,
    );

    render(<TracosDoTurno />);
    fireEvent.click(await screen.findByTestId(`abrir-rastro-${TURNO_A1}`));

    const detalhe = await screen.findByTestId(`detalhe-${TURNO_A1}`);
    expect(screen.getByTestId("sem-ferramenta")).toHaveTextContent(
      "Este turno não chamou nenhuma ferramenta.",
    );
    const passos = detalhe.querySelectorAll("li");
    expect(passos).toHaveLength(2);
    expect(passos[0]).toHaveTextContent("habilidade carregada");
    expect(passos[1]).toHaveTextContent("fonte de conhecimento ligada ao agente");
  });

  it("no teto de 50 turnos a lista avisa que está cortada", async () => {
    const muitos = Array.from({ length: 50 }, (_, i) =>
      linha({
        id: `${String(i).padStart(8, "0")}-1111-4111-8111-111111111111`,
        job_id: `${String(i).padStart(8, "0")}aaaaaaaaaaaaaaaaaaaaaaaa`,
      }),
    );
    vi.mocked(createClient).mockResolvedValue(banco(muitos).client as never);

    render(<TracosDoTurno />);
    expect(await screen.findByTestId("tracos-cortados")).toHaveTextContent(
      "Mostrando os 50 turnos mais recentes desta janela.",
    );
  });

  it("abaixo do teto a lista não fala em corte", async () => {
    vi.mocked(createClient).mockResolvedValue(banco([linha()]).client as never);

    render(<TracosDoTurno />);
    await screen.findByTestId(`traco-${TURNO_A1}`);
    expect(screen.queryByTestId("tracos-cortados")).toBeNull();
  });

  it("não renderiza telefone, e-mail nem texto de conversa que estejam na linha", async () => {
    // A linha do banco carrega PII de propósito — inclusive em campos que o
    // recibo descarta (`error_message`) e em chaves que a tela nem conhece.
    // Se a tela espalhasse o objeto, o telefone apareceria.
    vi.mocked(createClient).mockResolvedValue(
      banco([
        linha({
          error_message: "Falha ao enviar para +55 11 98888-7777 / cliente@example.test",
          telefone: "+55 11 98888-7777",
          email: "cliente@example.test",
          contato: { nome: "Fulana de Tal", telefone: "+55 11 98888-7777" },
        }),
      ]).client as never,
    );

    render(<TracosDoTurno />);
    await screen.findByTestId(`traco-${TURNO_A1}`);
    fireEvent.click(screen.getByTestId(`abrir-rastro-${TURNO_A1}`));
    await screen.findByTestId(`detalhe-${TURNO_A1}`);

    const texto = document.body.textContent ?? "";
    for (const proibido of [
      "98888-7777",
      "cliente@example.test",
      "+55",
      "Fulana de Tal",
      "Falha ao enviar",
    ]) {
      expect(texto).not.toContain(proibido);
    }
    // O identificador do turno é o `job_id`, não o contato.
    expect(texto).toContain("9f1c2b7a");
  });

  it("a organização da sessão é a única que aparece", async () => {
    const db = banco([
      linha(),
      linha({
        id: TURNO_B,
        organization_id: ORG_B,
        job_id: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
        status: "failed",
      }),
    ]);
    vi.mocked(createClient).mockResolvedValue(db.client as never);

    render(<TracosDoTurno />);
    await screen.findByTestId(`traco-${TURNO_A1}`);

    // O dublê aplica o filtro: sem o `.eq("organization_id", …)` na rota, o
    // traço da outra organização entraria nesta lista.
    expect(screen.queryByTestId(`traco-${TURNO_B}`)).toBeNull();
    expect(document.body.textContent ?? "").not.toContain("eeeeeeee");
    expect(db.organizacoesPedidas).toEqual([ORG_A]);
  });

  it("traço fora da janela de retenção não aparece", async () => {
    vi.mocked(createClient).mockResolvedValue(
      banco([
        linha(),
        linha({
          id: TURNO_VELHO,
          job_id: "cccccccccccccccccccccccccccccccc",
          created_at: VELHO(),
        }),
      ]).client as never,
    );

    render(<TracosDoTurno />);
    await screen.findByTestId(`traco-${TURNO_A1}`);

    expect(screen.queryByTestId(`traco-${TURNO_VELHO}`)).toBeNull();
    expect(document.body.textContent ?? "").not.toContain("cccccccc");
  });

  it("lista vazia diz que está vazia, em vez de ficar em branco", async () => {
    vi.mocked(createClient).mockResolvedValue(banco([]).client as never);

    render(<TracosDoTurno />);

    const vazio = await screen.findByTestId("tracos-vazios");
    expect(vazio).toHaveTextContent("Nenhum turno nesta janela.");
  });

  it("a aba ?tab=traco é a porta da tela dentro de Execuções de IA", async () => {
    busca = "tab=traco";
    vi.mocked(createClient).mockResolvedValue(banco([linha()]).client as never);

    render(<ExecucoesDeIa />);

    await screen.findByTestId("tracos-do-turno");
    // A navegação leva às outras duas telas e marca esta como a atual.
    expect(screen.getByRole("link", { name: "Execuções" })).toHaveAttribute("href", "/app/ai/runs");
    expect(screen.getByRole("link", { name: "Roteamento" })).toHaveAttribute(
      "href",
      "/app/ai/runs?tab=roteamento",
    );
    const atual = screen.getByText("Traço do turno", { selector: "span[aria-current='page']" });
    expect(atual).toBeTruthy();
    await waitFor(() => expect(pedidos).toEqual(["/api/v1/ai/turn-traces?limite=50"]));
  });
});

/**
 * O espanhol da tela nova, chave por chave. O guarda do repositório
 * (`i18n-espanhol-cobre-a-tela`) já cobre o repositório inteiro; esta lista
 * existe para que APAGAR uma tradução desta tela falhe num teste que diz o
 * nome dela, e não num relatório de 2.900 chaves.
 */
describe("as chaves da tela do traço têm espanhol", () => {
  const CHAVES = [
    "Traço do turno",
    "Ver o rastro",
    "Ocultar o rastro",
    "sem identificador",
    "completo",
    "falhou",
    "adiado",
    "desconhecido",
    "prévia",
    "ferramentas",
    "falharam",
    "bloqueadas",
    "bloqueada",
    "deu certo",
    "habilidade carregada",
    "fonte de conhecimento ligada ao agente",
    "ativa",
    "desligada",
    "Mostrando os 50 turnos mais recentes desta janela.",
    "ferramenta não reconhecida",
    "mensagens enviadas",
    "Este turno não chamou nenhuma ferramenta.",
    "A lista de ferramentas foi cortada no limite do traço.",
    "Nenhum turno nesta janela. Assim que o agente atender alguém, o traço aparece aqui.",
    "O período pedido está fora do prazo de retenção: o traço já foi apagado.",
    "Não consegui carregar o traço do turno",
    "O que o agente fez em cada turno, passo a passo: as ferramentas que chamou, as habilidades que carregou, as fontes ligadas e como terminou. Só identificadores técnicos — nenhum telefone, e-mail ou texto de conversa.",
  ];

  it("nenhuma chave literal da tela fica sem tradução", () => {
    for (const chave of CHAVES) {
      expect(DICIONARIO[chave]?.es ?? "").not.toBe("");
    }
  });
});
