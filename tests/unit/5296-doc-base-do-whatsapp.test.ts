// @vitest-environment node
/**
 * #5296 (saída 1) — O PASSO A PASSO "TRAZER A BASE DO WHATSAPP BUSINESS".
 *
 * A saída 1 da issue não é código: é a instrução que faz a saída 2 e a saída 3
 * serem USÁVEIS por quem tem a base organizada nas etiquetas do aplicativo.
 * Documento que promete caminho inexistente é a classe de defeito que o gate
 * `documentacao-aponta-para-o-que-existe` cataloga; este aqui prende o
 * conteúdo: cada caminho com o nome do botão que a pessoa vê, a coluna da
 * planilha, o separador aceito, o teto de etiquetas e o que a importação NÃO
 * faz (não cria contato, não sincroniza de volta).
 *
 * A saída 4 (sincronização contínua nos dois sentidos) é DECISÃO DE PRODUTO —
 * o documento dela precisa dizer, em letra, que a sincronização não existe e
 * qual pergunta está aberta. Documento que cala a pendência vira promessa.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const DOC = join(__dirname, "..", "..", "docs", "features", "etiquetas-do-whatsapp-business.md");

function documento(): string {
  return readFileSync(DOC, "utf8");
}

describe("#5296 — o passo a passo da base do WhatsApp Business", () => {
  it("existe e não é resumo de uma linha", () => {
    const texto = documento();
    expect(texto.length).toBeGreaterThan(1800);
  });

  it("traz os TRÊS caminhos com o nome literal do botão de cada um", () => {
    const texto = documento();
    // Saída 1 (planilha), saída 2 (opção de acrescentar) e o lote manual —
    // os três nomes são os que a tela mostra hoje.
    expect(texto).toContain("Importar CSV");
    expect(texto).toContain("Acrescentar etiquetas aos contatos que já existem");
    expect(texto).toContain("Adicionar etiqueta");
    // Saída 3: a importação única pela conexão por QR.
    expect(texto).toContain("Importar etiquetas do WhatsApp");
  });

  it("ensina a coluna e o separador que a importação de planilha aceita", () => {
    const texto = documento();
    expect(texto).toMatch(/`etiquetas`/);
    expect(texto).toContain(";");
    expect(texto).toMatch(/`tags`/);
  });

  it("declara os limites reais: não cria contato, não mexe no WhatsApp, teto de 20", () => {
    const texto = documento();
    // Caixa alta no começo da frase é estilo, não conteúdo: a asserção é a
    // regra, não a capitalização.
    expect(texto).toMatch(/não cria contato/i);
    expect(texto).toMatch(/não altera o whatsapp/i);
    expect(texto).toContain("20");
  });

  it("a saída 4 é declarada AUSENTE, com a pergunta de produto aberta", () => {
    const texto = documento();
    expect(texto).toMatch(/não existe sincroniza/i);
    // A frase quebra linha no markdown: o `\s+` compara o TEXTO, não a quebra.
    expect(texto).toMatch(/qual\s+lado\s+manda|quem\s+manda/i);
    expect(texto).toMatch(/decisão de produto/i);
  });
});
