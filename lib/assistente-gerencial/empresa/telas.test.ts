import { describe, expect, it, vi } from "vitest";
import { NAV_CATALOG, type NavMetadata } from "@/lib/navigation/catalogo";
import { paineis, identidade, consultarPainel } from "./paineis";
import { comercial, financeiro } from "./relatorios-da-tela";
import { localizarTela, pedidoDeTelas } from "./telas";
import { resumoRestrito } from "./resumos-restritos";
import { fontes, resumir } from "./leituras";
import { identificar } from "./etiquetas";
import { pedidoDeEtiquetas } from "./etiquetas-schema";
vi.mock("@/app/api/v1/tags/vocabulario/route", () => ({ GET: vi.fn(), POST: vi.fn() }));
const catalogo: readonly NavMetadata[] = NAV_CATALOG;
const visiveis = new Set<string>(catalogo.filter((t) => !t.agenciaOnly).map((t) => t.href));
const ctx = { telas: visiveis, papel: "admin" as const, modulos: [], capacidades: [] };
describe("Acesso a telas por organização", () => {
  it("vincula cada fonte ao catálogo e recusa destinos não oferecidos", () => {
    for (const f of [
      ...Object.values(fontes),
      ...Object.values(paineis).map((tela) => ({ tela })),
    ]) {
      expect(visiveis.has(f.tela), f.tela).toBe(true);
      const autorizado = localizarTela(f.tela, ctx);
      expect(autorizado.estado).toBe("visivel");
      const negado = localizarTela(f.tela, { ...ctx, telas: new Set() });
      expect(negado.estado).not.toBe("visivel");
      expect(negado).not.toHaveProperty("caminho");
      expect(negado).not.toHaveProperty("consultas");
    }
  });
  it("o administrador de empresa não recebe o destino exclusivo do dono do servidor", () => {
    expect(localizarTela("/app/settings/servidor-mcp-externo", ctx)).toEqual({
      estado: "sem_acesso_ou_nao_encontrada",
    });
  });
  it("isola totais e moedas dos dados de clientes e de vendedores", () => {
    const base = {
      entradas_cents: 1,
      saidas_cents: 2,
      saldo_cents: -1,
      comandas_finalizadas: 1,
      comandas_estornadas: 1,
      por_cliente: ["privado"],
    };
    expect(
      JSON.stringify(
        financeiro.parse({
          ...base,
          de: "2026-01-01",
          ate: "2026-01-02",
          por_moeda: { BRL: base },
        }),
      ),
    ).not.toContain("privado");
    expect(
      JSON.stringify(
        comercial.parse({
          moeda: "BRL",
          vendas: 2,
          vendido_centavos: 120,
          vendas_sem_valor: 1,
          negocios_ganhos: 2,
          perdidos: 1,
          origens: { registradas: 1, ganhos_sem_registro: 1 },
          excluidos: { outra_moeda: 0 },
          truncado: true,
          vendedores: ["privado"],
          contatos: ["privado"],
        }),
      ),
    ).not.toContain("privado");
  });
  it("recusa agência, URLs externas e leitura administrativa por gestor", () => {
    for (const q of [
      "/app/settings/organizacoes",
      "https://example.org/app/contacts",
      "/api/v1/settings/api-tokens",
      "/app/settings/api-tokens",
      "__proto__",
    ]) {
      expect(localizarTela(q, { ...ctx, papel: "manager" })).toEqual({
        estado: "sem_acesso_ou_nao_encontrada",
      });
    }
    expect(pedidoDeTelas.safeParse({ telas: ["Agenda"], org: "outra" }).success).toBe(false);
  });
  it("aceita nomes de uso sem liberar tela oculta ou URL externa", () => {
    expect(localizarTela("Relatório do dia", ctx)).toMatchObject({
      caminho: "/app/operacao/relatorios",
    });
    expect(localizarTela("Painel de vendas", ctx)).toMatchObject({ caminho: "/app/vendas" });
    expect(localizarTela("relatórios diários", { ...ctx, telas: new Set() })).not.toHaveProperty(
      "caminho",
    );
    expect(localizarTela("https://relatoriododia", ctx)).not.toHaveProperty("caminho");
  });
  it("desambigua propostas e encontra títulos sem acento", () => {
    expect(localizarTela("Propostas", ctx)).toMatchObject({ estado: "escolher_tela" });
    expect(localizarTela("Automacoes", ctx)).toMatchObject({ caminho: "/app/settings/automacoes" });
  });
});
describe("Consultas seguras", () => {
  it("não expõe remetente, identidade nem campos desconhecidos", () => {
    expect(
      identidade({
        branding: { app_name: "segredo", accent_hex: "#abcdef", email: "segredo" },
        chave: "segredo",
      }),
    ).toEqual({ nome_proprio: true, cor_propria: true, cor_escura_propria: false });
  });
  it("confere a tela e o papel antes de qualquer consulta de painel", async () => {
    const c = { org: "empresa", usuario: "pessoa", requestId: "pedido" };
    const gestor = {
      ...ctx,
      papel: "manager" as const,
      fuso: null,
      moeda: null,
      idioma: "pt-BR" as const,
      segue_empresa: true,
    };
    for (const area of [
      "assinatura",
      "modulos_da_empresa",
      "identidade",
      "visual",
      "conta_meta",
      "configuracao_hotelaria",
    ] as const)
      expect(await consultarPainel(c, area, gestor)).toEqual({
        area,
        estado: "sem_acesso_ou_modulo",
      });
    expect(await consultarPainel(c, "metas_do_mes", { ...gestor, telas: new Set() })).toEqual({
      area: "metas_do_mes",
      estado: "sem_acesso_ou_modulo",
    });
  });
  it("não inclui nome, prefixo ou escopo livre em tokens", () => {
    const vencido = "2025-05-06T00:00:00Z";
    const token = {
      name: "privado",
      prefix: "privado",
      token: "privado",
      scopes: ["mcp:read", "actor:module:privado", "privado"],
      expires_at: vencido,
      revoked_at: null,
    };
    const d = resumoRestrito(
      "tokens",
      [token, { ...token, revoked_at: vencido }],
      Date.parse(vencido),
    );
    expect(JSON.stringify(d)).not.toContain("privado");
    expect(d).toMatchObject({
      amostra: [
        { estado: "vencido", escopos_declarados: ["mcp:read"], outros_escopos: 2 },
        { estado: "revogado" },
      ],
    });
    expect(() => resumoRestrito("tokens", [{}])).toThrow();
  });
  it("protege números, instruções, usuários, gravações e conteúdo de execução", () => {
    const s = "conteúdo não autorizado";
    const exemplos = [
      resumir(
        "aviso_agenda",
        { config: { ligado: true, telefone: s }, entregas: [{ erro_codigo: s, enviado_em: null }] },
        {},
      ),
      resumir("telefonia", { username: s, password_last4: s, is_active: true }, {}),
      resumir("execucoes", { execucoes: [{ prompt: s }], resumo: { total: 1, erros: 1 } }, {}),
      resumir(
        "radar",
        {
          total: 1,
          total_sem_proximo_passo: 1,
          items: [{ contact_name: s }],
          counts: { critico: 1, em_risco: 0, em_voo: 0 },
        },
        {},
      ),
      resumir("credenciais", [{ api_key_last4: s, validation_error: s }], {}),
    ];
    expect(JSON.stringify(exemplos)).not.toContain(s);
    expect(exemplos[0]).toMatchObject({ com_erro: 1, com_envio_registrado: 0 });
    expect(exemplos[1]).toMatchObject({ registro_no_provedor_nao_testado: true });
  });
});
describe("Vocabulário", () => {
  it("recusa duplicatas, exclusão disfarçada e volumes acima da janela", () => {
    const a = { nome: "Visita", cor: null };
    for (const etiquetas of [
      [a, { ...a, nome: " visita " }],
      [{ ...a, acao: "excluir" }],
      Array.from({ length: 13 }, (_, i) => ({ ...a, nome: "Visita " + i })),
    ])
      expect(pedidoDeEtiquetas.safeParse({ etiquetas }).success).toBe(false);
  });
  it("distingue ausente, uso em regra e colisão de nomes", () => {
    const linha = {
      tag: "Visita",
      cor: null,
      descricao: "privado",
      uso_em_contatos: 2,
      uso_em_leads: 4,
      uso_em_conversas: 3,
      em_regras: 1,
      no_vocabulario: true,
    };
    expect(identificar([linha], "Visitante")).toBeNull();
    expect(identificar([linha], "visita")).toEqual({
      nome: "Visita",
      cor: null,
      contatos: 2,
      negocios: 4,
      conversas: 3,
      regras: 1,
      no_vocabulario: true,
    });
    expect(() => identificar([linha, { ...linha, tag: "VISITA" }], "Visita")).toThrow();
  });
});

