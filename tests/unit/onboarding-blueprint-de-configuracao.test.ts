/**
 * CONFIGURAÇÃO PRONTA NO ONBOARDING (#1941, primeira fatia).
 *
 * ─── O QUE ESTE ARQUIVO MEDE ─────────────────────────────────────────────
 *
 * O passo OPCIONAL de configuração pronta aplica um blueprint de respostas
 * rápidas com o padrão do funil: leitura e proposta no servidor, edição na
 * tela, gravação SÓ depois do clique de aplicar, pela RPC transacional da
 * #1995 (a mesma da importação de blueprint). Cobre:
 *
 *  - aplicar: grava exatamente o que estava na tela (inclusive edições),
 *    registra `onboarding.blueprint_aplicado` com ator e o que foi aplicado,
 *    marca o passo no estado e volta para o fim do onboarding;
 *  - recusar: payload ilegível, lista vazia, item incompleto, título repetido,
 *    organização que já tem respostas compartilhadas, erro da RPC, papel sem
 *    permissão e segundo fator em dívida — em NENHUM desses casos a RPC é
 *    chamada, nada é gravado e nenhuma auditoria de aplicação é emitida;
 *  - pular: também deixa rastro e marca o passo, sem escrever resposta;
 *  - o wizard existente não ganha etapa: `PASSOS` continua igual e o novo
 *    passo não entra no indicador nem no resumo.
 *
 * O dublê simula o PostgREST e a RPC; não mede o banco real (o CI roda
 * test:db/test:e2e).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";

interface Membro {
  organization_id: string;
  organization_name: string;
  role: string;
  org_status: string;
}

const mundo = vi.hoisted(() => ({
  membros: [] as Membro[],
  redirects: [] as string[],
  rpcChamadas: [] as { nome: string; params: unknown }[],
  rpcResposta: { data: null as unknown, error: null as { message: string } | null },
  escritas: [] as Record<string, unknown>[],
  estado: {} as Record<string, unknown>,
  role: "admin",
  mfaEmDivida: false,
  falhaAoGravarEstado: false,
}));

vi.mock("next/navigation", () => ({
  redirect: (destino: string) => {
    mundo.redirects.push(destino);
    throw new Error("NEXT_REDIRECT");
  },
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/auth/cache-curto", () => ({ invalidarOrg: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => adminFalso() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (nome: string, params: unknown) => {
      mundo.rpcChamadas.push({ nome, params });
      return mundo.rpcResposta;
    },
  }),
}));
vi.mock("@/lib/auth/server", () => ({
  mfaEmDivida: vi.fn(async () => mundo.mfaEmDivida),
  loadAuthUser: vi.fn(async () => ({
    id: USER,
    email: "dono@qa.local",
    full_name: "Dona",
    organizations: mundo.membros,
    support: null,
  })),
  resolveActiveOrg: vi.fn(async () => ({
    orgId: ORG,
    name: "Clínica Boa",
    role: mundo.role,
  })),
}));

import { audit } from "@/lib/audit";
import {
  aplicarBlueprintDeConfiguracao,
  pularBlueprintDeConfiguracao,
} from "@/app/actions/onboarding/aplicarBlueprint";
import {
  BLUEPRINTS,
  BLUEPRINT_PADRAO,
  escolherBlueprintPorTexto,
  normalizarBlueprint,
  paraItensDaImportacao,
  validarBlueprint,
} from "@/lib/onboarding/blueprint-de-configuracao";
import { PASSOS, resumoDoOnboarding } from "@/lib/onboarding/passos";
import { traduzir } from "@/lib/i18n/dicionario";
import { readFileSync } from "node:fs";

/** Construtor de consulta no formato do PostgREST, só para `organizations`. */
function adminFalso() {
  const abrir = (table: string) => {
    if (table !== "organizations") throw new Error(`tabela não dublada no teste: ${table}`);
    let operacao: "select" | "update" = "select";
    let payload: Record<string, unknown> | null = null;
    const resolver = () => {
      if (operacao === "select") {
        return Promise.resolve({
          data: { onboarding_state: mundo.estado, onboarded_at: null },
          error: null,
        });
      }
      if (mundo.falhaAoGravarEstado) {
        return Promise.resolve({ data: null, error: { message: "banco fora" } });
      }
      mundo.escritas.push({ ...(payload ?? {}) });
      mundo.estado = (payload?.onboarding_state as Record<string, unknown>) ?? mundo.estado;
      return Promise.resolve({ data: [{ id: ORG }], error: null });
    };
    const b = {
      select: () => b,
      update: (p: Record<string, unknown>) => {
        operacao = "update";
        payload = p;
        return b;
      },
      eq: () => b,
      is: () => b,
      limit: () => b,
      maybeSingle: () =>
        resolver().then((r) => ({
          ...r,
          data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data,
        })),
      then: (ok: (r: unknown) => unknown, no?: (e: unknown) => unknown) =>
        resolver().then(ok, no),
    };
    return b;
  };
  return { from: abrir } as never;
}

