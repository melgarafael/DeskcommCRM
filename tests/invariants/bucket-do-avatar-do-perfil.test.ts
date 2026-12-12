import { describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

/**
 * O bucket da foto do perfil (#6002, migration 9697) chega a quem instala pelo
 * `baseline.sql` — o kit self-host não aplica `migrations/`. Sem o bloco no
 * apêndice, a rota `/api/v1/profile/avatar` sobe e todo envio falha no Storage.
 */
describe("`profile-avatars` no baseline", () => {
  it("existe PRIVADO, com o teto e os tipos que a rota supõe", () => {
    const linha = lastLine(
      sql(`select public::text || '|' || file_size_limit::text || '|' ||
                  coalesce(array_to_string(allowed_mime_types, ','), 'NULO')
             from storage.buckets where id = 'profile-avatars';`),
    );
    // 2097152 = `TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL` (lib/profile/avatar.ts).
    expect(linha).toBe("false|2097152|image/png,image/jpeg,image/webp");
  });

  it("NENHUMA policy de `storage.objects` nomeia o bucket — leitura e escrita só pelas rotas", () => {
    const policies = lastLine(
      sql(`select coalesce(string_agg(policyname, ',' order by policyname), 'NENHUMA')
             from pg_policies
            where schemaname = 'storage' and tablename = 'objects'
              and (coalesce(qual, '') || coalesce(with_check, '')) like '%profile-avatars%';`),
    );
    expect(policies).toBe("NENHUMA");
  });
});
