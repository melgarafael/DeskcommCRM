/**
 * A PRÉVIA DO LINK DE UM CASO (#5377).
 *
 * O link do aviso abre a lista de casos com `?caso=<uuid>`, e a prévia que o
 * WhatsApp monta para ele saía da `generateMetadata` de `app/layout.tsx`: a
 * descrição de marketing do produto e o título da tela de login ("Entrar").
 * Quem recebia o link lia o anúncio do CRM, não o caso.
 *
 * Duas decisões, e as duas são de SEGURANÇA, não de estética:
 *
 * **A descrição é fixa.** A prévia é montada por um terceiro a partir de uma
 * página que pode não exigir login; nome de cliente e assunto não entram ali.
 * O título é só `Caso #…` — o mesmo código curto que a equipe já leu no aviso.
 *
 * **A página não é indexada.** `robots.index = false` mantém o link fora de
 * buscador: o endereço de um caso não é conteúdo público, é atalho de trabalho.
 */
import { codigoCurtoDoCaso } from "./codigo-curto-do-caso";

/** A frase da prévia — sem nome de cliente, sem assunto, sem promessa falsa. */
export const DESCRICAO_DO_CASO = "Abra no CRM para responder.";

export interface MetadadosDoCaso {
  title: string;
  description: string;
  robots: { index: false; follow: false };
  openGraph: { title: string; description: string; type: "website" };
}

/**
 * Função total: `caso` vem da query string, que é texto livre de quem chama.
 * Sem id válido, a tela continua sendo a lista — e o título diz isso, em vez de
 * prometer um caso que a página não vai abrir.
 */
export function metadadosDoCaso(caso: string | null | undefined): MetadadosDoCaso {
  const codigo = codigoCurtoDoCaso(caso);
  const title = codigo ? `Caso ${codigo}` : "Casos";
  return {
    title,
    description: DESCRICAO_DO_CASO,
    robots: { index: false, follow: false },
    openGraph: { title, description: DESCRICAO_DO_CASO, type: "website" },
  };
}