function blueprintAprovado() {
  return {
    id: "clinica",
    respostas: [
      {
        titulo: "  Confirmar horário  ",
        corpo: "  Olá! Podemos confirmar o seu horário?  ",
        atalho: "/confirmar",
      },
      {
        titulo: "Endereço",
        corpo: "Estamos na rua principal. Posso te enviar o mapa?",
        atalho: "",
      },
    ],
  };
}

/** O aviso que a tela mostra passa por `t()`: sem a frase no catálogo, en e es leem português. */
function esperarTraduzido(erro: string) {
  expect(traduzir(erro, "en")).not.toBe(erro);
  expect(traduzir(erro, "es")).not.toBe(erro);
}

function formulario(blueprint: unknown): FormData {
  const fd = new FormData();
  fd.set("blueprint", typeof blueprint === "string" ? blueprint : JSON.stringify(blueprint));
  return fd;
}

async function chamarSemRedirect(fd: FormData) {
  try {
    return await aplicarBlueprintDeConfiguracao(fd);
  } catch (err) {
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("NEXT_REDIRECT");
    return null;
  }
}

beforeEach(() => {
  mundo.membros = [
    {
      organization_id: ORG,
      organization_name: "Clínica Boa",
      role: "admin",
      org_status: "active",
    },
  ];
  mundo.redirects = [];
  mundo.rpcChamadas = [];
  mundo.rpcResposta = { data: { aplicado: true, importadas: 2 }, error: null };
  mundo.escritas = [];
  mundo.estado = {};
  mundo.role = "admin";
  mundo.mfaEmDivida = false;
  mundo.falhaAoGravarEstado = false;
  vi.mocked(audit).mockClear();
});

describe("blueprint de configuração — leitura e proposta", () => {
  it("escolhe o catálogo pelo que o dono contou e cai no genérico quando não reconhece", () => {
    expect(escolherBlueprintPorTexto("Clínica odontológica no centro").id).toBe("clinica");
    expect(escolherBlueprintPorTexto("Loja de roupas online").id).toBe("loja");
    expect(escolherBlueprintPorTexto("não sei")).toBe(BLUEPRINT_PADRAO);
    expect(BLUEPRINT_PADRAO.id).toBe("generico");
  });

  it("normaliza espaços sem sumir com item e sem inventar dado", () => {
    const p = normalizarBlueprint(blueprintAprovado());
    expect(p.id).toBe("clinica");
    expect(p.respostas).toEqual([
      {
        titulo: "Confirmar horário",
        corpo: "Olá! Podemos confirmar o seu horário?",
        atalho: "confirmar",
      },
      {
        titulo: "Endereço",
        corpo: "Estamos na rua principal. Posso te enviar o mapa?",
        atalho: null,
      },
    ]);
    expect(p.respostas).toHaveLength(2);
  });

  it("recusa lista vazia, item sem título/texto, título repetido e texto grande demais", () => {
    expect(validarBlueprint({ id: "x", respostas: [] }).ok).toBe(false);
    expect(
      validarBlueprint({ id: "x", respostas: [{ titulo: "", corpo: "oi", atalho: null }] }).ok,
    ).toBe(false);
    expect(
      validarBlueprint({ id: "x", respostas: [{ titulo: "Oi", corpo: "", atalho: null }] }).ok,
    ).toBe(false);
    expect(
      validarBlueprint({
        id: "x",
        respostas: [
          { titulo: "Oi", corpo: "tudo bem?", atalho: null },
          { titulo: "  oi ", corpo: "outra vez", atalho: null },
        ],
      }).ok,
    ).toBe(false);
    expect(
      validarBlueprint({
        id: "x",
        respostas: [{ titulo: "Oi", corpo: "a".repeat(4097), atalho: null }],
      }).ok,
    ).toBe(false);
  });

  it("monta os itens no mesmo contrato da RPC de importação da #1995", () => {
    const p = normalizarBlueprint(blueprintAprovado());
    expect(paraItensDaImportacao(p)).toEqual([
      {
        titulo: "Confirmar horário",
        corpo: "Olá! Podemos confirmar o seu horário?",
        atalho: "confirmar",
        mostrar_na_barra: true,
      },
      {
        titulo: "Endereço",
        corpo: "Estamos na rua principal. Posso te enviar o mapa?",
        atalho: null,
        mostrar_na_barra: true,
      },
    ]);
    expect(BLUEPRINTS.length).toBeGreaterThan(1);
  });
});

