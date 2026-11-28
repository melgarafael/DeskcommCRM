"use client";
import { historicoTemporarioCanvas } from "@/lib/assistente-gerencial/mensagens";
import { useT } from "@/hooks/i18n/useT";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { apiClient } from "@/lib/api/client";
import { projetarMapa } from "@/lib/assistente-gerencial/mapa/projecao";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Badge } from "@/components/ui/badge";
import { NomeCanvas } from "@/components/visual/NomeCanvas";
import {
  ArrowBendUpLeft,
  ArrowsClockwise,
  ChartBar,
  GitBranch,
  Globe,
  ListChecks,
  Megaphone,
  Plus,
  Trash,
  TreeStructure,
  Users,
  X,
} from "@/lib/ui/icons";
import { useMapaSessao } from "./MapaSessao";
import type { FormaTopico, TamanhoTopico, TomTopico } from "@/lib/assistente-gerencial/mapa/estado";
import { bibliotecaStudio } from "@/lib/assistente-gerencial/studio/blocos";
import { PainelBlocoStudio } from "./PainelBlocoStudio";
import {
  corChipBlocoStudio,
  iconeNoChip,
  ladoDoPainelCanvas,
  painelCanvasFlutuante,
  painelCanvasLado,
  painelCanvasSuperficie,
} from "@/lib/visual/painel-canvas";
import { BotaoEstiloConexao } from "@/components/visual/BotaoEstiloConexao";
import { useAssistenteHistorico } from "../AssistenteHistorico";

const cores: { id: TomTopico; nome: string; estilo: string }[] = [
  { id: "neutro", nome: "Neutro", estilo: "bg-surface border-border-strong" },
  { id: "destaque", nome: "Destaque", estilo: "bg-accent-soft border-accent" },
  { id: "suave", nome: "Suave", estilo: "bg-surface-elevated border-border-strong" },
  { id: "informacao", nome: "Informação", estilo: "bg-info-bg border-info" },
];
const formas: { id: FormaTopico; nome: string }[] = [
  { id: "cartao", nome: "Cartão" },
  { id: "arredondado", nome: "Arredondado" },
  { id: "capsula", nome: "Cápsula" },
];

