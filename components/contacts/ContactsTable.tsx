"use client";

import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";

import type { Locale } from "date-fns";

import { useT } from "@/hooks/i18n/useT";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format, formatRelative, isToday, isYesterday } from "date-fns";
import { toast } from "sonner";
import { apiClient } from "@/lib/api/client";
import { CaretDown, CaretUp, ChatCircle, Check, PencilSimple, Trash } from "@/lib/ui/icons";
// Piloto do Astryx (docs/design/astryx-analise.md). A tabela é o `Table` em
// modo composto (children), e não em modo de dados: a ordenação é do SERVIDOR
// e as caixas de seleção têm contrato de teste (`data-testid`), então as
// células continuam nossas e o Astryx dá a estrutura, a densidade e o desenho.
import {
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
} from "@astryxdesign/core/Table";
import { ChipDeEtiqueta } from "@/components/tags/ChipDeEtiqueta";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { Text } from "@astryxdesign/core/Text";
import { HStack } from "@astryxdesign/core/HStack";
import { VStack } from "@astryxdesign/core/VStack";
import { useActiveOrg } from "@/hooks/auth/AuthProvider";
import { useContactTagVocabulary } from "@/hooks/contacts/useContactTagVocabulary";
import { useCamposDeContatoDaOrg } from "@/hooks/contacts/useCamposDeContatoDaOrg";
import { useDeleteContact, mensagemDeBloqueioPorVinculo, destinoDoBloqueio } from "@/hooks/contacts/useDeleteContact";
import type { ContactOrderBy } from "@/lib/schemas/contacts";
import type { Contact } from "@/lib/types/contacts";
import { rotuloParaAEquipe } from "@/lib/contacts/rotulo-do-contato";
import { phoneForDisplay } from "@/lib/channels/phone-variants";
import { useConversaNovaComEscolhaDeCanal } from "@/components/channels/SeletorDeCanalParaConversa";
import { EditContactDialog } from "@/components/contacts/EditContactDialog";

interface Props {
  contacts: Contact[];
  orderBy: ContactOrderBy;
  orderDir: "asc" | "desc";
  onSort: (column: ContactOrderBy) => void;
  /**
   * Seleção múltipla (#2484, fatia F3). Quando `onAlternarSelecao` vem, cada
   * linha ganha a caixa de marcação e a tabela oferece o "selecionar todas" —
   * sem ela, a tabela é exatamente a que era. A barra de ações em lote mora
   * FORA (no cliente da página): esta componente só mede a seleção.
   */
  selecionados?: Set<string>;
  onAlternarSelecao?: (id: string) => void;
  onSelecionarTodosVisiveis?: () => void;
}

function displayName(c: Contact, t: (texto: string) => string = (texto) => texto): string {
  return rotuloParaAEquipe(c, t);
}

/** Hoje/ontem: relativo ("há 2 horas", "ontem"). Mais antigo: data, não dia da semana. */
// `locale` ANTES de `now`, e não depois: `now` tem default, e um parâmetro
// obrigatório atrás de um opcional obriga todo chamador a passar os dois. O
// codemod acrescentou no fim, que é o certo em 22 dos 23 casos e o errado aqui.
function formatUltimaAtividade(iso: string, locale: Locale, now = new Date()): string {
  const d = new Date(iso);
  if (isToday(d) || isYesterday(d)) {
    return formatRelative(d, now, { locale: locale });
  }
  return format(d, "dd/MM/yyyy", { locale: locale });
}

function SortableHead({
  label,
  column,
  orderBy,
  orderDir,
  onSort,
  className,
}: {
  label: string;
  column: ContactOrderBy;
  orderBy: ContactOrderBy;
  orderDir: "asc" | "desc";
  onSort: (column: ContactOrderBy) => void;
  className?: string;
}) {
  const active = orderBy === column;
  const muted = "text-muted-foreground";
  const emphasis = "text-foreground";

  // `aria-sort` mora na CÉLULA de cabeçalho (é lá que o leitor de tela o lê),
  // e o botão só alterna.
  return (
    <TableHeaderCell
      className={className}
      aria-sort={active ? (orderDir === "asc" ? "ascending" : "descending") : "none"}
    >
      <button
        type="button"
        onClick={() => onSort(column)}
        className="inline-flex items-center gap-1 font-medium hover:text-foreground"
      >
        {label}
        <span className="inline-flex flex-col -space-y-1" aria-hidden>
          <CaretUp
            size={12}
            weight="bold"
            className={active && orderDir === "asc" ? emphasis : muted}
          />
          <CaretDown
            size={12}
            weight="bold"
            className={active && orderDir === "desc" ? emphasis : muted}
          />
        </span>
      </button>
    </TableHeaderCell>
  );
}

