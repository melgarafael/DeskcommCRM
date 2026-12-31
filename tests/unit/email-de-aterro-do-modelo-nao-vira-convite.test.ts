import { describe, expect, it } from "vitest";
import { z } from "zod";

import { allTools } from "@/lib/mcp/tools";
import { ehEmailDeAterro, higienizarEmailsDeAterro } from "@/lib/mcp/email-de-aterro";

/**
 * O E-MAIL QUE O MODELO INVENTA PARA "NÃO SEI" NÃO PODE RECUSAR A MARCAÇÃO — a
 * guarda da CLASSE de campos de e-mail.
 *
 * ═══ O defeito, medido em produção (#6253) ══════════════════════════════════
 *
 * O agente consultou os horários, o cliente escolheu um, e `crm_book_appointment`
 * foi chamado 10 vezes seguidas sem marcar nada — todas com `success: true` no
 * audit. O argumento trazia `guest_email: "paulo@example.com"`: o modelo preenche
 * TODO campo opcional, mesmo sem ter o dado, e `example.com` é o e-mail dele para
 * "não sei". A ferramenta recusa `convidado_fora_da_equipe` ANTES de tentar
 * reservar, manda "marque de novo SEM guest_email" — e o modelo volta a preencher,
 * porque preencher tudo é o comportamento dele, não uma escolha. O laço só termina
 * no fim do turno, com "precisa verificar a reserva".
 *
 * É o MESMO defeito do uuid de aterro (`lib/mcp/uuid-de-aterro.ts`), trocando a
 * sentinela: um campo opcional preenchido "para dizer que não sei" envenena a
 * chamada. A cura também é a mesma: tratar e-mail de enchimento como ausência na
 * fronteira, com a pergunta feita ao SCHEMA — pode este campo faltar?
 *
 * ═══ Por que ESTE conjunto de domínios ══════════════════════════════════════
 *
 * RFC 2606 reserva para documentação e exemplo os domínios `example.com`,
 * `example.org`, `example.net` e os TLDs `.test`, `.example`, `.invalid` —
 * nenhum recebe e-mail real. E o Zod DEIXA PASSAR todos eles: `z.string().email()`
 * valida FORMA, não existência. Um endereço `@example.com` é indistinguível, para
 * o schema, de um convite legítimo — exatamente como a nil era um uuid válido.
 *
 * `@example.com.br` fica de FORA de propósito: `.br` é um registro real, e um
 * domínio de exemplo sob ele (`example.com.br`) pode ser de uma empresa de
 * verdade. A guarda de borda não decide negócio.
 */

/** O que um modelo escreve quando quer dizer "não sei" — e o Zod deixa passar. */
const ATERRO = "paulo@example.com";
/** Um e-mail legítimo — o controle que separa "sentinela" de "e-mail qualquer". */
const BOM = "paulo@clinica.com.br";

type Shape = Record<string, z.ZodTypeAny>;

/** O campo é um e-mail? Perguntado ao schema, com controle negativo. */
function ehCampoEmail(s: z.ZodTypeAny): boolean {
  return (
    s.safeParse(BOM).success &&
    !s.safeParse("nao-e-email").success &&
    !s.safeParse("sem-arroba").success
  );
}

/** O campo aceita ausência? É isto que separa opcional de obrigatório. */
function aceitaAusencia(s: z.ZodTypeAny): { sim: boolean; valor: unknown } {
  const r = s.safeParse(undefined);
  return { sim: r.success, valor: r.success ? r.data : undefined };
}

interface CampoEmail {
  tool: string;
  campo: string;
  schema: z.ZodTypeAny;
}

function camposDeEmail(): { opcionais: CampoEmail[]; obrigatorios: CampoEmail[] } {
  const opcionais: CampoEmail[] = [];
  const obrigatorios: CampoEmail[] = [];
  for (const t of allTools) {
    for (const [campo, schema] of Object.entries((t.inputSchema ?? {}) as Shape)) {
      if (typeof schema?.safeParse !== "function") continue;
      if (!ehCampoEmail(schema)) continue;
      (aceitaAusencia(schema).sim ? opcionais : obrigatorios).push({ tool: t.name, campo, schema });
    }
  }
  return { opcionais, obrigatorios };
}