it("não aceita intervalo invertido, parcial ou maior que o limite dos relatórios", () => {
  const telas = ["Vendas", "Faturamento"];
  expect(
    pedidoDeTelas.safeParse({ telas, periodo: { de: "2026-02-02", ate: "2026-02-02" } }).success,
  ).toBe(true);
  for (const periodo of [
    { de: "2026-02-02" },
    { de: "2026-02-03", ate: "2026-02-01" },
    { de: "2025-01-01", ate: "2026-04-30" },
    { de: "2026-02-30", ate: "2026-03-01" },
  ]) {
    expect(pedidoDeTelas.safeParse({ telas, periodo }).success).toBe(false);
  }
});
it("um painel sem filtro não responde com o mês padrão nem permite saltar permissões", async () => {
  const c = { org: "e", usuario: "u", requestId: "r" };
  const periodo = { de: "2026-01-01", ate: "2026-01-10" };
  expect(await consultarPainel(c, "metas_do_mes", ctx as never, periodo)).toMatchObject({
    estado: "periodo_indisponivel",
  });
  expect(
    await consultarPainel(c, "vendas_do_mes", { ...ctx, telas: new Set() } as never, periodo),
  ).toMatchObject({ estado: "sem_acesso_ou_modulo" });
});

it("isola a busca de um titular do painel geral e de outros recortes", () => {
  const q = { telas: ["/app/lgpd/requests"], titular: "Exemplo" };
  expect(pedidoDeTelas.safeParse(q).success).toBe(true);
  for (const outro of [
    { telas: ["/app/vendas"] },
    { telas: [...q.telas, "/app/tasks"] },
    { periodo: { de: "2025-01-01", ate: "2025-01-02" } },
    { titular: " " },
  ])
    expect(pedidoDeTelas.safeParse({ ...q, ...outro }).success).toBe(false);
});
it("não repassa dados pessoais, erros, arquivos, observações ou pedidos de toda a empresa", async () => {
  const { resumirSolicitacoes, consultarTitular } = await import("./titular");
  const data = "2025-03-05T14:03:05+00:00";
  const p = {
    request_type: "data_request",
    status: "completed",
    due_at: data,
    received_at: data,
    completed_at: data,
  };
  const d = resumirSolicitacoes(
    Array(6).fill({
      ...p,
      id: "privado",
      contact_id: "privado",
      error_message: "privado",
      result: "privado",
      request_payload: "privado",
    }),
  );
  expect(d.pedidos).toEqual(Array(5).fill(p));
  expect(d.mais_resultados).toBe(true);
  expect(() => resumirSolicitacoes([{ ...p, request_type: "store_redact" }])).toThrow();
  expect(
    await consultarTitular(
      { org: "o", usuario: "u", requestId: "i" },
      "Outro",
      "Consulte o pedido de Exemplo",
    ),
  ).toEqual({ estado: "informe_nome_exato" });
});
