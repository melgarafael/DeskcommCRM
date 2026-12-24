"use client";

/**
 * O painel de provedores de IA.
 *
 * ## A decisão de desenho que manda em tudo aqui
 *
 * São 23 pontos configuráveis. Mostrar 23 seletores de uma vez transformaria a
 * tela num painel de avião para alguém que não é engenheiro — e o resultado
 * previsível seria ninguém tocar em nada, o que devolve o problema original.
 *
 * Então a tela abre agrupada por PAPEL ("Atender o cliente", "Entender a
 * conversa"…), mostrando o que cada grupo usa hoje. Quem quiser precisão
 * abre "Configuração avançada" e escolhe ponto a ponto. O agrupamento é só de
 * exibição: o que se grava é sempre por ponto, porque o roteiro do produto
 * prevê modelo local, e modelo local pequeno só é confiável como especialista
 * de uma tarefa só.
 *
 * ## Por que cada cartão mostra "o que acontece se falhar"
 *
 * A pergunta que trouxe esta tela à existência não foi "qual modelo está aqui",
 * foi "por que isso falhou e eu não vi". Um painel que só lista provedor e
 * modelo responde a primeira e deixa a segunda de pé. Por isso cada ponto
 * carrega o sintoma em português de gente — é o que liga uma linha de
 * configuração a algo que a pessoa já viu acontecer no negócio dela.
 */
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { modeloAposentadoNoProvedor } from "@/lib/agent-engine/edge/llm/modelos-aposentados";
import { opcoesDeProvedor } from "@/lib/ai/opcoes-de-provedor";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import { normalizarVoiceId, problemaNoVoiceId } from "@/lib/ai/voz/voice-id";

import type { CustoDoAssistente } from "@/lib/assistente-gerencial/custo";
import { ConsumoDoAssistente } from "./ConsumoDoAssistente";
import { OndeOTextoEProcessado } from "../../_components/OndeOTextoEProcessado";
import { CartaoDeMapas } from "./CartaoDeMapas";
import { CartaoDoJev, jevNoPonto, useDadosDoJev, type DadosDoJev } from "./CartaoDoJev";

interface Ponto {
  id: string;
  rotulo: string;
  oQueFaz: string;
  papel: string;
  exige: { tools?: boolean; imagem?: boolean; audio?: boolean; embeddingDims?: number };
  sintomaDeFalha: string;
  fixo: {
    razao: string;
    /** Menu fechado de serviços — ver o cabeçalho de `fixo` em registro.ts. */
    opcoes?: { provider: string; modelId: string; rotulo: string; modeloLivre?: boolean }[];
  } | null;
  mandadoPeloAgente: boolean;
  efetivo: {
    provider: string;
    modelId: string | null;
    credentialId: string | null;
    baseUrl: string | null;
    /** Idioma do ponto (#4713) — só o serviço compatível com OpenAI usa. */
    languages?: string[] | null;
    origem: string;
    porQue: string;
  };
  avisos: string[];
}

interface Modelo {
  provider: string;
  model_id: string;
  display_name: string;
  supports_tools: boolean;
  supports_vision: boolean;
  input_price_per_million_cents: number | null;
}

interface Credencial {
  id: string;
  provider: string;
  label: string;
  api_key_last4: string | null;
}

interface Provedor {
  id: string;
  rotulo: string;
  quandoUsar: string;
  ondePegarAChave: string;
  /** Aceita apontar para outro endpoint (é compatível com a API da OpenAI). */
  aceitaEndpointProprio: boolean;
  /**
   * Onde o texto é processado — vem do catálogo junto com a fonte (#4518). A
   * rota devolve `PROVEDORES` inteiro, então o dado chega sem campo novo de API.
   */
  pais: string;
  fonteDoPais: { url: string; consultadoEm: string } | null;
}

interface Dados {
  custo_assistente?: CustoDoAssistente | null;
  papeis: Record<string, { rotulo: string; explicacao: string }>;
  pontos: Ponto[];
  provedores: Provedor[];
  credenciais: Credencial[];
  /** Há chave de IA no `.env` da instalação (`lerAmbiente`). */
  instalacaoTemChave: boolean;
  modelos: Modelo[];
  padrao: { provider: string; defaultModel: string | null };
  podeEditar: boolean;
}

