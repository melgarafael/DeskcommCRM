"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { useT } from "@/hooks/i18n/useT";
import {
  Plus,
  DownloadSimple,
  MagnifyingGlass,
  UploadSimple,
  UsersThree,
  ArrowsClockwise,
  Tag,
} from "@/lib/ui/icons";
import { Input } from "@/components/ui/input";
import { PaginacaoPorCursor } from "@/components/ui/paginacao-por-cursor";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useContactList } from "@/hooks/contacts/useContactList";
import { useBulkContacts, type AcaoEmLoteDeContatos } from "@/hooks/contacts/useBulkContacts";
import { useSelecaoEmLote } from "@/hooks/contacts/useSelecaoEmLote";
import { ContactsTable } from "@/components/contacts/ContactsTable";
import { BarraDeContatosEmLote } from "@/components/contacts/BarraDeContatosEmLote";
import { PontoDaEtiqueta } from "@/components/tags/PontoDaEtiqueta";
import { NewContactDialog } from "@/components/contacts/NewContactDialog";
import { ImportContactsDialog } from "@/components/contacts/ImportContactsDialog";
import { ImportWhatsAppLabelsDialog } from "@/components/contacts/ImportWhatsAppLabelsDialog";
import { SyncPhoneContactsDialog } from "@/components/contacts/SyncPhoneContactsDialog";
import { TAG_DE_CLIENTE } from "@/lib/contacts/cliente";
import { queryDaExportacao, type FormatoDeExport } from "@/lib/contacts/exportar";
import { roleAtLeast } from "@/lib/auth/types";
import { ORIGEM_AGENDA_DO_CELULAR } from "@/lib/leads/origem-do-contato";
import { type ModoDeEtiqueta } from "@/lib/inbox/marcador-da-conversa";
import { useActiveOrg, usePermission, useUser } from "@/hooks/auth/AuthProvider";
import { useAssignableMembers } from "@/hooks/inbox/useAssignableMembers";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";
import { MergeDialog } from "@/components/contacts/MergeDialog";
import { EmptyContacts } from "@/components/empty";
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

const PAGE_SIZE_OPTIONS = [20, 50, 100] as const;