export function ContactsTable({
  contacts,
  orderBy,
  orderDir,
  onSort,
  selecionados,
  onAlternarSelecao,
  onSelecionarTodosVisiveis,
}: Props) {
  const localeDaData = useLocaleDeData();
  const t = useT();
  const orgAtiva = useActiveOrg();
  const clientesLigado = orgAtiva?.cliente_pela_agenda === true;
  // O autocompletar de etiquetas do diálogo de edição (issue #2732): o mesmo
  // vocabulário da ficha. O caminho rápido NÃO traz as `canonical_tags` do funil
  // — ele já abre sem os campos do funil (ver o comentário de `contatoEmEdicao`),
  // e o diálogo segue contando com o vocabulário da organização para sugerir o
  // que já existe.
  const vocabularioDeEtiquetas = useContactTagVocabulary(orgAtiva?.orgId ?? null);
  const del = useDeleteContact();
  const [alvo, setAlvo] = useState<Contact | null>(null);
  // Issue #2715 — editar pela linha, sem abrir a ficha.
  // Issue #4929 — e com os MESMOS campos personalizados da ficha: a lista não
  // tem funil único, então o conjunto é a união dos campos de CONTATO de todos
  // os funis, que é exatamente o que o PATCH valida. Uma chamada só, pelo mesmo
  // leitor do servidor (`defsDeContatoDaOrg`).
  const [contatoEmEdicao, setContatoEmEdicao] = useState<Contact | null>(null);
  const camposDeContato = useCamposDeContatoDaOrg(Boolean(orgAtiva?.orgId));
  const router = useRouter();
  const qc = useQueryClient();
  // Issue #2382 — seletor de canal ao INICIAR a conversa. O diálogo é o retorno
  // do hook (nulo quando não há o que escolher), e o que acontece depois de
  // abrir é daqui: invalidar a lista e navegar para o inbox.
  const {
    iniciarConversa: abrirConversa,
    abrindo,
    seletor: seletorDeCanal,
  } = useConversaNovaComEscolhaDeCanal({
    aoAbrir: async (conversationId) => {
      await qc.invalidateQueries({ queryKey: ["contacts"] });
      router.push(`/app/inbox?id=${conversationId}`);
    },
  });

  // Pré-checagem da exclusão (issue #1925): o diálogo "Excluir contato?" avisa
  // que a Agenda vai barrar ANTES do clique, com a MESMA contagem que o 409
  // usa (rota `contacts/[id]/vinculos`). Consulta só quando há alvo — uma
  // contagem por linha da lista seria N requisições para ver a tabela.
  // Se a prévia falhar, nada trava: sem ela o 409 continua barando e a frase
  // do erro já nomeia o vínculo.
  const alvoId = alvo?.id ?? null;
  const vinculos = useQuery({
    queryKey: ["contato-vinculos-para-excluir", alvoId],
    enabled: alvoId !== null,
    retry: false,
    queryFn: async () => {
      if (!alvoId) return { vinculos: [], por_tabela: {} };
      const corpo = await apiClient.get<{
        data?: { vinculos: string[]; por_tabela: Record<string, number> };
      }>(`/api/v1/contacts/${alvoId}/vinculos`);
      // O MESMO formato do `error.details` do 409: a frase da tela é uma só,
      // servida pela mesma função dos dois caminhos.
      return corpo.data ?? { vinculos: [], por_tabela: {} };
    },
  });
  const avisoDeVinculo = alvo ? mensagemDeBloqueioPorVinculo(vinculos.data, t) : null;

  async function iniciarConversa(c: Contact) {
    if (!c.phone_number || abrindo) return;
    // O hook decide se há escolha (issue #2382) e faz o POST; quem decide o
    // destino depois é `aoAbrir`, declarado acima.
    await abrirConversa({ contact_id: c.id, phone_number: c.phone_number });
  }

  async function confirmarExclusao() {
    if (!alvo) return;
    try {
      await del.mutateAsync(alvo.id);
      toast.success(t("Contato excluído."));
      setAlvo(null);
    } catch {
      // hook handles toast
    }
  }

  // Abaixo de `md` cada linha vira um cartão (só CSS, como o Inbox: o DOM é o
  // mesmo nas duas larguras). O telefone e a última atividade alinham sob o
  // nome, que começa depois da caixa de seleção quando ela existe.
  const recuoSobONome = onAlternarSelecao ? "max-md:pl-7.5" : "max-md:pl-0";

  return (
    <>
    <Table hasHover className="max-md:block">
      <TableHeader className="max-md:hidden">
        <TableRow>
          {/*
            Cabeça da seleção em lote (#2484, F3): marca de uma vez tudo o que
            está na tela. Só existe quando a tabela recebe as props de seleção
            — quem não liga o lote continua com a tabela de sempre.
          */}
          {onAlternarSelecao && (
            <TableHeaderCell className="w-[40px]">
              <button
                type="button"
                role="checkbox"
                aria-checked={
                  selecionados ? contacts.every((c) => selecionados.has(c.id)) : false
                }
                aria-label={t("Selecionar todos os contatos visíveis")}
                title={t("Selecionar todas")}
                data-testid="selecionar-todos-contatos"
                onClick={onSelecionarTodosVisiveis}
                className="flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border border-muted-foreground bg-background transition-colors hover:bg-surface-elevated focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
              >
                {selecionados && contacts.every((c) => selecionados.has(c.id)) && (
                  <Check size={12} weight="bold" aria-hidden />
                )}
              </button>
            </TableHeaderCell>
          )}
          <SortableHead
            label={t("Nome")}
            column="display_name"
            orderBy={orderBy}
            orderDir={orderDir}
            onSort={onSort}
          />
          <SortableHead
            label={t("Email")}
            column="email"
            orderBy={orderBy}
            orderDir={orderDir}
            onSort={onSort}
          />
          <SortableHead
            label={t("Telefone")}
            column="phone_number"
            orderBy={orderBy}
            orderDir={orderDir}
            onSort={onSort}
          />
          <TableHeaderCell>{t("Tags")}</TableHeaderCell>
          <SortableHead
            label={t("Última atividade")}
            column="last_activity_at"
            orderBy={orderBy}
            orderDir={orderDir}
            onSort={onSort}
          />
          <TableHeaderCell>{t("Status")}</TableHeaderCell>
          <TableHeaderCell className="w-[88px]">
            <span className="sr-only">{t("Ações")}</span>
          </TableHeaderCell>
        </TableRow>
      </TableHeader>
      <TableBody className="max-md:block">
        {contacts.map((c) => (
          <TableRow
            key={c.id}
            className="cursor-pointer max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-x-3.5 max-md:px-4 max-md:py-2"
          >
            {onAlternarSelecao && (
              <TableCell className="max-md:p-0">
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={selecionados?.has(c.id) ?? false}
                  aria-label={`${t("Selecionar contato")} ${displayName(c, t)}`}
                  data-testid={`selecionar-contato-${c.id}`}
                  onClick={() => onAlternarSelecao(c.id)}
                  className="relative flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border border-muted-foreground bg-background transition-colors hover:bg-surface-elevated focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent pointer-coarse:before:absolute pointer-coarse:before:-inset-3.5"
                >
                  {selecionados?.has(c.id) && <Check size={12} weight="bold" aria-hidden />}
                </button>
              </TableCell>
            )}
            <TableCell className="font-medium max-md:min-w-0 max-md:flex-1 max-md:p-0 max-md:wrap-anywhere">
              <Link
                href={`/app/contacts/${c.id}`}
                className="hover:underline max-md:flex max-md:min-h-11 max-md:items-center"
              >
                {displayName(c)}
              </Link>
            </TableCell>
            <TableCell className="text-muted-foreground max-md:hidden">
              {c.email ?? "—"}
            </TableCell>
            <TableCell
              className={`text-muted-foreground max-md:basis-full max-md:py-0 max-md:pr-0 max-md:text-xs ${recuoSobONome}`}
            >
              {c.phone_number ? phoneForDisplay(c.phone_number) : "—"}
            </TableCell>
            <TableCell className="max-md:hidden">
              <div className="flex flex-wrap gap-1">
                {c.tags.length === 0
                  ? <span className="text-muted-foreground text-xs">—</span>
                  : c.tags.map((tag) => (
                      <ChipDeEtiqueta key={tag} tag={tag} />
                    ))}
              </div>
            </TableCell>
            <TableCell
              className={`text-muted-foreground text-sm max-md:py-0 max-md:pr-0 max-md:text-xs ${recuoSobONome}`}
            >
              {c.last_activity_at
                ? formatUltimaAtividade(c.last_activity_at, localeDaData)
                : "—"}
            </TableCell>
            <TableCell className="max-md:min-w-0 max-md:flex-1 max-md:p-0">
              <div className="flex flex-wrap gap-1">
                {c.is_anonymized && <Badge variant="error" label={t("Anonimizado")} />}
                {c.is_blocked && <Badge variant="warning" label={t("Bloqueado")} />}
                {/*
                  Selo "Pessoal" lido da COLUNA, nunca da etiqueta (critério 5):
                  mesma regra do aviso acima — etiqueta se edita, coluna não.
                  "Ativo" some junto: pessoal está fora da operação, então
                  chamar de ativo mentiria na mesma linha em que o selo conta.
                */}
                {c.is_personal && <Badge variant="neutral" label={t("Pessoal")} />}
                {/*
                  Lê a COLUNA, nunca a tag, e só com a regra ligada: a tag
                  `cliente` é removível à mão e pelo PATCH (que substitui `tags`
                  por inteiro), e um selo que some porque alguém editou
                  etiquetas mentiria sobre um fato. Desligada, a coluna está
                  congelada e o selo mentiria do outro lado.
                */}
                {clientesLigado && c.first_service_at && (
                  <Badge variant="blue" label={t("Cliente")} />
                )}
                {!c.is_anonymized && !c.is_blocked && !c.is_personal && (
                  <Badge variant="success" label={t("Ativo")} />
                )}
              </div>
            </TableCell>
            <TableCell className="max-md:p-0">
              <div className="flex items-center justify-end gap-0.5">
                {/* Ações da linha: `IconButton` do Astryx — o `label` é o nome
                    acessível (com o contato, para o leitor de tela saber DE QUEM
                    é o botão) e a dica no hover é a ação curta. No celular o
                    alvo de toque sobe para 44 px (`max-md:size-11`). */}
                {c.conversa ? (
                  <IconButton
                    variant="ghost"
                    size="sm"
                    className="max-md:size-11"
                    href={`/app/inbox?id=${c.conversa.id}`}
                    tooltip={t("Abrir conversa no Inbox")}
                    label={
                      c.conversa.unread > 0
                        ? `${t("Abrir conversa com")} ${displayName(c, t)} ${t("no Inbox")} (${c.conversa.unread} ${t("sem ler")})`
                        : `${t("Abrir conversa com")} ${displayName(c, t)} ${t("no Inbox")}`
                    }
                    icon={<ChatCircle size={16} weight="regular" aria-hidden />}
                  />
                ) : c.phone_number ? (
                  <IconButton
                    variant="ghost"
                    size="sm"
                    className="max-md:size-11"
                    tooltip={t("Iniciar conversa no Inbox")}
                    label={`${t("Iniciar conversa com")} ${displayName(c, t)} ${t("no Inbox")}`}
                    isDisabled={abrindo}
                    onClick={() => void iniciarConversa(c)}
                    icon={<ChatCircle size={16} weight="regular" aria-hidden />}
                  />
                ) : null}
                {/* Issue #2715 — atalho de edição na linha: o MESMO diálogo da ficha (EditContactDialog), sem formulário novo. A lista já é invalidada pelo useUpdateContact (["contacts"]).
                    Anonimizado não ganha lápis, como na ficha: o servidor recusa com lgpd_anonymization_irreversible. */}
                {!c.is_anonymized && (
                  <IconButton
                    variant="ghost"
                    size="sm"
                    className="max-md:size-11"
                    tooltip={`${t("Editar contato")} ${displayName(c, t)}`}
                    label={`${t("Editar contato")} ${displayName(c, t)}`}
                    onClick={() => setContatoEmEdicao(c)}
                    icon={<PencilSimple size={16} weight="regular" aria-hidden />}
                  />
                )}
                <IconButton
                  variant="ghost"
                  size="sm"
                  className="max-md:size-11"
                  tooltip={`${t("Excluir contato")} ${displayName(c, t)}`}
                  label={`${t("Excluir contato")} ${displayName(c, t)}`}
                  onClick={() => setAlvo(c)}
                  icon={<Trash size={16} weight="regular" aria-hidden />}
                />
              </div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>

    {/*
      Confirmação de exclusão. É o `Dialog` do Astryx com `purpose="required"`,
      e não o `AlertDialog` dele, porque o `AlertDialog` aceita só TEXTO na
      descrição — e aqui a descrição leva um link para a Agenda quando há
      compromisso marcado. `required` tira o Esc e o clique fora: exclusão é
      irreversível e só fecha por um dos dois botões.
    */}
    <Dialog
      isOpen={alvo !== null}
      onOpenChange={(open) => { if (!open && !del.isPending) setAlvo(null); }}
      purpose="required"
      width={440}
      role="alertdialog"
    >
      <DialogHeader title={t("Excluir contato?")} hasDivider={false} />
      <VStack gap={3} padding={4} className="pt-0">
        <Text color="secondary">
          {alvo
            ? `${t("Isso remove")} ${displayName(alvo, t)} ${t("e a conversa associada, se houver. Esta ação não pode ser desfeita.")}`
            : ""}
        </Text>
        {/*
          O aviso ANTES do clique (issue #1925): a recusa já nomeava o
          vínculo, mas só depois que a pessoa tentava. Mesma frase do 409
          (plural e chave vindos do servidor), e o link vai direto para a
          Agenda — é lá que o compromisso é cancelado.
        */}
        {avisoDeVinculo ? (
          <span className="block text-sm font-medium text-warning-fg">
            {avisoDeVinculo}{" "}
            <Link href={destinoDoBloqueio(vinculos.data).href} className="underline">
              {t(destinoDoBloqueio(vinculos.data).rotulo)}
            </Link>
          </span>
        ) : null}
        <HStack gap={2} hAlign="end">
          <Button
            label={t("Cancelar")}
            isDisabled={del.isPending}
            onClick={() => setAlvo(null)}
          />
          <Button
            variant="destructive"
            label={del.isPending ? t("Excluindo…") : t("Excluir")}
            isLoading={del.isPending}
            onClick={() => void confirmarExclusao()}
          />
        </HStack>
      </VStack>
    </Dialog>
    {/* Issue #2715 — edição pela linha. Montado só com alvo escolhido, no
        mesmo molde do AlertDialog de exclusão: fechar zera o state.
        Issue #4929 — com os campos personalizados do contato, que a ficha já
        mostrava. `camposDeTodosOsFunis` só muda a frase da seção: o diálogo
        diz de onde vêm os campos em vez de repetir a da ficha, que fala do
        funil padrão. */}
    {contatoEmEdicao && (
      <EditContactDialog
        contact={contatoEmEdicao}
        open
        onOpenChange={(v) => { if (!v) setContatoEmEdicao(null); }}
        customFieldDefs={camposDeContato.data ?? []}
        camposDeTodosOsFunis
        vocabulario={vocabularioDeEtiquetas.data}
      />
    )}
    {/* Issue #2382 — o seletor de canal, quando há mais de um elegível. */}
    {seletorDeCanal}
    </>
  );
}
