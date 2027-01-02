import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { DICIONARIO } from "@/lib/i18n/dicionario";
import { MODULOS_AINDA_NAO_LIGAVEIS, MODULOS_OPCIONAIS, MODULOS_OPCIONAIS_POR_FLAG, type ModuloOpcional } from "@/lib/instalacao/modulos";
import { moduloDoCatalogo } from "@/lib/modulos/catalogo";
import { NAV_CATALOG, type NavMetadata } from "@/lib/navigation/catalogo";
import { CAPACIDADES_DA_ORGANIZACAO } from "@/lib/organizacao/capacidades";
import {
  MODULOS_DA_EMPRESA,
  RECURSOS_OPCIONAIS,
  ROTULO_DE_QUEM_DECIDE,
  ROTULO_DO_ESTADO,
  ROTULO_DO_PADRAO,
  estadoDoRecurso,
  type FontesDeEstado,
} from "@/lib/recursos-opcionais/catalogo";

/**
 * A área "Recursos opcionais" só serve enquanto for COMPLETA (pedido do
 * mantenedor, doc 73: "as pessoas deviam ficar cientes de onde isso existe").
 * Uma lista que alguém esquece de atualizar volta ao problema de antes, só que
 * com uma tela dizendo que está tudo ali.
 *
 * Mesmo mecanismo de `navegacao-completude.test.ts`: o recurso novo que nasce
 * como módulo da instalação ou como porta condicionada no menu reprova aqui até
 * entrar no catálogo. Sem número fixo — as duas pontas vêm do código.
 */

const PORTAS = NAV_CATALOG as readonly NavMetadata[];
const porFlag = (m: ModuloOpcional) => (MODULOS_OPCIONAIS_POR_FLAG as readonly ModuloOpcional[]).includes(m);
const MODULOS_NO_CATALOGO = new Set(RECURSOS_OPCIONAIS.flatMap((r) => (r.modulo ? [r.modulo] : [])));
const CAPACIDADES_NO_CATALOGO = new Set(
  RECURSOS_OPCIONAIS.flatMap((r) => (r.capacidade ? [r.capacidade] : [])),
);

