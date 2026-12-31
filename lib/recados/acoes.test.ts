// @vitest-environment node
/**
 * As escolhas das chaves quando DUAS chegam juntas (desenho: C6), e a faixa de
 * estreia de quem já desligou tudo (C5).
 *
 * O banco é um mapa em memória, e a leitura pode ser SEGURADA: a foto do estado
 * é tirada na hora do pedido e só é entregue quando o teste solta — é a outra
 * aba, que leu um instante antes e grava um instante depois.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  linhas: new Map<string, string>(),
  /** Segura a próxima leitura até a promessa resolver. */
  segurar: null as Promise<void> | null,
  /** As chaves de cada gravação que SOBRESCREVE, na ordem. */
  sobrescritas: [] as string[][],
  /** Quantas gravações das marcas ainda PERDEM: outro pedido grava um instante antes de cada uma. */
  intrusos: 0,
  marcaPropria: false,
  env: {
    RECADOS_GERAL: "",
    RECADOS_AVISOS: "",
    RECADOS_OPORTUNIDADES: "",
    RECADOS_ORIGEM: "",
    // Qualquer valor acorda o canal; nada aqui busca nem confere assinatura.
    RECADOS_CHAVE_PUBLICA: "chave-de-teste",
    APP_NAME: "",
    APP_LOGO_URL: "",
    APP_ACCENT_HEX: "",
  },
}));

vi.mock("@/lib/env", () => ({ env: h.env }));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/branding/instalacao", () => ({
  marcaDaInstalacaoOuErro: async () => (h.marcaPropria ? { app_name: "Acme CRM", logo_url: null } : null),
}));
/** O outro pedido, que grava as marcas entre a leitura e a gravação deste — cada vez um valor diferente. */
function oIntrusoGrava(chave: string): void {
  if (chave !== "RECADOS_MARCAS" || h.intrusos === 0) return;
  h.linhas.set(chave, JSON.stringify({ [`de-outro-pedido-${h.intrusos}`]: "visto" }));
  h.intrusos -= 1;
}

vi.mock("@/lib/instalacao/config", () => ({
  linhasDaInstalacao: async (chaves: readonly string[]) => {
    const foto = new Map([...h.linhas].filter(([chave]) => chaves.includes(chave)));
    const espera = h.segurar;
    h.segurar = null;
    if (espera) await espera;
    return foto;
  },
  gravarLinhasDaInstalacao: async (valores: Record<string, string>) => {
    h.sobrescritas.push(Object.keys(valores));
    for (const [chave, valor] of Object.entries(valores)) h.linhas.set(chave, valor);
    return true;
  },
  gravarSeAusente: async (chave: string, valor: string) => {
    oIntrusoGrava(chave);
    if (!h.linhas.has(chave)) h.linhas.set(chave, valor);
    return h.linhas.get(chave) ?? null;
  },
  trocarLinhaDaInstalacao: async (chave: string, anterior: string, novo: string) => {
    oIntrusoGrava(chave);
    if (h.linhas.get(chave) !== anterior) return false;
    h.linhas.set(chave, novo);
    return true;
  },
  voltarAoAmbiente: async (chave: string) => {
    h.linhas.delete(chave);
    return { ok: true };
  },
}));

import { alterarPreferencias, marcarRecados, registrarEventoDaFaixa } from "./acoes";
import { esquecerRecados } from "./busca";
import { lerPainelDosRecados } from "./painel";

const AGORA = Date.parse("2027-01-12T14:00:00Z");
const TRES = ["RECADOS_GERAL", "RECADOS_AVISOS", "RECADOS_OPORTUNIDADES"] as const;

const gravar = (geral: string, avisos: string, oportunidades: string) => {
  h.linhas.set("RECADOS_GERAL", geral);
  h.linhas.set("RECADOS_AVISOS", avisos);
  h.linhas.set("RECADOS_OPORTUNIDADES", oportunidades);
};
const asTres = () => TRES.map((chave) => h.linhas.get(chave));

/** A próxima leitura fica parada até `soltar()`. */
function segurarALeitura(): () => void {
  let soltar!: () => void;
  h.segurar = new Promise<void>((resolver) => {
    soltar = resolver;
  });
  return soltar;
}

const DESLIGAR_TUDO = { geral: false, avisos: false, oportunidades: false, origem: "configuracoes" } as const;
const SEM_OPORTUNIDADES = { oportunidades: false, origem: "recado" } as const;

