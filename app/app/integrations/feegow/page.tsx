import { PacientesFeegow } from "./_pacientes";
import { CatalogosFeegow } from "./_catalogos";
import { agoraNaClinica } from "@/lib/feegow/cliente";
import { AgendaFeegow } from "./_agenda";
import { notFound, redirect } from "next/navigation";
import { requireRole } from "@/lib/auth/require-role";
import { roleAtLeast } from "@/lib/auth/types";
import { bancoFeegow, carregarConexao, feegowLigado } from "@/lib/feegow/conexao";
import { IntegrationHeader, Panel } from "../_ui";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ConfiguracaoFeegow } from "./_config";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

export default async function FeegowPage({
  searchParams,
}: {
  searchParams: Promise<{ aba?: string | string[] }>;
}) {
  const auth = await requireRole("manager");
  if (!auth.ok) redirect("/app/inbox");
  const t = (texto: string) => traduzir(texto, auth.user.idioma);
  if (!(await feegowLigado())) notFound();
  const { aba } = await searchParams;
  const orgId = auth.org.orgId;
  const db = bancoFeegow();
  const [conexao, recibos] = await Promise.all([
    carregarConexao(orgId, db),
    db
      .from("feegow_recibos")
      .select("id,dia,horario,estado,protocolo")
      .eq("organization_id", orgId)
      .order("criado_em", { ascending: false })
      .limit(30),
  ]);
  return (
    <div className="w-full min-w-0 space-y-6 p-4 sm:p-6">
      <IntegrationHeader
        title="Feegow"
        description={t("Pacientes, recursos da clínica e consultas particulares.")}
        agendaLabel={t("Abrir agenda")}
        status={
          conexao?.agenda.agenda_principal
            ? t("Agenda principal: Feegow")
            : conexao
              ? t("Conexão configurada")
              : t("Aguardando configuração")
        }
      />
      <Tabs className="space-y-6" defaultValue={aba === "agenda" ? "agenda" : "configuracao"}>
        <TabsList className="grid h-auto w-full grid-cols-2 sm:inline-flex sm:w-auto sm:flex-wrap">
          <TabsTrigger value="configuracao">{t("Configuração")}</TabsTrigger>
          <TabsTrigger value="agenda">{t("Agenda")}</TabsTrigger>
          <TabsTrigger value="pacientes">{t("Pacientes")}</TabsTrigger>
          <TabsTrigger value="catalogos">{t("Catálogos")}</TabsTrigger>
        </TabsList>
        <TabsContent value="configuracao" className="mt-0 min-w-0">
          <Panel
            title={t("Conexão da clínica")}
            description={t(
              "Conecte o Feegow para consultar pacientes e operar a agenda da sua clínica.",
            )}
          >
            {!conexao ? (
              <div className="rounded-md border border-dashed p-5">
                <h2 className="font-medium">{t("Conecte sua clínica quando estiver pronto")}</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  {t("Use o token da API pública gerado por um administrador no Feegow.")}
                </p>
              </div>
            ) : (
              <dl className="grid gap-4 text-sm sm:grid-cols-3">
                <div>
                  <dt className="text-muted-foreground">Token</dt>
                  <dd>{t("Salvo")}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("Modo da agenda")}</dt>
                  <dd>
                    {conexao.agenda.agenda_principal
                      ? t("Feegow como agenda principal")
                      : t("Integração disponível para consulta")}
                  </dd>
                </div>
              </dl>
            )}
            {roleAtLeast(auth.org.role, "admin") ? (
              <ConfiguracaoFeegow
                agenda={conexao?.agenda}
                habilitado={conexao?.podeAgendar ?? false}
                podeConsultar={conexao?.agenda.agente_pode_consultar ?? true}
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                {t("Um administrador da clínica pode alterar a conexão.")}
              </p>
            )}
          </Panel>
        </TabsContent>
        <TabsContent value="agenda" className="mt-0 min-w-0 space-y-6">
          <AgendaFeegow
            configurada={Boolean(conexao)}
            unidade={conexao?.agenda.unidade_id}
            temPadrao={Boolean(
              conexao?.agenda.profissional_id &&
              conexao.agenda.especialidade_id &&
              conexao.agenda.procedimento_id &&
              conexao.agenda.local_id !== undefined,
            )}
            hoje={agoraNaClinica(conexao?.agenda.fuso ?? "America/Sao_Paulo").slice(0, 10)}
          />
          <Panel
            title={t("Protocolos de agendamento")}
            description={t("Confira os protocolos e as marcações que precisam de revisão.")}
          >
            <div className="space-y-3 text-sm">
              {recibos.error && <p role="alert">{t("Não foi possível carregar os protocolos.")}</p>}
              {!recibos.error && !recibos.data?.length && (
                <p>{t("Nenhum protocolo registrado.")}</p>
              )}
              <ul className="space-y-2">
                {recibos.data?.map((item) => (
                  <li key={item.id} className="rounded-md border p-3">
                    <p>
                      {String(item.dia).split("-").reverse().join("/")} {t("às")}{" "}
                      {String(item.horario).slice(0, 5)}
                    </p>
                    <p>
                      {item.estado === "confirmado"
                        ? `${t("Confirmada no Feegow")} · ${t("protocolo")} ${item.protocolo}`
                        : t("Confira o agendamento no Feegow antes de tentar marcar novamente.")}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          </Panel>
        </TabsContent>
        <TabsContent value="pacientes" className="mt-0 min-w-0">
          <PacientesFeegow configurado={Boolean(conexao)} />
        </TabsContent>
        <TabsContent value="catalogos" className="mt-0 min-w-0">
          <CatalogosFeegow configurado={Boolean(conexao)} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
