"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useT } from "@/hooks/i18n/useT";
import { Plus, DownloadSimple, MagnifyingGlass, UploadSimple, UsersThree, ArrowsClockwise } from "@/lib/ui/icons";
// Piloto do Astryx (docs/design/astryx-analise.md): primitivas importadas por
// subcaminho, nunca pelo barril `@astryxdesign/core` — é o que mantém no
// bundle só o JS dos componentes que esta tela usa.
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { ToggleButton } from "@astryxdesign/core/ToggleButton";
import { Banner } from "@astryxdesign/core/Banner";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { HStack } from "@astryxdesign/core/HStack";
import { VStack } from "@astryxdesign/core/VStack";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuDivider,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@astryxdesign/core/DropdownMenu";
import { useContactList } from "@/hooks/contacts/useContactList";
import { useBulkContacts, type AcaoEmLoteDeContatos } from "@/hooks/contacts/useBulkContacts";
import { useSelecaoEmLote } from "@/hooks/contacts/useSelecaoEmLote";
import { ContactsTable } from "@/components/contacts/ContactsTable";
import { BarraDeContatosEmLote } from "@/components/contacts/BarraDeContatosEmLote";
import { PontoDaEtiqueta } from "@/components/tags/PontoDaEtiqueta";
import { NewContactDialog } from "@/components/contacts/NewContactDialog";
import { ImportContactsDialog } from "@/components/contacts/ImportContactsDialog";
import { SyncPhoneContactsDialog } from "@/components/contacts/SyncPhoneContactsDialog";
import { TAG_DE_CLIENTE } from "@/lib/contacts/cliente";
import { queryDaExportacao, type FormatoDeExport } from "@/lib/contacts/exportar";
import { roleAtLeast } from "@/lib/auth/types";
import { ORIGEM_AGENDA_DO_CELULAR } from "@/lib/leads/origem-do-contato";
import { type ModoDeEtiqueta } from "@/lib/inbox/marcador-da-conversa";
import { useActiveOrg, usePermission } from "@/hooks/auth/AuthProvider";
import { MergeDialog } from "@/components/contacts/MergeDialog";
import type { ContactOrderBy } from "@/lib/schemas/contacts";

const SOURCE_OPTIONS = [
  { value: undefined, label: "Todas as origens" },
  { value: "manual", label: "Manual" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "site", label: "Site (landing page)" },
  { value: "nuvemshop", label: "Nuvemshop" },
  { value: "import_csv", label: "Importado (CSV)" },
  { value: ORIGEM_AGENDA_DO_CELULAR, label: "Agenda do celular" },
  // Os dois valores que a atribuição de anúncio grava em `contacts.source`
  // (`PlataformaDeAnuncio` em lib/leads/atribuicao-de-anuncio.ts). Sem eles, o
  // contato que veio de um clique em anúncio existe no banco e não é
  // alcançável por nenhum filtro desta tela. O handler aceita qualquer valor
  // (`_handler.ts:167` faz `eq("source", q.source)`), então a lista é a única
  // porta — e ela estava incompleta desde que a atribuição passou a existir.
  { value: "meta_ads", label: "Anúncio da Meta" },
  { value: "google_ads", label: "Anúncio do Google" },
];

const PAGE_SIZE_OPTIONS = [25, 50, 100] as const;

