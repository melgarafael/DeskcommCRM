/**
 * O contato do CRM SAI para a agenda do celular (#5011).
 *
 * O caminho que existia era só o de IDA: o botão "Sincronizar agenda" importa
 * para o CRM o que está salvo no aparelho (#2736). Quem atende pelo CRM dá nome
 * ao lead — ou a IA preenche durante a conversa — e no celular o cliente
 * continua aparecendo só como número. O único vCard que o produto sabia
 * escrever era o export em LOTE da tela de Contatos, de gerente para baixo: não
 * havia cartão de UM contato para pôr na agenda do aparelho.
 *
 * O cartão que vai para a agenda tem de sair com o NOME DO CRM — `contacts.name`
 * antes de `display_name`, nunca o nome de perfil do WhatsApp — e com `N` e `FN`
 * escapados como o RFC 6350 manda: `;` separa os componentes de `N` e `,`
 * separa listas de valores, então dentro de um nome os dois viajam como `\;` e
 * `\,`. Sem o escape, `Silva; Filhos` chega à agenda como `Silva` e
 * `Loja, Ltda.` é lida como dois pedaços (#5662).
 *
 * O teto do lote é o mesmo da sincronização que já existe: 500 por vez.
 */
import { describe, expect, it } from "vitest";

import { parseVcard } from "@/lib/messaging/contact-card";
import {
  TETO_POR_VEZ,
  cartaoParaAAgenda,
  cartoesParaAAgenda,
  nomeDoArquivoDaAgenda,
  nomeParaAAgenda,
} from "@/lib/contacts/para-a-agenda-do-celular";

const NOME_COM_SEPARADORES = "Silva; Filhos, Ltda.";

function linhaDoCartao(cartao: string, campo: "N" | "FN"): string {
  const linha = cartao.split("\n").find((l) => l.startsWith(`${campo}:`));
  if (!linha) throw new Error(`cartão sem ${campo}: ${cartao}`);
  return linha.slice(campo.length + 1);
}

/**
 * Divide um valor de `N` nos cinco componentes do RFC 6350 — respeitando o
 * escape, que é justamente o que se está medindo: um `;` cru vira componente
 * novo (e corta o nome), um `\;` não.
 */
function componentesDeN(valor: string): string[] {
  const partes: string[] = [];
  let atual = "";
  for (let i = 0; i < valor.length; i++) {
    const c = valor[i]!;
    if (c === "\\" && i + 1 < valor.length) {
      atual += c + valor[i + 1]!;
      i++;
      continue;
    }
    if (c === ";") {
      partes.push(atual);
      atual = "";
      continue;
    }
    atual += c;
  }
  partes.push(atual);
  return partes;
}