function PainelDoTopico() {
  const t = useT();
  const mapa = useMapaSessao();
  const ladoPainel = ladoDoPainelCanvas(mapa.modoConversa === "flutuante", mapa.ladoJanela);
  const topico = mapa.nodes.find((no) => no.id === mapa.selecionadoId);
  const [titulo, setTitulo] = useState("");
  const [nota, setNota] = useState("");
  useEffect(() => {
    // O formulário acompanha a seleção externa do canvas.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTitulo(topico?.data.label ?? "");
    setNota(topico?.data.nota ?? "");
  }, [topico?.id, topico?.data.label, topico?.data.nota]);
  if (!topico) return null;
  if (topico.data.bloco)
    return <PainelBlocoStudio id={topico.id} label={topico.data.label} bloco={topico.data.bloco} />;
  const id = topico.id;
  const salvarTitulo = () => {
    const valor = titulo.trim().slice(0, 140);
    if (valor) mapa.atualizarTopico(id, { label: valor });
    else setTitulo(topico.data.label);
  };
  const salvarNota = () => mapa.atualizarTopico(id, { nota: nota.trim().slice(0, 800) });
  return (
    <aside
      className={`${painelCanvasFlutuante} ${painelCanvasSuperficie} ${painelCanvasLado[ladoPainel]}`}
      aria-label={t("Editar tópico selecionado")}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 p-4 pb-2">
        <h2 className="text-sm font-semibold text-text">{t("Editar tópico")}</h2>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="lg:!h-7 lg:!w-7"
          aria-label={t("Fechar edição")}
          onClick={() => mapa.setSelecionadoId(null)}
        >
          <X aria-hidden />
        </Button>
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-4 pt-0">
        <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
          {t("Título")}
          <Input
            className="px-2 py-1 lg:h-8"
            value={titulo}
            maxLength={140}
            onChange={(e) => setTitulo(e.target.value)}
            onBlur={salvarTitulo}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.currentTarget.blur();
              }
            }}
          />
        </label>
        <details className="group">
          <summary className="cursor-pointer rounded-sm py-1 text-xs font-medium text-text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            {t("Nota")}
            {topico.data.nota ? t("· preenchida") : ""}
          </summary>
          <Textarea
            className="mt-1 px-2 py-2 lg:min-h-[64px]"
            rows={2}
            maxLength={800}
            value={nota}
            onChange={(e) => setNota(e.target.value)}
            onBlur={salvarNota}
            placeholder={t("Detalhes sobre esta ideia")}
            aria-label={t("Nota do tópico")}
          />
        </details>
        <fieldset className="space-y-1">
          <legend className="text-xs font-medium text-text-muted">{t("Cor")}</legend>
          <div className="flex flex-wrap gap-1.5">
            {cores.map((cor) => (
              <button
                key={cor.id}
                type="button"
                className={`h-11 w-11 rounded-md border-2 lg:h-7 lg:w-7 ${cor.estilo} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${topico.data.tom === cor.id || (!topico.data.tom && cor.id === "neutro") ? "ring-2 ring-accent ring-offset-2 ring-offset-bg" : ""}`}
                aria-label={`Cor: ${t(cor.nome)}`}
                title={t(cor.nome)}
                aria-pressed={(topico.data.tom ?? "neutro") === cor.id}
                onClick={() => mapa.atualizarTopico(id, { tom: cor.id })}
              />
            ))}
          </div>
        </fieldset>
        <fieldset className="space-y-1">
          <legend className="text-xs font-medium text-text-muted">{t("Formato")}</legend>
          <div className="flex flex-wrap gap-1">
            {formas.map((forma) => (
              <Button
                key={forma.id}
                type="button"
                size="sm"
                className="px-2 lg:h-7"
                variant={
                  topico.data.forma === forma.id ||
                  (!topico.data.forma && forma.id === "arredondado")
                    ? "secondary"
                    : "outline"
                }
                aria-pressed={(topico.data.forma ?? "arredondado") === forma.id}
                onClick={() => mapa.atualizarTopico(id, { forma: forma.id })}
              >
                {t(forma.nome)}
              </Button>
            ))}
          </div>
        </fieldset>
        <fieldset className="space-y-1">
          <legend className="text-xs font-medium text-text-muted">{t("Texto")}</legend>
          <div className="flex flex-wrap gap-1">
            {(
              [
                ["normal", t("Normal")],
                ["grande", t("Grande")],
              ] as [TamanhoTopico, string][]
            ).map(([valor, nome]) => (
              <Button
                key={valor}
                type="button"
                size="sm"
                className="px-2 lg:h-7"
                variant={(topico.data.tamanho ?? "normal") === valor ? "secondary" : "outline"}
                aria-pressed={(topico.data.tamanho ?? "normal") === valor}
                onClick={() => mapa.atualizarTopico(id, { tamanho: valor })}
              >
                {nome}
              </Button>
            ))}
          </div>
        </fieldset>
        <div className="flex flex-wrap gap-1 border-t border-border pt-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="gap-1 px-2 lg:h-7"
            onClick={() => mapa.adicionarTopico(id)}
          >
            <TreeStructure aria-hidden />
            {t("Subtópico")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="px-2 lg:h-7"
            onClick={() => mapa.adicionarIrmao(id)}
          >
            {t("Irmão")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-1 px-2 text-error-fg lg:h-7"
            onClick={() => mapa.excluirTopico(id)}
          >
            <Trash aria-hidden />
            {t("Excluir")}
          </Button>
        </div>
      </div>
    </aside>
  );
}

const iconesBloco = {
  indicadores: ChartBar,
  oportunidades: Users,
  meta_ads: Megaphone,
  google_ads: Globe,
  plano: ListChecks,
};

