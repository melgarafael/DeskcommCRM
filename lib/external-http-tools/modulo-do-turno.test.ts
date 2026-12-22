// @vitest-environment node
/**
 * #2486 — a ferramenta externa HTTP é MÓDULO OPCIONAL da instalação,
 * desligado de fábrica (o item 1 do caminho do mantenedor).
 *
 * Com a chave `http_externo` ausente/desligada, a carga do turno não lê o
 * cadastro nem anexa ferramenta nenhuma — nem no runtime do agente, nem na
 * lista montada por `pickToolsFromMcp`. Com a chave `ligado`, o comportamento
 * de antes continua: a escolha explícita `http_externo:<slug>` em `tool_ids`
 * monta `crm_ext_<slug>`.
 *
 * O banco falso aplica o filtro de `platform_config` de verdade: não há mock de
 * `moduloLigado`, então remover a chave de `MODULOS_OPCIONAIS` ou a guarda da
 * carga também derruba estes casos.
 */
import { describe, expect, it, vi } from "vitest";

import { pickToolsFromMcp } from "@/lib/ai/runtime/tools";
import type { McpAuthResult } from "@/lib/mcp/auth";
import type { McpContext } from "@/lib/mcp/types";

import { carregarFerramentasHttpDoTurno } from "./carregar";
import { toolIdHttpExterno } from "./ids";
import type { DefinicaoFerramentaHttp } from "./tipos";

const ORG = "bcc12320-f555-4fef-8d90-38a0ac5950e0";
const SLUG = "loja_pedidos";

interface Resposta {
  data?: unknown;
  error?: unknown;
}

function banco(porTabela: Record<string, Resposta> = {}) {
  const from = vi.fn((tabela: string) => {
    const resposta = porTabela[tabela] ?? { data: [], error: null };
    const builder = {
      select: () => builder,
      eq: () => builder,
      in: () => builder,
      returns: () => builder,
      maybeSingle: () => builder,
      then: (
        onFulfilled: (v: unknown) => unknown,
        onRejected?: (e: unknown) => unknown,
      ) => Promise.resolve(resposta).then(onFulfilled, onRejected),
    };
    return builder;
  });
  return { db: { from } as never, from };
}

function linhaDoCadastro() {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    organization_id: ORG,
    slug: SLUG,
    description: "Consulta um pedido no sistema da loja",
    method: "GET",
    url_template: "https://api.exemplo.com.br/pedidos/{id}",
    params: [{ nome: "id", tipo: "string", obrigatorio: true, local: "path" }],
    auth_type: "none",
    auth_header: null,
    secret_encrypted: null,
    secret_iv: null,
    secret_tag: null,
    category: "read",
    timeout_ms: 5000,
  };
}

const PLATAFORMA_LIGADA = {
  platform_config: { data: [{ chave: "MODULO_HTTP_EXTERNO", valor: "ligado" }] },
};
const TABELAS_VAZIAS = {
  modulos_instalados: { data: [] },
  organization_modules: { data: [] },
};

const auth = {
  organizationId: ORG,
  role: "ai_operator",
  actor: { type: "ai_agent", id: "ag-1", role: "ai_operator" },
  apiTokenId: "d7ba0e68-0000-4000-8000-000000000001",
  scopes: ["mcp:read", "mcp:write"],
} as unknown as McpAuthResult;

function contexto(): McpContext {
  return {
    organizationId: ORG,
    role: auth.role,
    actor: auth.actor,
    apiTokenId: auth.apiTokenId,
    requestId: "3f7c1e50-0000-4000-8000-000000000248",
    supabase: banco().db as never,
  } as unknown as McpContext;
}

function listaDoAgente(definicoes: readonly DefinicaoFerramentaHttp[]) {
  return pickToolsFromMcp({
    supabase: banco().db as never,
    ctx: contexto(),
    auth,
    toolIds: [toolIdHttpExterno(SLUG)],
    handoffToolEnabled: false,
    handoffSignal: { triggered: false },
    ferramentasHttp: definicoes,
  });
}

describe("módulo http_externo — desligado de fábrica (#2486)", () => {
  it("sem a chave ligada, a carga do turno devolve vazio e nem lê o cadastro", async () => {
    const { db, from } = banco({
      platform_config: { data: [] },
      ...TABELAS_VAZIAS,
      external_http_tools: { data: [linhaDoCadastro()] },
    });

    const definicoes = await carregarFerramentasHttpDoTurno(db, ORG, [toolIdHttpExterno(SLUG)]);

    expect(definicoes).toEqual([]);
    expect(from).not.toHaveBeenCalledWith("external_http_tools");
  });

  it("desligado, a ferramenta não entra na lista de ferramentas do agente", async () => {
    const { db } = banco({
      platform_config: { data: [] },
      ...TABELAS_VAZIAS,
      external_http_tools: { data: [linhaDoCadastro()] },
    });

    const definicoes = await carregarFerramentasHttpDoTurno(db, ORG, [toolIdHttpExterno(SLUG)]);
    const ferramentas = listaDoAgente(definicoes);

    expect(Object.keys(ferramentas)).not.toContain(`crm_ext_${SLUG}`);
  });

  it("com a chave da instalação ligada, a escolha explícita continua montando crm_ext_<slug>", async () => {
    const { db } = banco({
      ...PLATAFORMA_LIGADA,
      ...TABELAS_VAZIAS,
      external_http_tools: { data: [linhaDoCadastro()] },
    });

    const definicoes = await carregarFerramentasHttpDoTurno(db, ORG, [toolIdHttpExterno(SLUG)]);
    expect(definicoes.map((d) => d.slug)).toEqual([SLUG]);

    const ferramentas = listaDoAgente(definicoes);
    expect(Object.keys(ferramentas)).toContain(`crm_ext_${SLUG}`);
  });

  it("a linha `desligado` da empresa tira a ferramenta mesmo com a instalação ligada", async () => {
    const { db } = banco({
      ...PLATAFORMA_LIGADA,
      modulos_instalados: { data: [] },
      organization_modules: {
        data: [{ organization_id: ORG, modulo: "http_externo", estado: "desligado" }],
      },
      external_http_tools: { data: [linhaDoCadastro()] },
    });

    const definicoes = await carregarFerramentasHttpDoTurno(db, ORG, [toolIdHttpExterno(SLUG)]);
    expect(definicoes).toEqual([]);
  });
});
