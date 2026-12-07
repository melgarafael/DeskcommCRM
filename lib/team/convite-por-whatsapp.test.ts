/**
 * CONVITE DE EQUIPE PELO WHATSAPP (#5714) — a saída 2 da issue, medida.
 *
 * O que a issue pede: quem opera a tela Equipe manda o convite em aberto para o
 * celular do convidado pelo número já conectado por QR, sem copiar e colar o
 * link numa conversa. O que estes casos provam:
 *
 *   - o convite PENDENTE sai, com o `accept_url` no corpo, pelo telefone que o
 *     admin digitou — não pelo e-mail do convite (o telefone é o endereço do
 *     WhatsApp, e o serviço de login não tem nada a ver com isso);
 *   - convite EXPIRADO não sai: `linkDeAceite` assina `exp` com o `expires_at`
 *     da linha, então o token que sairia daqui já nasce morto. É o mesmo
 *     `accept_url` que a lista mostra em "Copiar link", e mandá-lo por WhatsApp
 *     só transferiria a frustração de "link não abre" para o celular do
 *     convidado;
 *   - convite ACEITO ou REVOGADO não sai por nenhum caminho;
 *   - instalação sem endereço público que abre fora da máquina não manda link
 *     nenhum (`urlPublicaUsavel`), e o motivo tem nome.
 */
import { describe, expect, it } from "vitest";

import type { ConviteDeTime } from "./convites";
import {
  enviarConvitePeloWhatsapp,
  fraseDaRecusa,
  montarConvitePeloWhatsapp,
  type DepsDoConvitePeloWhatsapp,
} from "./convite-por-whatsapp";

const ORG = "11111111-1111-4111-8111-111111111111";
const CANAL = "22222222-2222-4222-8222-222222222222";
const AGORA = new Date("2026-12-06T12:00:00Z");

const CONVITE: ConviteDeTime = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  organization_id: ORG,
  email: "nova@x.test",
  role: "agent",
  interface_settings: { preset: "completa" },
  invited_by: null,
  inviter_name: "Ana",
  email_dispatched: false,
  created_at: "2026-12-06T09:00:00Z",
  last_sent_at: "2026-12-06T09:00:00Z",
  resend_count: 0,
  expires_at: "2026-12-07T09:00:00Z",
  accepted_at: null,
  revoked_at: null,
};

interface EnvioRegistrado {
  destino: string;
  corpo: string;
}

function dublês(over: {
  urlPublica?: string;
  canalArquivado?: boolean;
  canalDesconectado?: boolean;
} = {}) {
  const envios: EnvioRegistrado[] = [];
  const deps: DepsDoConvitePeloWhatsapp = {
    db: {
      carregaCanal: async () => ({
        id: CANAL,
        status: over.canalDesconectado ? "STOPPED" : "WORKING",
        archived_at: over.canalArquivado ? "2026-12-01T00:00:00Z" : null,
        aceitaMensagemLivre: true,
      }),
      marcaDaOrganizacao: async () => ({ nome: "Acme", idioma: "pt-BR" as const }),
      destinoEhDaPropriaOrganizacao: async () => false,
    },
    transporte: {
      configurado: async () => true,
      resolveDestino: async (_org, _canal, telefone) => `${telefone.replace(/\D/g, "")}@c.us`,
      envia: async (_org, _canal, destino, corpo) => {
        envios.push({ destino, corpo });
        return { externalId: "wamid-1" };
      },
    },
    pacing: {
      decide: async () => ({ liberado: true as const }),
      registraEnvio: async () => undefined,
    },
    clock: () => AGORA,
    urlPublica: over.urlPublica ?? "https://crm.exemplo.com",
  };
  return { deps, envios };
}

const entrada = (invite: ConviteDeTime = CONVITE) => ({
  organizationId: ORG,
  organizationName: "Clínica Sorriso",
  channelSessionId: CANAL,
  telefone: "+5531999998888",
  invite,
});

