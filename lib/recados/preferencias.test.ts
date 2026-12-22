// @vitest-environment node
/**
 * As chaves do canal (desenho: C6) e o "pedido para ver" (C5, a).
 */
import { describe, expect, it } from "vitest";

import {
  aplicarEscolha,
  resolverPreferencias,
  tipoLigado,
  TIPOS,
  type AmbienteDosRecados,
  type PedidoDeEscolha,
} from "./preferencias";

const SEM_AMBIENTE: AmbienteDosRecados = {};
function linhas(g?: string, a?: string, o?: string): Map<string, string> {
  const pares: Array<[string, string | undefined]> = [
    ["RECADOS_GERAL", g],
    ["RECADOS_AVISOS", a],
    ["RECADOS_OPORTUNIDADES", o],
  ];
  return new Map(pares.filter((par): par is [string, string] => par[1] !== undefined));
}

describe("resolução de cada chave", () => {
  it("sem linha nenhuma: ligado (o padrão, para quem nunca escolheu)", () => {
    expect(resolverPreferencias(new Map(), SEM_AMBIENTE)).toMatchObject({ geral: true, avisos: true, oportunidades: true });
  });

  it("linha no banco: só `ligado` liga", () => {
    expect(resolverPreferencias(linhas("ligado", "desligado", "qualquer"), SEM_AMBIENTE)).toMatchObject({
      geral: true,
      avisos: false,
      oportunidades: false,
    });
  });

  it("`.env` com `desligado` vence o banco e trava; `.env` com `ligado` não religa", () => {
    const p = resolverPreferencias(linhas("ligado", "ligado", "ligado"), { RECADOS_GERAL: "desligado" });
    expect(p.geral).toBe(false);
    expect(p.travadas.geral).toBe(true);
    const q = resolverPreferencias(linhas("desligado", "desligado", "desligado"), {
      RECADOS_GERAL: "ligado",
      RECADOS_AVISOS: "ligado",
      RECADOS_OPORTUNIDADES: "ligado",
    });
    expect(q).toMatchObject({ geral: false, avisos: false, oportunidades: false });
    expect(q.travadas).toEqual({ geral: false, avisos: false, oportunidades: false });
  });
});

describe("efetivo por tipo", () => {
  it("aviso = geral e avisos; oportunidade = geral e oportunidades", () => {
    expect(tipoLigado(TIPOS.aviso, linhas("desligado", "ligado", "ligado"), SEM_AMBIENTE)).toBe(false);
    expect(tipoLigado(TIPOS.oportunidade, linhas("ligado", "ligado", "desligado"), SEM_AMBIENTE)).toBe(false);
    expect(tipoLigado(TIPOS.aviso, linhas("ligado", "ligado", "desligado"), SEM_AMBIENTE)).toBe(true);
  });

  it("tipo novo, comercial e sem linha própria, não nasce ligado", () => {
    const novo = { chave: "RECADOS_MARCAS_DE_TERCEIROS", comercial: true };
    expect(tipoLigado(novo, linhas("desligado", "ligado", "ligado"), SEM_AMBIENTE)).toBe(false);
    expect(tipoLigado(novo, linhas("ligado", "ligado", "desligado"), SEM_AMBIENTE)).toBe(false);
    expect(tipoLigado(novo, linhas("ligado", "desligado", "ligado"), SEM_AMBIENTE)).toBe(true);
  });
});

