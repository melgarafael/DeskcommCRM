/**
 * OS CAMPOS PERSONALIZADOS DO CONTATO EM MODO DE LEITURA (issue #5256).
 *
 * ─── O defeito que este arquivo fecha ──────────────────────────────────────
 *
 * O campo de contato (`escopo: "contato"`, #2791) mora em
 * `contacts.custom_fields` e só aparecia no diálogo de EDIÇÃO. Quem abria a
 * ficha — o lugar onde a operação lê o cliente — não via o valor: tinha de
 * clicar em "Editar" para consultá-lo, e o clique sugere que algo vai mudar.
 *
 * ─── AS RÉGUAS ─────────────────────────────────────────────────────────────
 *
 * 1. **A DEFINIÇÃO vem do funil, o VALOR do contato.** O chamador passa as
 *    mesmas definições que o diálogo de edição recebe (`camposPorEscopo(...,
 *    "contato")`), na ordem em que o funil as declara — a ficha não tem régua
 *    própria de quais campos existem.
 * 2. **SÓ O QUE TEM VALOR APARECE.** Ausente, `null`, branco, lista vazia:
 *    nada de "Rótulo: —". Um campo vazio ao lado dos preenchidos leria como
 *    cadastro quebrado, e a seção inteira some quando nenhum campo tem valor.
 * 3. **O VALOR COMO O EDITOR O GRAVA.** Moeda usa a moeda da ORGANIZAÇÃO
 *    (`valorDoCampoDeMoeda`, a mesma do card e do editor); data ISO
 *    (`YYYY-MM-DD`, o que o `input type="date"` grava) vira `dd/MM/yyyy` pelos
 *    PEDAÇOS — `new Date("2026-03-15")` nasce à meia-noite em UTC e no fuso da
 *    tela voltaria 14/03; booleano, lista e opção usam `valorLegivel`
 *    (`lib/leads/compras-do-contato.ts`), que já traduz `Sim`/`Não` e troca o
 *    `value` canônico pelo `label` da opção.
 * 4. **CONDICIONAL CONTINUA CONDICIONAL.** O filtro de `mostrar_quando`
 *    (`camposVisiveis`) é o MESMO do editor: campo escondido pela condição não
 *    aparece na leitura de um valor que a edição também não mostra.
 *
 * ─── O QUE FICA DE FORA ────────────────────────────────────────────────────
 *
 * `type: "file"`: o anexo mora em `crm_lead_attachments` (preso a um NEGÓCIO),
 * nunca em `contacts.custom_fields` — não há valor a ler aqui, e o editor já
 * diz isso na ficha. Objeto que não é escalar nem lista também sai: `String()`
 * dele seria `[object Object]` na cara de quem atende.
 */
import { valorDoCampoDeMoeda } from "@/lib/leads/campo-de-moeda";
import { valorLegivel } from "@/lib/leads/compras-do-contato";
import type { CustomFieldDef } from "@/lib/schemas/settings";
import { camposVisiveis } from "@/lib/schemas/mostrar-quando";
import { MOEDA_PADRAO } from "@/lib/money";

/** Uma linha da seção: o rótulo da definição e o valor já legível. */
export interface LinhaDoCampoDoContato {
  chave: string;
  rotulo: string;
  valor: string;
}

/**
 * O valor de UM campo como a ficha o lê — ou `null` para "não aparece".
 *
 * Pura e exportada à parte porque é a parte que os testes de tela provam por
 * tipo, sem depender de onde a seção está montada.
 */
export function formatarValorDoCampo(
  campo: Pick<CustomFieldDef, "type" | "options">,
  valor: unknown,
  moeda: string = MOEDA_PADRAO,
): string | null {
  if (valor === null || valor === undefined) return null;
  // Anexo de contato não existe (ver cabeçalho); nada a mostrar.
  if (campo.type === "file") return null;

  if (campo.type === "currency") {
    // O editor grava NÚMERO em unidades da moeda (`1250.5`), não centavos —
    // `CustomFieldsEditor.gravarMoeda` divide os centavos do parser por 100.
    // String numérica é aceita pela mesma leitura do editor.
    const numero =
      typeof valor === "number"
        ? valor
        : typeof valor === "string" && valor.trim() !== ""
          ? Number(valor)
          : null;
    if (numero !== null && Number.isFinite(numero)) return valorDoCampoDeMoeda(numero, moeda);
  }

  if (campo.type === "date" && typeof valor === "string") {
    const partes = /^(\d{4})-(\d{2})-(\d{2})$/.exec(valor.trim());
    if (partes) return `${partes[3]}/${partes[2]}/${partes[1]}`;
  }

  // O resto é a régua de leitura que o produto já usa para campo
  // personalizado: booleano vira Sim/Não, lista vira os rótulos das opções,
  // número vira texto, branco vira `null`.
  return valorLegivel(valor, campo.options);
}

/**
 * As linhas da seção "Campos personalizados" da ficha.
 *
 * Vazio quer dizer "não desenha a seção" — quem chama decide, e nenhum lugar
 * inventa um título sem linhas embaixo.
 */
export function linhasDosCamposEmLeitura(
  campos: readonly CustomFieldDef[],
  valores: Record<string, unknown> | null | undefined,
  moeda: string = MOEDA_PADRAO,
): LinhaDoCampoDoContato[] {
  if (!valores || typeof valores !== "object" || Array.isArray(valores)) return [];
  const linhas: LinhaDoCampoDoContato[] = [];
  for (const campo of camposVisiveis(campos, valores)) {
    const valor = formatarValorDoCampo(campo, valores[campo.key], moeda);
    if (valor === null) continue;
    linhas.push({ chave: campo.key, rotulo: campo.label, valor });
  }
  return linhas;
}
