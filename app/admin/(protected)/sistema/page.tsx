import type { SupabaseClient } from "@supabase/supabase-js";
import { notFound } from "next/navigation";

import { LinhaDoRecurso } from "@/components/recursos-opcionais/LinhaDoRecurso";
import { AbasNaUrl } from "@/components/ui/abas-na-url";
import { CabecalhoDaTela } from "@/components/ui/cabecalho-da-tela";
import { GrupoDeAjustes } from "@/components/ui/linha-de-ajuste";
import { modoDeCadastro, type ModoDeCadastro } from "@/lib/auth/politica-de-cadastro";
import { estadoDosDestinosInternos } from "@/lib/automation/destinos-internos-autorizados";
import { loadAuthUser } from "@/lib/auth/server";
import { lerAssinaturaDasEntregas } from "@/lib/channels/assinatura-das-entregas";
import { lerConfiguracaoDoAceiteDoRiscoNoQr } from "@/lib/instalacao/aceite-do-risco-no-qr-servidor";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { carregarComportamentoDaInstalacao } from "@/lib/instalacao/comportamento-servidor";
import {
  empresasParaMolde,
  lerMoldeDeIa,
  resumoDoMoldeNoBanco,
} from "@/lib/instalacao/molde-de-ia-servidor";
import { lerSituacaoDoTextoDeBase } from "@/lib/instalacao/texto-de-base-da-plataforma";
import {
  MODULOS_AINDA_NAO_LIGAVEIS,
  MODULOS_OPCIONAIS_POR_FLAG,
  modulosLigados,
  type ModuloOpcional,
} from "@/lib/instalacao/modulos";
import { empresasDosModulos, lerModulosDaEmpresa } from "@/lib/instalacao/modulos-por-empresa";
import type { TipoDeSuspensao } from "@/lib/organizacao/operante";
import { createAdminClient } from "@/lib/supabase/admin";
import { traduzir } from "@/lib/i18n/dicionario";
import {
  RECURSOS_OPCIONAIS,
  ROTULO_DO_ESTADO,
  estadoDoRecurso,
  type EstadoDoRecurso,
  type RecursoOpcional,
} from "@/lib/recursos-opcionais/catalogo";
import { detectarServidor } from "@/lib/recursos-opcionais/estado";
import { videochamadaDaInstalacao } from "@/lib/video/servidor";

import { FormularioDeComportamento, FormularioDeModulos } from "./_form";
import { FormularioDoAceiteDoRiscoNoQr } from "./_aceite-do-risco";
import { AvisoTextoDeBase } from "./_aviso-texto-de-base";
import { FormularioDeModulosPorEmpresa } from "./_modulos-por-empresa";
import { FormularioDoMoldeDeIa } from "./_molde-de-ia";
import { LinhaDaVideochamada } from "./_videochamada";

export const metadata = { title: "Recursos opcionais" };

/** Para o que depende do servidor, a voz é "configurado", não "ligado". */
const ROTULO_NO_SERVIDOR: Record<EstadoDoRecurso, string> = {
  ...ROTULO_DO_ESTADO,
  ligado: "Configurado",
  desligado: "Não configurado",
};

const ROTULO_DO_CADASTRO: Record<ModoDeCadastro, string> = {
  aberto: "Aberto",
  com_aprovacao: "Com aprovação",
  so_convite: "Só por convite",
};
export const dynamic = "force-dynamic";

/**
 * Formata no SERVIDOR, com fuso fixo: no cliente, o HTML servido (fuso do
 * contêiner) e a hidratação (fuso do navegador) divergiriam. Mesmo motivo e
 * mesma escolha de `/admin/marca` e `/admin/google`.
 */
function instanteLegivel(iso: string | null, tag: string): string | null {
  if (!iso) return null;
  return new Date(iso).toLocaleString(tag, {
    timeZone: "America/Sao_Paulo",
    dateStyle: "short",
    timeStyle: "short",
  });
}