beforeEach(() => {
  h.linhas.clear();
  h.segurar = null;
  h.sobrescritas.length = 0;
  h.intrusos = 0;
  h.marcaPropria = false;
  h.env.RECADOS_GERAL = "";
  h.env.RECADOS_AVISOS = "";
  h.env.RECADOS_OPORTUNIDADES = "";
  esquecerRecados();
  vi.stubGlobal("fetch", async () => {
    throw new Error("nada aqui pode buscar");
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("uma escolha só sobrescreve as chaves que nomeou", () => {
  it("\"Não receber oportunidades\" lida antes de um \"Desligar tudo\" não religa a geral nem os avisos", async () => {
    gravar("ligado", "ligado", "ligado");
    // Aba B lê (tudo ligado) e fica para trás.
    const soltar = segurarALeitura();
    const abaB = alterarPreferencias(SEM_OPORTUNIDADES, "u1", AGORA);
    // Aba A desliga tudo, do começo ao fim, antes de B gravar.
    expect(await alterarPreferencias(DESLIGAR_TUDO, "u1", AGORA)).toMatchObject({ ok: true });
    soltar();
    expect(await abaB).toMatchObject({ ok: true });

    expect(asTres()).toEqual(["desligado", "desligado", "desligado"]);
    // B sobrescreveu só o que nomeou.
    expect(h.sobrescritas.at(-1)).toEqual(["RECADOS_OPORTUNIDADES"]);
    const painel = await lerPainelDosRecados(AGORA);
    expect(painel.preferencias).toMatchObject({ geral: false, avisos: false, oportunidades: false });
  });

  it("a mesma corrida na PRIMEIRA escolha da instalação: quem desligou tudo não é desfeito pelo padrão ligado", async () => {
    // Sem linha nenhuma: o padrão é tudo ligado, e é isso que a aba B lê.
    const soltar = segurarALeitura();
    const abaB = alterarPreferencias(SEM_OPORTUNIDADES, "u1", AGORA);
    await alterarPreferencias(DESLIGAR_TUDO, "u1", AGORA);
    soltar();

    // O que B devolve é o que FICOU, não o que ela leu.
    expect(await abaB).toMatchObject({
      ok: true,
      para: { geral: false, avisos: false, oportunidades: false },
    });
    expect(asTres()).toEqual(["desligado", "desligado", "desligado"]);
  });

  it("a ordem inversa também vale: quem desliga tudo depois vence, porque nomeou as três", async () => {
    gravar("ligado", "ligado", "ligado");
    const soltar = segurarALeitura();
    const abaA = alterarPreferencias(DESLIGAR_TUDO, "u1", AGORA);
    await alterarPreferencias(SEM_OPORTUNIDADES, "u1", AGORA);
    soltar();
    await abaA;
    expect(asTres()).toEqual(["desligado", "desligado", "desligado"]);
  });

  it("depois da primeira escolha as três linhas existem; a seguinte só toca a que nomeou", async () => {
    expect(await alterarPreferencias(SEM_OPORTUNIDADES, "u1", AGORA)).toMatchObject({
      ok: true,
      de: { geral: true, avisos: true, oportunidades: true },
      para: { geral: true, avisos: true, oportunidades: false },
    });
    expect(asTres()).toEqual(["ligado", "ligado", "desligado"]);
    expect(h.sobrescritas).toEqual([["RECADOS_OPORTUNIDADES"]]);

    await alterarPreferencias({ avisos: false, origem: "configuracoes" }, "u1", AGORA);
    expect(asTres()).toEqual(["ligado", "desligado", "desligado"]);
    expect(h.sobrescritas.at(-1)).toEqual(["RECADOS_AVISOS"]);
  });

  it("ligar em Configurações segue contando como pedido para ver", async () => {
    gravar("desligado", "desligado", "desligado");
    const r = await alterarPreferencias({ geral: true, avisos: true, origem: "configuracoes" }, "u1", AGORA);
    expect(r).toMatchObject({ ok: true, pediuParaVer: true, para: { geral: true, avisos: true, oportunidades: false } });
    expect(h.linhas.has("RECADOS_PEDIU_PARA_VER_EM")).toBe(true);
  });
});

describe("a faixa de estreia só anuncia o canal a quem ele está ligado", () => {
  const faixaDe = async () => (await lerPainelDosRecados(AGORA)).faixa?.tipo ?? null;

  it("controle: ninguém escolheu nada (tudo ligado por padrão) → estreia", async () => {
    expect(await faixaDe()).toBe("estreia");
  });

  it.each([
    ["a chave geral desligada por quem administra", ["desligado", "ligado", "ligado"]],
    ["os dois tipos desligados, a geral não", ["ligado", "desligado", "desligado"]],
  ] as const)("%s → nenhuma faixa de estreia", async (_caso, [geral, avisos, oportunidades]) => {
    gravar(geral, avisos, oportunidades);
    expect(await faixaDe()).toBeNull();
  });

  it("um tipo ligado basta", async () => {
    gravar("ligado", "desligado", "ligado");
    expect(await faixaDe()).toBe("estreia");
  });

  it("marca própria com os avisos travados no `.env`: nada pode ser ligado, nada é anunciado", async () => {
    h.marcaPropria = true;
    h.env.RECADOS_AVISOS = "desligado";
    expect(await faixaDe()).toBeNull();
    h.marcaPropria = false;
    expect(await faixaDe()).toBe("estreia");
  });
});

describe("abrir a lista e a faixa desenhada atrás dela gravam as marcas ao mesmo tempo", () => {
  const IDS = ["aviso-um", "oportunidade-um"] as const;
  const recado = (id: string, tipo: "aviso" | "oportunidade") => ({
    id,
    titulo: id,
    resumo: "resumo",
    corpo: "corpo",
    publicado_em: "2027-01-10T12:00:00.000Z",
    expira_em: "2027-02-10T12:00:00.000Z",
    ...(tipo === "aviso" ? { tipo, gravidade: "normal" as const } : { tipo }),
  });
  const marcas = () => JSON.parse(h.linhas.get("RECADOS_MARCAS") ?? "{}") as Record<string, string>;
  const VISTOS = { "aviso-um": "visto", "oportunidade-um": "visto" } as const;

  beforeEach(() => {
    // A estreia já passou e há um arquivo confirmado na memória, com dois recados novos.
    h.linhas.set("RECADOS_APRESENTACAO_VISTA_EM", "2027-01-11T12:00:00.000Z");
    globalThis.__recadosEmMemoria = {
      arquivo: {
        emitidoEm: "2027-01-10T12:00:00.000Z",
        recados: [recado("aviso-um", "aviso"), recado("oportunidade-um", "oportunidade")],
        descartados: 0,
      },
      confirmadoEm: AGORA,
      ultimaTentativa: { situacao: "ok", em: AGORA },
      emVoo: null,
    };
  });

  it("controle: sem corrida, a faixa dos dois recados existe e \"exibida\" os anuncia", async () => {
    expect(await registrarEventoDaFaixa("exibida", IDS, "u1", AGORA)).toMatchObject({ ok: true, mudou: true });
    expect(marcas()).toEqual({ "aviso-um": "anunciado", "oportunidade-um": "anunciado" });
  });

  it.each([
    ["ainda sem linha de marcas", null],
    ["com a linha de marcas já gravada", "{}"],
  ] as const)("a faixa leu antes, a lista gravou \"visto\" no meio (%s): o \"visto\" fica", async (_caso, linha) => {
    if (linha !== null) h.linhas.set("RECADOS_MARCAS", linha);
    const soltar = segurarALeitura();
    const faixa = registrarEventoDaFaixa("exibida", IDS, "u1", AGORA);
    expect(await marcarRecados(VISTOS)).toMatchObject({ ok: true, mudou: true });
    soltar();

    // Relida, a faixa já não existe: não há o que anunciar, nem janela de 7 dias a abrir.
    expect(await faixa).toMatchObject({ ok: true, mudou: false });
    expect(marcas()).toEqual(VISTOS);
    expect(h.linhas.has("RECADOS_ULTIMA_FAIXA_OPORTUNIDADE_EM")).toBe(false);
    expect((await lerPainelDosRecados(AGORA)).faixa).toBeNull();
  });

  it("a ordem inversa: a lista leu antes, a faixa anunciou no meio — o \"visto\" vem depois e fica", async () => {
    const soltar = segurarALeitura();
    const lista = marcarRecados(VISTOS);
    expect(await registrarEventoDaFaixa("exibida", IDS, "u1", AGORA)).toMatchObject({ ok: true, mudou: true });
    soltar();
    expect(await lista).toMatchObject({ ok: true, mudou: true });
    expect(marcas()).toEqual(VISTOS);
  });

  describe("quando outro pedido grava antes, toda vez", () => {
    const FALHA = { ok: false, motivo: "erro_interno" };

    it("controle: perder duas vezes ainda grava na terceira", async () => {
      h.intrusos = 2;
      expect(await marcarRecados(VISTOS)).toMatchObject({ ok: true, mudou: true });
      expect(marcas()).toMatchObject(VISTOS);

      h.linhas.delete("RECADOS_MARCAS");
      h.intrusos = 2;
      expect(await registrarEventoDaFaixa("exibida", IDS, "u1", AGORA)).toMatchObject({ ok: true, mudou: true });
      expect(marcas()).toMatchObject({ "aviso-um": "anunciado", "oportunidade-um": "anunciado" });
    });

    it("marcar: três perdas seguidas → falha dita, nada deste pedido gravado", async () => {
      h.intrusos = 3;
      expect(await marcarRecados(VISTOS)).toEqual(FALHA);
      expect(h.intrusos).toBe(0);
      // Ficou o que o outro pedido gravou por último; o "visto" deste não entrou.
      expect(marcas()).toEqual({ "de-outro-pedido-1": "visto" });
    });

    it("faixa: três perdas seguidas → falha dita, sem faixa em exibição nem janela de 7 dias aberta", async () => {
      h.intrusos = 3;
      expect(await registrarEventoDaFaixa("exibida", IDS, "u1", AGORA)).toEqual(FALHA);
      expect(h.intrusos).toBe(0);
      expect(marcas()).toEqual({ "de-outro-pedido-1": "visto" });
      expect(h.linhas.has("RECADOS_FAIXA_EM_EXIBICAO")).toBe(false);
      expect(h.linhas.has("RECADOS_ULTIMA_FAIXA_OPORTUNIDADE_EM")).toBe(false);
    });
  });
});