function PaletaStudio({ fechar }: { fechar?: () => void }) {
  const t = useT();
  const mapa = useMapaSessao();
  return (
    <aside className="flex w-56 flex-col gap-1.5" aria-label={t("Adicionar ao Studio visual")}>
      <h2 className="px-1 pb-1 text-xs font-medium tracking-wide text-text-muted uppercase">
        {t("Adicionar bloco")}
      </h2>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="justify-start gap-2 bg-surface shadow-xs"
        onClick={() => {
          if (mapa.nodes.length === 0) mapa.iniciarMapa();
          else mapa.adicionarTopico();
          fechar?.();
        }}
      >
        <span className={`${iconeNoChip} bg-accent-soft text-accent`}>
          <Plus size={14} aria-hidden />
        </span>
        {t("Tópico")}
      </Button>
      {bibliotecaStudio.map((item) => {
        const Icone = iconesBloco[item.tipo];
        return (
          <Button
            key={item.tipo}
            type="button"
            variant="outline"
            size="sm"
            title={t(item.descricao)}
            className="justify-start gap-2 bg-surface shadow-xs"
            onClick={() => {
              mapa.adicionarBloco(item.tipo);
              fechar?.();
            }}
          >
            <span className={`${iconeNoChip} ${corChipBlocoStudio[item.tipo]}`}>
              <Icone size={14} aria-hidden />
            </span>
            {t(item.nome)}
          </Button>
        );
      })}
    </aside>
  );
}