describe("o cartão de UM contato para a agenda do celular (#5011)", () => {
  it("⭐ `;` e `,` do nome saem escapados no `N` e no `FN` (RFC 6350)", () => {
    const cartao = cartaoParaAAgenda({
      name: NOME_COM_SEPARADORES,
      phone_number: "5511987654321",
    });
    expect(cartao).not.toBeNull();

    const esperado = "Silva\\; Filhos\\, Ltda.";
    expect(linhaDoCartao(cartao!, "FN")).toBe(esperado);
    expect(linhaDoCartao(cartao!, "N")).toBe(`${esperado};;;;`);

    // A prova que o escape serve para alguma coisa: o `N` continua com os
    // cinco componentes e o nome inteiro mora no primeiro deles.
    const componentes = componentesDeN(linhaDoCartao(cartao!, "N"));
    expect(componentes).toHaveLength(5);
    expect(componentes[0]).toBe(esperado);
  });

  it("⭐ o nome do CRM é o que vai — `display_name` só entra quando não há nome", () => {
    const comNome = cartaoParaAAgenda({
      name: "Maria da Silva",
      display_name: "maria do zap",
      phone_number: "5511987654321",
    })!;
    expect(linhaDoCartao(comNome, "FN")).toBe("Maria da Silva");
    expect(comNome).not.toContain("maria do zap");

    const soDisplay = cartaoParaAAgenda({
      name: null,
      display_name: "Loja, Ltda.",
      phone_number: "5511987654321",
    })!;
    expect(linhaDoCartao(soDisplay, "FN")).toBe("Loja\\, Ltda.");
    expect(linhaDoCartao(soDisplay, "N")).toBe("Loja\\, Ltda.;;;;");
  });

  it("o nome vai em UMA linha: quebra de linha do cadastro não parte o cartão", () => {
    const cartao = cartaoParaAAgenda({
      name: "Maria\nSilva\r\nSouza",
      phone_number: "5511987654321",
    })!;
    expect(linhaDoCartao(cartao, "FN")).toBe("Maria Silva Souza");
    expect(cartao.split("\n").filter((l) => l.startsWith("FN:"))).toHaveLength(1);
  });

  it("o telefone do CRM vira `TEL` no formato que Android e iOS escrevem", () => {
    const cartao = cartaoParaAAgenda({
      name: "Maria da Silva",
      phone_number: "5511987654321",
    })!;
    expect(cartao).toContain("BEGIN:VCARD");
    expect(cartao).toContain("VERSION:3.0");
    expect(cartao).toContain("TEL;TYPE=CELL,VOICE:+5511987654321");
    expect(cartao.trimEnd().endsWith("END:VCARD")).toBe(true);

    // Telefone que não é telefone não vira `TEL` — melhor cartão só de nome do
    // que um número inventado na agenda do aparelho.
    const semTelefone = cartaoParaAAgenda({ name: "Maria da Silva", phone_number: "sem número" })!;
    expect(semTelefone).not.toContain("TEL");
  });

  it("o reader do próprio produto devolve o nome inteiro (round-trip)", () => {
    const lido = parseVcard(
      cartaoParaAAgenda({ name: NOME_COM_SEPARADORES, phone_number: "5511987654321" })!,
    );
    expect(lido).not.toBeNull();
    expect(lido!.name).toBe(NOME_COM_SEPARADORES);
  });

  it("o cartão é do contato COM nome — anonimizado e cadastro sem identidade não saem", () => {
    expect(cartaoParaAAgenda({ name: "  ", display_name: null, phone_number: null })).toBeNull();
    // O titular apagado a pedido não volta para a agenda do celular, mesmo que
    // a linha ainda traga nome e telefone (a anonimização os zera; esta é a
    // guarda de que um dado remanescente não reabre o cadastro).
    expect(
      cartaoParaAAgenda({
        name: "Titular Apagado",
        phone_number: "5511987654321",
        is_anonymized: true,
      }),
    ).toBeNull();
    expect(nomeParaAAgenda({ name: "  ", display_name: "Loja, Ltda." })).toBe("Loja, Ltda.");
    expect(nomeParaAAgenda({ name: "", display_name: "" })).toBeNull();
  });

  it("⭐ o lote para no teto de 500 por vez, como a sincronização que já existe", () => {
    expect(TETO_POR_VEZ).toBe(500);

    const muitos = Array.from({ length: 501 }, (_, i) => ({
      name: `Contato ${i + 1}`,
      phone_number: `551198765${String(i).padStart(4, "0")}`,
    }));
    const arquivo = cartoesParaAAgenda(muitos);
    expect(arquivo.match(/BEGIN:VCARD/g)).toHaveLength(500);
    expect(arquivo).toContain("FN:Contato 500");
    expect(arquivo).not.toContain("FN:Contato 501");
  });

  it("o nome do arquivo é o nome do contato, seguro para o sistema de arquivos", () => {
    expect(nomeDoArquivoDaAgenda("Silva; Filhos, Ltda.")).toBe("contato-silva-filhos-ltda.vcf");
    expect(nomeDoArquivoDaAgenda("  ")).toBe("contato.vcf");
    expect(nomeDoArquivoDaAgenda("../../etc/passwd")).toBe("contato-etc-passwd.vcf");
  });
});
