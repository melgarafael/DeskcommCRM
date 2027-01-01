import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

/**
 * CUSTO DE IA — o mês de cobrança é o mês da ORGANIZAÇÃO, e o contador não
 * acumula (#5021, itens 1 e 3).
 *
 * ## Os dois defeitos que este arquivo prende
 *
 * (1) `fn_gasto_de_ia_do_mes` cortava o mês com `date_trunc('month', now())`,
 * isto é, no fuso da SESSÃO do Postgres — UTC na instalação de qualquer VPS. No
 * Brasil o mês começa às 21h do último dia: o gasto das 21h às 24h entrava no
 * mês seguinte e o teto era liberado três horas antes. A régua do mês passa a
 * ser o fuso declarado da organização (`organizations.timezone`), a MESMA que o
 * faturamento (#5904) e a agenda já usam, com o padrão do produto
 * (`America/Sao_Paulo`) quando a coluna está vazia ou não é um fuso.
 *
 * (3) `fn_update_budget_consumption` somava `NEW.cost_cents` ao contador
 * materializado `ai_budgets.current_month_consumed_cents` sem olhar a data e
 * sem nunca reiniciar: o número crescia desde a instalação e quem o lia (o
 * painel do dono lia, a saúde por tenant ainda lê como rede) comparava meses de
 * gasto com um teto MENSAL. O contador passa a ser do PERÍODO: a linha guarda o
 * primeiro dia do mês de custo em `current_period_start`, e a primeira chamada
 * de um mês novo REINICIA o número em vez de somar ao do mês anterior — e uma
 * linha de mês passado (backfill, chamada atrasada) não entra na conta.
 *
 * ## O que cada caso mede
 *
 * - A virada: o mês de São Paulo começa 03:00Z; `fn_mes_de_custo` responde
 *   janeiro às 22h de 31/01 (o UTC já diria fevereiro).
 * - `fn_gasto_de_ia_do_mes` com o mesmo instante de referência: o gasto das 22h
 *   de 31/01 conta em JANEIRO, e não em fevereiro.
 * - Contra o relógio de hoje (sem instante forjado): a chamada das 23h do
 *   último dia do mês anterior não entra no mês corrente. É o defeito na sua
 *   forma real — quem lê o número em produção não escolhe a data.
 * - Organização sem fuso (coluna vazia) e com fuso que não existe caem no
 *   padrão do produto, e a conta é a mesma de São Paulo.
 * - Organização em Tóquio não herda o fuso do servidor.
 * - Contador: igual à régua depois de várias chamadas, imune a linha de mês
 *   passado, e REINICIADO (não somado) na primeira chamada do mês novo. Lido
 *   três vezes seguidas devolve o mesmo número.
 *
 * Valores distintos de propósito (1700, 400, 300, 100, 250, 10): soma errada
 * não coincide com soma certa, e o vermelho diz qual linha foi para o mês
 * errado.
 */

const ORG_SP = "9710a000-0000-4000-8000-000000000001";
const ORG_SEM_FUSO = "9710a000-0000-4000-8000-000000000002";
const ORG_FUSO_ERRADO = "9710a000-0000-4000-8000-000000000003";
const ORG_TOKYO = "9710a000-0000-4000-8000-000000000004";
const ORG_HOJE = "9710a000-0000-4000-8000-000000000005";
const ORG_CONTADOR = "9710a000-0000-4000-8000-000000000006";

type MesDeCusto = { inicio: string; dia: string; fuso: string };

/** O mês de custo da organização, ancorado no instante pedido. */
function mesDeCusto(org: string, agora: string): MesDeCusto {
  const out = sql(
    `select to_jsonb(f)::text
       from public.fn_mes_de_custo('${org}'::uuid, '${agora}'::timestamptz) f;`,
  );
  const linha = JSON.parse(lastLine(out)) as MesDeCusto;
  expect(linha, "fn_mes_de_custo não devolveu linha — o instrumento perdeu o alvo").toBeTruthy();
  return linha;
}

