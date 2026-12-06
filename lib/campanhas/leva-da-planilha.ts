/**
 * A ETIQUETA DA LEVA — o que transforma "planilha que acabei de subir" em
 * recorte de campanha.
 *
 * A tela Nova campanha reaproveita a importação de Contatos: os contatos são
 * gravados pelo MESMO caminho (dedupe por telefone/e-mail/CPF, telefone
 * normalizado, tags da coluna `tags` separadas por `;` ou `|`). O que a
 * campanha precisa, e a importação sozinha não dá, é saber QUAIS contatos
 * vieram daquela planilha — a importação não guarda lote.
 *
 * A saída é a que o próprio suporte já ensinava à mão: uma etiqueta única por
 * leva, aplicada pelo servidor no ato da importação (`tag` do multipart). A
 * campanha filtra por ela (`audience_filter.com_alguma_tag`), e a etiqueta fica
 * visível na ficha do contato — quem quiser reusar a lista amanhã filtra pela
 * mesma etiqueta em Contatos.
 *
 * ─── Por que um nome legível, e não um UUID ────────────────────────────────
 *
 * Quem opera vê esta etiqueta no filtro de etiquetas, na ficha e no vocabulário
 * da organização. `planilha-20261205-ab12f9` diz de onde veio e quando; um UUID
 * seria uma linha ilegível repetida em toda tela. O sufixo aleatório existe
 * porque duas planilhas no mesmo dia precisam de etiquetas diferentes — a data
 * sozinha juntaria as duas listas.
 *
 * O teto de 40 caracteres é o da etiqueta de contato (`normalizarTag`), e o
 * formato cabe nele com folga: `planilha-` (9) + data (8) + hífen (1) + sufixo
 * (6) = 24.
 */
import { normalizarTag } from "@/lib/contacts/tag-normalizada";
import { randomId } from "@/lib/random-id";

/** O prefixo fixo: é por ele que se reconhece, na tela, uma etiqueta de leva. */
export const PREFIXO_DA_LEVA = "planilha";

const TAMANHO_DO_SUFIXO = 6;

function doisDigitos(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * A etiqueta da leva: `planilha-AAAAMMDD-xxxxxx`.
 *
 * `agora` e `sufixo` existem para o teste fixar a saída — em produção os dois
 * saem do relógio e do acaso. O sufixo é reduzido a `[a-z0-9]`, então qualquer
 * UUID serve: `randomId` é quem o produz, porque em self-host sem TLS o browser
 * não expõe o gerador de UUID do `crypto`.
 */
export function etiquetaDaLeva(agora: Date = new Date(), sufixo?: string): string {
  const data = `${agora.getFullYear()}${doisDigitos(agora.getMonth() + 1)}${doisDigitos(agora.getDate())}`;
  const bruto = sufixo ?? randomId().replace(/-/g, "");
  const limpo = bruto.toLowerCase().replace(/[^a-z0-9]/g, "");
  const final = (limpo || "000000").padEnd(TAMANHO_DO_SUFIXO, "0").slice(0, TAMANHO_DO_SUFIXO);
  return normalizarTag(`${PREFIXO_DA_LEVA}-${data}-${final}`);
}

/** O teto de `com_alguma_tag` no filtro de audiência (`filtroDeAudienciaSchema`). */
export const MAXIMO_DE_ETIQUETAS_NO_FILTRO = 10;

/**
 * Acrescenta a etiqueta da leva ao campo "Com alguma destas etiquetas" sem
 * perder o que a pessoa já tinha digitado.
 *
 * O campo é texto separado por vírgula (a tela o converte em lista), então a
 * comparação é pelo item já aparado — `vip, vip` viraria duas entradas iguais
 * na consulta.
 *
 * No teto de 10 do filtro, a etiqueta da leva ENTRA e a lista cede o último
 * item digitado: a leva é o critério que esta tela acabou de criar, e o
 * servidor recusaria a campanha com 11 etiquetas. A troca é visível — o campo
 * mostra o que vai ser enviado.
 */
export function acrescentarEtiqueta(atuais: string, etiqueta: string): string {
  const itens = atuais
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (itens.includes(etiqueta)) return itens.join(",");
  const comEspaco = [...itens.slice(0, MAXIMO_DE_ETIQUETAS_NO_FILTRO - 1), etiqueta];
  return comEspaco.join(",");
}
