import { z } from "zod";

import { IDIOMAS, type Idioma } from "@/lib/i18n/idiomas";

/**
 * Corpo de `POST /api/v1/tenants/provision`.
 *
 * Não é o schema de `tenant-creation.ts` (aquele é do formulário de criação
 * por platform admin — plano, convite, interface —, nenhum dos quais existe
 * aqui). `integration` nomeia quem provisiona e entra no slug e no escopo da
 * chave; por isso é um identificador curto, sem espaço nem barra.
 *
 * Os campos opcionais são do formulário "teste grátis" no site do revendedor
 * (`docs/saas/teste-pelo-site.md`). Sem eles, o contrato é o de sempre.
 */
export const provisionTenantSchema = z
  .object({
    integration: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9][a-z0-9-]{1,30}$/),
    external_id: z.string().trim().min(1).max(200),
    organization_name: z.string().trim().min(1).max(200),
    owner_email: z.string().trim().email(),
    owner_name: z.string().trim().min(1).max(200),
    /**
     * `true` = quem vai operar é a PESSOA, pelas telas: ela recebe um e-mail para
     * criar a senha, e a resposta não traz `api_key` (ninguém a usaria). É o que
     * liga um formulário "teste grátis" do site do revendedor a esta rota.
     */
    access_email: z.boolean().optional(),
    /**
     * Com `access_email`: a resposta traz também o link de criar a senha, para o botão
     * da página de sucesso. Só na chamada em que a conta NASCE — ver a rota.
     */
    access_link: z.boolean().optional(),
    /** Com que idioma, fuso e país a empresa nasce. Ausentes, os padrões da instalação. */
    locale: z
      .string()
      .trim()
      .refine((v): v is Idioma => (IDIOMAS as readonly string[]).includes(v), "Idioma não oferecido nesta instalação.")
      .optional(),
    timezone: z.string().trim().min(1).max(64).optional(),
    country: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/)
      .optional(),
    /** O IP de quem preencheu o formulário — o limite por pessoa. Só vale com `access_email`. */
    client_ip: z.string().trim().min(2).max(64).optional(),
  })
  .strict();

export type ProvisionTenantInput = z.infer<typeof provisionTenantSchema>;
