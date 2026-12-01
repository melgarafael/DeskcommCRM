/**
 * PROVEDOR PERSONALIZADO: "Este modelo enxerga imagens" (#5523).
 *
 * ═══ O defeito medido pela issue ═══════════════════════════════════════════════
 *
 * Com `provider = custom` apontando para um gateway próprio, TODA foto recebida
 * virava "[o cliente enviou uma mídia que não consegui interpretar]". O motor
 * trata `custom` como roteador (`lib/agent-engine/edge/llm/capabilities.ts:37`)
 * e não adivinha capacidade pelo nome do modelo; num roteador quem decide é
 * `ai_models.supports_vision` (`lib/ai/pontos/capacidade-em-vigor.ts`). Um
 * modelo de gateway próprio nunca tem linha no catálogo, e não havia NENHUM
 * escritor dessa linha na tela — só o ajuste à mão no banco que a issue relata.
 *
 * ═══ Os cinco casos ═══════════════════════════════════════════════════════════
 *
 *  (a) POST grava `source: "manual"` e `supports_vision: true` no par
 *      (provider, model_id) — e o GET, que é o que a tela desenha, passa a
 *      devolver `supports_vision: true` para o par gravado;
 *  (b) POST recusa provedor diferente de `custom` — nos demais a capacidade
 *      vem do catálogo sincronizado, e aceitar a marca aqui criaria a segunda
 *      verdade que o #524 consertou;
 *  (c) POST recusa modelo que não está configurado no provedor personalizado —
 *      `ai_models` é GLOBAL, então um id inventado valeria para todas as
 *      empresas da instalação;
 *  (d) `enxergaImagem({provider:"custom", modelId, doCatalogo:true})` devolve
 *      `true`: a linha manual liga a foto SEM tocar no motor;
 *  (e) com `doCatalogo` false/ausente continua `false` — o comportamento de
 *      antes da linha existir não muda.
 *
 * O banco é um dublê de estado: o upsert do POST grava a linha que o GET lê
 * depois. É o roundtrip que a tela faz, não duas asserções soltas.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { enxergaImagem } from "@/lib/ai/pontos/capacidade-em-vigor";

const ORG = "11111111-1111-4111-8111-111111111111";
const MODELO = "deskcomm-crm";

const banco = vi.hoisted(() => ({
  modelos: [] as Array<Record<string, unknown>>,
  bindings: [] as Array<Record<string, unknown>>,
  credenciais: [] as Array<Record<string, unknown>>,
  organizacao: { settings: {} } as Record<string, unknown> | null,
  upserts: [] as Array<{ tabela: string; valores: Record<string, unknown>; opcoes: unknown }>,
}));

function linhasDe(tabela: string): Array<Record<string, unknown>> {
  if (tabela === "ai_models") return banco.modelos;
  if (tabela === "ai_purpose_bindings") return banco.bindings;
  if (tabela === "ai_provider_credentials") return banco.credenciais;
  if (tabela === "organizations") return banco.organizacao === null ? [] : [banco.organizacao];
  return [];
}

/**
 * Um `from()` falso que entende o que a rota usa: filtros de igualdade (e
 * `is(null)`), lista por `await`/`then`, `maybeSingle()` e o `upsert()` do
 * POST. Tabela fora das quatro do caso (módulos, agentes) devolve vazio.
 */
interface ConsultaFalsa {
  select(...colunas: string[]): ConsultaFalsa;
  eq(coluna: string, valor: unknown): ConsultaFalsa;
  is(coluna: string, valor: unknown): ConsultaFalsa;
  not(...args: unknown[]): ConsultaFalsa;
  in(...args: unknown[]): ConsultaFalsa;
  order(...args: unknown[]): ConsultaFalsa;
  limit(...args: unknown[]): ConsultaFalsa;
  maybeSingle(): Promise<{ data: unknown; error: null }>;
  single(): Promise<{ data: unknown; error: null }>;
  then(ok: (valor: unknown) => unknown, erro: (erro: unknown) => unknown): Promise<unknown>;
  upsert(valores: Record<string, unknown>, opcoes?: unknown): ConsultaFalsa;
}

function clienteDeBanco() {
  return {
    from(tabela: string): ConsultaFalsa {
      const filtros: Array<[string, unknown]> = [];
      const aplicar = () =>
        linhasDe(tabela).filter((linha) =>
          filtros.every(([coluna, valor]) =>
            valor === null ? (linha[coluna] ?? null) === null : linha[coluna] === valor,
          ),
        );

      const consulta: ConsultaFalsa = {
        select: () => consulta,
        eq: (coluna, valor) => {
          filtros.push([coluna, valor]);
          return consulta;
        },
        is: (coluna, valor) => {
          filtros.push([coluna, valor]);
          return consulta;
        },
        not: () => consulta,
        in: () => consulta,
        order: () => consulta,
        limit: () => consulta,
        maybeSingle: async () => ({ data: aplicar()[0] ?? null, error: null }),
        single: async () => ({ data: aplicar()[0] ?? null, error: null }),
        then: (ok, erro) => Promise.resolve({ data: aplicar(), error: null }).then(ok, erro),
        upsert: (valores, opcoes) => {
          banco.upserts.push({ tabela, valores, opcoes });
          if (tabela === "ai_models") {
            const existente = banco.modelos.find(
              (m) => m.provider === valores.provider && m.model_id === valores.model_id,
            );
            if (existente) Object.assign(existente, valores);
            else banco.modelos.push({ id: `modelo-${banco.modelos.length + 1}`, ...valores });
          }
          return consulta;
        },
      };
      return consulta;
    },
  };
}

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => clienteDeBanco()) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => clienteDeBanco() }));

