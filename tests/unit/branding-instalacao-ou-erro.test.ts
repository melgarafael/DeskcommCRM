// @vitest-environment node
/**
 * `marcaDaInstalacaoOuErro()` — a leitura da marca com a falha VISÍVEL.
 *
 * `marcaDaInstalacao()` devolve `null` quando o banco não fala, e o resolvedor
 * cai no `.env`: certo para pintar a tela, errado para quem decide por falha
 * fechada. O canal de recados esconde oportunidade de instalação com marca
 * própria; com `null`, uma marca ILEGÍVEL pareceria "a do produto" e a
 * oportunidade apareceria. Este arquivo prende a diferença entre as duas
 * leituras — e que a de falha visível também nunca lança.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Resposta = {
  data: Record<string, unknown> | null;
  error: { code: string; message: string } | null;
};

const banco = vi.hoisted(() => ({
  resposta: { data: null, error: null } as Resposta,
  /** Quando há, a N-ésima leitura responde `fila[N]` (e as seguintes, `resposta`). */
  fila: [] as Resposta[],
  semeadura: { data: null, error: null } as Resposta,
  semeaduras: 0,
  lanca: false,
  leituras: 0,
  // Sem `APP_NAME`/`APP_LOGO_URL`/`APP_ACCENT_HEX`: nada a semear, só a leitura.
  env: {} as { APP_NAME?: string },
}));

vi.mock("@/lib/env", () => ({ env: banco.env }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    if (banco.lanca) throw new Error("sem banco");
    const consulta = {
      abortSignal: (_sinal: AbortSignal) => consulta,
      maybeSingle: async () => {
        banco.leituras += 1;
        return banco.fila.shift() ?? banco.resposta;
      },
    };
    const semeadura = {
      select: () => ({
        maybeSingle: async () => {
          banco.semeaduras += 1;
          return banco.semeadura;
        },
      }),
    };
    return { from: () => ({ select: () => ({ eq: () => consulta }), insert: () => semeadura }) };
  },
}));

import { invalidarMarcaDaInstalacao, marcaDaInstalacao, marcaDaInstalacaoOuErro } from "@/lib/branding/instalacao";

const LINHA = {
  app_name: "Acme CRM",
  logo_url: null,
  logo_path: null,
  accent_hex: null,
  show_powered_by: true,
  seeded_from_env: false,
  fallback_at: null,
  fallback_reason: null,
};

beforeEach(() => {
  banco.resposta = { data: null, error: null };
  banco.fila = [];
  banco.semeadura = { data: null, error: null };
  banco.semeaduras = 0;
  banco.lanca = false;
  banco.leituras = 0;
  delete banco.env.APP_NAME;
  invalidarMarcaDaInstalacao();
});

describe("marcaDaInstalacaoOuErro", () => {
  it("devolve a linha que está no banco", async () => {
    banco.resposta = { data: LINHA, error: null };
    await expect(marcaDaInstalacaoOuErro()).resolves.toEqual(LINHA);
  });

  it("sem linha (instalação que nunca configurou marca) → null, que NÃO é erro", async () => {
    await expect(marcaDaInstalacaoOuErro()).resolves.toBeNull();
  });

  it("o banco respondeu com erro → \"erro\", onde `marcaDaInstalacao` devolveria null", async () => {
    banco.resposta = { data: null, error: { code: "42P01", message: "relation does not exist" } };
    await expect(marcaDaInstalacaoOuErro()).resolves.toBe("erro");
    // A mesma falha, pela leitura que pinta a tela: some, e é por isso que a outra existe.
    await expect(marcaDaInstalacao()).resolves.toBeNull();
  });

  it("a leitura que LANÇA (sem banco) também vira \"erro\" — nunca exceção", async () => {
    banco.lanca = true;
    await expect(marcaDaInstalacaoOuErro()).resolves.toBe("erro");
  });

  it("não usa o memo: uma leitura boa guardada não esconde a falha de agora", async () => {
    banco.resposta = { data: LINHA, error: null };
    await marcaDaInstalacao(); // guarda no memo
    banco.resposta = { data: null, error: { code: "PGRST000", message: "fora do ar" } };
    await expect(marcaDaInstalacao()).resolves.toEqual(LINHA); // a tela segue com o memo
    await expect(marcaDaInstalacaoOuErro()).resolves.toBe("erro"); // a decisão fechada, não
    expect(banco.leituras).toBe(2);
  });
});

describe("a releitura depois de perder a corrida da semeadura", () => {
  const CORRIDA_PERDIDA: Resposta = { data: null, error: { code: "23505", message: "duplicate key" } };
  const FORA_DO_AR: Resposta = { data: null, error: { code: "PGRST000", message: "fora do ar" } };

  /** Sem linha na primeira leitura, `.env` com marca: semeia — e outro render semeou antes. */
  function perderACorrida(relida: Resposta) {
    banco.env.APP_NAME = "Acme CRM";
    banco.fila = [{ data: null, error: null }, relida];
    banco.semeadura = CORRIDA_PERDIDA;
  }

  it("a releitura que falha é \"erro\" para quem decide por falha fechada", async () => {
    perderACorrida(FORA_DO_AR);
    await expect(marcaDaInstalacaoOuErro()).resolves.toBe("erro");
    expect(banco.semeaduras).toBe(1);
    expect(banco.leituras).toBe(2);
  });

  it("a mesma falha, para quem pinta a tela, segue sendo null — e não entra no memo", async () => {
    perderACorrida(FORA_DO_AR);
    await expect(marcaDaInstalacao()).resolves.toBeNull();
    // A leitura seguinte vai ao banco de novo: a falha não foi guardada como fato.
    banco.resposta = { data: { ...LINHA, seeded_from_env: true }, error: null };
    await expect(marcaDaInstalacao()).resolves.toMatchObject({ app_name: "Acme CRM" });
    expect(banco.leituras).toBe(3);
  });

  it("controle: a releitura que dá certo devolve a linha que o outro render semeou", async () => {
    const semeada = { ...LINHA, seeded_from_env: true };
    perderACorrida({ data: semeada, error: null });
    await expect(marcaDaInstalacaoOuErro()).resolves.toEqual(semeada);
  });
});
