/**
 * O BOTÃO «ENTRAR COM GOOGLE» NÃO PODE APARECER COM O PROVEDOR DESLIGADO.
 *
 * ─── O defeito, medido na issue #5504 ───────────────────────────────────────
 *
 * A instalação com `external.google: false` já RECUSA a entrada no clique — a
 * `signInWithGoogle` lê as settings e devolve `google_indisponivel` (#1652).
 * Mas quem oferece o botão é a TELA, e as duas telas públicas o renderizavam
 * sem condição nenhuma: a instalação recusava e a tela convidava. A pessoa só
 * descobria depois do clique, com a mensagem de erro embaixo de um botão que
 * continuava ali.
 *
 * ─── A regra que este arquivo guarda ────────────────────────────────────────
 *
 * `desligado` (o único estado que PROVA a recusa: `external.google === false`)
 * esconde o botão nas DUAS telas. `ligado` e `desconhecido` mantêm o
 * comportamento de sempre — leitura que falhou não prova provedor desligado, e
 * esconder o botão seria negar uma entrada que a instalação tem (decisão da
 * #1652, documentada em `lib/auth/provedor-google.ts`).
 *
 * A prova é de RENDER: as páginas de servidor são chamadas de verdade e o HTML
 * gerado é inspecionado. O componente do botão é trocado por um marcador para
 * que o teste fale da PRESENÇA do convite, não do visual dele; as props que a
 * página passa (o `next` do login e o `convite` do cadastro) são capturadas
 * para garantir que o caminho do Google não mudou quando ele aparece.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { signInviteToken } from "@/lib/auth/invite-token";
import type { EstadoDoProvedorGoogle } from "@/lib/auth/provedor-google";

const estado = vi.hoisted(() => ({ atual: "ligado" as EstadoDoProvedorGoogle }));
const propsDoBotao = vi.hoisted(() => ({
  recebidas: [] as Array<{ next?: string; convite?: string }>,
}));

vi.mock("@/lib/auth/provedor-google", async (importarOriginal) => {
  const real = await importarOriginal<typeof import("@/lib/auth/provedor-google")>();
  return { ...real, estadoDoProvedorGoogle: async () => estado.atual };
});
vi.mock("@/lib/branding/saida", () => ({
  marcaDaSaida: async () => ({ nome: "Marca sintética" }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/i18n/idiomaAnonimo", () => ({ idiomaDoVisitante: async () => "pt-BR" }));
vi.mock("@/lib/i18n/dicionario", () => ({ traduzir: (texto: string) => texto }));
vi.mock("@/lib/auth/politica-de-cadastro", () => ({ modoDeCadastro: async () => "aberto" }));
vi.mock("@/components/auth/LoginForm", () => ({ LoginForm: () => null }));
vi.mock("@/components/auth/SignupForm", () => ({ SignupForm: () => null }));
vi.mock("@/components/auth/EntrarComGoogle", () => ({
  EntrarComGoogle: (props: { next?: string; convite?: string }) => {
    propsDoBotao.recebidas.push(props);
    return <button type="button">Entrar com Google</button>;
  },
}));

const TEXTO_DO_BOTAO = "Entrar com Google";
const TOKEN_DO_CONVITE = signInviteToken({
  invite_id: "e9f1fd0c-8d64-4d33-b7e2-793856166df2",
  organization_id: "9093db4b-9d09-4a65-8f76-caf4c0b09a13",
  email: "pessoa@example.test",
  role: "agent",
  exp: Math.floor(Date.now() / 1000) + 3600,
});

async function htmlDoLogin(): Promise<string> {
  const { default: LoginPage } = await import("@/app/(public)/login/page");
  return renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({}) }));
}

async function htmlDoCadastroComConvite(): Promise<string> {
  const { default: SignupPage } = await import("@/app/(public)/signup/page");
  return renderToStaticMarkup(
    await SignupPage({ searchParams: Promise.resolve({ invite: TOKEN_DO_CONVITE }) }),
  );
}

beforeEach(() => {
  vi.resetModules();
  estado.atual = "ligado";
  propsDoBotao.recebidas.length = 0;
});

describe("entrada com Google nas telas públicas (#5504)", () => {
  it("⭐ desligado: o botão some do login E do cadastro", async () => {
    estado.atual = "desligado";

    // `soft` de propósito: as duas telas precisam ser medidas mesmo quando a
    // primeira já reprovou — é isso que impede o verde de uma esconder a outra.
    expect.soft(await htmlDoLogin()).not.toContain(TEXTO_DO_BOTAO);
    expect.soft(await htmlDoCadastroComConvite()).not.toContain(TEXTO_DO_BOTAO);
    expect(propsDoBotao.recebidas).toHaveLength(0);
  });

  it("ligado: o botão aparece nas duas telas, com os mesmos destinos de antes", async () => {
    estado.atual = "ligado";

    expect(await htmlDoLogin()).toContain(TEXTO_DO_BOTAO);
    expect(await htmlDoCadastroComConvite()).toContain(TEXTO_DO_BOTAO);
    // O caminho do Google continua o mesmo: o login não manda `next` sem
    // pedido, e o cadastro leva o token do convite na URL de retorno.
    expect(propsDoBotao.recebidas).toEqual([{}, { convite: TOKEN_DO_CONVITE }]);
  });

  it("desconhecido: manter o botão, como a #1652 decidiu (falha de leitura não desliga)", async () => {
    estado.atual = "desconhecido";

    expect(await htmlDoLogin()).toContain(TEXTO_DO_BOTAO);
    expect(await htmlDoCadastroComConvite()).toContain(TEXTO_DO_BOTAO);
  });
});