import { GET, POST } from "@/app/api/v1/ai/providers/route";

function pedido(corpo: Record<string, unknown>): NextRequest {
  return new NextRequest("http://localhost/api/v1/ai/providers", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(corpo),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  banco.modelos = [];
  banco.bindings = [];
  banco.credenciais = [];
  banco.organizacao = { settings: {} };
  banco.upserts = [];
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "actor", idioma: "pt-BR" },
    org: { orgId: ORG, role: "admin" },
  } as unknown as Awaited<ReturnType<typeof requireRole>>);
});

describe("POST /api/v1/ai/providers — o modelo do provedor personalizado enxerga imagens", () => {
  it("(a) grava source manual e supports_vision no par, e o GET devolve a capacidade", async () => {
    // O modelo está configurado porque a organização o escolheu num ponto —
    // exatamente o caminho que a tela oferece (o PUT grava o binding).
    banco.bindings = [
      { organization_id: ORG, purpose: "agent_turn", provider: "custom", model_id: MODELO },
    ];

    const res = await POST(pedido({ provider: "custom", model_id: MODELO, supports_vision: true }));
    expect(res.status).toBe(200);

    expect(banco.upserts).toHaveLength(1);
    const { tabela, valores, opcoes } = banco.upserts[0]!;
    expect(tabela).toBe("ai_models");
    expect(valores).toMatchObject({
      provider: "custom",
      model_id: MODELO,
      display_name: MODELO,
      supports_vision: true,
      // A linha é do OPERADOR: sobrevive à sincronização, que só mexe nas
      // linhas da própria origem.
      source: "manual",
    });
    expect(opcoes).toEqual({ onConflict: "provider,model_id" });

    // O GET é a lista que a tela desenha: a linha manual tem de virar
    // supports_vision=true aqui, pelo MESMO `enxergaImagem` do motor.
    const leitura = await GET();
    expect(leitura.status).toBe(200);
    const corpo = (await leitura.json()) as {
      data: { modelos: Array<{ provider: string; model_id: string; supports_vision: boolean }> };
    };
    expect(
      corpo.data.modelos.find((m) => m.provider === "custom" && m.model_id === MODELO),
    ).toMatchObject({ supports_vision: true });
  });

  it("(b) recusa provedor diferente de custom — a capacidade dos demais vem do catálogo", async () => {
    banco.bindings = [
      { organization_id: ORG, purpose: "agent_turn", provider: "anthropic", model_id: "claude-sonnet" },
    ];

    const res = await POST(
      pedido({ provider: "anthropic", model_id: "claude-sonnet", supports_vision: true }),
    );

    expect(res.status).toBe(422);
    const corpo = (await res.json()) as { error: { code: string; message: string } };
    expect(corpo.error.code).toBe("provedor_sem_capacidade_manual");
    expect(corpo.error.message).toMatch(/personalizado/);
    expect(banco.upserts, "nada deveria ser gravado").toHaveLength(0);
  });

  it("(c) recusa modelo que não está configurado no provedor personalizado", async () => {
    // Nenhum ponto, nenhum padrão, nenhuma credencial e nenhuma linha no
    // catálogo: o id não existe em lugar nenhum desta instalação.
    const res = await POST(
      pedido({ provider: "custom", model_id: "modelo-inventado", supports_vision: true }),
    );

    expect(res.status).toBe(422);
    const corpo = (await res.json()) as { error: { code: string; message: string } };
    expect(corpo.error.code).toBe("modelo_nao_configurado");
    expect(corpo.error.message).toMatch(/modelo-inventado/);
    expect(banco.upserts, "nada deveria ser gravado").toHaveLength(0);
  });
});

describe("enxergaImagem — a linha manual liga a foto sem tocar no motor", () => {
  it("(d) com o catálogo dizendo que enxerga, o par custom+modelo devolve true", () => {
    // `custom` é roteador: no motor, quem responde é `ai_models`, não o
    // prefixo do nome. É esta asserção que prova que a linha gravada pela rota
    // liga a leitura da imagem SEM uma linha nova em `capabilities.ts`.
    expect(enxergaImagem({ provider: "custom", modelId: MODELO, doCatalogo: true })).toBe(true);
  });

  it("(e) sem linha no catálogo (false/ausente) continua false — sem regressão", () => {
    expect(enxergaImagem({ provider: "custom", modelId: MODELO, doCatalogo: false })).toBe(false);
    expect(enxergaImagem({ provider: "custom", modelId: MODELO })).toBe(false);
    expect(enxergaImagem({ provider: "custom", modelId: MODELO, doCatalogo: null })).toBe(false);
  });
});
