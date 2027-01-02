import { metadataDoAdmin } from "@/app/admin/_metadata";
import { notFound } from "next/navigation";

import { loadAuthUser } from "@/lib/auth/server";
import {
  CATALOGO_DA_INSTALACAO,
  type ChaveDaInstalacao,
  type GrupoDaInstalacao,
} from "@/lib/instalacao/catalogo";
import { estadoParaTela, type EstadoParaTela } from "@/lib/instalacao/config";
import { traduzir } from "@/lib/i18n/dicionario";

import { CabecalhoDaTela } from "@/components/ui/cabecalho-da-tela";

import { PainelDeConfiguracao, type GrupoDaTela } from "./_form";

export const generateMetadata = metadataDoAdmin({ title: "Configuração da instalação" });
export const dynamic = "force-dynamic";

type GrupoSemLinhas = Omit<GrupoDaTela, "linhas"> & {
  grupo: GrupoDaInstalacao;
  /** Só estas linhas do grupo entram aqui. Sem o campo, entram todas. */
  controle?: LinhaDaTela["definicao"]["controle"];
};

/**
 * As abas separam por QUEM troca, que é a pergunta de quem abre a tela: Contatos
 * e WhatsApp têm o que se edita aqui; Servidor é consulta, e mostra o que só se
 * troca no ambiente do servidor.
 */
const ABAS: readonly { id: string; rotulo: string; grupos: readonly GrupoSemLinhas[] }[] = [
  {
    id: "contatos",
    rotulo: "Contatos",
    grupos: [
      {
        grupo: "email",
        titulo: "E-mail",
        resumo: "Para quem escreve quem usa o sistema.",
        ponteiro: {
          href: "/admin/email",
          rotulo: "Envio de e-mail",
          texto: "O servidor ou o serviço que entrega os convites e a recuperação de senha.",
          botao: "Configurar",
        },
      },
      {
        grupo: "seguranca",
        titulo: "Privacidade",
        resumo: "O contato que a LGPD obriga a informar.",
        controle: "edita",
      },
    ],
  },
  {
    id: "whatsapp",
    rotulo: "WhatsApp",
    grupos: [
      {
        grupo: "whatsapp",
        titulo: "WhatsApp",
        resumo: "As credenciais entre o sistema e o serviço que conecta os números.",
      },
    ],
  },
  {
    id: "servidor",
    rotulo: "Servidor",
    grupos: [
      { grupo: "banco", titulo: "Banco de dados", resumo: "Onde ficam todos os seus dados." },
      {
        grupo: "seguranca",
        titulo: "Chaves de segurança",
        resumo: "Protegem as rotinas, as senhas guardadas e os documentos de privacidade.",
        controle: "diagnostico",
      },
      { grupo: "fila", titulo: "Fila de tarefas", resumo: "Controla o ritmo dos envios." },
      {
        grupo: "ia",
        titulo: "Inteligência artificial",
        resumo: "Como o atendimento automático opera.",
        // Quem procura "configurar a IA das empresas" chega primeiro aqui, e a
        // escolha mora em Recursos opcionais (migration 9096).
        ponteiro: {
          href: "/admin/sistema?aba=empresas",
          rotulo: "IA das empresas novas",
          texto: "Com quais modelos de IA uma empresa nova começa.",
          botao: "Escolher",
        },
      },
    ],
  },
];

export interface LinhaDaTela {
  readonly definicao: ChaveDaInstalacao;
  readonly estado: EstadoParaTela;
}

export default async function Page() {
  const usuario = await loadAuthUser();
  // Gate local redundante com o layout de `(protected)`, de propósito: um layout
  // pode ser movido, e a única regra que não depende de vizinho é a que a
  // própria página aplica. `notFound()` e não 403 — para quem não administra a
  // instalação, esta tela não faz parte do produto.
  if (!usuario?.is_platform_admin) notFound();
  const idioma = usuario.idioma;

  // Uma ida ao banco por chave, em paralelo. Sem cache de propósito — ver o
  // cabeçalho de `lib/instalacao/config.ts`: com memo, a tela mostraria o valor
  // velho depois de uma troca, atrás de um aviso de sucesso.
  // ⚠️ SÓ O QUE MORA AQUI. A chave e o remetente do serviço externo de e-mail
  // saíram desta tela para `/admin/email` (DEC-009, opção A): "como o meu
  // servidor manda e-mail" é um assunto só, e estava dividido em duas telas.
  // O filtro é o catálogo, não uma lista escrita aqui — assim não há como as
  // duas telas mostrarem a mesma chave.
  const daTela = CATALOGO_DA_INSTALACAO.filter(
    (d) => (d.telaDona ?? "credenciais") === "credenciais",
  );

  const linhas: LinhaDaTela[] = await Promise.all(
    daTela.map(async (definicao) => ({
      definicao,
      estado: await estadoParaTela(definicao.chave, definicao.natureza === "segredo"),
    })),
  );

  const abas = ABAS.map((aba) => ({
    ...aba,
    grupos: aba.grupos
      .map((g) => ({
        ...g,
        linhas: linhas.filter(
          (l) =>
            l.definicao.grupo === g.grupo && (!g.controle || l.definicao.controle === g.controle),
        ),
      }))
      .filter((g) => g.linhas.length > 0),
  })).filter((aba) => aba.grupos.length > 0);

  return (
    <div className="space-y-6">
      <CabecalhoDaTela
        titulo={traduzir("Configuração da instalação", idioma)}
        descricao={traduzir(
          "Contatos e credenciais deste servidor. O que você salva vale na hora.",
          idioma,
        )}
      />
      <PainelDeConfiguracao abas={abas} idioma={idioma} />
    </div>
  );
}
