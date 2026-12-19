/**
 * O contato do CRM SAI para a agenda do celular (#5011).
 *
 * ─── O caminho que faltava ──────────────────────────────────────────────────
 *
 * A sincronização só ia do aparelho para o CRM (#2736): `listPhonebook` lê a
 * agenda, `fn_upsert_wa_contact` grava o contato. O sentido contrário não
 * existia. O atendente dá nome ao lead — ou a IA o preenche na conversa — e no
 * celular o cliente continua aparecendo como número; quando ele liga fora do
 * CRM, ninguém sabe quem é. O único vCard que o produto escrevia era o export
 * em LOTE da tela de Contatos (#2759, papel `manager`), e o que a ficha precisa
 * é do cartão de UM contato, com o nome do CRM, para o celular importar.
 *
 * ─── O writer é UM só ───────────────────────────────────────────────────────
 *
 * O cartão sai de `vcardDoContato` (`lib/contacts/exportar.ts`) — o MESMO
 * writer do export e do `buildVcard` do envio de contato. Um segundo writer
 * seria uma segunda resposta para o escape do RFC 6350, e elas divergem no
 * primeiro nome com `;` ou `,`: `;` separa os componentes de `N` e `,` separa
 * listas, então dentro de um nome os dois viajam como `\;` e `\,`. Sem isso,
 * `Silva; Filhos` chega à agenda como `Silva` e `Loja, Ltda.` é lida como dois
 * pedaços (#5662). O que esta camada acrescenta é a DECISÃO de quem entra e a
 * forma do que sai:
 *
 *   - o nome é o do CRM (`name` antes de `display_name`), nunca o `pushname` do
 *     WhatsApp — o nome de perfil é do cliente, não do cadastro;
 *   - o título vai em UMA linha (cadastro importado de planilha traz `\n`);
 *   - o telefone só vira `TEL` quando é telefone: um campo com "sem número" no
 *     lugar do número poria lixo na agenda do aparelho;
 *   - o titular anonimizado a pedido NÃO volta por aqui (LGPD). A anonimização
 *     já zera nome e telefone; a guarda é para que um resquício de dado não
 *     reabra o cadastro por um caminho que a pessoa não pediu;
 *   - o lote para no MESMO teto da sincronização que já existe: 500 por vez.
 */
import { vcardDoContato } from "@/lib/contacts/exportar";
import { normalizePhoneForDisplay } from "@/lib/messaging/contact-card";

/** O teto da sincronização da agenda (#2736) — o lote daqui usa a mesma régua. */
export const TETO_POR_VEZ = 500;

/** O recorte da ficha que o cartão usa. */
export interface ContatoParaAAgenda {
  name?: string | null;
  display_name?: string | null;
  phone_number?: string | null;
  email?: string | null;
  /** O titular apagado a pedido não sai para a agenda do celular (LGPD). */
  is_anonymized?: boolean | null;
}

/** Título em uma linha só: quebra de linha no cadastro partiria o cartão. */
function emLinhaUnica(valor: string | null | undefined): string {
  return (valor ?? "").replace(/\s+/g, " ").trim();
}

/**
 * O nome que a agenda do celular vai mostrar: o nome do CRM, e só na falta dele
 * o `display_name`. Nome em branco não conta como nome — um cadastro só com
 * espaços cairia no rótulo vazio.
 */
export function nomeParaAAgenda(contato: ContatoParaAAgenda): string | null {
  const nome = emLinhaUnica(contato.name);
  if (nome) return nome;
  const exibicao = emLinhaUnica(contato.display_name);
  return exibicao || null;
}

/**
 * O telefone em E.164 de exibição — a forma que o aparelho casa com o WhatsApp.
 * O que não tem cara de telefone (menos de 8 ou mais de 15 dígitos) vira
 * `null`: cartão sem `TEL` é melhor que cartão com um número inventado.
 */
export function telefoneParaAAgenda(contato: ContatoParaAAgenda): string | null {
  const bruto = emLinhaUnica(contato.phone_number);
  if (!bruto) return null;
  const digitos = bruto.replace(/\D/g, "");
  if (digitos.length < 8 || digitos.length > 15) return null;
  return normalizePhoneForDisplay(bruto);
}

/**
 * UM cartão para a agenda do celular — vCard 3.0 com `N`, `FN`, `TEL` e
 * `EMAIL`. `null` quando não há nome nem telefone (nada apresentável) e quando
 * o titular foi anonimizado a pedido.
 */
export function cartaoParaAAgenda(contato: ContatoParaAAgenda): string | null {
  if (contato.is_anonymized) return null;
  const nome = nomeParaAAgenda(contato);
  const telefone = telefoneParaAAgenda(contato);
  const email = emLinhaUnica(contato.email);
  if (!nome && !telefone && !email) return null;
  return vcardDoContato({
    name: nome,
    display_name: null,
    phone_number: telefone,
    email: email || null,
  });
}

/**
 * O arquivo com N cartões, cortado em `TETO_POR_VEZ`. O corte é do LOTE, como
 * na sincronização: um clique não pode mandar 20 mil cartões para o runtime.
 */
export function cartoesParaAAgenda(
  contatos: readonly ContatoParaAAgenda[],
  teto: number = TETO_POR_VEZ,
): string {
  return contatos
    .slice(0, Math.max(0, teto))
    .map(cartaoParaAAgenda)
    .filter((cartao): cartao is string => cartao !== null)
    .join("");
}

/**
 * `contato-<slug>.vcf` — o nome do arquivo que o celular mostra ao abrir o
 * cartão. O slug só tem minúscula, dígito e hífen: `;`, `,`, `/` e `..` do
 * nome do contato não podem virar caminho no download.
 */
export function nomeDoArquivoDaAgenda(nome: string | null | undefined): string {
  const slug = emLinhaUnica(nome)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return slug ? `contato-${slug}.vcf` : "contato.vcf";
}
