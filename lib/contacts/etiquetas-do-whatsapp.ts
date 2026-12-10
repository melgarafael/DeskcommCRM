/**
 * #5296 (saída 3) — AS ETIQUETAS DO WHATSAPP BUSINESS VIRAM ETIQUETAS DO CRM.
 *
 * Quem já usa o aplicativo WhatsApp Business organiza a base por etiquetas do
 * próprio WhatsApp. A importação única (uma passada, nunca sincronização) lê as
 * etiquetas da conexão pareada, as conversas de cada uma e SOMA a etiqueta aos
 * contatos que já existem no CRM — a MESMA união da saída 2
 * (`uniaoDeEtiquetas`, `acrescentarEtiquetasAoContato`). Nada de segunda régua:
 * o que muda aqui é só a ORIGEM do marcador.
 *
 * ─── O que este módulo decide (e o que ele NÃO decide) ──────────────────────
 *
 * 1. **Só etiqueta de NEGÓCIO entra.** O transporte devolve, no mesmo endpoint,
 *    as listas embutidas do WhatsApp (Não lidas, Grupos, Favoritos, Leads) —
 *    elas moram no mesmo lugar que as etiquetas. `type` é o campo que as separa:
 *    `5` = personalizada, `4` = modelo do WhatsApp, ausente/`0` = etiqueta
 *    antiga (anterior às listas). As demais são descartadas, senão "Grupos"
 *    viraria etiqueta de contato no CRM.
 *
 * 2. **A grafia gravada é a régua que já existe.** O nome sai por
 *    `normalizarTag` (a mesma da tela, do CSV e do lote) — não inventamos
 *    caixa nem formato novos. A deduplicação por ACENTO é só CHAVE DE
 *    COMPARAÇÃO desta passada ("Ação" e "acao" são a mesma etiqueta): o valor
 *    gravado continua o da primeira aparição. Contra o que o contato já tem a
 *    comparação é a exata, como na saída 2 — a mesma limitação, declarada.
 *
 * 3. **Conversa que não é 1:1 não tem telefone.** Grupo (`@g.us`), `@lid`
 *    (identidade sem número, quando o store não traduz), status e difusão não
 *    casam com contato nenhum; contam em `semTelefone` em vez de virar ficha.
 *    A importação NÃO cria contato: ela etiqueta quem já está no CRM.
 */

import { normalizarTag } from "./tag-normalizada";

/** O que o transporte devolve por etiqueta — só o que a decisão precisa. */
export interface EtiquetaLida {
  id: string;
  nome: string;
  /**
   * `type` do WhatsApp: 5 personalizada, 4 modelo, 0/ausente antiga, 1 Não
   * lidas, 2 Grupos, 3 Favoritos, 16 Leads. `null` = o provedor não informou.
   */
  tipo?: number | null;
  /** `false` = lista que o usuário desligou no aplicativo. */
  ativa?: boolean | null;
}

export interface EtiquetaImportavel {
  id: string;
  /** Já normalizado pela régua de etiqueta do CRM (`normalizarTag`). */
  nome: string;
}

/**
 * Os `type` que representam etiqueta de negócio. `0` cobre também o ausente: é
 * como o WhatsApp marca as etiquetas criadas antes de existirem as listas.
 */
const TIPOS_DE_NEGOCIO = new Set([0, 4, 5]);

/**
 * Chave de comparação que ignora acento. Derivada do nome JÁ normalizado, e
 * usada só para decidir "é a mesma etiqueta?" dentro desta passada: o CRM não
 * tem (e esta feature não cria) normalização sem acento para `contacts.tags`.
 */
function chaveSemAcento(nome: string): string {
  return nome.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

/**
 * As etiquetas que valem virar marcador de contato, já normalizadas e sem
 * repetição — a PRIMEIRA grafia vence, para a ordem do WhatsApp ser preservada.
 */
export function etiquetasImportaveis(lidas: readonly EtiquetaLida[]): EtiquetaImportavel[] {
  const vistas = new Set<string>();
  const saida: EtiquetaImportavel[] = [];
  for (const lida of lidas) {
    if (lida.ativa === false) continue;
    if (!TIPOS_DE_NEGOCIO.has(lida.tipo ?? 0)) continue;
    const nome = normalizarTag(lida.nome ?? "");
    if (nome === "") continue;
    const chave = chaveSemAcento(nome);
    if (vistas.has(chave)) continue;
    vistas.add(chave);
    saida.push({ id: lida.id, nome });
  }
  return saida;
}

/** Os sufixos de JID que identificam conversa 1:1 com telefone por trás. */
const SUFIXOS_UM_A_UM = ["@c.us", "@s.whatsapp.net"] as const;

/**
 * O telefone E.164 de uma conversa 1:1, ou `null` quando não há telefone.
 *
 * Grupo, `@lid`, status e difusão ficam de fora de propósito: casar `@lid` por
 * dígitos ligaria a conversa de uma pessoa ao telefone de outra. O piso de 8
 * dígitos é o do menor número nacional plausível — JID truncado não vira
 * telefone.
 */
export function telefoneDoChatId(chatId: string): string | null {
  if (typeof chatId !== "string") return null;
  const sufixo = SUFIXOS_UM_A_UM.find((s) => chatId.endsWith(s));
  if (!sufixo) return null;
  const digitos = chatId.slice(0, -sufixo.length).replace(/\D/g, "");
  return digitos.length >= 8 ? `+${digitos}` : null;
}

export interface PlanoDeEtiquetas {
  /** Um item por telefone, com TODAS as etiquetas que ele recebe. */
  porTelefone: Array<{ telefone: string; etiquetas: string[] }>;
  /** Conversas 1:1 distintas (por etiqueta) que o WhatsApp devolveu. */
  conversas: number;
  /** Conversas sem telefone: grupo, @lid, status, difusão. */
  semTelefone: number;
}

/**
 * Agrupa as etiquetas por telefone. A ordem é a da primeira aparição: o
 * telefone que aparece na etiqueta 1 vem antes do que só aparece na 2, e as
 * etiquetas de um mesmo telefone seguem a ordem em que o WhatsApp as listou.
 */
export function planoDeEtiquetas(
  entrada: ReadonlyArray<{ nome: string; chatIds: readonly string[] }>,
): PlanoDeEtiquetas {
  const porTelefone = new Map<string, string[]>();
  let conversas = 0;
  // Por chatId, não por etiqueta: o mesmo @lid em duas etiquetas é UMA conversa
  // sem contato, como o telefone em duas etiquetas é UMA entrada de porTelefone.
  const semTelefone = new Set<string>();

  for (const { nome, chatIds } of entrada) {
    const tag = normalizarTag(nome);
    if (tag === "") continue;
    // O mesmo chat repetido na MESMA etiqueta é uma conversa só; o mesmo chat
    // em duas etiquetas é a mesma conversa com dois marcadores.
    const vistos = new Set<string>();
    for (const chatId of chatIds) {
      if (vistos.has(chatId)) continue;
      vistos.add(chatId);
      conversas += 1;
      const telefone = telefoneDoChatId(chatId);
      if (telefone === null) {
        semTelefone.add(chatId);
        continue;
      }
      const atuais = porTelefone.get(telefone) ?? [];
      if (!atuais.includes(tag)) atuais.push(tag);
      porTelefone.set(telefone, atuais);
    }
  }

  return {
    porTelefone: [...porTelefone].map(([telefone, etiquetas]) => ({ telefone, etiquetas })),
    conversas,
    semTelefone: semTelefone.size,
  };
}