describe("aplicar o blueprint aprovado", () => {
  it("grava exatamente o que estava na tela pela RPC existente e audita quem aplicou o quê", async () => {
    const resposta = await chamarSemRedirect(formulario(blueprintAprovado()));

    expect(resposta).toBeNull();
    expect(mundo.redirects).toEqual(["/onboarding"]);
    expect(mundo.rpcChamadas).toEqual([
      {
        nome: "fn_importar_blueprint_de_respostas_rapidas",
        params: {
          p_org: ORG,
          p_itens: [
            {
              titulo: "Confirmar horário",
              corpo: "Olá! Podemos confirmar o seu horário?",
              atalho: "confirmar",
              mostrar_na_barra: true,
            },
            {
              titulo: "Endereço",
              corpo: "Estamos na rua principal. Posso te enviar o mapa?",
              atalho: null,
              mostrar_na_barra: true,
            },
          ],
        },
      },
    ]);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "onboarding.blueprint_aplicado",
        actorUserId: USER,
        organizationId: ORG,
        resourceType: "message_template",
        metadata: expect.objectContaining({
          blueprint: "clinica",
          itens: 2,
          titulos: ["Confirmar horário", "Endereço"],
        }),
      }),
    );
    expect(mundo.estado.blueprint).toEqual({
      aplicado: true,
      itens: 2,
      origem: "clinica",
    });
  });

  it("recusa payload ilegível antes de qualquer escrita", async () => {
    const resposta = await chamarSemRedirect(formulario("{"));
    expect(resposta).toMatchObject({ ok: false });
    if (resposta && !resposta.ok) {
      expect(resposta.erro).toContain("Não consegui ler");
      esperarTraduzido(resposta.erro);
    }
    expect(mundo.rpcChamadas).toHaveLength(0);
    expect(audit).not.toHaveBeenCalled();
    expect(mundo.escritas).toHaveLength(0);
    expect(mundo.redirects).toHaveLength(0);
  });

  it("recusa lista vazia sem chamar a RPC", async () => {
    const resposta = await chamarSemRedirect(formulario({ id: "loja", respostas: [] }));
    expect(resposta).toMatchObject({ ok: false });
    if (resposta && !resposta.ok) expect(resposta.erro).toContain("ao menos uma resposta");
    expect(mundo.rpcChamadas).toHaveLength(0);
    expect(audit).not.toHaveBeenCalled();
    expect(mundo.escritas).toHaveLength(0);
  });

  it("recusa item sem título e não grava meio blueprint", async () => {
    const resposta = await chamarSemRedirect(
      formulario({
        id: "loja",
        respostas: [{ titulo: "  ", corpo: "Tenho uma resposta", atalho: null }],
      }),
    );
    expect(resposta).toMatchObject({ ok: false });
    if (resposta && !resposta.ok) expect(resposta.erro).toContain("precisa de um título");
    expect(mundo.rpcChamadas).toHaveLength(0);
    expect(audit).not.toHaveBeenCalled();
    expect(mundo.escritas).toHaveLength(0);
  });

  it("recusa quando a organização já tem respostas compartilhadas, sem auditar como aplicado", async () => {
    mundo.rpcResposta = { data: { aplicado: false, importadas: 0 }, error: null };
    const resposta = await chamarSemRedirect(formulario(blueprintAprovado()));
    expect(resposta).toMatchObject({ ok: false });
    if (resposta && !resposta.ok) {
      expect(resposta.erro).toContain("já tem respostas rápidas");
      // A recusa é o aviso que a pessoa lê. Sem a frase no catálogo, a tela em
      // inglês ou espanhol mostra esse aviso em português.
      esperarTraduzido(resposta.erro);
    }
    expect(mundo.rpcChamadas).toHaveLength(1);
    expect(audit).not.toHaveBeenCalled();
    expect(mundo.escritas).toHaveLength(0);
    expect(mundo.redirects).toHaveLength(0);
  });

  it("recusa quando a RPC não importou nenhuma resposta, com o aviso traduzido", async () => {
    mundo.rpcResposta = { data: { aplicado: true, importadas: 0 }, error: null };
    const resposta = await chamarSemRedirect(formulario(blueprintAprovado()));
    expect(resposta).toMatchObject({ ok: false });
    if (resposta && !resposta.ok) {
      expect(resposta.erro).toContain("Nada foi aplicado");
      esperarTraduzido(resposta.erro);
    }
    expect(audit).not.toHaveBeenCalled();
    expect(mundo.redirects).toHaveLength(0);
  });

  it("avisa, traduzido, quando aplicou mas não conseguiu registrar o passo", async () => {
    mundo.falhaAoGravarEstado = true;
    const resposta = await chamarSemRedirect(formulario(blueprintAprovado()));
    expect(resposta).toMatchObject({ ok: false });
    if (resposta && !resposta.ok) {
      expect(resposta.erro).toContain("não consegui registrar o passo");
      esperarTraduzido(resposta.erro);
    }
    expect(mundo.rpcChamadas).toHaveLength(1);
    expect(audit).not.toHaveBeenCalled();
    expect(mundo.redirects).toHaveLength(0);
  });

  it("a tela passa o aviso da action pelo tradutor antes de mostrar", () => {
    const tela = readFileSync("app/onboarding/configuracao/_client.tsx", "utf-8");
    expect(tela).toContain("toast.error(t(res.erro))");
  });

  it("devolve o erro da RPC sem gravar estado nem auditoria de aplicação", async () => {
    mundo.rpcResposta = { data: null, error: { message: "banco fora" } };
    const resposta = await chamarSemRedirect(formulario(blueprintAprovado()));
    expect(resposta).toMatchObject({ ok: false });
    if (resposta && !resposta.ok) expect(resposta.erro).toContain("Não consegui aplicar");
    expect(audit).not.toHaveBeenCalled();
    expect(mundo.escritas).toHaveLength(0);
    expect(mundo.redirects).toHaveLength(0);
  });

  it("recusa papel sem permissão de dono (viewer) antes de ler o formulário", async () => {
    mundo.role = "viewer";
    const resposta = await chamarSemRedirect(formulario(blueprintAprovado()));
    expect(resposta).toMatchObject({ ok: false });
    if (resposta && !resposta.ok) expect(resposta.erro).toContain("administrador");
    expect(mundo.rpcChamadas).toHaveLength(0);
    expect(audit).not.toHaveBeenCalled();
    expect(mundo.escritas).toHaveLength(0);
  });

  it("recusa segundo fator em dívida antes de qualquer escrita", async () => {
    mundo.mfaEmDivida = true;
    const resposta = await chamarSemRedirect(formulario(blueprintAprovado()));
    expect(resposta).toMatchObject({ ok: false });
    if (resposta && !resposta.ok) expect(resposta.erro).toContain("duas etapas");
    expect(mundo.rpcChamadas).toHaveLength(0);
    expect(audit).not.toHaveBeenCalled();
    expect(mundo.escritas).toHaveLength(0);
  });
});

describe("pular o passo opcional", () => {
  it("marca o passo como pulado, audita a decisão e não escreve respostas", async () => {
    await expect(pularBlueprintDeConfiguracao()).rejects.toThrow("NEXT_REDIRECT");
    expect(mundo.redirects).toEqual(["/onboarding"]);
    expect(mundo.rpcChamadas).toHaveLength(0);
    expect(mundo.estado.blueprint).toEqual({
      aplicado: false,
      itens: 0,
      skipped: true,
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "onboarding.blueprint_pulado",
        actorUserId: USER,
        organizationId: ORG,
      }),
    );
  });
});

describe("o onboarding existente não muda para quem não usar", () => {
  it("não ganha etapa em PASSOS nem linha no resumo final", () => {
    expect(PASSOS.map((p) => p.segmento)).toEqual([
      "welcome",
      "connect-whatsapp",
      "connect-nuvemshop",
      "setup-ai",
      "funil",
      "testar",
      "invite-team",
    ]);
    expect(PASSOS.some((p) => p.segmento === "configuracao")).toBe(false);
    const resumo = resumoDoOnboarding({}, { lojaLigada: false });
    expect(resumo.map((i) => i.rotulo).join(" ")).not.toMatch(/configuração pronta/i);
  });
});