export function ContactsListClient() {
  const t = useT();
  const orgAtiva = useActiveOrg();
  const clientesLigado = orgAtiva?.cliente_pela_agenda === true;
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  // VÁRIAS etiquetas com E/OU (#1274). O estado é a LISTA, e uma etiqueta só é
  // a lista de um — o que faz "nenhuma escolha" e "vip escolhida" passarem pelo
  // mesmo caminho, e impede a segunda forma de nascer daqui.
  const [tags, setTags] = useState<string[]>([]);
  const [tagMode, setTagMode] = useState<ModoDeEtiqueta | undefined>(undefined);
  const [source, setSource] = useState<string | undefined>(undefined);
  // Só pessoais (spec 21, etapa 15 — filtro "Pessoais"): ligado lista SÓ
  // pessoais (`?pessoais=true`, etapa 13); desligado é o padrão que exclui.
  const [soPessoais, setSoPessoais] = useState(false);
  const [orderBy, setOrderBy] = useState<ContactOrderBy>("last_activity_at");
  const [orderDir, setOrderDir] = useState<"asc" | "desc">("desc");
  const [limit, setLimit] = useState<number>(25);
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [duplicadosOpen, setDuplicadosOpen] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput), 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const filters = useMemo(
    () => ({
      search,
      tag: tags.length > 0 ? tags : undefined,
      tagMode,
      source,
      pessoais: soPessoais || undefined,
      order_by: orderBy,
      order_dir: orderDir,
      limit,
    }),
    [search, tags, tagMode, source, soPessoais, orderBy, orderDir, limit],
  );
  const q = useContactList(filters);

  // LOTE (#2484, fatia F3): a seleção múltipla e a barra de ações dos contatos.
  // O portão de tela é o MESMO piso da edição individual (`contact.update` —
  // agent+); quem só lê nem vê a barra. (A rota ainda valida por conta própria:
  // este portão é de tela, a fonte da regra é a API.)
  const podeAgirEmLote = usePermission("contact.update");
  const podeMudarResponsavel = usePermission("contact.carteira");
  const selecao = useSelecaoEmLote();
  const lote = useBulkContacts();

  const rodarLote = useCallback(
    (args: AcaoEmLoteDeContatos) => {
      const ids = Array.from(selecao.selecionados);
      if (ids.length === 0) return;
      lote.mutate(
        { ids, ...args },
        {
          // A seleção é limpa depois do lote, aconteça o que acontecer: manter
          // marcados os contatos recusados (de outra organização, inexistentes)
          // deixaria a barra no lugar mensageando um lote que não existe mais.
          onSuccess: () => selecao.limpar(),
        },
      );
    },
    [lote, selecao],
  );

  const allContacts = useMemo(
    () => q.data?.pages.flatMap((p) => p.data) ?? [],
    [q.data],
  );

  const tagOptions = useMemo(() => {
    const set = new Set<string>();
    for (const c of allContacts) for (const tag of c.tags) set.add(tag);
    // `cliente` na lista mesmo que nenhum contato da página carregada a tenha —
    // COM A REGRA LIGADA. As demais opções saem do que já foi paginado — o que
    // basta para etiqueta que a equipe criou e usa em bloco, e falha justamente
    // para esta, que o sistema escreve sozinho e cujo primeiro uso é "filtrar
    // quem já é cliente" numa base grande, onde a primeira página pode não ter
    // nenhum. Desligada, a opção fixa ofereceria um filtro de uma regra que não
    // roda; quem já tem a etiqueta continua aparecendo pela linha de cima.
    if (clientesLigado) set.add(TAG_DE_CLIENTE);
    return Array.from(set).sort();
  }, [allContacts, clientesLigado]);

  const handleSort = useCallback(
    (column: ContactOrderBy) => {
      if (column === orderBy) {
        setOrderDir((d) => (d === "asc" ? "desc" : "asc"));
      } else {
        setOrderBy(column);
        setOrderDir(column === "display_name" ? "asc" : "desc");
      }
    },
    [orderBy],
  );

  // O MESMO gate da rota (`requireRole("manager")`): um botão que só devolve
  // 403 é armadilha — quem tem papel de leitura nem vê a porta.
  const podeExportar = roleAtLeast(orgAtiva?.role, "manager");

  /**
   * Exportar é exportar o QUE A TELA ESTÁ MOSTRANDO: os mesmos filtros da lista
   * viajam na query (busca, etiquetas em E/OU, origem, pessoais), sem `cursor`
   * nem `limit` — o arquivo é o conjunto filtrado inteiro, não a página que a
   * pessoa rolou até aqui.
   */
  const exportar = useCallback(
    (formato: FormatoDeExport) => {
      const qs = queryDaExportacao(formato, {
        search,
        tags,
        tagMode,
        source,
        pessoais: soPessoais,
        order_by: orderBy,
        order_dir: orderDir,
      });
      // `Content-Disposition: attachment` na resposta faz o navegador baixar,
      // não navegar — o mesmo gesto do "Exportar CSV" da tela de auditoria.
      window.location.href = `/api/v1/contacts/export?${qs}`;
    },
    [search, tags, tagMode, source, soPessoais, orderBy, orderDir],
  );


  const temFiltro = Boolean(search || tags.length > 0 || source || soPessoais);
  const limparFiltros = () => {
    setSearchInput("");
    setSearch("");
    setTags([]);
    setTagMode(undefined);
    setSource(undefined);
    setSoPessoais(false);
  };
  const rotuloDaOrigem = t(SOURCE_OPTIONS.find((s) => s.value === source)?.label ?? "Origem");
  // Resumo, e não a lista inteira: uma etiqueta mostra o nome; duas mostram a
  // primeira e o resto em contagem.
  const rotuloDaEtiqueta =
    tags.length === 0
      ? `${t("Tag")}: ${t("todas")}`
      : tags.length === 1
        ? `${t("Tag")}: ${tags[0]}`
        : `${t("Tag")}: ${tags[0]} +${tags.length - 1}`;

  return (
    <VStack gap={4} className="md:p-6">
      {/*
        Cabeçalho no padrão `table-page` do Astryx: título e descrição à
        esquerda, ações à direita. As ações QUEBRAM linha em vez de passar da
        tela (`wrap`), e o título nunca é espremido: quando os dois não cabem
        lado a lado, as ações descem.
      */}
      <HStack wrap="wrap" hAlign="between" vAlign="center" gap={3}>
        <VStack gap={1} className="min-w-0">
          <Heading level={1}>{t("Contatos")}</Heading>
          <Text type="supporting" color="secondary">
            {t("Customer 360 — busque, filtre e gerencie contatos.")}
          </Text>
        </VStack>
        <HStack wrap="wrap" vAlign="center" gap={2}>
          {/* A porta do recurso de duplicados fica AQUI, na tela que já existe:
              quem descobre que tem contato repetido descobre olhando a lista. */}
          <Button
            label={t("Duplicados")}
            icon={<UsersThree size={16} weight="bold" aria-hidden />}
            onClick={() => setDuplicadosOpen(true)}
          />
          {/* Importar CSV e Sincronizar agenda lado a lado: os dois são "trazer
              base de fora" (#2736). */}
          <Button
            label={t("Importar CSV")}
            icon={<UploadSimple size={16} weight="bold" aria-hidden />}
            onClick={() => setImportOpen(true)}
          />
          <Button
            label={t("Sincronizar agenda")}
            icon={<ArrowsClockwise size={16} weight="bold" aria-hidden />}
            onClick={() => setSyncOpen(true)}
          />
          {/* A porta de VOLTA do mesmo dado. Dois formatos num menu: um botão por
              formato dobraria a largura do cabeçalho numa tela de 390px. O MESMO
              gate da rota (`manager`): um botão que só devolve 403 é armadilha. */}
          {podeExportar && (
            <DropdownMenu
              button={{
                label: t("Exportar"),
                icon: <DownloadSimple size={16} weight="bold" aria-hidden />,
              }}
              alignment="end"
            >
              <DropdownMenuItem label={t("Exportar CSV")} onClick={() => exportar("csv")} />
              <DropdownMenuItem label={t("Exportar vCard")} onClick={() => exportar("vcf")} />
            </DropdownMenu>
          )}
          <Button
            variant="primary"
            label={t("Novo contato")}
            icon={<Plus size={16} weight="bold" aria-hidden />}
            onClick={() => setCreateOpen(true)}
          />
        </HStack>
      </HStack>

      {/*
        Barra de filtros. Não é o `Toolbar` do Astryx de propósito: ele navega
        por setas entre os controles (roving tabindex), o que rouba as setas do
        campo de busca, e não quebra linha — e em 390px os filtros precisam
        descer.
      */}
      <HStack
        wrap="wrap"
        vAlign="center"
        gap={2}
        className="rounded-lg border border-border bg-surface p-2"
      >
        <TextInput
          type="search"
          size="sm"
          label={t("Buscar contatos")}
          isLabelHidden
          placeholder={t("Buscar por nome, email ou telefone…")}
          value={searchInput}
          onChange={(valor) => setSearchInput(valor)}
          startIcon={<MagnifyingGlass size={16} aria-hidden />}
          hasClear
          containerClassName="w-full sm:w-72"
        />

        <DropdownMenu
          button={{
            label: rotuloDaEtiqueta,
            size: "sm",
            isDisabled: tagOptions.length === 0,
            icon: tags[0] ? <PontoDaEtiqueta tag={tags[0]} /> : undefined,
          }}
        >
          <DropdownMenuItem
            label={t("Todas")}
            onClick={() => {
              setTags([]);
              setTagMode(undefined);
            }}
          />
          {/* O E/OU só aparece com DUAS etiquetas: com uma só o parâmetro não
              muda o resultado, e um controle que não muda nada é pior do que
              nenhum. */}
          {tags.length > 1 && (
            <>
              <DropdownMenuDivider />
              <DropdownMenuRadioGroup
                label={t("Combinar etiquetas")}
                value={tagMode === "ou" ? "ou" : "e"}
                onChange={(modo) => setTagMode(modo === "ou" ? "ou" : undefined)}
                hasCloseOnSelect={false}
              >
                <DropdownMenuRadioItem value="e" label={t("Todas (E)")} />
                <DropdownMenuRadioItem value="ou" label={t("Qualquer uma (OU)")} />
              </DropdownMenuRadioGroup>
            </>
          )}
          <DropdownMenuDivider />
          {/* Marcar NÃO fecha o menu (padrão do item de checkbox do Astryx):
              escolher a segunda etiqueta não exige reabrir. */}
          <DropdownMenuGroup title={t("Tag")}>
            {tagOptions.map((tagOption) => (
              <DropdownMenuCheckboxItem
                key={tagOption}
                label={tagOption}
                icon={<PontoDaEtiqueta tag={tagOption} />}
                value={tags.includes(tagOption)}
                onChange={() => {
                  const escolhida = tags.includes(tagOption);
                  const proximas = escolhida
                    ? tags.filter((et) => et !== tagOption)
                    : [...tags, tagOption];
                  setTags(proximas);
                  // O modo só faz sentido com DUAS.
                  setTagMode(proximas.length > 1 ? tagMode : undefined);
                }}
              />
            ))}
          </DropdownMenuGroup>
        </DropdownMenu>

        <DropdownMenu button={{ label: rotuloDaOrigem, size: "sm" }}>
          <DropdownMenuRadioGroup
            label={t("Origem")}
            value={source ?? ""}
            onChange={(valor) => setSource(valor === "" ? undefined : valor)}
          >
            {SOURCE_OPTIONS.map((s) => (
              <DropdownMenuRadioItem key={s.label} value={s.value ?? ""} label={t(s.label)} />
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenu>

        {/* Só pessoais: o filtro que acha quem saiu da operação. O
            `data-testid` é contrato do e2e da spec. */}
        <ToggleButton
          size="sm"
          label={t("Pessoais")}
          data-testid="filtro-pessoais"
          isPressed={soPessoais}
          onPressedChange={(ligado) => setSoPessoais(ligado)}
        >
          {t("Pessoais")}
        </ToggleButton>

        <DropdownMenu button={{ label: `${limit} ${t("por página")}`, size: "sm" }}>
          <DropdownMenuRadioGroup
            label={t("Itens por página")}
            value={String(limit)}
            onChange={(valor) => setLimit(Number(valor))}
          >
            {PAGE_SIZE_OPTIONS.map((n) => (
              <DropdownMenuRadioItem key={n} value={String(n)} label={String(n)} />
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenu>

        {temFiltro && (
          <Button variant="ghost" size="sm" label={t("Limpar filtros")} onClick={limparFiltros} />
        )}
      </HStack>

      {podeAgirEmLote && (
        <BarraDeContatosEmLote
          quantidade={selecao.quantidade}
          pendente={lote.isPending}
          onAdicionarEtiqueta={(tag) => rodarLote({ action: "tag", op: "add", tag })}
          onRemoverEtiqueta={(tag) => rodarLote({ action: "tag", op: "remove", tag })}
          onMudarResponsavel={
            podeMudarResponsavel
              ? (donoUserId) =>
                  rodarLote({ action: "carteira", dono_user_id: donoUserId, origem: "manual" })
              : undefined
          }
          onPreencherCampo={(chave, valor) => rodarLote({ action: "custom-field", chave, valor })}
          onLimpar={selecao.limpar}
        />
      )}

      {q.isLoading ? (
        <VStack gap={2} aria-busy="true" aria-label={t("Carregando…")}>
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} height={48} index={i} />
          ))}
        </VStack>
      ) : q.isError ? (
        <Banner
          status="error"
          title={t("Erro ao carregar contatos.")}
          endContent={
            <Button size="sm" label={t("Tentar novamente")} onClick={() => void q.refetch()} />
          }
        />
      ) : allContacts.length === 0 ? (
        <Card>
          {/*
            Dois vazios diferentes, e a tela antiga mostrava o mesmo para os
            dois: "nenhum contato ainda" com filtro ligado manda a pessoa
            esperar o WhatsApp quando o que ela precisa é tirar o filtro.
          */}
          {temFiltro ? (
            <EmptyState
              title={t("Nenhum contato com estes filtros")}
              description={t("Tire um filtro ou mude a busca para ver mais contatos.")}
              icon={<MagnifyingGlass size={32} aria-hidden />}
              actions={<Button label={t("Limpar filtros")} onClick={limparFiltros} />}
            />
          ) : (
            <EmptyState
              title={t("Nenhum contato ainda")}
              description={t("Contatos chegam automaticamente via WhatsApp ou Nuvemshop.")}
              icon={<UsersThree size={32} aria-hidden />}
              actions={
                <>
                  <Button
                    variant="primary"
                    label={t("Novo contato")}
                    onClick={() => setCreateOpen(true)}
                  />
                  <Button label={t("Importar CSV")} onClick={() => setImportOpen(true)} />
                </>
              }
            />
          )}
        </Card>
      ) : (
        <>
          {/* Abaixo de `md` a tabela vira cartão e o cabeçalho some, levando a
              caixa "selecionar todas": este botão é a porta que a substitui. */}
          {podeAgirEmLote && (
            <Button
              size="sm"
              label={t("Selecionar todos os contatos visíveis")}
              className="md:hidden"
              onClick={() => selecao.selecionarTodos(allContacts.map((c) => c.id))}
            />
          )}
          <Card padding={0} className="overflow-hidden">
            <ContactsTable
              contacts={allContacts}
              orderBy={orderBy}
              orderDir={orderDir}
              onSort={handleSort}
              // Sem `contact.update` não há barra, então as caixas seriam um
              // controle que marca e não leva a nada.
              selecionados={podeAgirEmLote ? selecao.selecionados : undefined}
              onAlternarSelecao={podeAgirEmLote ? selecao.alternar : undefined}
              onSelecionarTodosVisiveis={
                podeAgirEmLote
                  ? () => selecao.selecionarTodos(allContacts.map((c) => c.id))
                  : undefined
              }
            />
          </Card>
          <HStack wrap="wrap" hAlign="between" vAlign="center" gap={2}>
            <Text type="supporting" color="secondary">
              {allContacts.length} {allContacts.length === 1 ? t("contato") : t("contatos")}
              {q.hasNextPage ? ` ${t("carregados — há mais resultados")}` : ""}
            </Text>
            {q.hasNextPage && (
              <Button
                size="sm"
                label={q.isFetchingNextPage ? t("Carregando…") : t("Carregar mais")}
                isLoading={q.isFetchingNextPage}
                onClick={() => void q.fetchNextPage()}
              />
            )}
          </HStack>
        </>
      )}

      <NewContactDialog open={createOpen} onOpenChange={setCreateOpen} />
      <ImportContactsDialog open={importOpen} onOpenChange={setImportOpen} />
      <SyncPhoneContactsDialog open={syncOpen} onOpenChange={setSyncOpen} />
      <MergeDialog open={duplicadosOpen} onOpenChange={setDuplicadosOpen} />
    </VStack>
  );
}
