import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { after } from "next/server";

import { audit } from "@/lib/audit";
import { avisarDispositivoNovo } from "@/lib/auth/avisos-de-login";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { cookieSecure } from "@/lib/supabase/cookie-secure";

export const COOKIE_DISPOSITIVO_CONHECIDO = "dispositivo_conhecido";
const UM_ANO_SEG = 31_536_000;

export async function reconhecerDispositivo(
  userId: string,
  acesso: { ip: string | null; userAgent: string | null; requestId: string | null },
): Promise<void> {
  try {
    const jar = await cookies();
    const doCookie = jar.get(COOKIE_DISPOSITIVO_CONHECIDO)?.value;
    const token = doCookie && /^[A-Za-z0-9_-]{43}$/.test(doCookie) ? doCookie : randomBytes(32).toString("base64url");
    jar.set(COOKIE_DISPOSITIVO_CONHECIDO, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: cookieSecure(),
      maxAge: UM_ANO_SEG,
      path: "/",
    });

    const hash = createHash("sha256").update(token).digest("hex");
    const admin = createAdminClient();
    const { data, error } = await admin
      .from("auth_dispositivos_conhecidos")
      .select("token_hash")
      .eq("user_id", userId);
    if (error) throw error;
    const conhecidos = (data ?? []).map((d) => d.token_hash as string);

    const quando = new Date();
    const { error: erroAoGravar } = await admin
      .from("auth_dispositivos_conhecidos")
      .upsert({ user_id: userId, token_hash: hash, ultimo_acesso_em: quando.toISOString() });
    if (erroAoGravar) throw erroAoGravar;
    if (conhecidos.length === 0 || conhecidos.includes(hash)) return;

    after(async () => {
      await admin
        .from("auth_dispositivos_conhecidos")
        .delete()
        .eq("user_id", userId)
        .lt("ultimo_acesso_em", new Date(quando.getTime() - UM_ANO_SEG * 1000).toISOString());
      const email = await avisarDispositivoNovo(admin, userId, { ...acesso, quando });
      await audit({
        action: "auth.login_dispositivo_novo",
        actorUserId: userId,
        resourceType: "user",
        resourceId: userId,
        metadata: { email },
        ...acesso,
      });
    });
  } catch (e) {
    logger.error("dispositivo_conhecido_falhou", {
      userId,
      message: e instanceof Error ? e.message : String((e as { message?: unknown })?.message ?? e),
    });
  }
}
