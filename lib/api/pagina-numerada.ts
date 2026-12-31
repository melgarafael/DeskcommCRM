import { z } from "zod";

/** Parâmetros do modo página; a ausência de `page` preserva a API anterior. */
export const paginaNumeradaSchema = z.object({
  page: z.coerce.number().int().min(1).max(100000),
  per_page: z.coerce.number().int().min(1).max(100).default(20),
});

export function lerPaginaNumerada(params: URLSearchParams) {
  if (!params.has("page")) return null;
  return paginaNumeradaSchema.safeParse({
    page: params.get("page"),
    per_page: params.get("per_page") ?? undefined,
  });
}
