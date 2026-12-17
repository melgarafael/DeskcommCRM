/** Display identity belongs to the network, never to the transport vendor. */
export function channelBrand(
  session?: { provider?: string | null; social_platform?: string | null } | null,
) {
  switch (session?.provider) {
    case "waha":
    case "meta_cloud":
    case "zernio":
    case "datafy":
    case "wacalls":
    case "uazapi":
      return "whatsapp";
    case "telegram":
      return "telegram";
    case "webchat":
      return "webchat";
    // SMS (#4415): o fornecedor é transporte; a rede que a pessoa vê é "SMS".
    case "twilio":
      return "sms";
    case "zernio_social":
      if (session.social_platform === "instagram") return "instagram";
      if (session.social_platform === "facebook") return "messenger";
      // O Telegram já está no catálogo de redes (`social/catalog.ts`) como porta
      // intermediada: sem esta linha, conversa dele cairia no genérico e o aviso
      // não teria como dizer de onde veio (#4094).
      if (session.social_platform === "telegram") return "telegram";
      if (session.social_platform === "tiktok") return "tiktok";
      return "unknown";
    default:
      return "unknown";
  }
}