describe("aplicarEscolha", () => {
  const de = (pedido: PedidoDeEscolha, l = new Map<string, string>(), amb = SEM_AMBIENTE) => aplicarEscolha(pedido, l, amb);

  it("grava SEMPRE as três linhas, com o efetivo atual mais a mudança", () => {
    const r = de({ oportunidades: false, origem: "recado" });
    expect(r.ok && r.linhas).toEqual({
      RECADOS_GERAL: "ligado",
      RECADOS_AVISOS: "ligado",
      RECADOS_OPORTUNIDADES: "desligado",
    });
  });

  it("ligar uma chave em Configurações é pedido para ver", () => {
    const tudoDesligado = linhas("desligado", "desligado", "desligado");
    const r = de({ geral: true, avisos: true, origem: "configuracoes" }, tudoDesligado);
    expect(r.ok && r.pediuParaVer).toBe(true);
    expect(r.ok && r.para).toEqual({ geral: true, avisos: true, oportunidades: false });
  });

  it("não é pedido: desligar uma deixando a outra ligada, Desligar tudo, e toda origem que não é Configurações", () => {
    expect(de({ oportunidades: false, origem: "configuracoes" })).toMatchObject({ pediuParaVer: false });
    expect(de({ geral: false, avisos: false, oportunidades: false, origem: "configuracoes" })).toMatchObject({
      pediuParaVer: false,
    });
    const tudoDesligado = linhas("desligado", "desligado", "desligado");
    // "Manter só os avisos" e "Desfazer" religam, mas vêm da faixa de estreia.
    expect(de({ geral: true, avisos: true, oportunidades: false, origem: "estreia" }, tudoDesligado)).toMatchObject({
      pediuParaVer: false,
    });
    expect(de({ geral: true, avisos: true, oportunidades: true, origem: "estreia" }, tudoDesligado)).toMatchObject({
      pediuParaVer: false,
    });
    expect(de({ oportunidades: true, origem: "recado" }, tudoDesligado)).toMatchObject({ pediuParaVer: false });
  });

  it("ligar uma chave travada pelo `.env` é recusado", () => {
    expect(de({ geral: true, origem: "configuracoes" }, new Map(), { RECADOS_GERAL: "desligado" })).toEqual({
      ok: false,
      motivo: "travado",
      interruptor: "geral",
    });
  });
});

describe("nenhuma sequência de cliques religa oportunidades por omissão", () => {
  type Acao = "desligar" | "manter_so_avisos" | "ligar_avisos" | "nao_receber_oportunidades" | "desfazer";
  const PEDIDOS: Record<Exclude<Acao, "desfazer">, PedidoDeEscolha> = {
    desligar: { geral: false, avisos: false, oportunidades: false, origem: "estreia" },
    manter_so_avisos: { geral: true, avisos: true, oportunidades: false, origem: "estreia" },
    ligar_avisos: { geral: true, avisos: true, origem: "configuracoes" },
    nao_receber_oportunidades: { oportunidades: false, origem: "recado" },
  };
  const ACOES: Acao[] = ["desligar", "manter_so_avisos", "ligar_avisos", "nao_receber_oportunidades", "desfazer"];

  function sequencias(tamanho: number): Acao[][] {
    if (tamanho === 0) return [[]];
    return sequencias(tamanho - 1).flatMap((s) => ACOES.map((a) => [...s, a]));
  }

  it("depois de um Desligar, oportunidades ficam desligadas (todas as sequências de até 4 ações)", () => {
    let conferidas = 0;
    for (let n = 1; n <= 4; n++) {
      for (const resto of sequencias(n)) {
        // Começa no padrão (nada escolhido) e desliga; o Desfazer desfaz a ação anterior do resto.
        let atual = new Map<string, string>();
        const historico: Map<string, string>[] = [];
        const primeiro = aplicarEscolha(PEDIDOS.desligar, atual, SEM_AMBIENTE);
        if (!primeiro.ok) throw new Error("desligar não pode falhar");
        atual = new Map(Object.entries(primeiro.linhas));
        for (const acao of resto) {
          if (acao === "desfazer") {
            const anterior = historico.pop();
            if (anterior) atual = anterior;
          } else {
            const r = aplicarEscolha(PEDIDOS[acao], atual, SEM_AMBIENTE);
            if (!r.ok) throw new Error(`${acao} falhou`);
            historico.push(atual);
            atual = new Map(Object.entries(r.linhas));
          }
          expect(resolverPreferencias(atual, SEM_AMBIENTE).oportunidades, [...resto].join(" → ")).toBe(false);
          expect(atual.size, "toda escolha grava as três linhas").toBe(3);
          conferidas += 1;
        }
      }
    }
    expect(conferidas).toBeGreaterThan(500);
  });
});
