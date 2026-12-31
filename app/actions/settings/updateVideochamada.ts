"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { escritaDeAdminOuRecusa } from "@/lib/auth/escritaDeAdminOuRecusa";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { gravarLinhasDaInstalacao } from "@/lib/instalacao/config";
import { resolveServidorDeVideo } from "@/lib/video/jitsi";
import {
  CHAVE_DA_VIDEOCHAMADA,
  CHAVE_DO_ENDERECO,
  esquecerVideochamada,
  videochamadaDaInstalacao,
} from "@/lib/video/servidor";

export type UpdateVideochamadaResult = { ok: true } | { ok: false; error: string };

const entradaSchema = z.object({
  ligada: z.boolean(),
  endereco: z.string().trim().max(300),
});

/**
 * Liga, desliga ou troca o servidor de videochamada da instalação, sem SSH.
 *
 * Só quem administra a instalação: o endereço vira o link que TODAS as empresas
 * mandam aos clientes. Desligar guarda o endereço, para religar sem redigitar.
 */
export async function updateVideochamada(
  input: z.infer<typeof entradaSchema>,
): Promise<UpdateVideochamadaResult> {
  const escrita = await escritaDeAdminOuRecusa();
  if (!escrita.ok) return escrita;
  const { user } = escrita.ctx;

  const parsed = entradaSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "endereco_invalido" };
  const endereco = resolveServidorDeVideo(parsed.data.endereco);
  // Vazio só passa com a videochamada desligada: ligada sem endereço é botão que não abre nada.
  if (!endereco && (parsed.data.ligada || parsed.data.endereco !== "")) {
    return { ok: false, error: "endereco_invalido" };
  }

  const de = await videochamadaDaInstalacao();
  const gravou = await gravarLinhasDaInstalacao(
    {
      [CHAVE_DA_VIDEOCHAMADA]: parsed.data.ligada ? "ligado" : "desligado",
      [CHAVE_DO_ENDERECO]: endereco ?? "",
    },
    user.id,
  );
  if (!gravou) return { ok: false, error: "write_failed" };
  esquecerVideochamada();

  const hdrs = await headers();
  await audit({
    action: "platform.config_changed",
    actorUserId: user.id,
    resourceType: "platform_config",
    metadata: { chave: CHAVE_DA_VIDEOCHAMADA, de, para: { ligada: parsed.data.ligada, endereco } },
    requestId: hdrs.get("x-request-id"),
    ip: ipDoCliente(hdrs),
    userAgent: hdrs.get("user-agent"),
  });

  // O endereço viaja no layout raiz (`PublicEnvScript`).
  revalidatePath("/", "layout");
  return { ok: true };
}