/**
 * O primeiro instante do mês corrente em São Paulo, calculado AQUI, sem passar
 * pela função que se está medindo.
 *
 * É de propósito: posicionar as chamadas de teste ao redor da fronteira que a
 * própria função devolve faria o caso passar com qualquer fronteira. São Paulo
 * é UTC−3 o ano inteiro (o Brasil não tem horário de verão desde 2019), então
 * 00:00 do dia 1º é 03:00Z — o `-03:00` abaixo é a hora de parede, e quem
 * resolve o deslocamento é o `Date`.
 */
function inicioDoMesEmSaoPaulo(agora: Date): Date {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(agora);
  const ano = partes.find((p) => p.type === "year")!.value;
  const mes = partes.find((p) => p.type === "month")!.value;
  return new Date(`${ano}-${mes}-01T00:00:00-03:00`);
}

/** O gasto do mês de custo da organização, ancorado (ou não) num instante. */
function gasto(org: string, agora?: string): number {
  const args = agora ? `'${org}'::uuid, '${agora}'::timestamptz` : `'${org}'::uuid`;
  return Number(sql(`select public.fn_gasto_de_ia_do_mes(${args});`));
}

/** Uma chamada de IA com custo, no instante pedido. */
function chamada(org: string, cents: number, quando: string, purpose = "agent_turn"): void {
  sql(`
    insert into public.llm_calls
      (organization_id, purpose, provider, model, input_tokens, output_tokens, cost_cents, latency_ms, created_at)
    values ('${org}'::uuid, '${purpose}', 'anthropic', 'claude-do-invariante', 10, 10, ${cents}, 100, '${quando}'::timestamptz);
  `);
}

function contador(org: string): { consumo: number; periodo: string } {
  const out = sql(`
    select current_month_consumed_cents::text || '|' || current_period_start::text
      from public.ai_budgets where organization_id = '${org}'::uuid;
  `);
  const [consumo, periodo] = lastLine(out).split("|");
  return { consumo: Number(consumo), periodo: periodo ?? "" };
}

beforeAll(() => {
  sql(`
    delete from public.llm_calls where organization_id in
      ('${ORG_SP}', '${ORG_SEM_FUSO}', '${ORG_FUSO_ERRADO}', '${ORG_TOKYO}', '${ORG_HOJE}', '${ORG_CONTADOR}');
    delete from public.ai_budgets where organization_id in
      ('${ORG_SP}', '${ORG_SEM_FUSO}', '${ORG_FUSO_ERRADO}', '${ORG_TOKYO}', '${ORG_HOJE}', '${ORG_CONTADOR}');
    delete from public.organizations where id in
      ('${ORG_SP}', '${ORG_SEM_FUSO}', '${ORG_FUSO_ERRADO}', '${ORG_TOKYO}', '${ORG_HOJE}', '${ORG_CONTADOR}');

    insert into public.organizations (id, slug, legal_name, display_name, timezone) values
      ('${ORG_SP}',          'custo-sp',      'Custo SP',          'Custo SP',          'America/Sao_Paulo'),
      -- "sem fuso": a coluna existe e pode vir vazia do onboarding (e de uma
      -- importação). O padrão do produto é o de São Paulo.
      ('${ORG_SEM_FUSO}',    'custo-sem',     'Custo Sem Fuso',    'Custo Sem Fuso',    ''),
      ('${ORG_FUSO_ERRADO}', 'custo-marte',   'Custo Marte',       'Custo Marte',       'Marte/Olympus'),
      ('${ORG_TOKYO}',       'custo-tokyo',   'Custo Toquio',      'Custo Toquio',      'Asia/Tokyo'),
      ('${ORG_HOJE}',        'custo-hoje',    'Custo Hoje',        'Custo Hoje',        'America/Sao_Paulo'),
      ('${ORG_CONTADOR}',    'custo-contador','Custo Contador',    'Custo Contador',    'America/Sao_Paulo');

    -- 22h de 31/01 em São Paulo = 01:00Z de 01/02. Pelo UTC a chamada é de
    -- FEVEREIRO; pelo dia civil da organização, de JANEIRO.
    insert into public.llm_calls
      (organization_id, purpose, provider, model, input_tokens, output_tokens, cost_cents, latency_ms, created_at)
    values ('${ORG_SP}'::uuid, 'agent_turn', 'anthropic', 'claude-do-invariante', 10, 10, 1700, 100,
            '2026-01-31T22:00:00-03:00'::timestamptz);

    -- Tóquio (UTC+9): 22h de 31/01 é 13:00Z do MESMO dia; 00:30 de 01/02 é
    -- 15:30Z de 31/01 — o UTC jogaria as duas em janeiro.
    insert into public.llm_calls
      (organization_id, purpose, provider, model, input_tokens, output_tokens, cost_cents, latency_ms, created_at)
    values ('${ORG_TOKYO}'::uuid, 'agent_turn', 'anthropic', 'claude-do-invariante', 10, 10, 2100, 100,
            '2026-01-31T22:00:00+09:00'::timestamptz),
           ('${ORG_TOKYO}'::uuid, 'agent_turn', 'anthropic', 'claude-do-invariante', 10, 10, 1300, 100,
            '2026-02-01T00:30:00+09:00'::timestamptz);
  `);
});

