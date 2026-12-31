import type { EventRow } from "@/lib/event-log/dispatcher";
import {
  ADIAMENTO_DO_CANAL_MS,
  ADIAMENTO_DO_DRENO_EM_REQUEST_MS,
  IDADE_MAXIMA_DO_EVENTO_MS,
  TETO_DE_TENTATIVAS_DE_ENVIO,
  TETO_DE_TENTATIVAS_DO_CANAL,
  mascara,
  type AvisoDb,
  type PacingDoAviso,
  type TransporteDoAviso,
} from "@/lib/escalacao/aviso-ao-suporte";
import { urlPublicaUsavel } from "@/lib/escalacao/url-publica";
import { traduzir } from "@/lib/i18n/dicionario";
import { preencher } from "@/lib/i18n/idioma-do-aviso";
import type { Idioma } from "@/lib/i18n/idiomas";

import { EVENTO_LOGIN_TRANCADO, EVENTO_PICO_DE_FALHAS, numerosDoPico } from "./avisos-de-login";

export interface AvisoDeLoginDeps {
  db: Pick<
    AvisoDb,
    "carregaConfig" | "carregaCanal" | "destinoEhDaPropriaOrganizacao" | "registraJidDoAviso" | "marcaDaOrganizacao"
  > & {
    preferencia(orgId: string): Promise<boolean>;
    nomeDaPessoaTrancada(userId: string, idioma: Idioma): Promise<string | null>;
  };
  transporte: TransporteDoAviso;
  pacing: PacingDoAviso;
  clock: () => Date;
  urlPublica: string;
  origemDoDreno: () => "worker" | "request";
  audita: (entrada: {
    action: "auth.aviso_whatsapp_enviado" | "auth.aviso_whatsapp_falhou";
    organizationId: string;
    metadata: Record<string, unknown>;
  }) => void;
}

export interface DesfechoDoAvisoDeLogin {
  status: "ok" | "skipped" | "retry";
  detail: string;
  retry_at?: string;
}

const skipped = (detail: string): DesfechoDoAvisoDeLogin => ({ status: "skipped", detail });
const retry = (quando: Date, detail: string): DesfechoDoAvisoDeLogin => ({
  status: "retry",
  detail,
  retry_at: quando.toISOString(),
});

export async function aplicaAvisoDeLogin(deps: AvisoDeLoginDeps, row: EventRow): Promise<DesfechoDoAvisoDeLogin> {
  const agora = deps.clock();
  const orgId = row.organization_id;
  if (deps.origemDoDreno() === "request") {
    return retry(new Date(agora.getTime() + ADIAMENTO_DO_DRENO_EM_REQUEST_MS), "adiado: dreno dentro da requisição");
  }
  if (!(await deps.db.preferencia(orgId))) return skipped("desligado");
  const cfg = await deps.db.carregaConfig(orgId);
  if (!cfg || !cfg.ligado || !cfg.channel_session_id) return skipped("sem_configuracao");
  const canalId = cfg.channel_session_id;
  const emitido = Date.parse(row.created_at ?? "");
  if (agora.getTime() - emitido > IDADE_MAXIMA_DO_EVENTO_MS) return skipped("evento_velho");

  const marca = await deps.db.marcaDaOrganizacao(orgId);
  const texto = await textoDoAviso(deps, row, marca.idioma);
  if (!texto) return skipped("conta_ja_destrancada");

  const tentativa = row.attempts + 1;
  const falha = (codigo: string): DesfechoDoAvisoDeLogin => {
    deps.audita({
      action: "auth.aviso_whatsapp_falhou",
      organizationId: orgId,
      metadata: { codigo, evento: row.event_type, canal: canalId, tentativas: tentativa },
    });
    return skipped(codigo);
  };

  const canal = await deps.db.carregaCanal(orgId, canalId);
  if (!canal || canal.archived_at) return falha("canal_arquivado");
  if (canal.desativado) return falha("canal_desativado");
  if (!canal.aceitaMensagemLivre) return falha("canal_nao_aceita_aviso_livre");
  const depois = new Date(agora.getTime() + ADIAMENTO_DO_CANAL_MS);
  if (canal.status !== "WORKING") {
    return tentativa >= TETO_DE_TENTATIVAS_DO_CANAL ? falha("canal_desconectado") : retry(depois, `canal ${canal.status}`);
  }
  if (!urlPublicaUsavel(deps.urlPublica)) return falha("sem_endereco_publico");
  if (!(await deps.transporte.configurado(orgId, canal))) {
    return tentativa >= TETO_DE_TENTATIVAS_DE_ENVIO ? falha("transporte_ausente") : retry(depois, "transporte fora do ar");
  }
  const pacing = await deps.pacing.decide(orgId, canalId, agora);
  if (!pacing.liberado) return retry(pacing.liberaEm, `pacing:${pacing.motivo}`);

  if (!cfg.telefone_destino) return falha("sem_destino");
  if (await deps.db.destinoEhDaPropriaOrganizacao(orgId, cfg.telefone_destino)) {
    return falha("destino_da_propria_organizacao");
  }
  const to = await deps.transporte.resolveDestino(orgId, canal, cfg.telefone_destino);
  if (!to) return falha("destino_invalido");

  const t = (frase: string) => traduzir(frase, marca.idioma);
  const link = `${deps.urlPublica.replace(/\/+$/, "")}${row.event_type === EVENTO_PICO_DE_FALHAS ? "/app/settings/security" : "/app/team"}`;
  try {
    await deps.transporte.envia(orgId, canal, to, [`🔒 ${marca.nome}: ${texto}`, "", `${t("Abrir")}: ${link}`].join("\n"));
  } catch {
    return tentativa >= TETO_DE_TENTATIVAS_DE_ENVIO ? falha("falha_no_envio") : retry(depois, "envio recusado");
  }

  await Promise.allSettled([
    deps.pacing.registraEnvio(orgId, canalId, agora),
    deps.db.registraJidDoAviso(orgId, to),
  ]);
  deps.audita({
    action: "auth.aviso_whatsapp_enviado",
    organizationId: orgId,
    metadata: {
      evento: row.event_type,
      canal: canalId,
      tentativas: tentativa,
      destino_mascarado: mascara(cfg.telefone_destino),
    },
  });
  return { status: "ok", detail: `enviado canal=${canalId}` };
}

async function textoDoAviso(deps: AvisoDeLoginDeps, row: EventRow, idioma: Idioma): Promise<string | null> {
  if (row.event_type === EVENTO_PICO_DE_FALHAS) {
    return preencher(
      traduzir("foram {falhas} senhas erradas em 10 minutos, em {contas} contas da equipe.", idioma),
      numerosDoPico(row),
    );
  }
  if (row.event_type !== EVENTO_LOGIN_TRANCADO || !row.entity_id) return null;
  const nome = await deps.db.nomeDaPessoaTrancada(row.entity_id, idioma);
  return nome && preencher(traduzir("o login de {nome} foi trancado depois de 20 senhas erradas.", idioma), { nome });
}