export function ContactsListClient() {
  const t = useT();
  const orgAtiva = useActiveOrg();
  const usuario = useUser();
  const clientesLigado = orgAtiva?.cliente_pela_agenda === true;
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  // VÁRIAS etiquetas com E/OU (#1274). O estado é a LISTA, e uma etiqueta só é
  // a lista de um — o que faz "nenhuma escolha" e "vip escolhida" passarem pelo
  // mesmo caminho, e impede a segunda forma de nascer daqui.
  const [tags, setTags] = useState<string[]>([]);
  const [opcoesDaSelecao, setOpcoesDaSelecao] = useState<string[]>([]);
  const [tagMode, setTagMode] = useState<ModoDeEtiqueta | undefined>(undefined);
  const [source, setSource] = useState<string | undefined>(undefined);
  // Responsável: `undefined` = todos, `ninguem` = sem responsável, senão o id.
  const [responsavel, setResponsavel] = useState<string | undefined>(undefined);
  // Só pessoais (spec 21, etapa 15 — filtro "Pessoais"): ligado lista SÓ
  // pessoais (`?pessoais=true`, etapa 13); desligado é o padrão que exclui.
  const [soPessoais, setSoPessoais] = useState(false);
  const [orderBy, setOrderBy] = useState<ContactOrderBy>("last_activity_at");
  const [orderDir, setOrderDir] = useState<"asc" | "desc">("desc");
  const [limit, setLimit] = useState<number>(20);
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [importEtiquetasOpen, setImportEtiquetasOpen] = useState(false);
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
      responsavel,
      pessoais: soPessoais || undefined,
      order_by: orderBy,
      order_dir: orderDir,
      limit,
    }),
    [search, tags, tagMode, source, responsavel, soPessoais, orderBy, orderDir, limit],
  );
  const chaveDoFiltro = JSON.stringify(filters);
  const [chaveDaPagina, setChaveDaPagina] = useState(chaveDoFiltro);
  const [pagina, setPagina] = useState(1);
  const chaveAtual = useRef(chaveDoFiltro);
  useEffect(() => {
    chaveAtual.current = chaveDoFiltro;
  }, [chaveDoFiltro]);
  if (chaveDaPagina !== chaveDoFiltro) {
    setChaveDaPagina(chaveDoFiltro);
    setPagina(1);
  }
  const q = useContactList(filters);

  // LOTE (#2484, fatia F3): a seleção múltipla e a barra de ações dos contatos.
  // O portão de tela é o MESMO piso da edição individual (`contact.update` —
  // agent+); quem só lê nem vê a barra. (A rota ainda valida por conta própria:
  // este portão é de tela, a fonte da regra é a API.)
  const podeAgirEmLote = usePermission("contact.update");
  const podeMudarResponsavel = usePermission("contact.carteira");
  // O filtro é de Atendente para cima, a mesma régua da carteira.
  const { data: membros } = useAssignableMembers(podeAgirEmLote);
  const colegas = (membros ?? []).filter((m) => m.user_id !== usuario.id);
  const escolhido = colegas.find((m) => m.user_id === responsavel);
  const rotuloDoResponsavel = !responsavel
    ? t("Todos")
    : responsavel === usuario.id
      ? t("Meus")
      : responsavel === "ninguem"
        ? t("Sem responsável")
        : escolhido
          ? rotuloDoMembro(escolhido, t)
          : "";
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

  const allContacts = useMemo(() => q.data?.pages.flatMap((p) => p.data) ?? [], [q.data]);

  // Cada página é a resposta de um cursor. As páginas já visitadas ficam no
  // cache; o número total não é conhecido e não deve ser inventado.
  const contatosVisiveis = q.data?.pages[pagina - 1]?.data ?? [];
  const paginasCarregadas = q.data?.pages.length ?? 0;
  const temProxima = pagina < paginasCarregadas || Boolean(q.hasNextPage);
  const irParaProxima = async () => {
    if (pagina < paginasCarregadas) {
      setPagina(pagina + 1);
      return;
    }
    const chaveAntes = chaveDoFiltro;
    const resultado = await q.fetchNextPage();
    if (chaveAtual.current === chaveAntes && (resultado.data?.pages.length ?? 0) > pagina) {
      setPagina(pagina + 1);
    }
  };

  const tagsDosContatos = useMemo(() => {
    // The first tag can hide every contact carrying the second tag in an OR filter.
    const set = new Set(opcoesDaSelecao);
    for (const c of allContacts) for (const tag of c.tags) set.add(tag);
    return Array.from(set);
  }, [allContacts, opcoesDaSelecao]);

  const tagOptions = useMemo(() => {
    const set = new Set([...tagsDosContatos, ...tags]);
    // `cliente` na lista mesmo que nenhum contato da página carregada a tenha —
    // COM A REGRA LIGADA. As demais opções saem do que já foi paginado — o que
    // basta para etiqueta que a equipe criou e usa em bloco, e falha justamente
    // para esta, que o sistema escreve sozinho e cujo primeiro uso é "filtrar
    // quem já é cliente" numa base grande, onde a primeira página pode não ter
    // nenhum. Desligada, a opção fixa ofereceria um filtro de uma regra que não
    // roda; quem já tem a etiqueta continua aparecendo pela linha de cima.
    if (clientesLigado) set.add(TAG_DE_CLIENTE);
    return Array.from(set).sort();
  }, [tagsDosContatos, tags, clientesLigado]);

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
  // Issue #7532 — as rotas de escrita de contato exigem `agent+`; quem só
  // visualiza não vê "Importar CSV", "Sincronizar agenda", "Importar etiquetas
  // do WhatsApp" nem "Novo contato".
  const podeGerenciarContatos = roleAtLeast(orgAtiva?.role, "agent");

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
        responsavel,
        pessoais: soPessoais,
        order_by: orderBy,
        order_dir: orderDir,
      });
      // `Content-Disposition: attachment` na resposta faz o navegador baixar,
      // não navegar — o mesmo gesto do "Exportar CSV" da tela de auditoria.
      window.location.href = `/api/v1/contacts/export?${qs}`;
    },
    [search, tags, tagMode, source, responsavel, soPessoais, orderBy, orderDir],
  );

  /**
   * Salvar na agenda do celular os contatos MARCADOS (#5011).
   *
   * `POST` com os ids no corpo, e não um link com filtros como o export: a
   * seleção passa de 30 UUIDs e não cabe numa URL. A resposta é o `.vcf`, que
   * vira download pelo mesmo gesto do export — o celular, ao abrir o arquivo,
   * oferece salvar na agenda com o nome que o CRM deu ao contato.
   */
  const salvarNaAgendaDoCelular = useCallback(async () => {
    const ids = Array.from(selecao.selecionados);
    if (ids.length === 0) return;
    const falhou = t("Não foi possível preparar os contatos para a agenda do celular.");
    try {
      const resposta = await fetch("/api/v1/contacts/para-a-agenda-do-celular", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      if (!resposta.ok) {
        const corpo = (await resposta.json().catch(() => null)) as
          | { error?: { message?: string } }
          | null;
        toast.error(corpo?.error?.message ?? falhou);
        return;
      }
      const arquivo = await resposta.blob();
      const disposicao = resposta.headers.get("Content-Disposition") ?? "";
      const nome = /filename="([^"]+)"/.exec(disposicao)?.[1] ?? "contatos.vcf";
      const url = URL.createObjectURL(arquivo);
      const link = document.createElement("a");
      link.href = url;
      link.download = nome;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch {
      toast.error(falhou);
    }
  }, [selecao.selecionados, t]);

  return (
    <div className="space-y-4 md:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3 sm:gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">{t("Contatos")}</h1>
          <p className="text-sm text-muted-foreground">
            {t("Customer 360 — busque, filtre e gerencie contatos.")}
          </p>
        </div>
        {/*
          A estrutura é a da main (o "Importar CSV" do PR #313). Os botões
          QUEBRAM linha em vez de passar da tela: o `whitespace-nowrap` do
          Button impede o rótulo de comprimir, e sem `flex-wrap` a fila
          estourava em 390px (medido: "Novo contato" em 446–585). O `shrink-0`
          do PR #267 saiu por outro motivo: com o header em linha (sm+), ele
          esmagava o título até largura 0. O `flex-wrap` do header faz o mesmo
          um nível acima: quando título e botões não cabem lado a lado, os
          botões descem de linha e o título não é espremido. Onde cabem
          (1280px), nada muda.
        */}
        <div className="flex flex-wrap items-center gap-2">
          {/*
            A porta do recurso de duplicados fica AQUI, na tela que já existe, e
            não num item de menu novo: quem descobre que tem contato repetido
            descobre olhando a lista, e a barra lateral não precisa crescer para
            um trabalho que se faz de vez em quando.
          */}
          <Button variant="outline" onClick={() => setDuplicadosOpen(true)}>
            <UsersThree size={16} weight="bold" aria-hidden />
            <span>{t("Duplicados")}</span>
          </Button>
          {podeGerenciarContatos && (
            <Button variant="outline" onClick={() => setImportOpen(true)}>
              <UploadSimple size={16} weight="bold" aria-hidden />
              <span>{t("Importar CSV")}</span>
            </Button>
          )}
          {/*
            O lado de cá do mesmo gesto (#2736): a base que a equipe já tem
            mora na agenda do celular pareado, e ela não passa por CSV nenhum.
            Colado ao "Importar CSV" de propósito — os dois são "trazer base de
            fora", e separá-los em cantos diferentes da tela faria cada um
            parecer um recurso que o outro não é.
          */}
          {podeGerenciarContatos && (
            <Button variant="outline" onClick={() => setSyncOpen(true)}>
              <ArrowsClockwise size={16} weight="bold" aria-hidden />
              <span>{t("Sincronizar agenda")}</span>
            </Button>
          )}
          {/* #5296 (saída 3): a etiqueta que a pessoa já organizou no
              aplicativo WhatsApp Business entra pelo mesmo lugar que as outras
              portas de "trazer base de fora". O diálogo só aparece com canal
              que declara a capability — a tela não pergunta provider. */}
          {podeGerenciarContatos && (
            <Button variant="outline" onClick={() => setImportEtiquetasOpen(true)}>
              <Tag size={16} weight="bold" aria-hidden />
              <span>{t("Importar etiquetas do WhatsApp")}</span>
            </Button>
          )}
          {/*
            A porta de VOLTA do mesmo dado: importar sem exportar deixava o CRM
            como saída única (SSH + psql), e o celular nem importa CSV — importa
            vCard. Os dois formatos moram num menu porque são dois arquivos
            diferentes para dois destinos diferentes, e um botão por formato
            dobraria a largura do header numa tela de 390px.
          */}
          {podeExportar && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline">
                  <DownloadSimple size={16} weight="bold" aria-hidden />
                  <span>{t("Exportar")}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => exportar("csv")}>
                  {t("Exportar CSV")}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => exportar("vcf")}>
                  {t("Exportar vCard")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {podeGerenciarContatos && (
            <Button onClick={() => setCreateOpen(true)}>
              <Plus size={16} weight="bold" aria-hidden />
              <span>{t("Novo contato")}</span>
            </Button>
          )}
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface p-2">
        <div className="relative w-full sm:w-72">
          <MagnifyingGlass
            size={16}
            className="absolute top-1/2 left-2 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            type="search"
            placeholder={t("Buscar por nome, email ou telefone…")}
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            className="h-9 w-full pl-8"
          />
        </div>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" ativo={tags.length > 0} disabled={tagOptions.length === 0}>
              {tags[0] ? <PontoDaEtiqueta tag={tags[0]} className="mr-2" /> : null}
              {/* Resumo, e não a lista inteira: o gatilho tem a largura do filtro de
                  origem ao lado. Uma etiqueta mostra o nome; duas mostram a
                  primeira e o resto em contagem. */}
              {tags.length === 0
                ? `${t("Tag")}: ${t("todas")}`
                : tags.length === 1
                  ? `${t("Tag")}: ${tags[0]}`
                  : `${t("Tag")}: ${tags[0]} +${tags.length - 1}`}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuLabel>{t("Tag")}</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => {
                setTags([]);
                setOpcoesDaSelecao([]);
                setTagMode(undefined);
              }}
            >
              {t("Todas")}
            </DropdownMenuItem>
            {/* O E/OU so aparece com DUAS etiquetas: com uma so o parametro nao
                muda o resultado, e um controle que nao muda nada e pior do que
                nenhum. */}
            {tags.length > 1 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuRadioGroup
                  value={tagMode === "ou" ? "ou" : "e"}
                  onValueChange={(modo) => setTagMode(modo === "ou" ? "ou" : undefined)}
                >
                  <DropdownMenuRadioItem value="e">{t("Todas (E)")}</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="ou">{t("Qualquer uma (OU)")}</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </>
            )}
            <DropdownMenuSeparator />
            {/* `DropdownMenuCheckboxItem` marca e NAO fecha o menu — e o
                `onSelect` com `preventDefault` trava esse comportamento, porque
                o item de checkbox fecha por padrao. Sem isso, escolher a segunda
                etiqueta exigiria reabrir o menu. */}
            {tagOptions.map((tagOption) => (
              <DropdownMenuCheckboxItem
                key={tagOption}
                checked={tags.includes(tagOption)}
                onCheckedChange={() => {
                  const escolhida = tags.includes(tagOption);
                  const proximas = escolhida
                    ? tags.filter((et) => et !== tagOption)
                    : [...tags, tagOption];
                  setTags(proximas);
                  setOpcoesDaSelecao(proximas.length > 0 ? tagsDosContatos : []);
                  // O modo so faz sentido com DUAS: com uma so ele nao muda o
                  // resultado, e o `&modo=ou` na URL seria ruido.
                  setTagMode(proximas.length > 1 ? tagMode : undefined);
                }}
                onSelect={(e) => e.preventDefault()}
              >
                <PontoDaEtiqueta tag={tagOption} className="mr-2" />
                {tagOption}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" ativo={!!source}>
              {t(SOURCE_OPTIONS.find((s) => s.value === source)?.label ?? "Origem")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {SOURCE_OPTIONS.map((s) => (
              <DropdownMenuItem key={s.label} onClick={() => setSource(s.value)}>
                {t(s.label)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        {podeAgirEmLote && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" ativo={!!responsavel} data-testid="filtro-responsavel">
              {/* Sem filtro, o rótulo é curto: no celular o longo abria mais uma linha. */}
              {responsavel ? `${t("Responsável")}: ${rotuloDoResponsavel}` : t("Responsável")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuRadioGroup
              value={responsavel ?? "todos"}
              onValueChange={(v) => setResponsavel(v === "todos" ? undefined : v)}
            >
              <DropdownMenuRadioItem value="todos">{t("Todos")}</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value={usuario.id}>{t("Meus")}</DropdownMenuRadioItem>
              {colegas.map((m) => (
                <DropdownMenuRadioItem key={m.user_id} value={m.user_id}>
                  {rotuloDoMembro(m, t)}
                </DropdownMenuRadioItem>
              ))}
              <DropdownMenuRadioItem value="ninguem">{t("Sem responsável")}</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        )}

        {/* Só pessoais: o filtro que acha quem saiu da operação — e a porta do
            desmarcar em lote mental (abre a ficha e desmarca um a um). O
            `data-testid` é contrato do e2e da spec. */}
        <Button
          variant="outline"
          size="sm"
          data-testid="filtro-pessoais"
          aria-pressed={soPessoais}
          onClick={() => setSoPessoais((v) => !v)}
        >
          {t("Pessoais")}
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm">
              {limit} {t("por página")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuLabel>{t("Itens por página")}</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {PAGE_SIZE_OPTIONS.map((n) => (
              <DropdownMenuItem key={n} onClick={() => setLimit(n)}>
                {n}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        {(search || tags.length > 0 || source || responsavel || soPessoais) && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setSearchInput("");
              setSearch("");
              setTags([]);
              setOpcoesDaSelecao([]);
              setTagMode(undefined);
              setSource(undefined);
              setResponsavel(undefined);
              setSoPessoais(false);
            }}
          >
            {t("Limpar filtros")}
          </Button>
        )}
      </div>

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
          // O lote é export (até 500 por clique): mesmo piso de "Exportar".
          onSalvarNaAgenda={podeExportar ? () => void salvarNaAgendaDoCelular() : undefined}
          onLimpar={selecao.limpar}
        />
      )}

      {q.isLoading ? (
        <div className="space-y-2">
          {[1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : q.isError ? (
        <Card className="p-6 text-center">
          <p className="text-sm text-error-fg">{t("Erro ao carregar contatos.")}</p>
          <Button size="sm" variant="outline" className="mt-2" onClick={() => q.refetch()}>
            {t("Tentar novamente")}
          </Button>
        </Card>
      ) : allContacts.length === 0 ? (
        <Card className="p-2">
          <EmptyContacts />
        </Card>
      ) : (
        <>
          {/* Abaixo de `md` a tabela vira cartão e o cabeçalho some, levando a
              caixa "selecionar todas": este botão é a porta que a substitui. */}
          {podeAgirEmLote && (
            <Button
              size="sm"
              variant="outline"
              className="md:hidden"
              onClick={() => selecao.selecionarTodos(contatosVisiveis.map((c) => c.id))}
            >
              {t("Selecionar todos os contatos visíveis")}
            </Button>
          )}
          <Card className="overflow-hidden">
            <ContactsTable
              contacts={contatosVisiveis}
              orderBy={orderBy}
              orderDir={orderDir}
              onSort={handleSort}
              // Sem `contact.update` não há barra, então as caixas seriam um
              // controle que marca e não leva a nada: a tabela só as desenha
              // quando recebe `onAlternarSelecao`.
              selecionados={podeAgirEmLote ? selecao.selecionados : undefined}
              onAlternarSelecao={podeAgirEmLote ? selecao.alternar : undefined}
              onSelecionarTodosVisiveis={
                podeAgirEmLote
                  ? () => selecao.selecionarTodos(contatosVisiveis.map((c) => c.id))
                  : undefined
              }
            />
          </Card>
          <PaginacaoPorCursor
            pagina={pagina}
            temProxima={temProxima}
            carregando={q.isFetchingNextPage}
            onPagina={setPagina}
            onProxima={() => void irParaProxima()}
          />
        </>
      )}

      <NewContactDialog open={createOpen} onOpenChange={setCreateOpen} />
      <ImportContactsDialog open={importOpen} onOpenChange={setImportOpen} />
      <SyncPhoneContactsDialog open={syncOpen} onOpenChange={setSyncOpen} />
      <ImportWhatsAppLabelsDialog open={importEtiquetasOpen} onOpenChange={setImportEtiquetasOpen} />
      <MergeDialog open={duplicadosOpen} onOpenChange={setDuplicadosOpen} />
    </div>
  );
}