describe("#5021 — a virada do mês de custo é a da organização", () => {
  it("o mês de São Paulo começa às 03:00Z, e às 22h de 31/01 ainda é janeiro", () => {
    const janeiro = mesDeCusto(ORG_SP, "2026-01-31T22:00:00-03:00");
    expect(janeiro.fuso).toBe("America/Sao_Paulo");
    expect(janeiro.dia).toBe("2026-01-01");
    expect(new Date(janeiro.inicio).toISOString()).toBe("2026-01-01T03:00:00.000Z");

    // O último instante de janeiro, e o primeiro de fevereiro.
    expect(new Date(mesDeCusto(ORG_SP, "2026-02-01T02:59:59Z").inicio).toISOString()).toBe(
      "2026-01-01T03:00:00.000Z",
    );
    expect(new Date(mesDeCusto(ORG_SP, "2026-02-01T03:00:00Z").inicio).toISOString()).toBe(
      "2026-02-01T03:00:00.000Z",
    );
  });

  it("o gasto das 22h de 31/01 conta em JANEIRO — e não em fevereiro", () => {
    expect(gasto(ORG_SP, "2026-01-31T22:00:00-03:00")).toBe(1700);
    expect(gasto(ORG_SP, "2026-02-01T00:30:00-03:00")).toBe(0);
  });

  it("contra o relógio de hoje: o gasto das 21h–24h de ontem não entra no mês novo", () => {
    // Ancorado no mês que o banco está vivendo, não numa data forjada: é assim
    // que a produção lê. A fronteira vem do relógio e do fuso de São Paulo,
    // calculada fora da função medida.
    const inicio = inicioDoMesEmSaoPaulo(new Date());

    // 23h do último dia do mês anterior (no fuso da organização): NÃO é deste mês.
    chamada(ORG_HOJE, 400, new Date(inicio.getTime() - 60 * 60 * 1000).toISOString());
    // 01:00 do primeiro dia: É deste mês.
    chamada(ORG_HOJE, 300, new Date(inicio.getTime() + 60 * 60 * 1000).toISOString());

    // Com o corte em UTC a das 23h entra na soma: 700 em vez de 300.
    expect(gasto(ORG_HOJE)).toBe(300);
  });

  it("organização sem fuso cai no padrão do produto (America/Sao_Paulo)", () => {
    const semFuso = mesDeCusto(ORG_SEM_FUSO, "2026-01-31T22:00:00-03:00");
    expect(semFuso.fuso).toBe("America/Sao_Paulo");
    expect(new Date(semFuso.inicio).toISOString()).toBe("2026-01-01T03:00:00.000Z");
  });

  it("fuso que não existe cai no padrão do produto, e não derruba a régua", () => {
    const marte = mesDeCusto(ORG_FUSO_ERRADO, "2026-01-31T22:00:00-03:00");
    expect(marte.fuso).toBe("America/Sao_Paulo");
    expect(new Date(marte.inicio).toISOString()).toBe("2026-01-01T03:00:00.000Z");
  });

  it("organização em outro fuso não herda o do servidor", () => {
    // Tóquio é UTC+9: fevereiro começa às 15:00Z de 31/01. O corte em UTC só
    // viraria o mês à meia-noite de 01/02 e jogaria a chamada das 00:30 de 01/02
    // (hora de Tóquio) para dentro de janeiro.
    const janeiro = mesDeCusto(ORG_TOKYO, "2026-01-31T23:30:00+09:00");
    expect(janeiro.fuso).toBe("Asia/Tokyo");
    expect(janeiro.dia).toBe("2026-01-01");
    expect(new Date(janeiro.inicio).toISOString()).toBe("2025-12-31T15:00:00.000Z");

    // A régua é "desde o começo do mês": ancorada em 01/02 00:00 de Tóquio, só a
    // chamada de 01/02 entra (a de 22h de 31/01 fica de fora). Em UTC, a régua
    // de fevereiro começaria quatro horas depois e devolveria 0.
    expect(gasto(ORG_TOKYO, "2026-02-01T00:00:00+09:00")).toBe(1300);
  });
});

