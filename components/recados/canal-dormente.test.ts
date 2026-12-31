import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import type * as Chaves from "@/lib/recados/chaves";
import { canalAtivo } from "@/lib/recados/chaves";
import { recadosNoCabecalho } from "@/lib/recados/painel";

import {
  chavesNaTela,
  estadoCurto,
  pedidoDeChaves,
  pontoDoIcone,
  URL_DO_VIDEO_DA_APRESENTACAO,
} from "./regras";

// O produto oficial traz as chaves do mantenedor. "Sem chave" é a lista embutida
// esvaziada (um fork que não quer canal nenhum), e é esse caminho que este arquivo prende.
vi.mock("@/lib/recados/chaves", async (original) => ({
  ...(await original<typeof Chaves>()),
  chavesEmVigor: () => [],
  canalAtivo: () => false,
}));

const fonte = (caminho: string) => readFileSync(join(__dirname, "..", "..", caminho), "utf8");
const DONO = { is_platform_admin: true, platform_admin_scope: "full", support: null } as const;

/**
 * SEM CHAVE PÚBLICA, O CANAL NÃO EXISTE.
 *
 * Com a lista embutida vazia, ninguém vê recados — nem o dono da instalação. E "não vê"
 * quer dizer NADA montado: nem ícone, nem faixa, nem pedido às rotas. Este
 * arquivo prende o caminho inteiro: o servidor responde `false`, e os dois
 * pontos de montagem só existem atrás desse `false`. (Que o cabeçalho sem a
 * prop não monta o ícone nem pede nada está em `TopBar.celular.test.tsx`.)
 */
describe("canal dormente", () => {
  it("sem chave pública, o servidor diz que ninguém vê — sem tocar no banco", async () => {
    expect(canalAtivo()).toBe(false);
    await expect(recadosNoCabecalho(DONO)).resolves.toBe(false);
  });

  it("a faixa só é montada atrás da resposta do servidor", () => {
    const layout = fonte("app/app/layout.tsx");
    expect(layout).toContain("const comRecados = await recadosNoCabecalho(user);");
    expect(layout.match(/<FaixaDeRecado\b/g)).toHaveLength(1);
    expect(layout).toContain("{comRecados && <FaixaDeRecado />}");
    expect(layout).toContain("recados={comRecados}");
  });

  it("o ícone (e a gaveta, que mora nele) só é montado atrás da mesma resposta", () => {
    const topo = fonte("components/shell/TopBar.tsx");
    // A propriedade é o padrão desligado, não quantas outras o cabeçalho recebe.
    expect(topo).toMatch(/export function TopBar\(\{\s*recados = false[,\s}]/);
    expect(topo.match(/<RecadosNoCabecalho\b/g)).toHaveLength(1);
    expect(topo).toContain("{recados && <RecadosNoCabecalho />}");
    expect(fonte("app/app/_components/AppShell.tsx")).toContain("recados = false");
  });

  it("o vídeo da apresentação ainda não tem endereço: nada de link morto", () => {
    expect(URL_DO_VIDEO_DA_APRESENTACAO).toBe("");
  });
});

describe("as regras de tela", () => {
  const prefs = (geral: boolean, avisos: boolean, oportunidades: boolean, travadaGeral = false) => ({
    geral,
    avisos,
    oportunidades,
    travadas: { geral: travadaGeral, avisos: false, oportunidades: false },
  });

  it("a chave da tela é o tipo E a geral", () => {
    expect(chavesNaTela(prefs(false, true, true))).toEqual({ avisos: false, oportunidades: false });
    expect(chavesNaTela(prefs(true, true, false))).toEqual({ avisos: true, oportunidades: false });
  });

  it("o pedido nomeia só o que o gesto muda — a outra aba pode ter mexido no resto", () => {
    // Tudo ligado, "Não receber oportunidades": nem a geral nem os avisos vão no pedido.
    expect(pedidoDeChaves({ avisos: true, oportunidades: false }, prefs(true, true, true))).toEqual({ oportunidades: false });
    expect(pedidoDeChaves({ avisos: true, oportunidades: true }, prefs(true, true, false))).toEqual({ oportunidades: true });
    // Nada a mudar: pedido vazio, e quem chama não grava.
    expect(pedidoDeChaves({ avisos: true, oportunidades: true }, prefs(true, true, true))).toEqual({});
  });

  it("a geral acompanha: desliga com o último tipo, e religar manda as três", () => {
    expect(pedidoDeChaves({ avisos: false, oportunidades: false }, prefs(true, true, true))).toEqual({
      geral: false,
      avisos: false,
      oportunidades: false,
    });
    expect(pedidoDeChaves({ avisos: false, oportunidades: false }, prefs(true, true, false))).toEqual({
      geral: false,
      avisos: false,
    });
    // Com a geral desligada, os tipos gravados como ligados não aparecem na tela:
    // religar só a geral os ligaria por tabela.
    expect(pedidoDeChaves({ avisos: true, oportunidades: false }, prefs(false, true, true))).toEqual({
      geral: true,
      avisos: true,
      oportunidades: false,
    });
    // Sem o painel lido, as três.
    expect(pedidoDeChaves({ avisos: true, oportunidades: false }, undefined)).toEqual({
      geral: true,
      avisos: true,
      oportunidades: false,
    });
  });

  it("o estado curto, do selo do hub e do rodapé da gaveta", () => {
    expect(estadoCurto(prefs(true, true, true), false)).toBe("ligado");
    expect(estadoCurto(prefs(true, true, false), false)).toBe("so_avisos");
    expect(estadoCurto(prefs(true, false, true), false)).toBe("so_oportunidades");
    expect(estadoCurto(prefs(false, true, true), false)).toBe("desligado");
    expect(estadoCurto(prefs(false, false, false, true), false)).toBe("travado");
  });

  it("com marca própria a chave de oportunidades não conta: nunca `ligado` nem `so_oportunidades`", () => {
    expect(estadoCurto(prefs(true, true, true), true)).toBe("so_avisos");
    expect(estadoCurto(prefs(true, true, false), true)).toBe("so_avisos");
    expect(estadoCurto(prefs(true, false, true), true)).toBe("desligado");
    expect(estadoCurto(prefs(false, true, true), true)).toBe("desligado");
    expect(estadoCurto(prefs(false, false, false, true), true)).toBe("travado");
    // Só os avisos travados no `.env`: com marca própria é a única chave que existe.
    const soAvisosTravados = { ...prefs(true, false, true), travadas: { geral: false, avisos: true, oportunidades: false } };
    expect(estadoCurto(soAvisosTravados, true)).toBe("travado");
    expect(estadoCurto(soAvisosTravados, false)).toBe("so_oportunidades");
    // A escolha gravada não muda: é ela que as escritas mandam de volta.
    expect(chavesNaTela(prefs(true, true, true))).toEqual({ avisos: true, oportunidades: true });
  });

  it("o ponto do ícone não acende para o que já foi visto", () => {
    const painel = {
      marca_propria: false,
      preferencias: prefs(true, true, true),
      estreia: { apresentacao_vista: true, busca_liberada: true, ja_buscou: true },
      faixa: null,
      estado: { ultima_confirmacao: null, ultima_tentativa: null, situacao: "recusado" },
      recados: [],
    } as const;
    expect(pontoDoIcone(painel, false)).toBe("erro");
    expect(pontoDoIcone(painel, true)).toBeNull();
  });
});