/**
 * A tela onde o dono da instalação decide COMO ela se comporta, sem SSH.
 *
 * ── O defeito que ela fecha (issue #1034) ───────────────────────────────────
 *
 * As chaves que decidem o comportamento de uma instalação JÁ EM OPERAÇÃO — o
 * kill switch do orçamento de IA, a exigência de assinatura no webhook do
 * canal, o modo do portão de divulgação e a camada semântica de promessa — só
 * existiam no `.env`: quem instalou a VPS era o único que conseguia mudá-las,
 * por SSH. É a decisão de produto escondida atrás de infraestrutura.
 *
 * ── Por que `/admin`, e não `/app/settings` ─────────────────────────────────
 *
 * O objeto é a INSTALAÇÃO inteira, não uma empresa. Num revendedor que hospeda
 * várias organizações, deixar o admin de um tenant desligar o bloqueio de gasto
 * mudaria o comportamento de TODOS os clientes daquele servidor. Mesmo
 * argumento de `/admin/cadastro`, `/admin/marca` e `/admin/google` — esta tela
 * é irmã das três, e usa o mesmo `traduzir`/`_form` das irmãs.
 *
 * ── Por que `notFound()`, e não `redirect('/403')` ──────────────────────────
 *
 * Para quem não administra a instalação, esta tela não faz parte do produto. O
 * layout de `(protected)` já roda `requirePlatformAdmin()`, então o gate abaixo
 * é redundante HOJE; ele fica porque a garantia precisa ser local, e um layout
 * pode ser movido. Mesma decisão, mesma frase, de `/admin/cadastro`.
 *
 * ── Por que ela virou "Recursos opcionais" (doc 80) ─────────────────────────
 *
 * Os módulos se ligavam aqui, e a porta se chamava "Comportamento": o
 * mantenedor procurou onde ligar recursos e não achou. A lista de recursos é
 * `lib/recursos-opcionais/catalogo.ts`.
 *
 * ── As quatro abas ──────────────────────────────────────────────────────────
 *
 * Cada aba responde a uma pergunta, e é ela que decide onde entra coisa nova:
 *
 *   Módulos   — o que esta instalação oferece?
 *   Regras    — como o atendimento se comporta em todas as empresas?
 *   Empresas  — quem entra, com o que começa e o que cada uma tem de diferente?
 *   Servidor  — o que depende de credencial, ambiente ou rede?
 *
 * Chave da instalação que mora em tela própria (`outrasChaves`) cai em Servidor,
 * salvo as listadas em `DA_ABA_EMPRESAS`.
 */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ empresa?: string | string[] }>;
}) {
  const usuario = await loadAuthUser();
  if (!usuario?.is_platform_admin) notFound();
  const idioma = usuario.idioma;

  // O valor EFETIVO (linha acima, `.env` como piso): a tela mostra o que está
  // valendo de verdade, e não o que a linha diria se ela existisse.
  const admin = createAdminClient();
  const [
    comportamento,
    aceiteDoRiscoNoQr,
    ligados,
    servidor,
    assinatura,
    molde,
    situacaoTextoDeBase,
    videochamada,
    cadastro,
    destinos,
  ] = await Promise.all([
    carregarComportamentoDaInstalacao(),
    lerConfiguracaoDoAceiteDoRiscoNoQr(admin),
    modulosLigados(admin),
    detectarServidor(),
    lerAssinaturaDasEntregas(admin),
    lerMoldeDeIa(admin),
    lerSituacaoDoTextoDeBase(admin),
    videochamadaDaInstalacao(),
    modoDeCadastro(),
    estadoDosDestinosInternos(),
  ]);
  // O molde de IA das empresas novas (migration 9096). Leitura que falhou vira
  // "nenhum" na tela, com a lista travada: o seletor não oferece escolha sobre
  // um estado que ninguém leu.
  const moldeAtual = molde ?? null;
  const [empresasDoMolde, resumoDoMolde] = await Promise.all([
    molde === undefined ? Promise.resolve(null) : empresasParaMolde(admin, moldeAtual),
    moldeAtual ? resumoDoMoldeNoBanco(admin, moldeAtual) : Promise.resolve(null),
  ]);
  // #3868: a EMPRESA escolhida no bloco "Por empresa" chega por query string, e o
  // filtro é por formato de UUID — é identificador indo para consulta, e um valor
  // arbitrário não deve nem virar `where`. A existência é conferida na leitura
  // (`lerModulosDaEmpresa` responde `null` para empresa inexistente).
  const params = await searchParams;
  const pedida = typeof params.empresa === "string" ? params.empresa : null;
  const empresaId =
    pedida && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(pedida)
      ? pedida
      : null;
  const [empresas, modulosDaEmpresa] = await Promise.all([
    empresasDosModulos(admin),
    empresaId ? lerModulosDaEmpresa(admin, empresaId, ligados) : Promise.resolve(null),
  ]);

  // Spec da cobrança §7(h): o aviso de quantas o desligar libera só existe com ela ligada.
  const numerosNoTimeHumano = ligados.includes("ramais")
    ? 0
    : await contarNumerosNoTimeHumano(admin);
  const suspensasPorCobranca = ligados.includes("cobranca")
    ? await contarSuspensasPorCobranca(admin)
    : 0;
  // Módulo que ainda não se liga nesta versão só aparece se já estiver ligado
  // (pelo banco): dá para desligar, e quem nunca ligou não vê interruptor que recusa.
  const escondidos = MODULOS_AINDA_NAO_LIGAVEIS.filter((m) => !ligados.includes(m));
  // `telefonia: null` porque esta tela é da INSTALAÇÃO: o sinal de telefonia é
  // por organização (o tronco salvo) e não existe um "da instalação toda" para
  // ler. `null` é "não lido", nunca "desligado".
  const fontes = { modulos: ligados, settings: null, servidor, telefonia: null };

  // Os módulos que NÃO se ligam por interruptor aqui (módulo de tabela, ADR-0002)
  // aparecem com o caminho de onde se instalam — saem do catálogo, sem lista escrita.
  const modulosDeOutraTela = RECURSOS_OPCIONAIS.filter(
    (r) =>
      r.nivel === "instalacao" &&
      r.modulo &&
      !(MODULOS_OPCIONAIS_POR_FLAG as readonly ModuloOpcional[]).includes(r.modulo),
  );
  const outrasChaves = RECURSOS_OPCIONAIS.filter(
    (r) => r.nivel === "instalacao" && !r.modulo && r.href !== "/admin/sistema",
  );
  const doServidor = RECURSOS_OPCIONAIS.filter((r) => r.nivel === "servidor");

  // A linha curta de cada módulo sai do catálogo, já traduzida: o formulário é
  // de navegador e não carrega o catálogo inteiro.
  const resumos = Object.fromEntries(
    RECURSOS_OPCIONAIS.flatMap((r) =>
      r.nivel === "instalacao" && r.modulo ? [[r.modulo, traduzir(r.oQueFaz, idioma)]] : [],
    ),
  );

  /** O estado real de cada chave que mora em outra tela. Nunca "veja lá": quem lê decide aqui se precisa ir. */
  const estadoEmOutraTela = (r: RecursoOpcional): { estado: EstadoDoRecurso; rotulo: string } => {
    if (r.id === "cadastro") {
      return {
        estado: cadastro === "aberto" ? "ligado" : "varia",
        rotulo: traduzir(ROTULO_DO_CADASTRO[cadastro], idioma),
      };
    }
    if (r.id === "destinos_internos") {
      const n = destinos.lista.length;
      return n === 0
        ? { estado: "desligado", rotulo: traduzir("Nenhum endereço liberado", idioma) }
        : {
            estado: "ligado",
            rotulo:
              n === 1
                ? traduzir("1 endereço liberado", idioma)
                : traduzir("{n} endereços liberados", idioma).replace("{n}", String(n)),
          };
    }
    const estado = estadoDoRecurso(r, fontes);
    return { estado, rotulo: traduzir(ROTULO_DO_ESTADO[estado], idioma) };
  };

  const linhaDeOutraTela = (r: RecursoOpcional) => {
    const { estado, rotulo } = estadoEmOutraTela(r);
    return (
      <LinhaDoRecurso
        key={r.id}
        recurso={r}
        estado={estado}
        rotuloDoEstado={rotulo}
        ajustar={r.href}
        idioma={idioma}
        mostrarQuemDecide={false}
      />
    );
  };

  const modulosEmAba = (
    <>
      <FormularioDeModulos
        ligados={ligados}
        escondidos={escondidos}
        suspensasPorCobranca={suspensasPorCobranca}
        numerosNoTimeHumano={numerosNoTimeHumano}
        resumos={resumos}
      />
      {modulosDeOutraTela.length > 0 && (
        <GrupoDeAjustes
          titulo={traduzir("Módulos com dados próprios", idioma)}
          descricao={traduzir(
            "Criam tabelas no banco ao instalar. A instalação é feita na tela Módulos.",
            idioma,
          )}
        >
          {modulosDeOutraTela.map(linhaDeOutraTela)}
        </GrupoDeAjustes>
      )}
    </>
  );

  const regrasEmAba = (
    <>
      <AvisoTextoDeBase situacao={situacaoTextoDeBase} idioma={idioma} />
      <FormularioDeComportamento
        inicial={comportamento}
        assinatura={
          assinatura && {
            assinadas: assinatura.assinadas,
            ultimaAssinada: instanteLegivel(assinatura.ultimaAssinadaEm, tagDeIdioma(idioma)),
            ultimaSemAssinatura: instanteLegivel(
              assinatura.ultimaSemAssinaturaEm,
              tagDeIdioma(idioma),
            ),
          }
        }
      />
      <FormularioDoAceiteDoRiscoNoQr inicial={aceiteDoRiscoNoQr} />
    </>
  );

  const empresasEmAba = (
    <>
      <GrupoDeAjustes titulo={traduzir("Entrada de empresas novas", idioma)}>
        {outrasChaves.filter((r) => DA_ABA_EMPRESAS.includes(r.id)).map(linhaDeOutraTela)}
      </GrupoDeAjustes>
      <FormularioDoMoldeDeIa
        inicial={moldeAtual}
        empresas={empresasDoMolde}
        resumoInicial={resumoDoMolde}
      />
      {/* key por empresa: sem ela, trocar de empresa pelo seletor reaproveitava o
          estado (e o `anterior` do rollback) da empresa de antes. */}
      <FormularioDeModulosPorEmpresa
        key={empresaId ?? "nenhuma"}
        empresas={empresas}
        empresaId={empresaId}
        modulos={modulosDaEmpresa}
      />
    </>
  );

  const noAmbiente = doServidor.filter((r) => !r.href);
  const comTela = doServidor.filter((r) => r.href && r.id !== "videochamada_jitsi");
  const linhaDoServidor = (r: RecursoOpcional) => {
    const estado = estadoDoRecurso(r, fontes);
    return (
      <LinhaDoRecurso
        key={r.id}
        recurso={r}
        estado={estado}
        rotuloDoEstado={traduzir(ROTULO_NO_SERVIDOR[estado], idioma)}
        ajustar={r.href}
        idioma={idioma}
        mostrarQuemDecide={false}
      />
    );
  };

  const servidorEmAba = (
    <>
      <GrupoDeAjustes
        titulo={traduzir("Ajustados pela tela", idioma)}
        descricao={traduzir("Valem assim que você salva, sem reiniciar nada.", idioma)}
      >
        <LinhaDaVideochamada
          key={`${videochamada.ligada}:${videochamada.endereco}`}
          ligada={videochamada.ligada}
          endereco={videochamada.endereco}
          semResposta={servidor.videochamada_jitsi === "sem_resposta"}
        />
        {comTela.map(linhaDoServidor)}
        {outrasChaves.filter((r) => !DA_ABA_EMPRESAS.includes(r.id)).map(linhaDeOutraTela)}
      </GrupoDeAjustes>
      <GrupoDeAjustes
        titulo={traduzir("Ligados por variável de ambiente", idioma)}
        descricao={traduzir(
          "Defina as variáveis no ambiente do app (arquivo .env, ou a stack no Portainer, Coolify ou Dokploy) e recrie o contêiner. Aqui aparece só se estão definidas, nunca o valor.",
          idioma,
        )}
      >
        {noAmbiente.map(linhaDoServidor)}
      </GrupoDeAjustes>
    </>
  );

  return (
    <div className="space-y-6">
      <CabecalhoDaTela
        titulo={traduzir("Recursos opcionais", idioma)}
        descricao={traduzir(
          "O que esta instalação oferece às empresas e como ela se comporta.",
          idioma,
        )}
      />
      <AbasNaUrl
        rotulo={traduzir("Recursos opcionais", idioma)}
        abas={[
          { id: "modulos", rotulo: traduzir("Módulos", idioma), painel: modulosEmAba },
          { id: "regras", rotulo: traduzir("Regras", idioma), painel: regrasEmAba },
          { id: "empresas", rotulo: traduzir("Empresas", idioma), painel: empresasEmAba },
          { id: "servidor", rotulo: traduzir("Servidor", idioma), painel: servidorEmAba },
        ]}
      />
    </div>
  );
}

/** Chaves de outra tela que falam de empresas, e não do servidor. */
const DA_ABA_EMPRESAS: readonly string[] = ["cadastro"];

const SUSPENSA_POR_COBRANCA: TipoDeSuspensao = "cobranca";

/** Quantos números a IA deixa de atender ao ligar "Ramal por pessoa". `null` = a leitura falhou. */
async function contarNumerosNoTimeHumano(db: SupabaseClient): Promise<number | null> {
  const { count, error } = await db
    .from("phone_numbers")
    .select("id", { count: "exact", head: true })
    .eq("is_active", true)
    .eq("routing_mode", "human");
  return error ? null : (count ?? 0);
}

/** Quantas empresas estão suspensas por falta de pagamento. `null` = a leitura falhou: a tela não afirma número que não leu. */
async function contarSuspensasPorCobranca(db: SupabaseClient): Promise<number | null> {
  const { count, error } = await db
    .from("organizations")
    .select("id", { count: "exact", head: true })
    .eq("status", "suspended")
    .eq("suspended_kind", SUSPENSA_POR_COBRANCA);
  return error ? null : (count ?? 0);
}