describe("#5021 — o contador do orçamento é do período, não da vida da organização", () => {
  it("acompanha a régua, ignora linha de mês passado e REINICIA no mês novo", () => {
    const inicio = inicioDoMesEmSaoPaulo(new Date());
    const dentro = (horas: number) => new Date(inicio.getTime() + horas * 60 * 60 * 1000).toISOString();
    const diaDoPeriodo = inicio.toISOString().slice(0, 10);
    // Pelo fuso da organização, como o produto: `date_trunc(now())` é UTC e, das 21h às 24h do último
    // dia do mês em São Paulo, chamava de "mês passado" o mês corrente dela.
    const mesPassado = inicioDoMesEmSaoPaulo(new Date(inicio.getTime() - 24 * 60 * 60 * 1000)).toISOString().slice(0, 10);

    // Contador "velho": o de uma organização que nunca reiniciou (o estado que o
    // gatilho deixa hoje em qualquer instalação com mais de um mês de uso).
    sql(`
      insert into public.ai_budgets (organization_id, current_month_consumed_cents, current_period_start)
      values ('${ORG_CONTADOR}'::uuid, 900, '${mesPassado}'::date)
      on conflict (organization_id) do update
        set current_month_consumed_cents = 900,
            current_period_start = '${mesPassado}'::date;
    `);

    chamada(ORG_CONTADOR, 100, dentro(1));
    chamada(ORG_CONTADOR, 250, dentro(2));

    // A primeira chamada do mês novo ZERA o acumulado de 900 em vez de somar.
    expect(contador(ORG_CONTADOR)).toEqual({
      consumo: gasto(ORG_CONTADOR),
      periodo: diaDoPeriodo,
    });
    expect(contador(ORG_CONTADOR).consumo).toBe(350);

    // Linha de mês passado (backfill, chamada atrasada) não é gasto DESTE mês.
    chamada(ORG_CONTADOR, 5000, dentro(-2));
    expect(contador(ORG_CONTADOR).consumo).toBe(350);
    expect(gasto(ORG_CONTADOR)).toBe(350);

    // Três leituras seguidas devolvem o MESMO número: ler não infla.
    const tres = [contador(ORG_CONTADOR), contador(ORG_CONTADOR), contador(ORG_CONTADOR)];
    expect(tres).toEqual([
      { consumo: 350, periodo: contador(ORG_CONTADOR).periodo },
      { consumo: 350, periodo: contador(ORG_CONTADOR).periodo },
      { consumo: 350, periodo: contador(ORG_CONTADOR).periodo },
    ]);

    // A virada: uma organização cujo contador ainda é o do mês passado volta a
    // contar do zero na primeira chamada do mês, em vez de carregar o acumulado.
    sql(`
      update public.ai_budgets
         set current_month_consumed_cents = 12345,
             current_period_start = '${mesPassado}'::date
       where organization_id = '${ORG_CONTADOR}'::uuid;
    `);
    chamada(ORG_CONTADOR, 10, dentro(3));
    expect(contador(ORG_CONTADOR).consumo).toBe(10);
  });
});
