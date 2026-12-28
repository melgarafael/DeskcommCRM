/**
 * O PORTÃO DA INSTALAÇÃO da faturação do negócio (#6420, fatia 1).
 *
 * A faturação de uma empresa não é usada pela maioria das instalações: entra
 * como MÓDULO OPCIONAL da instalação, por flag
 * (`MODULO_FATURACAO_DO_NEGOCIO` em `platform_config`,
 * `lib/instalacao/modulos.ts`), desligado por padrão.
 *
 * Dois níveis, como manda a doutrina:
 *   - a INSTALAÇÃO decide se a faturação existe (esta chave);
 *   - a TELA e a API só expõem os campos `billing_*` com a chave ligada.
 *
 * FALHA FECHADA: erro de banco, `platform_config` ilegível, valor estranho ou
 * ambiente sem cliente de serviço = DESLIGADO. `moduloLigado` já falha fechado;
 * o `try` aqui cobre o `createAdminClient()` que lança sem as variáveis de
 * ambiente — o mesmo molde de `lib/revisao-por-km/modulo.ts`.
 */
import { moduloLigado } from "@/lib/instalacao/modulos";
import { MODULO_FATURACAO_DO_NEGOCIO } from "@/lib/leads/faturacao";
import { createAdminClient } from "@/lib/supabase/admin";

/** Para a rota e para o handler: lê a chave a cada vez, como as telas e rotas. */
export async function faturacaoDoNegocioLigada(): Promise<boolean> {
  try {
    return await moduloLigado(createAdminClient(), MODULO_FATURACAO_DO_NEGOCIO);
  } catch {
    return false;
  }
}
