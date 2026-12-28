/**
 * Supabase admin client (service role). BYPASSA RLS.
 *
 * REGRA CRÍTICA: handlers que usam este client DEVEM filtrar `organization_id`
 * manualmente, resolvido de fonte confiável (cookie, JWT validado, webhook
 * secret, path token) — NUNCA do request body.
 *
 * Uso permitido:
 *  - Webhook handlers (WAHA, Nuvemshop)
 *  - Cron / workers
 *  - Onboarding / admin operations explícitas
 *  - Health check (read-only)
 *
 * Uso PROIBIDO:
 *  - Qualquer rota acionada por usuário final em fluxo normal
 *  - Substituir auth por conveniência
 */

import { createClient as createSupabaseClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import { fetchDoServidor } from "@/lib/supabase/fetch-do-servidor";
import { fetchSemPessoal } from "@/lib/supabase/sem-pessoal";
import { urlDoSupabaseNoServidor } from "@/lib/supabase/url-do-servidor";

let _admin: SupabaseClient | null = null;
let _adminSemPessoal: SupabaseClient | null = null;

/**
 * `semPessoal`: o cliente do token de integração, cujas LEITURAS não trazem contato pessoal nem o
 * que é dele (`lib/supabase/sem-pessoal.ts`). A escrita é a mesma do cliente comum.
 */
export function createAdminClient({ semPessoal = false }: { semPessoal?: boolean } = {}): SupabaseClient {
  if (semPessoal) return (_adminSemPessoal ??= criar(fetchSemPessoal));
  return (_admin ??= criar((fetchBase) => fetchBase));
}

function criar(envolver: (fetchBase: typeof globalThis.fetch) => typeof globalThis.fetch): SupabaseClient {
  return createSupabaseClient(
    // #1082: base na URL pública (origem dos links que este client gera) e o
    // endereço interno só no transporte, no `global.fetch` — mesma regra de
    // `lib/supabase/server.ts`.
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.SUPABASE_SERVICE_ROLE_KEY,
    {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
      global: {
        fetch: envolver(
          fetchDoServidor(
            urlDoSupabaseNoServidor(env.SUPABASE_SERVER_URL, env.NEXT_PUBLIC_SUPABASE_URL),
            env.NEXT_PUBLIC_SUPABASE_URL,
          ),
        ),
        headers: {
          "X-Client-Info": "deskcomm-crm/admin",
        },
      },
    },
  );
}
