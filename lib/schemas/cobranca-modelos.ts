import { z } from "zod";

/** Lista de `provedor/modelo`; sem vírgula, que é o separador da lista gravada na instalação. */
export const listaDeModelosSchema = z.strictObject({
  modelos: z.array(z.string().trim().max(200).regex(/^[a-z0-9_-]+\/[^\s,]+$/)).max(200),
});
