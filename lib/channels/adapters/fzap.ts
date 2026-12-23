// lib/channels/adapters/fzap.ts (mínimo, completado na Task 7)
import type { ChannelAdapter } from "../types";

export const fzapAdapter: ChannelAdapter = {
  provider: "fzap",
  resolveRecipient: () => null,
  isConfigured: () => true,
  async send() {
    throw new Error("fzap_not_implemented");
  },
  codes: {
    notConfigured: "fzap_not_configured",
    sendFailed: "fzap_error",
    unknownError: "fzap_unknown",
    throttled: "fzap_throttled",
  },
};
