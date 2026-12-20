import { ensureNotifyServiceWorker } from "@/lib/notifications/service_worker";
import type { AmbienteDoAparelho } from "./estado-da-instalacao";

export type Aparelho = Omit<AmbienteDoAparelho, "temPedido">;

interface NavegadorComExtras {
  readonly standalone?: boolean;
  readonly userAgentData?: { readonly mobile?: boolean };
}

/** Lido depois de montar: o servidor não conhece aparelho, navegador nem endereço. */
export async function lerAparelho(): Promise<Aparelho> {
  const seguro = window.isSecureContext;
  // Registrar é também a prova: https com certificado não reconhecido recusa.
  const registro = seguro ? await ensureNotifyServiceWorker() : null;
  const extras = navigator as Navigator & NavegadorComExtras;
  return {
    seguro,
    swOk: registro !== null,
    standalone:
      window.matchMedia("(display-mode: standalone)").matches || extras.standalone === true,
    ua: navigator.userAgent,
    plataforma: navigator.platform,
    toques: navigator.maxTouchPoints,
    celularPelaDica: extras.userAgentData?.mobile === true,
    dedo: window.matchMedia("(pointer: coarse)").matches,
  };
}