describe("convite de equipe pelo WhatsApp", () => {
  it("⭐ o convite pendente sai pelo telefone digitado, com o link de aceite no corpo", async () => {
    const { deps, envios } = dublês();

    const resultado = await enviarConvitePeloWhatsapp(deps, entrada());

    expect(resultado.enviado).toBe(true);
    expect(envios).toHaveLength(1);
    expect(envios[0]!.destino).toBe("5531999998888@c.us");
    expect(envios[0]!.corpo).toContain("https://crm.exemplo.com/team/accept-invite/");
    expect(envios[0]!.corpo).toContain("Clínica Sorriso");
  });

  it("o destino mascarado volta na resposta — o telefone não entra em log de proxy", async () => {
    const { deps } = dublês();

    const resultado = await enviarConvitePeloWhatsapp(deps, entrada());

    expect(resultado.enviado).toBe(true);
    if (resultado.enviado) expect(resultado.destinoMascarado).not.toContain("999998888");
  });

  it("convite EXPIRADO não sai: o token que ele carregaria já nasceu morto", async () => {
    const { deps, envios } = dublês();

    const resultado = await enviarConvitePeloWhatsapp(
      deps,
      entrada({ ...CONVITE, expires_at: "2026-12-06T11:00:00Z" }),
    );

    expect(resultado).toEqual({ enviado: false, codigo: "convite_expirado" });
    expect(envios).toHaveLength(0);
  });

  it("convite aceito é recusado, e nada é enviado", async () => {
    const { deps, envios } = dublês();

    const resultado = await enviarConvitePeloWhatsapp(
      deps,
      entrada({ ...CONVITE, accepted_at: "2026-12-06T10:00:00Z" }),
    );

    expect(resultado).toEqual({ enviado: false, codigo: "convite_aceito" });
    expect(envios).toHaveLength(0);
  });

  it("convite revogado é recusado, e nada é enviado", async () => {
    const { deps, envios } = dublês();

    const resultado = await enviarConvitePeloWhatsapp(
      deps,
      entrada({ ...CONVITE, revoked_at: "2026-12-06T10:00:00Z" }),
    );

    expect(resultado).toEqual({ enviado: false, codigo: "convite_revogado" });
    expect(envios).toHaveLength(0);
  });

  it("instalação em localhost não manda um link que ninguém abre: recusa com o motivo", async () => {
    const { deps, envios } = dublês({ urlPublica: "http://localhost:3000" });

    const resultado = await enviarConvitePeloWhatsapp(deps, entrada());

    expect(resultado).toEqual({ enviado: false, codigo: "sem_endereco_publico" });
    expect(envios).toHaveLength(0);
  });

  it("canal desconectado não inventa sucesso: a recusa do transporte volta com nome", async () => {
    const { deps, envios } = dublês({ canalDesconectado: true });

    const resultado = await enviarConvitePeloWhatsapp(deps, entrada());

    expect(resultado).toEqual({ enviado: false, codigo: "canal_desconectado" });
    expect(envios).toHaveLength(0);
  });

  it("a frase de cada recusa é gente falando, e nenhuma devolve o código cru", () => {
    for (const codigo of [
      "convite_expirado",
      "convite_aceito",
      "convite_revogado",
      "sem_endereco_publico",
      "canal_desconectado",
      "canal_arquivado",
      "teto_diario_do_numero",
      "espacamento",
      "falha_no_envio",
    ] as const) {
      const frase = fraseDaRecusa(codigo, "pt-BR");
      expect(frase.length).toBeGreaterThan(20);
      expect(frase).not.toContain(codigo);
      expect(frase).not.toMatch(/[_-]/);
    }
  });

  it("o texto do convite diz o nome da empresa e o papel de quem entra", () => {
    const texto = montarConvitePeloWhatsapp({
      organizacao: "Clínica Sorriso",
      marca: "Acme",
      idioma: "pt-BR",
      link: "https://crm.exemplo.com/team/accept-invite/abc",
      papel: "agent",
    });

    expect(texto).toContain("Clínica Sorriso");
    expect(texto).toContain("https://crm.exemplo.com/team/accept-invite/abc");
    expect(texto).toContain("Atendente");
  });

  it("a empresa nomeada é a organização, não a marca da instalação", () => {
    // `marcaDaSaida` devolve o nome da instalação: numa instalação padrão, a
    // marca É o nome do produto, e "a equipe de {marca}" convidava para o produto.
    const texto = montarConvitePeloWhatsapp({
      organizacao: "Clínica Sorriso",
      marca: "Acme",
      idioma: "pt-BR",
      link: "https://crm.exemplo.com/team/accept-invite/abc",
      papel: "agent",
    });

    expect(texto).toContain("para a Clínica Sorriso como Atendente no Acme.");
    expect(texto.split("\n")[0]).toContain("Clínica Sorriso");
    expect(texto).not.toMatch(/\{[a-z]+\}/);
  });

  it("em espanhol o texto sai traduzido, sem frase em português", () => {
    const texto = montarConvitePeloWhatsapp({
      organizacao: "Clínica Sorriso",
      marca: "Acme",
      idioma: "es",
      link: "https://crm.exemplo.com/team/accept-invite/abc",
      papel: "agent",
    });

    expect(texto).toContain("Te invitaron a Clínica Sorriso como");
    expect(texto).not.toContain("convidado");
  });
});
