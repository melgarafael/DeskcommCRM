/**
 * Foto de perfil do contato colocada pela EQUIPE (migration 9663).
 *
 * O produto já guardava a foto que o WhatsApp devolve: o cron `contact-avatars`
 * baixa a imagem e grava em `<org>/avatars/<contato>.jpg` — caminho estável por
 * contato, com `upsert`. Quem não tem foto no WhatsApp (prospecção, formulário,
 * fornecedor) ficava só com as iniciais, e a ficha não oferecia porta nenhuma.
 *
 * Três decisões que este arquivo concentra, e todas são de contrato:
 *
 * 1. **O arquivo manual NÃO mora no caminho do cron.** O cron usa
 *    `<org>/avatars/<contato>.jpg`; aqui é `<org>/avatars/manual/<uuid>.<ext>`.
 *    O `uuid` impede que duas trocas simultâneas se sobrescrevam, e a pasta
 *    separada garante que um contato que passou de 'manual' para 'whatsapp'
 *    (remoção) nunca faça o cron herdar um arquivo que não é dele.
 *
 * 2. **O bucket é o `whatsapp-media`, e reusar é o caminho seguro.** Ele já é
 *    privado, e a varredura de órfãos (`fn_enfileirar_midia_vencida`, passo 2) já
 *    alcança `<org>/avatars/…` — a pasta `manual/` inclusive. Na anonimização, os
 *    dois caminhos enfileiram o arquivo manual: o pedido formal, pela cascata do
 *    app (`lib/lgpd/redact-cascade.ts`), com o `podeApagarAvatarManual` daqui; o
 *    botão da ficha, pela `fn_lgpd_cascade_redact_contact` (passo 0b, migration
 *    9663), que confere a mesma forma no banco. Um bucket novo exigiria policy
 *    própria e entrada nas duas pontas; esquecer uma seria pior que o defeito.
 *
 * 3. **Tipo decidido pelos BYTES, nunca pelo `file.type`.** O cliente escolhe
 *    esse campo. `farejarTipo` (de `lib/branding/logo-arquivo.ts`) reconhece PNG
 *    e JPEG pela assinatura; WebP fica de fora de propósito até alguém medir que
 *    o WhatsApp manda WebP ao ponto de precisar — o produto não converte imagem.
 */
import { farejarTipo, podeApagar } from "@/lib/branding/logo-arquivo";

/** Mesmo bucket da mídia do WhatsApp: já é privado e a varredura de órfãos já o alcança. */
export const BUCKET_DO_AVATAR = "whatsapp-media";

/**
 * Teto do arquivo enviado. 2 MB é o dobro do que uma foto de perfil precisa
 * (o cron aceita bem menos) e ainda assim cabe numa requisição de celular em
 * rede ruim — quem escolhe a imagem está no navegador, não num lote.
 */
export const TAMANHO_MAXIMO_DO_AVATAR = 2 * 1024 * 1024;

/** Valor da coluna `contacts.avatar_source` para foto colocada pela equipe. */
export const ORIGEM_MANUAL = "manual";

/** Valor da coluna `contacts.avatar_source` para foto baixada do WhatsApp. */
export const ORIGEM_WHATSAPP = "whatsapp";

const EXTENSAO_POR_TIPO: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
};

/**
 * Caminho do objeto manual: `<org>/avatars/manual/<uuid>.<png|jpg>`.
 *
 * O nome é UUID puro — sem o id do contato — de propósito: é a forma que
 * `podeApagar` (a cerca de exclusão do logo, reutilizada aqui) aceita, e ela
 * existe para que o único nome apagável seja um aleatório sem nenhum dado do
 * cliente dentro. Nome fora dessa forma = recusa de exclusão, por desenho.
 */
export function caminhoDoAvatarManual(
  organizationId: string,
  tipo: string,
  sufixo: string,
): string {
  const extensao = EXTENSAO_POR_TIPO[tipo];
  if (!extensao) {
    // Erro de programação, não de entrada: quem chega aqui já passou pelo
    // `farejarTipo`. Falhar alto evita gravar um objeto sem extensão.
    throw new Error(`Tipo sem extensão mapeada: ${tipo}`);
  }
  return `${organizationId}/avatars/manual/${sufixo}.${extensao}`;
}

/**
 * Pode-se APAGAR este objeto? — a mesma asserção que protege o logo da
 * instalação, e pelo mesmo motivo estrutural: o caminho anterior é lido do
 * BANCO e a remoção roda como `service_role`, que ignora RLS.
 *
 * O ataque, aplicado aqui: quem conseguir gravar um `avatar_storage_path`
 * arbitrário (escrita direta no banco, versão antiga do produto, clone com dado
 * legado) faria a rota apagar o arquivo de OUTRA organização ao trocar a foto
 * do próprio contato. Recusar custa um objeto órfão; não recusar custa arquivo
 * de cliente alheio.
 */
export function podeApagarAvatarManual(
  caminho: string | null | undefined,
  organizationId: string,
): caminho is string {
  return podeApagar(caminho, `${organizationId}/avatars/manual/`);
}

/**
 * Reexportado para que rota e teste leiam a MESMA régua de tipo. Duplicar a
 * chamada em cada lado é como as duas pontas divergem na primeira mudança.
 */
export { farejarTipo };
