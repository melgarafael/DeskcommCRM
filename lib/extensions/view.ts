/** Contrato de apresentação; não importa cliente de banco nem configuração do servidor. */
import type { LayoutDeExtensao } from "./layout";
import type { CatalogEntry, ExtensionConfiguration, ExtensionManifest } from "./manifest";
import type { ExtensionPermission } from "./capacidades";
import type { PaletaDeTema } from "./tema";
import type { ExtensionOperationKind, ExtensionOperationStatus } from "./vocabulario";

export interface ExtensionOperationView {
  id: string;
  organization_id: string | null;
  /** Quem fez o pedido. Só essa pessoa retoma uma preparação: o pedido e a conclusão levam o ator. */
  actor_id: string | null;
  kind: ExtensionOperationKind;
  status: ExtensionOperationStatus;
  catalog_id: string | null;
  installation_id: string | null;
  publisher: string | null;
  name: string | null;
  version: string | null;
  error_code: string | null;
  error_message: string | null;
  /** Revisão da instalação que a troca encontrou; é a precondição para retomar uma atualização. */
  from_revision: number | null;
  from_version: string | null;
  to_version: string | null;
  /** Atualizar e desfazer: organizações com a extensão ativa. Remover: organizações desligadas. */
  organizations_affected: number | null;
  created_at: string;
  updated_at: string;
  /**
   * Só na resposta de instalar um módulo `connected`: `true` quando a instalação foi gravada mas o
   * segredo ainda não existe (a gravação falhou). Quem administra gera o primeiro ao girar o segredo.
   */
  secret_pending?: boolean;
}

/** A versão para a qual "Desfazer a última troca" volta. Só quem administra a instalação a vê. */
export interface PreviousVersionView {
  version: string;
  compatible: boolean;
  compatibility_reason: string | null;
  /** A revisão admitida do catálogo ainda lista estes bytes. Informação, não recusa. */
  in_catalog: boolean;
}

export interface InstalledExtensionView {
  id: string;
  catalog_id: string;
  origin: string;
  publisher: string;
  name: string;
  version: string;
  display: ExtensionManifest["display"];
  permissions: ExtensionManifest["permissions"];
  /**
   * O que a ORGANIZAÇÃO aceitou explicitamente (#3076).
   *
   * Não se confunde com `permissions`: aquele é o que o pacote PEDE, este é o que o dono da
   * organização CONCEDEU. A tela precisa dos dois para mostrar "o que já valia" e "o que falta".
   */
  accepted_permissions: ExtensionPermission[];
  /**
   * As permissões de efeito que a versão vigente exige e o aceite ainda não cobre.
   *
   * Não vazio = a extensão não age, mesmo ativa e compatível. Leitura opcional de contexto é
   * oferecida separadamente; atualizar com outro conjunto de permissões segue recusado (6-bis).
   */
  pending_permissions: ExtensionPermission[];
  enabled: boolean;
  /** Revisão do VÍNCULO desta organização (a precondição de configurar). */
  revision: number;
  configuration: ExtensionConfiguration;
  /**
   * A paleta que o MANIFESTO desta versão declara em `contributions.theme`.
   * `null` = a extensão não oferece tema: a tela não mostra o campo, para não
   * oferecer uma escolha que o host recusaria (o gancho só aplica a paleta que
   * o manifesto declarou — `temaAplicavel`, `lib/extensions/tema.ts`).
   */
  theme_palette: PaletaDeTema | null;
  /**
   * A disposição que o MANIFESTO desta versão declara em `contributions.layout`.
   * `null` = a extensão não oferece layout: a tela não mostra o campo e o gancho
   * não aplica nada (`layoutAplicavel`, `lib/extensions/layout.ts`).
   */
  layout_offered: LayoutDeExtensao | null;
  compatible: boolean;
  compatibility_reason: string | null;
  /** Revisão da INSTALAÇÃO (a precondição de atualizar, desfazer e remover). */
  installation_revision: number;
  previous: PreviousVersionView | null;
  /** Organizações com a extensão ativa; `null` para quem não administra a instalação. */
  active_organizations: number | null;
  /** Preenchido quando a instalação foi removida e esta organização a usava. */
  removed_at: string | null;
  /** O vínculo desta organização foi desligado pela remoção e ainda não foi reativado. */
  deactivated_by_removal_at: string | null;
  /**
   * O perfil do manifesto desta versão; `null` quando o pacote gravado não pôde ser lido. A tela só
   * oferece o interruptor para `connected`: guia declarativo e módulo de dados não têm o que desligar.
   */
  profile: ExtensionManifest["profile"] | null;
  /**
   * O interruptor da instalação (spec 33, D8): quando o responsável a desligou. `null` = ligada.
   * Só significa algo para o perfil `connected`; a F1 guarda e mostra, a F2/F4 leem para negar acesso.
   */
  disabled_at: string | null;
  /**
   * Só para quem administra a instalação e só no perfil `connected`: `true` quando a instalação
   * ainda não tem segredo. O botão de segredo vira "Gerar segredo". Ausente = não se sabe.
   */
  secret_pending?: boolean;
  /**
   * As permissões `area.*` que ESTA organização consentiu para o módulo `connected` (spec 33, F3).
   * Ausente ou vazio = nenhuma área consentida. Só as declaradas no pacote podem estar aqui.
   */
  consented_areas?: string[];
}

export interface RemovedInstallationView {
  id: string;
  catalog_id: string;
  publisher: string;
  name: string;
  version: string;
  revision: number;
  removed_at: string;
  /** Organizações desligadas pela remoção que ainda não ativaram de novo. */
  awaiting_reactivation: number;
}

export interface ExtensionListView {
  organization_id: string;
  can_manage: boolean;
  can_install: boolean;
  catalogs: Array<{
    id: string;
    origin: string;
    revision: number;
    admitted_at: string;
    entries: CatalogEntry[];
  }>;
  installations: InstalledExtensionView[];
  /** Vazio para quem não administra a instalação. */
  removed_installations: RemovedInstallationView[];
  operations: ExtensionOperationView[];
}

export interface ExtensionGuideView {
  organization_id: string;
  installation_id: string;
  version: string;
  manifest: ExtensionManifest;
  configuration: ExtensionConfiguration;
  revision: number;
}