describe("o e-mail que o modelo inventa não vira convite", () => {
  it("a varredura ENCONTRA campos — uma lista vazia passaria por vacuidade", () => {
    // O controle. Sem ele, quebrar `ehCampoEmail` deixa a guarda VERDE sobre um
    // conjunto vazio — a forma mais silenciosa de uma guarda morrer.
    const { opcionais } = camposDeEmail();
    expect(opcionais.length).toBeGreaterThanOrEqual(1);
  });

  it("TODO campo de e-mail opcional colapsa o endereço de aterro para a ausência", () => {
    const vazam: string[] = [];
    for (const { tool, campo, schema } of camposDeEmail().opcionais) {
      for (const sentinela of [
        ATERRO,
        "paulo@EXAMPLE.COM",
        " paulo@example.com ",
        "equipe@mail.example.org",
        "equipe@agenda.test",
        "equipe@agenda.example",
        "equipe@agenda.invalid",
      ]) {
        const { limpos } = higienizarEmailsDeAterro({ [campo]: schema }, { [campo]: sentinela });
        if (limpos[campo] !== undefined) vazam.push(`${tool}.${campo} (${sentinela})`);
      }
    }

    expect(
      [...new Set(vazam)].map((v) => v.replace(/ \(.*\)$/, "")).sort(),
      "estes campos deixam o e-mail de aterro virar convite. O efeito não é erro: é a " +
        "recusa `convidado_fora_da_equipe` ANTES de reservar, e o modelo preenche o campo " +
        "de novo — o laço do #6253, dez chamadas `ok` e nenhum compromisso no banco.",
    ).toEqual([]);
  });

  it("campo OBRIGATÓRIO de e-mail não é tocado — a recusa que ensina vale mais", () => {
    // Apagar a chave de um campo obrigatório trocaria uma recusa nomeada por um
    // erro de validação de protocolo, que o modelo lê pior.
    const { obrigatorios } = camposDeEmail();
    for (const { campo, schema } of obrigatorios) {
      const { limpos, descartados } = higienizarEmailsDeAterro({ [campo]: schema }, { [campo]: ATERRO });
      expect(descartados).toEqual([]);
      expect(limpos[campo]).toBe(ATERRO);
    }
  });

  it("e-mail LEGÍTIMO atravessa intacto — a guarda não pode comer dado bom", () => {
    for (const { campo, schema } of camposDeEmail().opcionais) {
      const { limpos, descartados } = higienizarEmailsDeAterro({ [campo]: schema }, { [campo]: BOM });
      expect(descartados).toEqual([]);
      expect(limpos[campo]).toBe(BOM);
    }
  });
});

describe("ehEmailDeAterro — o predicado", () => {
  it("reconhece os domínios que a RFC 2606 reserva para exemplo", () => {
    expect(ehEmailDeAterro("paulo@example.com")).toBe(true);
    expect(ehEmailDeAterro("equipe@example.org")).toBe(true);
    expect(ehEmailDeAterro("equipe@example.net")).toBe(true);
    expect(ehEmailDeAterro("equipe@mail.example.com")).toBe(true);
    expect(ehEmailDeAterro("equipe@agenda.test")).toBe(true);
    expect(ehEmailDeAterro("equipe@agenda.example")).toBe(true);
    expect(ehEmailDeAterro("equipe@agenda.invalid")).toBe(true);
    expect(ehEmailDeAterro("PAULO@EXAMPLE.COM")).toBe(true);
    expect(ehEmailDeAterro("  paulo@example.com  ")).toBe(true);
    expect(ehEmailDeAterro("")).toBe(true);
    expect(ehEmailDeAterro("   ")).toBe(true);
  });

  it("NÃO reconhece e-mail legítimo — nem domínio de exemplo sob registro real", () => {
    // `example.com.br` NÃO é reservado: `.br` é real, e o domínio pode ter dono.
    expect(ehEmailDeAterro("paulo@clinica.com.br")).toBe(false);
    expect(ehEmailDeAterro("paulo@example.com.br")).toBe(false);
    expect(ehEmailDeAterro("paulo@example.org.br")).toBe(false);
    expect(ehEmailDeAterro("paulo@exemplo.com")).toBe(false);
    expect(ehEmailDeAterro(BOM)).toBe(false);
    expect(ehEmailDeAterro(undefined)).toBe(false);
    expect(ehEmailDeAterro(42)).toBe(false);
    expect(ehEmailDeAterro("sem-arroba")).toBe(false);
  });

  it("o Zod REALMENTE aceita o endereço de aterro — é por isso que esta guarda existe", () => {
    // Se um dia o zod recusar `@example.com`, este caso cai e a guarda vira
    // redundante. Melhor descobrir por um teste vermelho do que mantendo código
    // que não protege mais nada.
    const email = z.string().email();
    expect(email.safeParse(ATERRO).success).toBe(true);
    expect(email.safeParse("equipe@agenda.invalid").success).toBe(true);
    expect(email.safeParse("").success).toBe(false);
  });
});

describe("campo que NÃO é de e-mail não é tocado", () => {
  // O predicado diz sim para `""` e para texto que cita um `@example.com`. Sem
  // perguntar ao schema se o campo é de e-mail, o vazio que tem significado
  // ("vazio apaga o que o tipo sugeriu", "vazio limpa") sumia do payload.
  function shapeDe(nome: string): Shape {
    const t = allTools.find((x) => x.name === nome);
    if (!t) throw new Error(`tool ${nome} sumiu do catálogo`);
    return t.inputSchema as Shape;
  }

  it("`location_details: \"\"` do crm_book_appointment segue no payload", () => {
    const { limpos, descartados } = higienizarEmailsDeAterro(shapeDe("crm_book_appointment"), {
      location_details: "",
    });
    expect(descartados).toEqual([]);
    expect(limpos.location_details).toBe("");
  });

  it("`description: \"\"` do crm_update_stage segue no payload", () => {
    const { descartados } = higienizarEmailsDeAterro(shapeDe("crm_update_stage"), { description: "" });
    expect(descartados).toEqual([]);
  });

  it("nota que cita um endereço de exemplo segue no payload", () => {
    const { descartados } = higienizarEmailsDeAterro(shapeDe("crm_book_appointment"), {
      notes: "cliente escreveu de joao@example.com",
    });
    expect(descartados).toEqual([]);
  });
});