export function PainelDeProvedores() {
  const t = useT();
  const [dados, setDados] = useState<Dados | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [avancado, setAvancado] = useState<Record<string, boolean>>({});
  const jev = useDadosDoJev();

  const carregar = useCallback(async () => {
    // O try/catch não é zelo genérico: sem ele, qualquer exceção (rede caindo,
    // resposta que não é JSON, erro 500 com corpo HTML) deixava a tela presa em
    // "Carregando…" PARA SEMPRE, sem nada explicando. Medido na primeira
    // execução do e2e desta tela — que é a mesma falha muda que este painel
    // veio acabar, recriada dentro dele.
    try {
      const res = await fetch("/api/v1/ai/providers");
      const texto = await res.text();
      type Resposta = { data?: unknown; error?: { message?: string } };
      let json: Resposta | null = null;
      try {
        json = JSON.parse(texto) as Resposta;
      } catch {
        // Corpo não-JSON quer dizer que a resposta nem chegou ao handler
        // (proxy, erro de runtime). O começo do corpo é o que há de mais
        // informativo, então ele vai para a tela em vez de sumir no console.
        setErro(`${t("resposta inesperada do servidor")} (${res.status}): ${texto.slice(0, 200)}`);
        return;
      }
      if (!res.ok) {
        setErro(
          json?.error?.message
            ? t(json.error.message)
            : `${t("não consegui carregar a configuração")} (${res.status})`,
        );
        return;
      }
      setErro(null);
      setDados(json?.data as Dados);
    } catch {
      // A mensagem do navegador ("Failed to fetch") é inglês e não diz nada.
      setErro(t("não consegui falar com o servidor"));
    }
  }, [t]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const porPapel = useMemo(() => {
    if (!dados) return [];
    const grupos = new Map<string, Ponto[]>();
    for (const p of dados.pontos) {
      grupos.set(p.papel, [...(grupos.get(p.papel) ?? []), p]);
    }
    return [...grupos.entries()].map(([papel, pontos]) => ({
      papel,
      info: dados.papeis[papel] ?? { rotulo: papel, explicacao: "" },
      pontos,
    }));
  }, [dados]);

  if (erro) {
    return (
      <div className="p-6">
        <Card className="border-destructive/40 p-6">
          <h2 className="font-medium">{t("Não consegui carregar a configuração de IA")}</h2>
          <p className="mt-2 text-sm text-muted-foreground">{erro}</p>
          <Button className="mt-4" variant="outline" onClick={() => void carregar()}>
            {t("Tentar de novo")}
          </Button>
        </Card>
      </div>
    );
  }

  if (!dados) {
    return <div className="p-6 text-sm text-muted-foreground">{t("Carregando…")}</div>;
  }

  const semChave = dados.credenciais.length === 0;

  return (
    <div className="mx-auto w-full max-w-5xl p-6" data-testid="painel-de-provedores">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight">{t("Provedores de IA")}</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          {t("Seu sistema usa inteligência artificial em")} {dados.pontos.length}{" "}
          {t("lugares diferentes. Aqui você vê qual está atendendo cada um — e troca, se quiser.")}
        </p>
      </header>

      {semChave && (
        <Card className="mb-6 border-amber-500/40 bg-amber-500/5 p-4" data-testid="aviso-sem-chave">
          <p className="text-sm">
            {t("Você ainda não cadastrou a chave da sua IA principal, a que conversa com os clientes.")}{" "}
            {/* Só é verdade quando a instalação tem chave; sem ela, a frase
                contradizia o cartão do Jev logo abaixo. */}
            {dados.instalacaoTemChave && t("Enquanto isso, o atendimento usa a chave que veio na instalação.")}{" "}
            <Link className="underline underline-offset-4" href="/app/ai/credentials">
              {t("Cadastrar uma chave")}
            </Link>
          </p>
        </Card>
      )}

      {dados.custo_assistente !== undefined && <ConsumoDoAssistente custo={dados.custo_assistente} />}

      <CartaoDoPadrao dados={dados} aoSalvar={carregar} />
      <CartaoDeVoz podeEditar={dados.podeEditar} />

      <CartaoDoJev dados={jev.dados} erro={jev.erro} recarregar={jev.recarregar} />

      <div className="space-y-8">
        {porPapel.map(({ papel, info, pontos }) => (
          <section key={papel} data-testid={`papel-${papel}`}>
            <div className="mb-3">
              <h2 className="text-lg font-medium">{t(info.rotulo)}</h2>
              <p className="text-sm text-muted-foreground">{t(info.explicacao)}</p>
            </div>

            <ResumoDoGrupo pontos={pontos} />

            <div className="mt-3">
              <Button
                variant="ghost"
                size="sm"
                data-testid={`avancado-${papel}`}
                onClick={() => setAvancado((a) => ({ ...a, [papel]: !a[papel] }))}
              >
                {avancado[papel] ? t("Ocultar") : t("Configuração avançada")} ({pontos.length}{" "}
                {pontos.length === 1 ? t("ponto") : t("pontos")})
              </Button>
            </div>

            {avancado[papel] && (
              <div className="mt-3 space-y-3">
                {pontos.map((ponto) => (
                  <CartaoDoPonto
                    key={ponto.id}
                    ponto={ponto}
                    dados={dados}
                    jev={jev.dados}
                    aoSalvar={carregar}
                  />
                ))}
              </div>
            )}
          </section>
        ))}
      </div>

      <CartaoDeMapas />
    </div>
  );
}

/**
 * O catálogo ainda lista os Gemini que o Google aposentou: eles saem das opções
 * novas, como no seletor do agente (#5100). O já salvo fica, porque o seletor só
 * mostra um valor que esteja entre as opções, e quem o usa precisa vê-lo para trocar.
 */
function semAposentados(modelos: Modelo[], provider: string, salvo: string | null): Modelo[] {
  if (provider !== "google") return modelos;
  return modelos.filter((m) => !modeloAposentadoNoProvedor(m.model_id) || m.model_id === salvo);
}

/**
 * "Este modelo enxerga imagens" — o interruptor do provedor PERSONALIZADO.
 *
 * O motor trata `custom` como roteador e não adivinha capacidade pelo nome do
 * modelo (`capabilities.ts`); quem decide é a marca que o operador dá — e ela
 * é POR ORGANIZAÇÃO (`settings.llm.vision_models`, #5523): o endpoint de um
 * gateway próprio é de cada empresa, não do catálogo da instalação. Até aqui
 * não havia onde gravar essa marca pela tela — só o ajuste à mão no banco.
 * Sem ela, toda foto do cliente vira "[o cliente enviou uma mídia que não
 * consegui interpretar]".
 *
 * O estado vem do GET (que passa `supports_vision` pela MESMA régua do motor
 * e lista os modelos do gateway desta empresa): depois do POST a lista é
 * revalidada, e o interruptor mostra o que ficou gravado — não o clique
 * otimista.
 */
function ControleDeImagemDoModelo({
  modelId,
  dados,
  aoSalvar,
  testId,
}: {
  modelId: string;
  dados: Dados;
  aoSalvar: () => Promise<void>;
  testId: string;
}) {
  const t = useT();
  const [salvando, setSalvando] = useState(false);
  const modelo = dados.modelos.find((m) => m.provider === "custom" && m.model_id === modelId);
  const enxerga = modelo?.supports_vision === true;

  async function alternar(valor: boolean) {
    setSalvando(true);
    try {
      const res = await fetch("/api/v1/ai/providers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "custom", model_id: modelId, supports_vision: valor }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json?.error?.message ? t(json.error.message) : t("não consegui salvar"));
        return;
      }
      toast.success(
        valor ? t("Agora este modelo enxerga imagens.") : t("Este modelo não enxerga imagens."),
      );
      await aoSalvar();
    } finally {
      setSalvando(false);
    }
  }

  return (
    <div data-testid={testId}>
      <div className="flex items-center gap-2">
        <Switch
          id={`${testId}-interruptor`}
          checked={enxerga}
          disabled={salvando || !dados.podeEditar}
          onCheckedChange={(valor) => void alternar(valor)}
        />
        <Label htmlFor={`${testId}-interruptor`} className="text-xs">
          {t("Este modelo enxerga imagens")}
        </Label>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {t(
          "Marque só se o seu endpoint aceita imagens neste modelo. Desmarcado, fotos e comprovantes que o cliente enviar não são lidos.",
        )}
      </p>
    </div>
  );
}

/**
 * Aviso de visão do ponto escolhido (#6296).
 *
 * O `supports_vision` chega da rota já reconciliado com o motor
 * (`enxergaImagem`), então a tela e o turno dizem a mesma coisa. É só aviso:
 * a escolha continua salvável — o operador precisa ver o sintoma e decidir,
 * não ficar num beco sem saída.
 */
function AvisoDeVisao({ modelo, testId }: { modelo: Modelo | undefined; testId: string }) {
  const t = useT();
  if (modelo?.supports_vision !== false) return null;
  return (
    <p role="alert" className="mt-1 text-sm text-destructive" data-testid={`aviso-visao-${testId}`}>
      {t(
        "Este modelo não enxerga imagens. Fotos e comprovantes que o cliente enviar serão ignorados neste ponto.",
      )}
    </p>
  );
}

/** O que o grupo usa hoje, sem obrigar a abrir ponto a ponto. */
function CartaoDoPadrao({ dados, aoSalvar }: { dados: Dados; aoSalvar: () => Promise<void> }) {
  const t = useT();
  const [provider, setProvider] = useState(dados.padrao.provider);
  const [modelId, setModelId] = useState(dados.padrao.defaultModel ?? "");
  const [salvando, setSalvando] = useState(false);

  const modelosDoProvedor = useMemo(
    () =>
      semAposentados(
        dados.modelos.filter((m) => m.provider === provider),
        provider,
        dados.padrao.defaultModel,
      ),
    [dados.modelos, dados.padrao.defaultModel, provider],
  );

  // Quantos pontos herdam HOJE. É o número que explica por que esta caixa
  // importa: numa instalação nova são 24 de 25, e trocar aqui muda os 24.
  const herdam = dados.pontos.filter((p) => p.efetivo.origem === "padrao_da_organizacao");

  // Os que o padrão NÃO resolve sozinho: embedding precisa de modelo de
  // embedding (com a dimensão certa) e áudio precisa de transcritor. Dizer
  // isto aqui é mais barato que deixar a busca degradar em silêncio depois —
  // que é o modo de falha que `avisosDeLeitura` no resolver já descreve.
  const especialistas = dados.pontos.filter(
    (p) => p.exige.embeddingDims !== undefined || p.exige.audio === true,
  );

  const mudou = provider !== dados.padrao.provider || modelId !== (dados.padrao.defaultModel ?? "");

  // A linha de residência segue a ESCOLHA na tela, não o que está gravado: quem
  // troca o provedor no seletor precisa ver para onde o texto passa a ir antes
  // de salvar.
  const provedorEscolhido = dados.provedores.find((p) => p.id === provider);
  const modeloEscolhido = dados.modelos.find(
    (m) => m.provider === provider && m.model_id === modelId,
  );
  // Só o ponto de imagem que HOJE herda o padrão sente a escolha desta caixa.
  // Um ponto que lê imagem e foi apontado para um modelo com visão continua
  // vendo: avisar aqui por causa dele seria aviso falso — a lição do cabeçalho
  // de `a-tela-e-o-motor-concordam-sobre-imagem` (#6296).
  const algumPontoDeImagemHerdaOPadrao = dados.pontos.some(
    (p) => p.exige.imagem === true && p.efetivo.origem === "padrao_da_organizacao",
  );
  // #6324: o aviso de áudio sai da decisão da ESCADA (os `avisos` do ponto
  // `transcricao_de_audio`, que o servidor já resolveu), não de uma régua de
  // provedor: quem usa Anthropic no padrão mas tem chave OpenAI (ou o serviço
  // de transcrição da instalação) transcreve e não pode ver aviso. A escada
  // reflete o que está GRAVADO; por isso o aviso do cartão só aparece enquanto
  // a escolha na tela é a mesma que foi salva — mudar o seletor esconde a
  // prévia até salvar, quando a escada é recalculada.
  const pontoDeTranscricao = dados.pontos.find((p) => p.id === "transcricao_de_audio");
  const escolhaGravada =
    provider === dados.padrao.provider && modelId === (dados.padrao.defaultModel ?? "");
  const avisosDeAudio = escolhaGravada ? (pontoDeTranscricao?.avisos ?? []) : [];

  async function salvar() {
    setSalvando(true);
    try {
      const res = await fetch("/api/v1/ai/providers", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider, default_model: modelId }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json?.error?.message ? t(json.error.message) : t("não consegui salvar"));
        return;
      }
      // Sem catálogo sincronizado a rota grava, mas avisa que não deu para
      // conferir o identificador. Engolir o aviso trocaria um "não salvou" por um
      // "salvou" que só falha depois, em todo ponto herdado pelo padrão.
      const avisos: string[] = json?.data?.avisos ?? [];
      if (avisos.length > 0) avisos.forEach((a) => toast.warning(t(a)));
      else toast.success(`${t("O padrão agora é")} ${modelId}`);
      await aoSalvar();
    } finally {
      setSalvando(false);
    }
  }

  return (
    <Card className="mb-6 p-4" data-testid="cartao-do-padrao">
      <h2 className="text-base font-semibold">{t("Modelo padrão")}</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {t("Vale em todo ponto que você não configurou individualmente — hoje,")} {herdam.length}{" "}
        {t("de")} {dados.pontos.length}. {t("Trocar aqui muda todos eles de uma vez.")}
      </p>

      <div className="mt-4 flex flex-wrap items-end gap-3">
        <div className="min-w-48">
          <Label className="text-xs">{t("Provedor")}</Label>
          <Select
            value={provider}
            onValueChange={(v) => {
              // Recolher o provedor que já está escolhido não pode limpar o
              // modelo: a opção do valor gravado fora da lista é só exibição, e
              // clicá-la dispara este mesmo evento com o valor de antes.
              if (v === provider) return;
              setProvider(v);
              // Modelo de outro provedor não vale nada aqui: com catálogo
              // sincronizado a rota confere o par (provider, model_id) e
              // devolveria 404.
              setModelId("");
            }}
          >
            <SelectTrigger data-testid="padrao-provider">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {/* A lista é a do servidor MAIS o valor gravado (#5910): com a
                  assinatura fora da lista — módulo `login_codex` desligado — a
                  caixa abria em branco e ninguém via de qual provedor vinha o
                  modelo salvo. Ver `lib/ai/opcoes-de-provedor.ts`. */}
              {opcoesDeProvedor(dados.provedores, provider).map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {t(p.rotulo)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="min-w-64">
          <Label className="text-xs">{t("Modelo")}</Label>
          {/*
            AQUI VALE A MESMA REGRA DO `CartaoDoPonto`, e pelo mesmo motivo: o
            `baseline.sql` semeia `ai_models` só para anthropic/openai/google, e
            os modelos da OpenRouter só chegam quando a sincronização do catálogo
            roda. Numa instalação recém-feita — ou sem scheduler — o combo abria
            com zero opções e o "Salvar padrão" ficava desabilitado, sem nenhum
            caminho para gravar o modelo. Com o catálogo vazio o campo vira texto
            livre, e a rota grava avisando que não deu para conferir o
            identificador.
          */}
          {modelosDoProvedor.length === 0 ? (
            <>
              <Input
                value={modelId}
                onChange={(e) => setModelId(e.target.value)}
                placeholder="ex.: meta-llama/llama-3.3-70b-instruct"
                data-testid="padrao-modelo"
              />
              <p className="mt-1 text-xs text-muted-foreground">
                {t(
                  "O catálogo deste provedor ainda não foi baixado. Digite o identificador do modelo como o provedor o nomeia — a lista completa aparece sozinha depois da primeira sincronização.",
                )}
              </p>
            </>
          ) : (
            <Select value={modelId} onValueChange={setModelId}>
              <SelectTrigger data-testid="padrao-modelo">
                <SelectValue placeholder={t("escolha")} />
              </SelectTrigger>
              <SelectContent>
                {modelosDoProvedor.map((m) => (
                  <SelectItem key={m.model_id} value={m.model_id}>
                    {m.display_name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {provider === "google" && modeloAposentadoNoProvedor(modelId) ? (
            <p role="alert" className="mt-1 text-sm text-destructive">
              {t("Este modelo foi aposentado pelo provedor. Escolha outro modelo.")}
            </p>
          ) : null}
        </div>

        {dados.podeEditar && (
          <Button
            size="sm"
            disabled={salvando || !mudou || modelId === ""}
            onClick={() => void salvar()}
            data-testid="salvar-padrao"
          >
            {salvando ? t("Salvando…") : t("Salvar padrão")}
          </Button>
        )}
      </div>

      {algumPontoDeImagemHerdaOPadrao && <AvisoDeVisao modelo={modeloEscolhido} testId="padrao" />}

      {provider === "custom" && modelId.trim() !== "" && (
        <div className="mt-3">
          <ControleDeImagemDoModelo
            modelId={modelId}
            dados={dados}
            aoSalvar={aoSalvar}
            testId="visao-padrao"
          />
        </div>
      )}

      {provedorEscolhido && <OndeOTextoEProcessado provedor={provedorEscolhido} className="mt-3" />}

      {avisosDeAudio.map((a) => (
        <p
          key={a}
          role="status"
          className="mt-3 rounded-md bg-amber-500/10 p-2 text-xs text-amber-700 dark:text-amber-500"
          data-testid="padrao-aviso-sem-audio"
        >
          {t(a)}
        </p>
      ))}

      {especialistas.length > 0 && (
        <p className="mt-3 text-xs text-muted-foreground" data-testid="padrao-especialistas">
          {especialistas.length}{" "}
          {t(
            "pontos precisam de um modelo especialista (embedding ou áudio) e não seguem este padrão — configure cada um abaixo:",
          )}{" "}
          {especialistas.map((p) => t(p.rotulo)).join(", ")}.
        </p>
      )}
    </Card>
  );
}

/**
 * A VOZ da organização — qual voz o agente usa quando uma versão liga
 * `voz_enabled` (editor de agente). Separado de `CartaoDoPadrao` porque é
 * outro eixo: aquele é modelo de CONVERSA por ponto; isto é um recurso
 * contratado uma vez (ElevenLabs), igual à chave em si.
 *
 * Duas portas para o MESMO valor (#4260, item 2): a lista do provedor (nome e
 * idioma, quando dá para perguntar) e o campo de texto. A lista é atalho, não
 * permissão — cliente com voz própria na conta ElevenLabs cola o id e ele vale.
 * Se a listagem falhar, a tela cai na lista da última validação da credencial e
 * diz que está nela; o campo continua aceitando qualquer id.
 */
interface VozDoCatalogo {
  id: string;
  nome: string;
  idioma: string | null;
}

function CartaoDeVoz({ podeEditar }: { podeEditar: boolean }) {
  const t = useT();
  const [carregando, setCarregando] = useState(true);
  const [voiceId, setVoiceId] = useState("");
  const [catalogo, setCatalogo] = useState<VozDoCatalogo[]>([]);
  const [catalogoVeioDoProvedor, setCatalogoVeioDoProvedor] = useState(false);
  const [temCredencial, setTemCredencial] = useState(false);
  const [erroDeFormato, setErroDeFormato] = useState<string | null>(null);
  const [erroDoProvedor, setErroDoProvedor] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [ouvindo, setOuvindo] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const carregar = useCallback(async () => {
    try {
      const res = await apiClient.get<{
        data: {
          voiceId: string | null;
          vozesDisponiveis?: string[];
          catalogo?: VozDoCatalogo[];
          catalogoVeioDoProvedor?: boolean;
          temCredencial: boolean;
        };
      }>("/api/v1/ai/voz");
      setVoiceId(res.data.voiceId ?? "");
      // Resposta incompleta não derruba o painel inteiro: sem catálogo, cai na
      // lista de ids que já era a da tela; sem nenhuma das duas, fica só o campo.
      const doCatalogo = res.data.catalogo ?? [];
      setCatalogo(
        doCatalogo.length > 0
          ? doCatalogo
          : (res.data.vozesDisponiveis ?? []).map((id) => ({ id, nome: id, idioma: null })),
      );
      setCatalogoVeioDoProvedor(res.data.catalogoVeioDoProvedor === true);
      setTemCredencial(res.data.temCredencial === true);
    } catch (err) {
      showApiError(err);
    } finally {
      setCarregando(false);
    }
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  /** Valida o FORMATO antes de gastar requisição/síntese. Não consulta lista. */
  function idParaUsar(): string | null {
    const problema = problemaNoVoiceId(voiceId);
    if (problema === null) {
      setErroDeFormato(null);
      return normalizarVoiceId(voiceId);
    }
    setErroDeFormato(
      problema === "vazio"
        ? t("Informe um Voice ID.")
        : t("Voice ID inválido: use só letras, números, hífen e sublinhado (8 a 64 caracteres)."),
    );
    return null;
  }

  async function salvar() {
    const id = idParaUsar();
    if (id === null) return;
    setErroDoProvedor(null);
    setSalvando(true);
    try {
      const res = await apiClient.patch<{ data: { voiceId: string } }>("/api/v1/ai/voz", {
        voice_id: id,
      });
      setVoiceId(res.data.voiceId);
      toast.success(`${t("Voz salva:")} ${res.data.voiceId}`);
    } catch (err) {
      showApiError(err);
    } finally {
      setSalvando(false);
    }
  }

  async function ouvirPrevia() {
    const id = idParaUsar();
    if (id === null) return;
    setErroDoProvedor(null);
    setOuvindo(true);
    try {
      const res = await apiClient.post<{ data: { audioBase64: string; mimeType: string } }>(
        "/api/v1/ai/voz/preview",
        { voice_id: id },
      );
      if (audioRef.current) {
        audioRef.current.src = `data:${res.data.mimeType};base64,${res.data.audioBase64}`;
        await audioRef.current.play();
      }
    } catch (err) {
      // A recusa do provedor sobre a voz aparece AQUI, com o texto dele: é o
      // que diferencia "id errado" de "ElevenLabs fora do ar" para quem colou
      // um id que a lista não conhece.
      const detalhes = err instanceof ApiError ? err.details : undefined;
      const doProvedor = detalhes?.erroDoProvedor;
      if (typeof doProvedor === "string" && doProvedor.trim() !== "") setErroDoProvedor(doProvedor);
      showApiError(err);
    } finally {
      setOuvindo(false);
    }
  }

  if (carregando) return null;

  const naLista = catalogo.some((v) => v.id === voiceId);

  return (
    <Card className="mb-6 space-y-3 p-4" data-testid="cartao-de-voz">
      <h2 className="text-base font-semibold">{t("Voz do agente")}</h2>
      <p className="text-sm text-muted-foreground">
        {t(
          "Qual voz sai quando um agente responde em áudio — ligado por versão, no editor do agente. Precisa de uma credencial do ElevenLabs validada.",
        )}
      </p>

      {!temCredencial && (
        <p className="text-sm text-amber-600 dark:text-amber-500">
          {t("Sem credencial do ElevenLabs validada ainda.")}{" "}
          <Link className="underline underline-offset-4" href="/app/ai/credentials">
            {t("Cadastrar em Credenciais")}
          </Link>
        </p>
      )}

      {temCredencial && !catalogoVeioDoProvedor && (
        <p className="text-xs text-muted-foreground" data-testid="voz-catalogo-antigo">
          {t(
            "Não consegui listar as vozes no ElevenLabs agora. A lista abaixo é a da última validação da credencial — e colar um Voice ID continua funcionando.",
          )}
        </p>
      )}

      {/* Sem credencial validada a voz não é oferecida (#4260, item 2): não há
          catálogo a listar nem prévia a sintetizar, e salvar um id aqui só
          deixaria uma escolha que o turno não consegue usar. O caminho é o
          link acima, que leva a cadastrar a chave. */}
      {temCredencial && (
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-64 space-y-1.5">
            <Label className="text-xs" htmlFor="voz-voice-id">
              {t("Voice ID")}
            </Label>
            {catalogo.length > 0 && (
              <Select
                value={naLista ? voiceId : ""}
                onValueChange={(id) => {
                  setVoiceId(id);
                  setErroDeFormato(null);
                }}
                disabled={!podeEditar}
              >
                <SelectTrigger data-testid="voz-escolher-da-lista" aria-label={t("Escolher da lista")}>
                  <SelectValue placeholder={t("escolha da lista")} />
                </SelectTrigger>
                <SelectContent>
                  {catalogo.map((voz) => (
                    <SelectItem key={voz.id} value={voz.id}>
                      {voz.nome === voz.id
                        ? voz.id
                        : `${voz.nome}${voz.idioma ? ` — ${voz.idioma}` : ""}`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Input
              id="voz-voice-id"
              value={voiceId}
              onChange={(e) => {
                setVoiceId(e.target.value);
                setErroDeFormato(null);
              }}
              placeholder="ex.: 21m00Tcm4TlvDq8ikWAM"
              data-testid="voz-voice-id"
              disabled={!podeEditar}
              aria-invalid={erroDeFormato !== null}
            />
            <p className="text-xs text-muted-foreground">
              {t(
                "Escolha da lista ou cole o ID de qualquer voz da sua conta, inclusive uma que não apareça aqui.",
              )}
            </p>
            {erroDeFormato !== null && (
              <p className="text-xs text-destructive" role="alert" data-testid="voz-erro-de-formato">
                {erroDeFormato}
              </p>
            )}
          </div>

          <Button
            size="sm"
            variant="outline"
            disabled={ouvindo || voiceId.trim() === ""}
            onClick={() => void ouvirPrevia()}
            data-testid="voz-ouvir-previa"
          >
            {ouvindo ? t("Gerando…") : t("Ouvir prévia")}
          </Button>

          {podeEditar && (
            <Button
              size="sm"
              disabled={salvando || voiceId.trim() === ""}
              onClick={() => void salvar()}
              data-testid="voz-salvar"
            >
              {salvando ? t("Salvando…") : t("Salvar voz")}
            </Button>
          )}
        </div>
      )}

      {erroDoProvedor !== null && (
        <p className="text-xs text-destructive" role="alert" data-testid="voz-erro-do-provedor">
          {t("O provedor recusou esta voz:")} {erroDoProvedor}
        </p>
      )}

      <audio ref={audioRef} data-testid="voz-audio-previa" />
    </Card>
  );
}

function ResumoDoGrupo({ pontos }: { pontos: Ponto[] }) {
  const t = useT();
  const modelos = [...new Set(pontos.map((p) => p.efetivo.modelId ?? t("não definido")))];
  const comAviso = pontos.filter((p) => p.avisos.length > 0).length;

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">{t("Usando:")}</span>
        {modelos.map((m) => (
          <Badge key={m} variant="secondary" className="font-mono text-xs">
            {m}
          </Badge>
        ))}
      </div>
      {comAviso > 0 && (
        <p className="mt-2 text-sm text-amber-600 dark:text-amber-500" data-testid="grupo-com-aviso">
          {comAviso === 1
            ? t("1 ponto deste grupo precisa da sua atenção.")
            : `${comAviso} ${t("pontos deste grupo precisam da sua atenção.")}`}
        </p>
      )}
    </Card>
  );
}

function CartaoDoPonto({
  ponto,
  dados,
  jev,
  aoSalvar,
}: {
  ponto: Ponto;
  dados: Dados;
  jev: DadosDoJev | null;
  aoSalvar: () => Promise<void>;
}) {
  const t = useT();
  const oJevAqui = jevNoPonto(jev, ponto.id);
  // Ponto com menu fechado: o seletor só exibe um valor que seja uma das
  // opções. O efetivo nem sempre é — sem chave OpenAI, a escada de transcrição
  // anuncia `openai` com modelo nulo, e `openai|` não casa com item nenhum: o
  // seletor abria vazio e o Salvar desabilitado. Sem casar, abre na primeira
  // opção, a padrão do ponto. Só o estado inicial; nada é gravado sem Salvar.
  const opcaoInicial = ponto.fixo?.opcoes?.length
    ? (ponto.fixo.opcoes.find(
        (o) =>
          o.provider === ponto.efetivo.provider &&
          // `modeloLivre` (#4713): a opção aceita qualquer modelo do provedor, e
          // o `modelId` dela é só o valor inicial — casar pelo par exato faria
          // a tela abrir em "Automático" para quem gravou `whisper-large-v3`.
          (o.modeloLivre === true || o.modelId === ponto.efetivo.modelId),
      ) ?? ponto.fixo.opcoes[0])
    : undefined;
  const [provider, setProvider] = useState(opcaoInicial?.provider ?? ponto.efetivo.provider);
  const [modelId, setModelId] = useState(
    opcaoInicial?.modeloLivre === true && ponto.efetivo.provider === opcaoInicial.provider
      ? (ponto.efetivo.modelId ?? opcaoInicial.modelId)
      : (opcaoInicial?.modelId ?? ponto.efetivo.modelId ?? ""),
  );
  const [credentialId, setCredentialId] = useState(ponto.efetivo.credentialId ?? "");
  const [baseUrl, setBaseUrl] = useState(ponto.efetivo.baseUrl ?? "");
  // Idioma do ponto (#4713), como o operador digita: "pt" ou "es, pt". Vazio =
  // o serviço detecta sozinho.
  const [idiomas, setIdiomas] = useState((ponto.efetivo.languages ?? []).join(", "));
  const [salvando, setSalvando] = useState(false);

  const modelosDoProvider = semAposentados(
    dados.modelos.filter((m) => m.provider === provider),
    provider,
    ponto.efetivo.modelId,
  );
  const credsDoProvider = dados.credenciais.filter((c) => c.provider === provider);
  // Endpoint próprio só faz sentido em provedor compatível com a API da OpenAI
  // — é a mesma condição que `lib/ai/pontos/provedores.ts` declara e que o
  // registry aplica junto da allowlist do egress.
  const provedorDoPonto = dados.provedores.find((p) => p.id === provider);
  const aceitaEndpointProprio = provedorDoPonto?.aceitaEndpointProprio === true;
  const modeloEscolhido = dados.modelos.find(
    (m) => m.provider === provider && m.model_id === modelId,
  );

  const editavel = dados.podeEditar && ponto.fixo === null && !ponto.mandadoPeloAgente;

  // Ponto fixo COM menu (ver `fixo.opcoes` em registro.ts): reusa os mesmos
  // estados e o mesmo `salvar()` de baixo — só a largura da escolha muda (um
  // par fechado, não provider+modelo livres). `credentialId`/`baseUrl` seguem
  // valendo: a credencial é por provedor como em qualquer outro ponto, e este
  // menu nunca aponta para um provedor que aceite endpoint próprio.
  const opcoesFixas = ponto.fixo?.opcoes;
  const temMenuFixo = (opcoesFixas?.length ?? 0) > 0;
  const editavelComoMenu = dados.podeEditar && temMenuFixo;
  // A opção escolhida AGORA na tela (não a gravada): é ela que decide se o
  // cartão pede endereço, modelo e idioma (#4713).
  const opcaoNaTela = opcoesFixas?.find(
    (o) => o.provider === provider && (o.modeloLivre === true || o.modelId === modelId),
  );
  const modeloLivre = opcaoNaTela?.modeloLivre === true;
  const idiomasDigitados = idiomas
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter((x) => /^[a-z]{2,3}$/.test(x));
  // A escolha incompleta não sai daqui: a porta de escrita recusa (422) e a
  // escada cairia para o degrau seguinte — o cartão evita os dois.
  const faltouEndereco = modeloLivre && baseUrl.trim() === "";
  // O serviço compatível de par fechado (os pontos de embedding) lê o endereço
  // da credencial `custom`: sem chave escolhida, nada a cumpre.
  const faltouChave = opcaoNaTela?.provider === "custom" && !modeloLivre && credentialId === "";

  async function salvar() {
    setSalvando(true);
    try {
      const res = await fetch("/api/v1/ai/providers", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          purpose: ponto.id,
          provider,
          model_id: modelId,
          credential_id: credentialId || null,
          // A coluna existia, o PUT a aceitava e o registry a honrava — e nada
          // na tela a enviava. Quem quisesse apontar para um gateway próprio (o
          // caso declarado como motivação da coluna, e o degrau para modelo
          // local) só conseguia pela API. Configuração sem superfície é
          // capacidade que ninguém alcança.
          base_url: aceitaEndpointProprio && baseUrl.trim() !== "" ? baseUrl.trim() : null,
          // Idioma do ponto (#4713). Só o serviço compatível com OpenAI o lê —
          // nos outros degraus a coluna fica nula, e o corpo não a manda.
          languages: modeloLivre ? idiomasDigitados : null,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        // A mensagem do servidor é escrita para leigo (ver validar-binding.ts).
        // `t()` repassa direto quando não há entrada no dicionário — não é
        // traduzir de novo, é a mesma degradação graciosa do resto do app.
        toast.error(json?.error?.message ? t(json.error.message) : t("não consegui salvar"));
        return;
      }
      const avisos: string[] = json?.data?.avisos ?? [];
      if (avisos.length > 0) avisos.forEach((a) => toast.warning(t(a)));
      else {
        // No ponto com menu, quem escolheu "Automático" lê "Automático", e não o
        // par técnico por trás da opção (openai/whisper-1 mesmo sem chave OpenAI).
        toast.success(`"${t(ponto.rotulo)}" ${t("agora usa")} ${opcaoNaTela ? t(opcaoNaTela.rotulo) : modelId}`);
      }
      await aoSalvar();
    } finally {
      setSalvando(false);
    }
  }

  return (
    <Card className="p-4" data-testid={`ponto-${ponto.id}`}>
      {/*
        A 375 px o texto do cabeçalho perdia a largura para a coluna do modelo:
        `flex-1` dentro de um `flex-wrap` tem base ZERO, então a linha nunca
        quebrava — o bloco do modelo/origem ficava com o que pedia e o texto
        encolhia até o `min-w-0`. Medido com o Tailwind deste repo a 375 px: o
        título ficava com 82 px e quebrava em 5 linhas; sem o `flex-1`, 197 px;
        com as duas colunas empilhadas, os 293 px do cartão, em 2 linhas.

        Abaixo de `md` é uma coluna só — texto na largura do cartão e
        modelo/origem na linha de baixo, alinhados à esquerda. De `md` para cima
        as duas colunas voltam a dividir a linha, como antes.
      */}
      <div className="grid gap-x-3 gap-y-2 md:grid-cols-[minmax(0,1fr)_auto]">
        <div className="min-w-0">
          {/* `flex-wrap`: selo que não cabe desce para a linha de baixo em vez
              de espremer o título. */}
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-medium">{t(ponto.rotulo)}</h3>
            {ponto.exige.tools && (
              <Badge variant="outline" className="text-xs">
                {t("precisa de ferramentas")}
              </Badge>
            )}
            {ponto.fixo && (
              <Badge variant="secondary" className="text-xs">
                {t("fixo")}
              </Badge>
            )}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">{t(ponto.oQueFaz)}</p>
          {/* O modelo deste cartão continua valendo com o Jev ligado — como
              reserva, ou como quem decide enquanto o Jev só observa. */}
          {oJevAqui && (
            <p className="mt-1 text-xs text-accent" data-testid={`jev-no-ponto-${ponto.id}`}>
              {oJevAqui === "observacao"
                ? t("O Jev observa; o modelo abaixo ainda decide.")
                : oJevAqui === "sozinho"
                  ? t("O Jev mede sozinho: não há modelo de reserva.")
                  : t(oJevAqui.decide)}
            </p>
          )}
        </div>
        <div className="text-left text-xs text-muted-foreground md:col-start-2 md:row-start-1 md:text-right">
          <div className="break-words font-mono">{ponto.efetivo.modelId ?? "—"}</div>
          <div data-testid={`origem-${ponto.id}`}>{t(ponto.efetivo.porQue)}</div>
        </div>
      </div>

      {/* O que a pessoa VÊ quando este ponto falha. É a razão de a tela existir. */}
      <p className="mt-3 rounded-md bg-muted/50 p-2 text-xs text-muted-foreground">
        <span className="font-medium">{t("Se falhar:")}</span> {t(ponto.sintomaDeFalha)}
      </p>

      {ponto.avisos.map((a) => (
        <p
          key={a}
          className="mt-2 rounded-md bg-amber-500/10 p-2 text-xs text-amber-700 dark:text-amber-500"
          data-testid={`aviso-${ponto.id}`}
        >
          {t(a)}
        </p>
      ))}

      {ponto.fixo && (
        <p className="mt-2 text-xs text-muted-foreground" data-testid={`razao-fixo-${ponto.id}`}>
          {t(ponto.fixo.razao)}
        </p>
      )}

      {ponto.exige.imagem === true && <AvisoDeVisao modelo={modeloEscolhido} testId={ponto.id} />}
      {ponto.mandadoPeloAgente && (
        <p className="mt-2 text-xs text-muted-foreground">
          {t("Este ponto usa o modelo definido na versão publicada do agente.")}{" "}
          <Link className="underline underline-offset-4" href="/app/ai/agents">
            {t("Configurar no agente")}
          </Link>
        </p>
      )}

      {provedorDoPonto && (
        <OndeOTextoEProcessado
          provedor={provedorDoPonto}
          // O que está na tela vence o gravado: com o campo preenchido (e o
          // provedor aceitando), o destino é do operador — e a linha diz isso
          // antes de o Salvar confirmar. Sem `aceitaEndpointProprio` a linha
          // volta a falar do catálogo, para um `baseUrl` de provedor anterior
          // não virar resposta do provedor novo.
          enderecoProprio={
            aceitaEndpointProprio
              ? baseUrl.trim() || (provider === ponto.efetivo.provider ? ponto.efetivo.baseUrl : null)
              : null
          }
          className="mt-2"
        />
      )}

      {editavelComoMenu && opcoesFixas && (
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div>
            <Label className="text-xs">{t("Serviço")}</Label>
            <Select
              // A opção de modelo livre (#4713) tem um valor só no menu, com o
              // modelo inicial dela; o modelo gravado ou digitado mora no campo
              // "Modelo do serviço". Sem isto, o seletor ficava vazio.
              value={opcaoNaTela ? `${opcaoNaTela.provider}|${opcaoNaTela.modelId}` : `${provider}|${modelId}`}
              onValueChange={(v) => {
                const [p, m] = v.split("|");
                setProvider(p ?? "");
                setModelId(m ?? "");
                setCredentialId("");
              }}
            >
              <SelectTrigger data-testid={`servico-${ponto.id}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {opcoesFixas.map((o) => (
                  <SelectItem key={`${o.provider}|${o.modelId}`} value={`${o.provider}|${o.modelId}`}>
                    {t(o.rotulo)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div>
            <Label className="text-xs">{t("Chave")}</Label>
            <Select value={credentialId} onValueChange={setCredentialId}>
              <SelectTrigger data-testid={`chave-${ponto.id}`}>
                <SelectValue placeholder={t("da instalação")} />
              </SelectTrigger>
              <SelectContent>
                {credsDoProvider.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.label} ••{c.api_key_last4 ?? "??"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* #4713 · O serviço compatível com OpenAI precisa de endereço,
              modelo e (opcionalmente) idioma. O menu só oferece o PAR; aqui os
              três campos que o degrau 0b lê do binding aparecem. */}
          {modeloLivre && (
            <>
              <div className="sm:col-span-2">
                <Label className="text-xs">{t("Endereço do serviço (base URL)")}</Label>
                <Input
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://seu-gateway.exemplo/v1"
                  data-testid={`base-url-${ponto.id}`}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  {t(
                    "O endereço que fala a API de transcrição da OpenAI — o gateway da sua empresa, um LiteLLM, um Whisper próprio. A chave sai da credencial escolhida acima.",
                  )}
                </p>
              </div>

              <div>
                <Label className="text-xs">{t("Modelo do serviço")}</Label>
                <Input
                  value={modelId}
                  onChange={(e) => setModelId(e.target.value)}
                  placeholder="whisper-large-v3"
                  data-testid={`modelo-servico-${ponto.id}`}
                />
              </div>

              <div>
                <Label className="text-xs">{t("Idioma do áudio (opcional)")}</Label>
                <Input
                  value={idiomas}
                  onChange={(e) => setIdiomas(e.target.value)}
                  placeholder="pt"
                  data-testid={`idiomas-${ponto.id}`}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  {t(
                    "Os idiomas que chegam nos áudios desta organização, como pt ou es, pt. Em branco, o serviço detecta sozinho — o idioma desta instalação não vale para cá.",
                  )}
                </p>
              </div>
            </>
          )}

          <div className="sm:col-span-2">
            <Button
              size="sm"
              disabled={salvando || !modelId || faltouEndereco || faltouChave}
              onClick={() => void salvar()}
              data-testid={`salvar-${ponto.id}`}
            >
              {salvando ? t("Salvando…") : t("Salvar")}
            </Button>
            {faltouEndereco && (
              <p className="mt-1 text-xs text-amber-700 dark:text-amber-500">
                {t("Informe o endereço do serviço para salvar esta escolha.")}
              </p>
            )}
            {faltouChave && (
              <p className="mt-1 text-xs text-amber-700 dark:text-amber-500">
                {t("Escolha a chave do serviço para salvar esta escolha. Ela é cadastrada em Credenciais, como provedor personalizado.")}
              </p>
            )}
          </div>
        </div>
      )}

      {editavel && (
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div>
            <Label className="text-xs">{t("Provedor")}</Label>
            <Select
              value={provider}
              onValueChange={(v) => {
                if (v === provider) return;
                setProvider(v);
                setModelId("");
                setCredentialId("");
              }}
            >
              <SelectTrigger data-testid={`provider-${ponto.id}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {/* Mesma régua do padrão (#5910): ponto vinculado à assinatura
                    com o módulo fora abria a caixa vazia. */}
                {opcoesDeProvedor(dados.provedores, provider).map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {t(p.rotulo)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div>
            <Label className="text-xs">{t("Modelo")}</Label>
            {/*
              Catálogo vazio não pode ser beco sem saída. O `baseline.sql` semeia
              `ai_models` só para anthropic/openai/google; os da OpenRouter só
              chegam quando o cron diário roda. Numa VPS recém-instalada, quem
              escolhia OpenRouter via um combo com zero opções e o Salvar
              desabilitado — travado até as 04h15 do dia seguinte, e para sempre
              num deploy sem scheduler. Aqui o campo vira texto livre: a API já
              aceita modelo fora do catálogo e devolve o aviso de que não
              conhece (`validar-binding.ts`, `conhecido: false`).
            */}
            {modelosDoProvider.length === 0 ? (
              <>
                <Input
                  value={modelId}
                  onChange={(e) => setModelId(e.target.value)}
                  placeholder="ex.: meta-llama/llama-3.3-70b-instruct"
                  data-testid={`modelo-${ponto.id}`}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  {t(
                    "O catálogo deste provedor ainda não foi baixado. Digite o identificador do modelo como o provedor o nomeia — a lista completa aparece sozinha depois da primeira sincronização.",
                  )}
                </p>
              </>
            ) : (
              <Select value={modelId} onValueChange={setModelId}>
                <SelectTrigger data-testid={`modelo-${ponto.id}`}>
                  <SelectValue placeholder={t("escolha")} />
                </SelectTrigger>
                <SelectContent>
                  {modelosDoProvider.map((m) => (
                    <SelectItem key={m.model_id} value={m.model_id}>
                      {m.display_name}
                      {ponto.exige.tools && !m.supports_tools ? ` — ${t("sem ferramentas")}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {provider === "google" && modeloAposentadoNoProvedor(modelId) ? (
              <p role="alert" className="mt-1 text-sm text-destructive">
                {t("Este modelo foi aposentado pelo provedor. Escolha outro modelo.")}
              </p>
            ) : null}
          </div>

          <div>
            <Label className="text-xs">{t("Chave")}</Label>
            <Select value={credentialId} onValueChange={setCredentialId}>
              <SelectTrigger data-testid={`chave-${ponto.id}`}>
                <SelectValue placeholder={t("da instalação")} />
              </SelectTrigger>
              <SelectContent>
                {credsDoProvider.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.label} ••{c.api_key_last4 ?? "??"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {aceitaEndpointProprio && (
            <div className="sm:col-span-3">
              <Label className="text-xs">{t("Endereço próprio (opcional)")}</Label>
              <Input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://mi-gateway.ejemplo.com/v1"
                data-testid={`base-url-${ponto.id}`}
              />
              <p className="mt-1 text-xs text-muted-foreground">
                {t(
                  "Deixe em branco para usar o endereço oficial do provedor. Use isto para apontar para um gateway compatível com a API da OpenAI. Um endereço na rede do servidor só funciona se quem administra a instalação o tiver liberado em Administração › Destinos internos — e, mesmo liberado, ele não vale para o endereço que esta empresa escolhe aqui.",
                )}
              </p>
            </div>
          )}

          {provider === "custom" && modelId.trim() !== "" && (
            <div className="sm:col-span-3">
              <ControleDeImagemDoModelo
                modelId={modelId}
                dados={dados}
                aoSalvar={aoSalvar}
                testId={`visao-${ponto.id}`}
              />
            </div>
          )}

          <div className="sm:col-span-3">
            <Button
              size="sm"
              disabled={salvando || !modelId}
              onClick={() => void salvar()}
              data-testid={`salvar-${ponto.id}`}
            >
              {salvando ? t("Salvando…") : t("Salvar")}
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}