export function MapaFerramentas() {
  const t = useT();
  const mapa = useMapaSessao();
  const { mensagens } = useAssistenteHistorico();
  const router = useRouter();
  const [salvando, setSalvando] = useState(false);
  const conteudoAtual = {
    name: mapa.nomeStudio.trim() || t("Novo espaço"),
    graph: projetarMapa({ nodes: mapa.nodes, edges: mapa.edges }),
    viewport: mapa.viewport,
    connection_style: mapa.estiloConexao,
  };
  const assinaturaAtual = JSON.stringify(conteudoAtual);
  const alteracoesPendentes = !mapa.idStudio || assinaturaAtual !== mapa.assinaturaSalva;
  useEffect(() => {
    if (!alteracoesPendentes) return;
    const avisar = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", avisar);
    return () => window.removeEventListener("beforeunload", avisar);
  }, [alteracoesPendentes]);
  async function salvarEspaco() {
    if (salvando) return;
    setSalvando(true);
    try {
      const body = conteudoAtual;
      const url = mapa.idStudio
        ? `/api/v1/assistente-gerencial/espacos/${mapa.idStudio}`
        : "/api/v1/assistente-gerencial/espacos";
      const resposta = mapa.idStudio
        ? await apiClient.put<{ data: { id: string; updated_at: string } }>(url, { ...body, versao_esperada: mapa.versaoSalva })
        : await apiClient.post<{ data: { id: string; updated_at: string } }>(url, body);
      mapa.setIdStudio(resposta.data.id);
      mapa.setVersaoSalva(resposta.data.updated_at);
      mapa.marcarSalvo(JSON.stringify(body));
      if (!mapa.idStudio && mensagens.length) {
        await apiClient
          .put(`/api/v1/assistente-gerencial/historico/studio/${resposta.data.id}`, {
            messages: historicoTemporarioCanvas(mensagens),
          })
          .catch(() =>
            toast.error(t("O espaço foi salvo, mas a conversa não foi salva. Tente novamente.")),
          );
      }
      toast.success(t("Espaço salvo."));
      if (!mapa.idStudio) router.replace(`/app/assistente/${resposta.data.id}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("Não foi possível salvar o espaço."));
    } finally {
      setSalvando(false);
    }
  }
  const [paletaAberta, setPaletaAberta] = useState(false);
  const selecionado =
    mapa.selecionadoId && mapa.nodes.some((no) => no.id === mapa.selecionadoId)
      ? mapa.selecionadoId
      : null;
  return (
    <>
      <div className="pointer-events-auto absolute top-16 right-4 left-4 z-30 flex [scrollbar-width:thin] items-center gap-2 overflow-x-auto sm:top-10 sm:right-52 sm:left-10 xl:right-96">
        <NomeCanvas
          nome={mapa.nomeStudio}
          aoMudar={mapa.setNomeStudio}
          descricao={t("Nome do espaço no Studio visual")}
          placeholder={t("Novo espaço")}
          voltarPara="/app/assistente"
          aoVoltar={() =>
            !alteracoesPendentes ||
            window.confirm("Há alterações não salvas. Deseja sair mesmo assim?")
          }
        />
        <Badge variant="neutral" className="shrink-0" role="status">
          {!mapa.idStudio
            ? t("Ainda não salvo")
            : alteracoesPendentes
              ? t("Alterações não salvas")
              : t("Tudo salvo")}
        </Badge>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="shrink-0 bg-surface shadow-xs"
          disabled={salvando || !alteracoesPendentes}
          onClick={() => void salvarEspaco()}
        >
          {salvando ? t("Salvando...") : t("Salvar")}
        </Button>
        <div
          className="flex shrink-0 items-center gap-1.5"
          role="toolbar"
          aria-label={t("Ferramentas do Studio visual")}
        >
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="shrink-0 bg-surface shadow-xs lg:hidden"
            onClick={() => setPaletaAberta(true)}
          >
            <Plus aria-hidden />
            {t("Blocos")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="shrink-0 bg-surface shadow-xs"
            disabled={!selecionado}
            title={t("Tab ao selecionar um tópico")}
            onClick={() => selecionado && mapa.adicionarTopico(selecionado)}
          >
            <TreeStructure aria-hidden />
            {t("Subtópico")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="shrink-0 bg-surface shadow-xs"
            disabled={!selecionado}
            title={t("Enter ao selecionar um tópico")}
            onClick={() => selecionado && mapa.adicionarIrmao(selecionado)}
          >
            <GitBranch aria-hidden />
            {t("Irmão")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="shrink-0 bg-surface shadow-xs"
            disabled={mapa.nodes.length < 2}
            onClick={mapa.organizar}
          >
            <ArrowsClockwise aria-hidden />
            {t("Organizar")}
          </Button>
          <BotaoEstiloConexao estilo={mapa.estiloConexao} onClick={mapa.alternarEstiloConexoes} />
          <Button
            type="button"
            size="icon"
            variant="outline"
            className="!h-9 !w-9 shrink-0 bg-surface shadow-xs"
            aria-label={t("Desfazer")}
            title={t("Desfazer (Ctrl+Z)")}
            disabled={!mapa.podeDesfazer}
            onClick={mapa.desfazer}
          >
            <ArrowBendUpLeft aria-hidden />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="outline"
            className="!h-9 !w-9 shrink-0 bg-surface shadow-xs"
            aria-label={t("Refazer")}
            title={t("Refazer (Ctrl+Y)")}
            disabled={!mapa.podeRefazer}
            onClick={mapa.refazer}
          >
            <ArrowBendUpLeft className="scale-x-[-1]" aria-hidden />
          </Button>
        </div>
      </div>
      <div className="pointer-events-auto absolute top-28 left-4 z-20 hidden sm:top-24 sm:left-10 lg:block">
        <PaletaStudio />
      </div>
      <Sheet open={paletaAberta} onOpenChange={setPaletaAberta}>
        <SheetContent side="left" className="w-72 max-w-[85vw] p-3 lg:hidden">
          <SheetTitle className="sr-only">{t("Adicionar bloco ao Studio")}</SheetTitle>
          <PaletaStudio fechar={() => setPaletaAberta(false)} />
        </SheetContent>
      </Sheet>
      <PainelDoTopico />
    </>
  );
}
