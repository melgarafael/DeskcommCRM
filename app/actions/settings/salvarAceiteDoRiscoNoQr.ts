"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { escritaDeAdminOuRecusa } from "@/lib/auth/escritaDeAdminOuRecusa";
import {
  CHAVE_EXIGIR_ACEITE_DO_RISCO_NO_QR,
  CHAVE_TEXTO_ACEITE_DO_RISCO_NO_QR,
} from "@/lib/instalacao/aceite-do-risco-no-qr";
import {
  lerConfiguracaoDoAceiteDoRiscoNoQr,
  type AceiteDoRiscoNoQrNaTela,
} from "@/lib/instalacao/aceite-do-risco-no-qr-servidor";
import { gravarPelaTela } from "@/lib/instalacao/config";
import { createAdminClient } from "@/lib/supabase/admin";

export type SalvarAceiteDoRiscoNoQrResultado =
  | { ok: true; estado: AceiteDoRiscoNoQrNaTela }
  | { ok: false; error: string };

const entrada = z
  .object({
    exigir: z.boolean(),
    texto: z.string().trim().min(1).max(2000),
  })
  .strict();

/**
 * Liga/desliga e edita o aviso de risco do pareamento por QR Code em
 * `platform_config`, pela tela `/admin/sistema`.
 *
 * O gate é de platform admin (`escritaDeAdminOuRecusa`): a configuração é da
 * instalação inteira, não de uma organização. A escrita passa por
 * `gravarPelaTela`, o mesmo caminho das demais chaves de texto (nunca cifra um
 * aviso que a tela precisa mostrar).
 */
export async function salvarAceiteDoRiscoNoQr(
  input: unknown,
): Promise<SalvarAceiteDoRiscoNoQrResultado> {
  const escrita = await escritaDeAdminOuRecusa();
  if (!escrita.ok) return { ok: false, error: escrita.error };
  const { user } = escrita.ctx;

  const parsed = entrada.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid_input" };

  const admin = createAdminClient();
  const anterior = await lerConfiguracaoDoAceiteDoRiscoNoQr(admin);
  const texto = parsed.data.texto.trim();
  const exigir = parsed.data.exigir;

  // O texto primeiro: se a flag falhar depois, o aviso novo fica pronto para
  // quando alguém tentar de novo, sem publicar uma exigência apontando para um
  // texto que ainda não foi salvo.
  const gravouTexto = await gravarPelaTela(CHAVE_TEXTO_ACEITE_DO_RISCO_NO_QR, texto, {
    ehSegredo: false,
    ator: user.id,
  });
  if (!gravouTexto.ok) return { ok: false, error: "write_failed" };

  const gravouExigir = await gravarPelaTela(
    CHAVE_EXIGIR_ACEITE_DO_RISCO_NO_QR,
    exigir ? "ligado" : "desligado",
    { ehSegredo: false, ator: user.id },
  );
  if (!gravouExigir.ok) {
    // Volta o texto anterior para não deixar meia mudança aplicada.
    await gravarPelaTela(CHAVE_TEXTO_ACEITE_DO_RISCO_NO_QR, anterior.texto, {
      ehSegredo: false,
      ator: user.id,
    });
    return { ok: false, error: "write_failed" };
  }

  const estado = await lerConfiguracaoDoAceiteDoRiscoNoQr(admin);
  await audit({
    action: "platform.config_changed",
    actorUserId: user.id,
    actingAsPlatformAdmin: true,
    resourceType: "platform_config",
    resourceId: null,
    metadata: {
      chave: CHAVE_EXIGIR_ACEITE_DO_RISCO_NO_QR,
      chaves: [CHAVE_EXIGIR_ACEITE_DO_RISCO_NO_QR, CHAVE_TEXTO_ACEITE_DO_RISCO_NO_QR],
      exigir: estado.exigir,
      texto_hash: estado.textoHash,
    },
  });

  revalidatePath("/admin/sistema");
  return { ok: true, estado };
}
