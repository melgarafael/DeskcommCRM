import { fail } from "@/lib/api/wrappers";
import { textoDoAssistente } from "./textos";

/** A rota resolve o idioma da sessão; o contrato e os códigos de erro não mudam. */
export function falhaDoAssistente(idioma?: string | null): typeof fail {
  return (code, message, status, options) =>
    fail(code, textoDoAssistente(message, idioma), status, options);
}
