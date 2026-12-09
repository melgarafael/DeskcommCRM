/**
 * A REGRA PURA da escolha de identificadores na tela (#5391, fatia 5).
 *
 * O formulário é simples de olhar e fácil de errar em três pontos, e os três
 * são aritmética de conjunto — não precisam de DOM para serem provados:
 *
 *   1. a lista oferecida é a INTERSEÇÃO do vocabulário da configuração com o
 *      que o TRANSPORTE manda de fato. Oferecer `fbc` no Google (que não tem
 *      cookie de Pixel) ou `fn` (que o `UserIdentifier` dele não aceita) é
 *      vender uma escolha que nunca chega ao provedor — e, se exigida, um
 *      evento que nunca sai;
 *   2. desmarcar um dado exigido TEM de tirá-lo do mínimo. Sem isso, o mínimo
 *      passa a apontar para fora do enviado, que é a regra impossível que o
 *      CHECK `<@` do banco recusa;
 *   3. a lista que sai é canônica e sem repetição, para o payload da tela não
 *      variar de forma conforme a ordem em que as caixas foram clicadas.
 *
 * A paridade com `identificadores-do-envio.ts` é cobrada aqui de propósito: a
 * lista oferecida é uma cópia (o módulo do transporte importa `node:crypto` e
 * não pode entrar no pacote do cliente). Cópia sem guarda é divergência
 * esperando acontecer.
 *
 * Roda com: pnpm test:unit tests/unit/escolha-dos-identificadores.test.ts
 */
import { describe, expect, it } from "vitest";

import {
  IDENTIFICADORES_DA_META as ENVIADOS_PELA_META,
  IDENTIFICADORES_DO_GOOGLE as ENVIADOS_PELO_GOOGLE,
} from "@/lib/conversoes/identificadores-do-envio";
import {
  identificadoresPadrao,
  valoresDosIdentificadores,
} from "@/lib/conversoes/identificadores-da-conversao";
import {
  alternarEnviado,
  alternarExigido,
  erroDaEscolha,
  escolhaInicial,
  identificadoresOferecidos,
  paraPayload,
  podeSerExigido,
} from "@/lib/conversoes/escolha-dos-identificadores";

const valores = (plataforma: "meta" | "google") =>
  identificadoresOferecidos(plataforma).map((i) => i.valor);

describe("a tela oferece só o que o transporte manda", () => {
  it("⭐ a lista da Meta é a do transporte, sem inventar nem esquecer nome", () => {
    expect(valores("meta")).toEqual([...ENVIADOS_PELA_META]);
  });

  it("⭐ a lista do Google é a do transporte — telefone e e-mail, não o vocabulário inteiro", () => {
    expect(valores("google")).toEqual([...ENVIADOS_PELO_GOOGLE]);
    // O vocabulário da configuração é MAIOR: é essa diferença que a tela não
    // pode mostrar como se fosse escolha.
    expect(valoresDosIdentificadores("google").length).toBeGreaterThan(valores("google").length);
  });

  it("todo valor oferecido existe no vocabulário da configuração", () => {
    for (const plataforma of ["meta", "google"] as const) {
      for (const valor of valores(plataforma)) {
        expect(valoresDosIdentificadores(plataforma), `${plataforma}:${valor}`).toContain(valor);
      }
    }
  });
});

describe("estado inicial", () => {
  it("sem regra, parte do padrão da plataforma — o payload de hoje", () => {
    expect(escolhaInicial("meta", null).enviados).toEqual(identificadoresPadrao("meta"));
    expect(escolhaInicial("meta", null).exigidos).toEqual([]);
    expect(escolhaInicial("google", null).enviados).toEqual(identificadoresPadrao("google"));
  });

  it("com regra, mostra o que está gravado", () => {
    const escolha = escolhaInicial("meta", {
      identificadores: ["ph", "em"],
      identificadoresExigidos: ["em"],
    });
    expect(escolha).toEqual({ enviados: ["ph", "em"], exigidos: ["em"] });
  });

  it("não esconde a combinação inválida: é ela que a tela precisa recusar", () => {
    const escolha = escolhaInicial("meta", {
      identificadores: ["ph"],
      identificadoresExigidos: ["em"],
    });
    expect(escolha.exigidos).toEqual(["em"]);
    expect(erroDaEscolha("meta", escolha)).toBe("exigido_fora_do_envio");
  });
});

describe("alternar caixas", () => {
  const base = { enviados: ["ph"], exigidos: [] as string[] };

  it("desmarcar o enviado tira o mesmo dado do mínimo", () => {
    const comMinimo = alternarExigido(base, "ph", true);
    expect(comMinimo.exigidos).toEqual(["ph"]);
    const semEnviar = alternarEnviado(comMinimo, "ph", false);
    expect(semEnviar.enviados).toEqual([]);
    expect(semEnviar.exigidos).toEqual([]);
  });

  it("não deixa exigir um dado que não está sendo enviado", () => {
    const tentativa = alternarExigido(base, "em", true);
    expect(tentativa.exigidos).toEqual([]);
  });

  it("remover do mínimo mantém o dado no envio", () => {
    const comMinimo = alternarExigido({ enviados: ["ph"], exigidos: ["ph"] }, "ph", false);
    expect(comMinimo).toEqual({ enviados: ["ph"], exigidos: [] });
  });

  // Nenhum código preenche `DadosDoContato.pais` (leitura-da-atribuicao.ts):
  // exigir país faz toda conversão da etapa sair pulada.
  it("⭐ não deixa exigir o país enquanto o CRM não o preenche — enviar continua livre", () => {
    const comPais = alternarEnviado(base, "country", true);
    expect(comPais.enviados).toContain("country");
    expect(podeSerExigido("country")).toBe(false);
    expect(alternarExigido(comPais, "country", true).exigidos).toEqual([]);
    // Controle: o mesmo caminho aceita um dado que o CRM preenche.
    expect(alternarExigido(comPais, "ph", true).exigidos).toEqual(["ph"]);
  });

  it("exigência de país já gravada pode ser desmarcada", () => {
    const gravada = { enviados: ["ph", "country"], exigidos: ["country"] };
    expect(alternarExigido(gravada, "country", false).exigidos).toEqual([]);
  });
});

describe("o que vai para a action", () => {
  it("sai na ordem do vocabulário, sem repetição", () => {
    expect(paraPayload("meta", { enviados: ["fbc", "ph", "ph"], exigidos: ["fbc"] })).toEqual({
      identificadores: ["ph", "fbc"],
      identificadores_exigidos: ["fbc"],
    });
  });

  it("lista vazia é recusada antes de virar payload", () => {
    expect(erroDaEscolha("meta", { enviados: [], exigidos: [] })).toBe("nenhum_dado");
  });

  it("combinação válida não tem erro", () => {
    expect(erroDaEscolha("meta", { enviados: ["ph", "em"], exigidos: ["em"] })).toBeNull();
    expect(erroDaEscolha("google", { enviados: ["ph"], exigidos: [] })).toBeNull();
  });
});