describe("o catálogo de recursos opcionais não deixa recurso de fora", () => {
  it("todo módulo de MODULOS_OPCIONAIS que se liga ou se instala tem a sua linha, com nome e o que faz", () => {
    const semLinha = MODULOS_OPCIONAIS.filter(
      (m) =>
        (porFlag(m) || moduloDoCatalogo(m)) &&
        !RECURSOS_OPCIONAIS.some((r) => r.nivel === "instalacao" && r.modulo === m && r.nome && r.oQueFaz),
    );
    expect(
      semLinha,
      `Módulo sem linha em lib/recursos-opcionais/catalogo.ts (TEXTO_DO_MODULO):\n  ${semLinha.join("\n  ")}`,
    ).toEqual([]);
  });

  // #3625: módulo de tabela que ainda não está em CATALOGO_DE_MODULOS não se instala,
  // então não ganha linha que mande para /admin/modulos (primeira impressão quebrada).
  it("módulo de tabela fora de CATALOGO_DE_MODULOS não gera linha", () => {
    const foraDoCatalogo = MODULOS_OPCIONAIS.filter((m) => !porFlag(m) && !moduloDoCatalogo(m));
    const comLinha = foraDoCatalogo.filter((m) => RECURSOS_OPCIONAIS.some((r) => r.modulo === m));
    expect(comLinha, `Linha para módulo que /admin/modulos não oferece:\n  ${comLinha.join("\n  ")}`).toEqual([]);
  });

  it("toda porta do menu condicionada a módulo ou capacidade está no catálogo", () => {
    const fora = PORTAS.filter(
      (d) =>
        (d.modulo && !MODULOS_NO_CATALOGO.has(d.modulo)) ||
        (d.capacidade && !CAPACIDADES_NO_CATALOGO.has(d.capacidade)),
    ).map((d) => `${d.href} (${d.modulo ?? d.capacidade})`);
    expect(
      fora,
      `Porta de recurso opcional que a área "Recursos opcionais" não mostra. ` +
        `Declare o recurso em lib/recursos-opcionais/catalogo.ts:\n  ${fora.join("\n  ")}`,
    ).toEqual([]);
  });

  it("toda capacidade que a empresa liga está no catálogo", () => {
    const fora = CAPACIDADES_DA_ORGANIZACAO.filter((c) => !CAPACIDADES_NO_CATALOGO.has(c));
    expect(fora).toEqual([]);
  });

  // A regra do que depende do servidor (docs/design-system/10-telas-de-configuracao.md):
  // "Não dá para ver daqui" era a resposta de quem não tinha leitor.
  it("todo recurso do servidor tem leitor de estado e o caminho para ligar", () => {
    const estado = fs.readFileSync(path.join(process.cwd(), "lib/recursos-opcionais/estado.ts"), "utf8");
    const doServidor = RECURSOS_OPCIONAIS.filter((r) => r.nivel === "servidor");
    expect(doServidor.length).toBeGreaterThan(5);
    expect(doServidor.filter((r) => !new RegExp(`\\b${r.id}\\b`).test(estado)).map((r) => r.id)).toEqual([]);
    // O detector existir não basta: a linha precisa repetir o que ele respondeu.
    const lido = (r: (typeof doServidor)[number], v: boolean | "sem_resposta" | null) =>
      r.ler?.({ modulos: [], settings: {}, servidor: { [r.id]: v }, telefonia: null });
    expect(
      doServidor
        .filter((r) => lido(r, true) !== "ligado" || lido(r, false) !== "desligado" || lido(r, null) !== "nao_lido")
        .map((r) => r.id),
    ).toEqual([]);
    expect(lido(doServidor.find((r) => r.id === "telefonia_sip")!, "sem_resposta")).toBe("sem_resposta");
    expect(
      doServidor.filter((r) => !r.href && !r.variaveis?.length && !r.comoLigar?.includes(".env.example")).map((r) => r.id),
    ).toEqual([]);
  });

  it("o aviso com a aba fechada diz que depende de https e manda atualizar sem --force (ADR-0006)", () => {
    // O servidor detecta só o par VAPID; em http://IP o navegador não entrega push.
    const push = RECURSOS_OPCIONAIS.find((r) => r.id === "web_push");
    expect(push?.comoLigar).toMatch(/https/);
    expect(push?.comoLigar).toContain("bash hostgator-setup-kit/update.sh");
    expect(push?.comoLigar).not.toContain("--force");
  });

  it("ids não se repetem", () => {
    const ids = RECURSOS_OPCIONAIS.map((r) => r.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });

  it("a chave por assunto jurídico tem a sua linha de agente, com os textos (#2156)", () => {
    const linha = RECURSOS_OPCIONAIS.find((r) => r.id === "passagem_por_assunto_juridico");
    expect(
      linha,
      "sem linha em lib/recursos-opcionais/catalogo.ts quem desliga a chave não a acha em Recursos opcionais",
    ).toBeDefined();
    expect(linha).toMatchObject({
      nivel: "agente",
      padrao: "ligado",
      quemDecide: "admin",
      href: "/app/ai/agents",
    });
    // `ler: varia` — o estado é por agente, não dá para ler "ligado" da empresa.
    expect(linha!.ler?.({ modulos: [], settings: {}, servidor: {}, telefonia: null })).toBe("varia");
    // O texto diferencia das duas chaves vizinhas, para ninguém ler as duas como
    // a mesma coisa (pedido do mantenedor na seção 6 do desenho).
    expect(linha!.oQueFaz).toContain("Ajustes de cada agente");
    expect(linha!.nome && DICIONARIO[linha!.nome]?.es, "sem espanhol no dicionário").toBeTruthy();
    expect(DICIONARIO[linha!.oQueFaz]?.es, "sem espanhol no dicionário").toBeTruthy();
  });

  it("todo 'Ajustar' leva a uma tela que existe", () => {
    const mortos = RECURSOS_OPCIONAIS.flatMap((r) => (r.href ? [r.href] : [])).filter(
      (href) => {
        const [raiz, ...resto] = href.replace(/^\//, "").split("/");
        const dir =
          raiz === "admin"
            ? path.join(process.cwd(), "app", "admin", "(protected)", ...resto)
            : path.join(process.cwd(), "app", raiz ?? "", ...resto);
        return !fs.existsSync(path.join(dir, "page.tsx"));
      },
    );
    expect(mortos, `Link morto no catálogo:\n  ${[...new Set(mortos)].join("\n  ")}`).toEqual([]);
  });

  it("todo texto do catálogo tem espanhol", () => {
    const textos = [
      ...RECURSOS_OPCIONAIS.flatMap((r) => [r.nome, r.oQueFaz, ...(r.comoLigar ? [r.comoLigar] : [])]),
      ...Object.values(ROTULO_DO_ESTADO),
      ...Object.values(ROTULO_DE_QUEM_DECIDE),
      ...Object.values(ROTULO_DO_PADRAO),
    ];
    const semEspanhol = [...new Set(textos)].filter((t) => !DICIONARIO[t]?.es);
    expect(semEspanhol, "Linha em lib/i18n/dicionario.ts para cada um").toEqual([]);
  });
});

describe("o estado nunca lança e nunca inventa 'desligado'", () => {
  const vazio: FontesDeEstado = { modulos: [], settings: {}, servidor: {}, telefonia: false };

  it("o assistente acompanha a escolha da instalação, a suspensão e as falhas de leitura", () => {
    const recurso = RECURSOS_OPCIONAIS.find((r) => r.capacidade === "assistente_do_crm")!;
    const fontes: FontesDeEstado = { ...vazio, modulos: ["studio"], politicaAssistente: "todas" };
    expect(estadoDoRecurso(recurso, fontes)).toBe("ligado");
    expect(estadoDoRecurso(recurso, {
      ...fontes, settings: { assistente_do_crm: { enabled: false } },
    })).toBe("desligado");
    expect(estadoDoRecurso(recurso, { ...fontes, modulos: [] })).toBe("desligado");
    expect(estadoDoRecurso(recurso, { ...fontes, politicaAssistente: null })).toBe("nao_lido");
    expect(estadoDoRecurso(recurso, { ...fontes, politicaAssistente: "individual" })).toBe("desligado");
    expect(estadoDoRecurso(recurso, {
      ...fontes, politicaAssistente: "desligado", settings: { assistente_do_crm: { enabled: true } },
    })).toBe("desligado");
  });

  it("fonte que não respondeu vira 'não consegui ler', nunca 'desligado'", () => {
    const semLeitura: FontesDeEstado = { modulos: null, settings: null, servidor: {}, telefonia: null };
    const conversa = RECURSOS_OPCIONAIS.find((r) => r.id === "conversa_fica_com_quem_atendeu")!;
    const email = RECURSOS_OPCIONAIS.find((r) => r.id === "email")!;
    const modulo = RECURSOS_OPCIONAIS.find((r) => r.id === "modulo:banco_externo")!;
    expect(estadoDoRecurso(conversa, semLeitura)).toBe("nao_lido");
    expect(estadoDoRecurso(email, semLeitura)).toBe("nao_lido");
    expect(estadoDoRecurso(modulo, semLeitura)).toBe("nao_lido");
  });

  it("settings malformado não derruba nenhuma linha", () => {
    const lixo: FontesDeEstado = {
      modulos: [...MODULOS_OPCIONAIS],
      settings: { routing: "x", security: [1], crm: null, jev: 42, base_de_conhecimento: "google" },
      servidor: { email: true },
      telefonia: null,
    };
    for (const r of RECURSOS_OPCIONAIS) expect(() => estadoDoRecurso(r, lixo)).not.toThrow();
  });

  it("lê as chaves da empresa pela mesma régua das telas", () => {
    const acha = (id: string) => RECURSOS_OPCIONAIS.find((r) => r.id === id)!;
    const ligadas: FontesDeEstado = {
      ...vazio,
      settings: {
        routing: { conversation_stays_with_attendant: true, handoff_return_after_minutes: 30 },
        security: { mfa_required: true },
        colegas_podem_mexer_na_agenda: false,
      },
    };
    expect(estadoDoRecurso(acha("conversa_fica_com_quem_atendeu"), ligadas)).toBe("ligado");
    expect(estadoDoRecurso(acha("ia_volta_sozinha"), ligadas)).toBe("ligado");
    expect(estadoDoRecurso(acha("mfa_obrigatorio"), ligadas)).toBe("ligado");
    // Ausente = ligada; só o `false` explícito desliga (régua do banco).
    expect(estadoDoRecurso(acha("colegas_mexem_na_agenda"), ligadas)).toBe("desligado");
    expect(estadoDoRecurso(acha("colegas_mexem_na_agenda"), vazio)).toBe("ligado");
    // Por setor (#5304) vale para uns e não para outros: o selo não pode dizer "Ligado".
    expect(
      estadoDoRecurso(acha("colegas_mexem_na_agenda"), {
        ...vazio,
        settings: { colegas_podem_mexer_na_agenda: { modo: "setores", setores: ["s1"] } },
      }),
    ).toBe("varia");
    expect(estadoDoRecurso(acha("capacidade_do_produto"), vazio)).toBe("desligado");
    expect(
      estadoDoRecurso(acha("capacidade_do_produto"), { ...vazio, settings: { catalogo: { capacidade: true } } }),
    ).toBe("ligado");
    expect(estadoDoRecurso(acha("conversa_fica_com_quem_atendeu"), vazio)).toBe("desligado");
  });

  it("recurso que exige módulo desligado no servidor fica desligado, mesmo com a chave da empresa", () => {
    const propostas = RECURSOS_OPCIONAIS.find((r) => r.id === "propostas_da_empresa")!;
    const chaveLigada = { proposals: { enabled: true } };
    expect(estadoDoRecurso(propostas, { ...vazio, settings: chaveLigada })).toBe("desligado");
    expect(estadoDoRecurso(propostas, { ...vazio, modulos: ["propostas"], settings: chaveLigada })).toBe("ligado");
  });

  it("telefonia da empresa (#1290): o sinal é o tronco, o mesmo que o menu lê", () => {
    const telefonia = RECURSOS_OPCIONAIS.find((r) => r.id === "telefonia_da_empresa")!;
    // Onde se liga: a tela que salva o tronco. Chamadas é a consequência, não a chave.
    expect(telefonia).toMatchObject({
      nivel: "organizacao",
      quemDecide: "admin",
      href: "/app/settings/voip-trunk",
      capacidade: "telefonia",
    });
    expect(estadoDoRecurso(telefonia, { ...vazio, telefonia: true })).toBe("ligado");
    expect(estadoDoRecurso(telefonia, { ...vazio, telefonia: false })).toBe("desligado");
    // Não lido nunca vira "desligado" (falha aberta na informação).
    expect(estadoDoRecurso(telefonia, { ...vazio, telefonia: null })).toBe("nao_lido");
  });
});

describe("o que é só de quem administra o servidor não aparece para a empresa", () => {
  it("a empresa não vê 'Cobrança dos seus clientes'; o catálogo do dono tem a linha", () => {
    const daEmpresa = MODULOS_DA_EMPRESA.map((r) => r.modulo);
    expect(daEmpresa).not.toContain("cobranca");
    // Controle: a lista não ficou vazia por acidente.
    expect(daEmpresa).toContain("banco_externo");
    expect(RECURSOS_OPCIONAIS.find((r) => r.modulo === "cobranca")?.href).toBe("/admin/sistema");
  });

  it("módulo que ainda não se liga não aparece para a empresa (doc 305: campanha por e-mail sem envio)", () => {
    // A catraca: enquanto não existir o envio com descadastro, ninguém liga a
    // campanha por e-mail pela tela. Tirar o nome desta lista é a decisão de
    // abrir a opção para todos, e tem de ser deliberada.
    expect(MODULOS_AINDA_NAO_LIGAVEIS).toContain("campanha_por_email");
    expect(MODULOS_DA_EMPRESA.map((r) => r.modulo)).not.toContain("campanha_por_email");
    // O catálogo do dono do servidor segue com a linha, dizendo que ainda não liga.
    expect(RECURSOS_OPCIONAIS.some((r) => r.modulo === "campanha_por_email")).toBe(true);
  });

  it("a tela da empresa lista os módulos por MODULOS_DA_EMPRESA", () => {
    const tela = fs.readFileSync(path.join(process.cwd(), "app/app/settings/recursos/page.tsx"), "utf8");
    expect(tela).toContain("MODULOS_DA_EMPRESA");
  });
});
