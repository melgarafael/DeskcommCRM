export const PROVEDORES_DE_CAPTCHA = ["turnstile", "hcaptcha"] as const;
export type ProvedorDeCaptcha = (typeof PROVEDORES_DE_CAPTCHA)[number];

export const ACAO_DO_LOGIN = "login";

export interface DesafioDoLogin {
  provedor: ProvedorDeCaptcha;
  chavePublica: string;
}

export const CAPTCHA_POR_PROVEDOR: Record<
  ProvedorDeCaptcha,
  { nome: string; script: string; conferencia: string }
> = {
  turnstile: {
    nome: "Cloudflare Turnstile",
    script: "https://challenges.cloudflare.com/turnstile/v0/api.js",
    conferencia: "https://challenges.cloudflare.com/turnstile/v0/siteverify",
  },
  hcaptcha: {
    nome: "hCaptcha",
    script: "https://js.hcaptcha.com/1/api.js",
    conferencia: "https://api.hcaptcha.com/siteverify",
  },
};
