"use client";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { copyToClipboard } from "@/lib/clipboard";
import { codigoParaColar, linkDireto } from "@/lib/channels/webchat/codigo-para-colar";
import { ICONES_DE_ATALHO, type IconeDeAtalho } from "@/lib/channels/webchat/icones-de-atalho";
import { escolhaComPoucoContraste, type TextoSobreCor } from "@/lib/channels/webchat/texto-sobre-cor";
import { TETO_ANONIMO_MAXIMO, TETO_ANONIMO_PADRAO } from "@/lib/channels/teto-do-anonimo";
import { useT } from "@/hooks/i18n/useT";

/**
 * Conectar o chat no site (spec 36, F2). Só aparece quando a instalação liga o módulo
 * `canal_webchat` (a aba nem é montada sem isso; ver `ConexoesShell`).
 *
 * Molde: `CanalBotClient`. Sem conexão, a tela pede só os domínios e cria a conexão. Com
 * conexão, mostra aparência, coleta, domínios, o código para colar, a pausa e o giro da chave.
 * A pausa é `config.pausado` (não é o status da conexão): pausado, a janela não abre no site.
 *
 * A chave pública não é segredo (está no código do site), mas não vai para log nem para
 * `console`. Textos de tela passam por `t()`.
 */

const ROTA = "/api/v1/channels/webchat";
const CORES_HEX = /^#[0-9a-fA-F]{6}$/;
/** Mesmo teto do servidor (`MAXIMO_DE_ORIGENS` em `lib/channels/webchat/config.ts`). */
const MAXIMO_DE_DOMINIOS = 20;

type ModoDeColeta = "oculto" | "opcional" | "obrigatorio";
type Campo = "nome" | "telefone" | "email";
const CAMPOS: Campo[] = ["nome", "telefone", "email"];
type FormatoDoChat = "bolha" | "painel" | "embutido" | "pagina";
type PosicaoDoChat = "direita" | "esquerda";
type FonteDoChat = "sistema" | "sora" | "inter";
type TamanhoDoAvatar = "normal" | "grande";

/** Aparência da bolha (`metadata.webchat.bolha`). O servidor troca o objeto inteiro. */
interface BolhaDoChat {
  texto?: string;
  imagem_url?: string;
  cor?: string;
}

/** Mesmos tetos do servidor (`bolha` em `lib/channels/webchat/config.ts`). */
const MAXIMO_DA_FRASE_DA_BOLHA = 60;
const MAXIMO_DA_URL_DE_IMAGEM = 300;

/** A mesma régua do servidor para imagem: URL https de até 300 caracteres. */
function urlDeImagemValida(valor: string): boolean {
  if (valor.length > MAXIMO_DA_URL_DE_IMAGEM) return false;
  try {
    return new URL(valor).protocol === "https:";
  } catch {
    return false;
  }
}

interface Config {
  titulo?: string;
  saudacao?: string;
  cor?: string;
  coleta?: Partial<Record<Campo, ModoDeColeta>>;
  /**
   * Aberturas pelo botão (`metadata.webchat.aberturas`). A tela não as edita; só precisa saber
   * se existem, porque com elas o aceite sem passo próprio não vale.
   */
  aberturas?: unknown[];
  /** Chat pausado pela organização (`metadata.webchat.pausado`). */
  pausado?: boolean;
  /** Formato da janela do chat (`metadata.webchat.formato`). */
  formato?: FormatoDoChat;
  /** Posição da janela do chat (`metadata.webchat.posicao`). */
  posicao?: PosicaoDoChat;
  /** Ajustes da janela (Tarefa 10a). */
  avatar_url?: string;
  auto_abrir_segundos?: number;
  som?: boolean;
  respostas_rapidas?: string[];
  /** Teto de respostas da IA para visitante anônimo (`metadata.webchat.teto_anonimo`).
   * 1 a 200; ausente ou inválido cai no padrão 20. */
  teto_anonimo?: number;
}

/**
 * Tema por canal: a bolha no site e a janela (`metadata.webchat_tema`, chave irmã da
 * configuração). Tudo opcional; ausente = o visual de sempre. Vai e volta em `tema`, nunca
 * dentro de `config`.
 */
interface Tema {
  bolha?: BolhaDoChat;
  cor_secundaria?: string;
  fonte?: FonteDoChat;
  mostrar_online?: boolean;
  avatar_tamanho?: TamanhoDoAvatar;
  mostrar_digitando?: boolean;
  subtitulo?: string;
  boas_vindas_titulo?: string;
  placeholder?: string;
  atalhos?: AtalhoDoChat[];
  aceite_ao_enviar?: boolean;
  texto_sobre_cor?: TextoSobreCor;
}

/** Um atalho da boas-vindas (`metadata.webchat_tema.atalhos`). */
interface AtalhoDoChat {
  rotulo: string;
  icone: IconeDeAtalho;
  secundario?: boolean;
  /** Segunda linha do cartão, só visual. */
  descricao?: string;
  /** Resposta pronta: texto fixo que responde ao primeiro clique, sem o agente de IA. */
  resposta?: string;
}

/** Mesmos tetos do servidor (`atalhos` em `lib/channels/webchat/config.ts`). */
const MAXIMO_DE_ATALHOS = 8;
const MAXIMO_DO_ROTULO_DO_ATALHO = 60;
const MAXIMO_DA_DESCRICAO_DO_ATALHO = 60;
const MAXIMO_DA_RESPOSTA_DO_ATALHO = 500;

/** O nome de cada ícone na tela. A chave é o valor que vai para o servidor. */
const NOME_DO_ICONE: Record<IconeDeAtalho, string> = {
  obra: "Obra",
  loja: "Loja",
  duvida: "Dúvida",
  local: "Local no mapa",
  documento: "Documento",
  casa: "Casa",
  telefone: "Telefone",
  chat: "Balão de conversa",
  carrinho: "Carrinho de compras",
  ferramenta: "Ferramenta",
  pessoa: "Pessoa",
  estrela: "Estrela",
};

/**
 * Os atalhos como o servidor os compara: rótulo aparado, `secundario` só quando marcado, e
 * descrição e resposta pronta só quando preenchidas (campo em branco não vai: é o jeito de tirar).
 */
function atalhosParaEnviar(lista: AtalhoDoChat[]): AtalhoDoChat[] {
  return lista.map((a) => ({
    rotulo: a.rotulo.trim(),
    icone: a.icone,
    ...(a.secundario === true ? { secundario: true } : {}),
    ...((a.descricao ?? "").trim() !== "" ? { descricao: (a.descricao ?? "").trim() } : {}),
    ...((a.resposta ?? "").trim() !== "" ? { resposta: (a.resposta ?? "").trim() } : {}),
  }));
}

interface Estado {
  connected: boolean;
  id: string | null;
  display_name: string | null;
  status: string | null;
  public_key: string | null;
  allowed_origins: string[];
  config: Config;
  /** Ausente em resposta de versão anterior: tratado como sem tema. */
  tema?: Tema;
}

const buscarEstado = async (): Promise<Estado> => (await apiClient.get<{ data: Estado }>(ROTA)).data;

/** Uma origem por linha, aparadas e sem linha vazia. A validação de verdade é do servidor. */
function linhasDeDominio(texto: string): string[] {
  return texto
    .split(/\r?\n/)
    .map((linha) => linha.trim())
    .filter((linha) => linha !== "");
}

function coletaAtual(config: Config): Record<Campo, ModoDeColeta> {
  return {
    nome: config.coleta?.nome ?? "opcional",
    telefone: config.coleta?.telefone ?? "opcional",
    email: config.coleta?.email ?? "opcional",
  };
}

/** 422 do servidor mostra a mensagem dele; o resto vira aviso genérico, sem detalhe técnico. */
function avisoDeErro(e: unknown, t: (s: string) => string): string {
  if (e instanceof ApiError && e.status === 422 && !e.semEnvelope) {
    return t(e.message || "Confira os domínios e a configuração do chat.");
  }
  return t("Não foi possível salvar. Tente de novo.");
}

export function CanalChatClient() {
  const t = useT();
  const qc = useQueryClient();
  const { data: estado, isLoading, isError } = useQuery({
    queryKey: ["canal-chat"],
    queryFn: buscarEstado,
  });
  // fetchQuery devolve o estado novo: quem salvou usa esse dado para ressincronizar os campos.
  // `staleTime: 0` obriga a ir ao servidor: o padrão do app (30 s, lib/query/client.ts) fazia o
  // fetchQuery devolver o cache de antes da ação, e a tela seguia com a chave antiga depois do giro.
  const carregar = () => qc.fetchQuery({ queryKey: ["canal-chat"], queryFn: buscarEstado, staleTime: 0 });

  if (isLoading) {
    return (
      <p className="text-xs text-muted-foreground" data-testid="canal-chat">
        {t("Carregando…")}
      </p>
    );
  }
  if (isError || !estado) {
    return (
      <p role="alert" className="text-xs text-destructive" data-testid="canal-chat">
        {t("Não foi possível carregar o chat no site. Recarregue a página.")}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-4" data-testid="canal-chat">
      {estado.connected ? <ComConexao estado={estado} aoMudar={carregar} /> : <SemConexao aoAtivar={carregar} />}
    </div>
  );
}

function SemConexao({ aoAtivar }: { aoAtivar: () => Promise<unknown> }) {
  const t = useT();
  const [dominios, setDominios] = useState("");
  const [ocupado, setOcupado] = useState(false);
  // Acima do teto o servidor recusaria; o aviso sai antes, e o botão não envia.
  const acimaDoLimite = linhasDeDominio(dominios).length > MAXIMO_DE_DOMINIOS;

  const ativar = async () => {
    setOcupado(true);
    try {
      await apiClient.post(ROTA, { allowed_origins: linhasDeDominio(dominios) });
      toast.success(t("Chat no site ativado. Cole o código no seu site para ele aparecer."));
      await aoAtivar();
    } catch (e) {
      toast.error(avisoDeErro(e, t));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <Card className="flex flex-col gap-4 p-4">
      <div>
        <h3 className="text-sm font-semibold">{t("Chat no site")}</h3>
        <p className="text-xs text-muted-foreground">
          {t(
            "Um quadro de conversa no canto do seu site. Quem visita manda uma mensagem e a conversa cai no Inbox, junto com o resto do atendimento.",
          )}
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="canal-chat-dominios">{t("Domínios, um por linha")}</Label>
        <Textarea
          id="canal-chat-dominios"
          rows={4}
          value={dominios}
          onChange={(e) => setDominios(e.target.value)}
          placeholder="https://www.example.com"
        />
        <p className="text-xs text-muted-foreground">
          {t("Use o endereço completo com https, por exemplo https://www.example.com.")}
        </p>
        <p className="text-xs text-muted-foreground">
          {t("Sem domínios, o chat não abre no seu site. Ele só abre pelo link direto.")}
        </p>
      </div>

      {acimaDoLimite && (
        <p role="alert" className="text-xs text-destructive">
          {t("Use até 20 domínios.")}
        </p>
      )}
      <div>
        <Button onClick={ativar} disabled={ocupado || acimaDoLimite}>
          {ocupado ? t("Ativando…") : t("Ativar chat no site")}
        </Button>
      </div>
    </Card>
  );
}

function ComConexao({ estado, aoMudar }: { estado: Estado; aoMudar: () => Promise<Estado> }) {
  const t = useT();
  const [titulo, setTitulo] = useState("");
  const [saudacao, setSaudacao] = useState("");
  const [cor, setCor] = useState("");
  const [coleta, setColeta] = useState<Record<Campo, ModoDeColeta>>(() => coletaAtual(estado.config));
  const [dominios, setDominios] = useState(() => estado.allowed_origins.join("\n"));
  const [ocupado, setOcupado] = useState(false);
  const [girarAberto, setGirarAberto] = useState(false);
  const [pausaAberta, setPausaAberta] = useState(false);
  const pausado = estado.config.pausado === true;
  const formatoInicial: FormatoDoChat = estado.config.formato ?? "bolha";
  const posicaoInicial: PosicaoDoChat = estado.config.posicao ?? "direita";
  const [formato, setFormato] = useState<FormatoDoChat>(formatoInicial);
  const [posicao, setPosicao] = useState<PosicaoDoChat>(posicaoInicial);

  // Ajustes da janela (Tarefa 10a): estado inicial vem da configuracao; vazio = "não mudar".
  const avatarInicial = estado.config.avatar_url ?? "";
  const autoAbrirInicial = estado.config.auto_abrir_segundos ?? 0;
  const somInicial = estado.config.som ?? false;
  const respostasInicial = (estado.config.respostas_rapidas ?? []).join("\n");
  const [avatarUrl, setAvatarUrl] = useState(avatarInicial);
  const [autoAbrirSegundos, setAutoAbrirSegundos] = useState(String(autoAbrirInicial));
  const [som, setSom] = useState(somInicial);
  const [respostasRapidas, setRespostasRapidas] = useState(respostasInicial);

  // Uma resposta rápida por linha, aparadas e sem linha vazia. A validação de verdade é do servidor.
  function linhasDeResposta(texto: string): string[] {
    return texto
      .split(/\r?\n/)
      .map((linha) => linha.trim())
      .filter((linha) => linha !== "");
  }
  const tetoPreenchido = estado.config.teto_anonimo !== undefined && Number.isInteger(estado.config.teto_anonimo);
  const [tetoAnonimo, setTetoAnonimo] = useState(
    tetoPreenchido ? String(estado.config.teto_anonimo) : "",
  );

  // Aparência: campo em branco é "não mudar". Só vai o que foi preenchido.
  const corPreenchida = cor.trim() !== "";
  const corValida = !corPreenchida || CORES_HEX.test(cor.trim());
  const aparencia: Record<string, string> = {};
  if (titulo.trim()) aparencia.titulo = titulo.trim();
  if (saudacao.trim()) aparencia.saudacao = saudacao.trim();
  if (corPreenchida && corValida) aparencia.cor = cor.trim();
  const aparenciaMudou = Object.keys(aparencia).length > 0;

  // Coleta: o servidor troca o objeto `coleta` inteiro, então vai sempre com os três campos.
  const coletaMudou = CAMPOS.some((campo) => coleta[campo] !== coletaAtual(estado.config)[campo]);

  // Formato e posição: campo em branco não acontece (são selects), então vai sempre com o valor atual.
  const formatoValido = ["bolha", "painel", "embutido", "pagina"].includes(formato);
  const posicaoValida = ["direita", "esquerda"].includes(posicao);
  const formatoMudou = formato !== formatoInicial;
  const posicaoMudou = posicao !== posicaoInicial;

  // Ajustes da janela: validação no cliente, mesmas regras do schema. Campo em branco não muda.
  const avatarPreenchido = avatarUrl.trim() !== "";
  const avatarValida = !avatarPreenchido || avatarUrl.trim().startsWith("https://");

  const autoAbrirPreenchido = autoAbrirSegundos.trim() !== "";
  const autoAbrirAtual = autoAbrirPreenchido ? autoAbrirSegundos.trim() : "0";
  let autoAbrirValido = true;
  let autoAbrirParaEnviar: number = 0;
  if (autoAbrirPreenchido) {
    const n = Number(autoAbrirSegundos);
    autoAbrirValido = Number.isInteger(n) && n >= 0 && n <= 120;
    autoAbrirParaEnviar = n;
  }

  const respostasLinhas = linhasDeResposta(respostasRapidas);
  const respostasValidas =
    respostasLinhas.length <= 5 && respostasLinhas.every((linha) => linha.length >= 1 && linha.length <= 80);

  const ajustes: Record<string, unknown> = {};
  // Em branco com avatar salvo = tirar o avatar: vai "" (o schema aceita e a janela trata como sem avatar).
  if (avatarUrl.trim() !== avatarInicial) ajustes.avatar_url = avatarUrl.trim();
  if (autoAbrirAtual !== String(autoAbrirInicial)) {
    ajustes.auto_abrir_segundos = autoAbrirParaEnviar;
  }
  if (som !== somInicial) ajustes.som = som;
  if (respostasRapidas.trim() !== respostasInicial) ajustes.respostas_rapidas = respostasLinhas;

  const ajustesMudou =
    avatarUrl.trim() !== avatarInicial ||
    autoAbrirAtual !== String(autoAbrirInicial) ||
    som !== somInicial ||
    respostasRapidas.trim() !== respostasInicial;

  const ajustesValidos = avatarValida && autoAbrirValido && respostasValidas;
  // Tema da janela: o estado inicial vem da configuração, e só vai o que mudou. Cor secundária em
  // branco com cor salva = tirar: vai "" (o schema aceita e a janela volta a usar a cor do chat).
  const temaSalvo: Tema = estado.tema ?? {};
  const corSecundariaInicial = temaSalvo.cor_secundaria ?? "";
  const fonteInicial: FonteDoChat = temaSalvo.fonte ?? "sistema";
  const onlineInicial = temaSalvo.mostrar_online ?? false;
  const tamanhoDoAvatarInicial: TamanhoDoAvatar = temaSalvo.avatar_tamanho ?? "normal";
  const digitandoInicial = temaSalvo.mostrar_digitando ?? false;
  const subtituloInicial = temaSalvo.subtitulo ?? "";
  const tituloDasBoasVindasInicial = temaSalvo.boas_vindas_titulo ?? "";
  const placeholderInicial = temaSalvo.placeholder ?? "";
  const aceiteAoEnviarInicial = temaSalvo.aceite_ao_enviar ?? false;
  const [corSecundaria, setCorSecundaria] = useState(corSecundariaInicial);
  const [fonte, setFonte] = useState<FonteDoChat>(fonteInicial);
  const [mostrarOnline, setMostrarOnline] = useState(onlineInicial);
  const [tamanhoDoAvatar, setTamanhoDoAvatar] = useState<TamanhoDoAvatar>(tamanhoDoAvatarInicial);
  const [mostrarDigitando, setMostrarDigitando] = useState(digitandoInicial);
  const [subtitulo, setSubtitulo] = useState(subtituloInicial);
  const [tituloDasBoasVindas, setTituloDasBoasVindas] = useState(tituloDasBoasVindasInicial);
  const [placeholderDoCampo, setPlaceholderDoCampo] = useState(placeholderInicial);
  const [aceiteAoEnviar, setAceiteAoEnviar] = useState(aceiteAoEnviarInicial);

  const corSecundariaAparada = corSecundaria.trim();
  const corSecundariaValida = corSecundariaAparada === "" || CORES_HEX.test(corSecundariaAparada);
  const tema: Record<string, unknown> = {};
  if (corSecundariaAparada !== corSecundariaInicial) tema.cor_secundaria = corSecundariaAparada;
  if (fonte !== fonteInicial) tema.fonte = fonte;
  if (mostrarOnline !== onlineInicial) tema.mostrar_online = mostrarOnline;
  if (tamanhoDoAvatar !== tamanhoDoAvatarInicial) tema.avatar_tamanho = tamanhoDoAvatar;
  if (mostrarDigitando !== digitandoInicial) tema.mostrar_digitando = mostrarDigitando;
  // Textos do tema: em branco com texto salvo = tirar (vai "", como a cor secundária).
  if (subtitulo.trim() !== subtituloInicial) tema.subtitulo = subtitulo.trim();
  if (tituloDasBoasVindas.trim() !== tituloDasBoasVindasInicial) tema.boas_vindas_titulo = tituloDasBoasVindas.trim();
  if (placeholderDoCampo.trim() !== placeholderInicial) tema.placeholder = placeholderDoCampo.trim();
  if (aceiteAoEnviar !== aceiteAoEnviarInicial) tema.aceite_ao_enviar = aceiteAoEnviar;
  // O aceite sem passo próprio só vale com a coleta toda oculta: a tela avisa quando não vale.
  const coletaSalva = coletaAtual(estado.config);
  const coletaTodaOculta = CAMPOS.every((campo) => coletaSalva[campo] === "oculto");
  // E não vale com aberturas pelo botão: quem abre a conversa é o clique num agente.
  const temAberturas = (estado.config.aberturas ?? []).length > 0;

  // Texto sobre a cor secundária e sobre a cor da bolha: o cálculo de contraste, ou a escolha
  // de quem responde pela marca. Abaixo de 4,5:1 a tela avisa, e deixa salvar.
  const textoSobreCorInicial: TextoSobreCor = temaSalvo.texto_sobre_cor ?? "automatico";
  const [textoSobreCor, setTextoSobreCor] = useState<TextoSobreCor>(textoSobreCorInicial);
  if (textoSobreCor !== textoSobreCorInicial) tema.texto_sobre_cor = textoSobreCor;

  const temaMudou = Object.keys(tema).length > 0;

  // Atalhos da boas-vindas: a lista inteira vai de uma vez (o servidor a troca inteira). Lista
  // vazia tira os atalhos.
  const atalhosIniciais: AtalhoDoChat[] = temaSalvo.atalhos ?? [];
  const [atalhos, setAtalhos] = useState<AtalhoDoChat[]>(atalhosIniciais);
  const atalhosValidos = atalhos.every((a) => {
    const rotulo = a.rotulo.trim();
    return (
      rotulo.length >= 1 &&
      rotulo.length <= MAXIMO_DO_ROTULO_DO_ATALHO &&
      (a.descricao ?? "").trim().length <= MAXIMO_DA_DESCRICAO_DO_ATALHO &&
      (a.resposta ?? "").trim().length <= MAXIMO_DA_RESPOSTA_DO_ATALHO
    );
  });
  const atalhosMudaram =
    JSON.stringify(atalhosParaEnviar(atalhos)) !== JSON.stringify(atalhosParaEnviar(atalhosIniciais));
  const trocarAtalho = (indice: number, mudanca: Partial<AtalhoDoChat>) =>
    setAtalhos((lista) => lista.map((a, i) => (i === indice ? { ...a, ...mudanca } : a)));
  const moverAtalho = (indice: number, passo: -1 | 1) =>
    setAtalhos((lista) => {
      const destino = indice + passo;
      if (destino < 0 || destino >= lista.length) return lista;
      const nova = [...lista];
      const [movido] = nova.splice(indice, 1);
      if (movido) nova.splice(destino, 0, movido);
      return nova;
    });

  // Bolha no site: o servidor troca o objeto `bolha` inteiro (como a coleta), então vai sempre com
  // tudo o que está preenchido. Tudo em branco = `{}`, que tira o tema da bolha.
  const bolhaInicial: BolhaDoChat = temaSalvo.bolha ?? {};
  const [fraseDaBolha, setFraseDaBolha] = useState(bolhaInicial.texto ?? "");
  const [imagemDaBolha, setImagemDaBolha] = useState(bolhaInicial.imagem_url ?? "");
  const [corDaBolha, setCorDaBolha] = useState(bolhaInicial.cor ?? "");

  const fraseAparada = fraseDaBolha.trim();
  const imagemAparada = imagemDaBolha.trim();
  const corDaBolhaAparada = corDaBolha.trim();
  const fraseValida = fraseAparada.length <= MAXIMO_DA_FRASE_DA_BOLHA;
  const imagemValida = imagemAparada === "" || urlDeImagemValida(imagemAparada);
  const corDaBolhaValida = corDaBolhaAparada === "" || CORES_HEX.test(corDaBolhaAparada);
  const bolha: BolhaDoChat = {};
  if (fraseAparada !== "") bolha.texto = fraseAparada;
  if (imagemAparada !== "") bolha.imagem_url = imagemAparada;
  if (corDaBolhaAparada !== "") bolha.cor = corDaBolhaAparada;
  const bolhaMudou =
    fraseAparada !== (bolhaInicial.texto ?? "") ||
    imagemAparada !== (bolhaInicial.imagem_url ?? "") ||
    corDaBolhaAparada !== (bolhaInicial.cor ?? "");
  const bolhaValida = fraseValida && imagemValida && corDaBolhaValida;
  // As cores sobre as quais a escolha vale, como estão na tela agora (ou salvas).
  const corSecundariaEmUso = CORES_HEX.test(corSecundariaAparada) ? corSecundariaAparada : estado.config.cor;
  const corDaBolhaDigitada = corDaBolhaAparada;
  const corDaBolhaEmUso = CORES_HEX.test(corDaBolhaDigitada) ? corDaBolhaDigitada : estado.config.cor;
  const poucoContrasteNaJanela =
    corSecundariaEmUso !== undefined && CORES_HEX.test(corSecundariaEmUso) && escolhaComPoucoContraste(corSecundariaEmUso, textoSobreCor);
  const poucoContrasteNaBolha =
    corDaBolhaEmUso !== undefined && CORES_HEX.test(corDaBolhaEmUso) && escolhaComPoucoContraste(corDaBolhaEmUso, textoSobreCor);

  // Teto do anônimo: inteiro de 1 a 200. Em branco = "não mudar" (vale o salvo, ou 20 se nunca salvo).
  const tetoBruto = tetoAnonimo.trim();
  const tetoNumero = /^[0-9]+$/.test(tetoBruto) ? Number(tetoBruto) : null;
  const tetoValido = tetoBruto === "" || (tetoNumero !== null && tetoNumero >= 1 && tetoNumero <= TETO_ANONIMO_MAXIMO);
  const tetoAtual = tetoPreenchido ? (estado.config.teto_anonimo ?? null) : null;
  const tetoMudou = tetoBruto !== "" && tetoValido && tetoNumero !== tetoAtual;

  const listaDominios = linhasDeDominio(dominios);
  const dominiosMudaram = listaDominios.join("\n").toLowerCase() !== estado.allowed_origins.join("\n");
  const acimaDoLimite = listaDominios.length > MAXIMO_DE_DOMINIOS;

  // Depois de gravar, a conta é a do servidor (ele deduplica e põe em minúscula): o aoConcluir
  // recebe o estado refeito. Só o salvar mexe nos campos; enquanto o usuário digita, nada muda.
  const salvar = async (corpo: object, aoConcluir?: (atualizado: Estado) => void) => {
    setOcupado(true);
    try {
      await apiClient.patch(ROTA, corpo);
      toast.success(t("Alterações salvas."));
      try {
        const atualizado = await aoMudar();
        aoConcluir?.(atualizado);
      } catch {
        // refetch falhou após PATCH bem-sucedido: não sobrescreve o toast de sucesso
      }
    } catch (e) {
      toast.error(avisoDeErro(e, t));
    } finally {
      setOcupado(false);
    }
  };

  const girar = async () => {
    setOcupado(true);
    try {
      await apiClient.post(`${ROTA}/girar`, {});
      setGirarAberto(false);
      toast.success(t("Nova chave gerada. Cole o código novo no seu site."));
      await aoMudar();
    } catch {
      toast.error(t("Não foi possível gerar a chave. Tente de novo."));
    } finally {
      setOcupado(false);
    }
  };

  // Pausa e retoma. Só o pausar pede confirmação (no diálogo); o retomar vai direto.
  const alternarPausa = async (novo: boolean) => {
    setOcupado(true);
    try {
      await apiClient.patch(ROTA, { config: { pausado: novo } });
      setPausaAberta(false);
      toast.success(
        novo
          ? t("Chat pausado. A janela não abre até você retomar.")
          : t("Chat retomado. A janela volta a abrir no seu site."),
      );
      await aoMudar();
    } catch (e) {
      toast.error(avisoDeErro(e, t));
    } finally {
      setOcupado(false);
    }
  };

  const copiar = async (texto: string) => {
    if (await copyToClipboard(texto)) {
      toast.success(t("Copiado."));
    } else {
      toast.error(t("Não foi possível copiar. Selecione o texto e copie manualmente."));
    }
  };

  // A origem é a desta página: é o endereço do CRM que o cliente está usando.
  const origem = typeof window === "undefined" ? "" : window.location.origin;
  let codigo = "";
  let link = "";
  let codigoMontado = true;
  try {
    codigo = codigoParaColar(origem, estado.public_key ?? "", {
      formato,
      posicao,
    });
    link = linkDireto(origem, estado.public_key ?? "");
  } catch {
    codigoMontado = false;
  }

  return (
    <Card className="flex flex-col gap-5 p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">{t("Chat no site")}</h3>
          <p className="text-xs text-muted-foreground">
            {t(
              "Um quadro de conversa no canto do seu site. Quem visita manda uma mensagem e a conversa cai no Inbox, junto com o resto do atendimento.",
            )}
          </p>
        </div>
        <Badge variant="secondary">{t("Conectado")}</Badge>
      </div>

      <section className="flex flex-col gap-3">
        <h4 className="text-sm font-medium">{t("Aparência")}</h4>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-titulo">{t("Título")}</Label>
          <Input
            id="canal-chat-titulo"
            value={titulo}
            maxLength={60}
            placeholder={estado.config.titulo ?? ""}
            onChange={(e) => setTitulo(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-saudacao">{t("Saudação")}</Label>
          <Textarea
            id="canal-chat-saudacao"
            rows={3}
            maxLength={500}
            value={saudacao}
            placeholder={estado.config.saudacao ?? ""}
            onChange={(e) => setSaudacao(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-cor">{t("Cor")}</Label>
          <div className="flex items-center gap-2">
            <input
              type="color"
              aria-label={t("Escolher cor")}
              value={CORES_HEX.test(cor) ? cor : (estado.config.cor ?? "#000000")}
              onChange={(e) => setCor(e.target.value)}
              className="h-9 w-12 cursor-pointer rounded-md border border-input bg-background p-1"
            />
            <Input
              id="canal-chat-cor"
              className="font-mono"
              value={cor}
              placeholder={estado.config.cor ?? "#rrggbb"}
              onChange={(e) => setCor(e.target.value)}
            />
          </div>
          {!corValida && (
            <p role="alert" className="text-xs text-destructive">
              {t("Use o formato #rrggbb, por exemplo #1d4ed8.")}
            </p>
          )}
        </div>
        <p className="text-xs text-muted-foreground">{t("Deixe em branco o que não quer mudar.")}</p>
        <div>
          <Button
            onClick={() =>
              salvar({ config: aparencia }, () => {
                setTitulo("");
                setSaudacao("");
                setCor("");
              })
            }
            disabled={ocupado || !aparenciaMudou || !corValida}
          >
            {t("Salvar aparência")}
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h4 className="text-sm font-medium">{t("Coleta do visitante")}</h4>
        <p className="text-xs text-muted-foreground">{t("Dados que o chat pede antes da primeira mensagem.")}</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <SeletorDeColeta
            id="canal-chat-coleta-nome"
            rotulo={t("Nome")}
            valor={coleta.nome}
            onChange={(modo) => setColeta({ ...coleta, nome: modo })}
          />
          <SeletorDeColeta
            id="canal-chat-coleta-telefone"
            rotulo={t("Telefone")}
            valor={coleta.telefone}
            onChange={(modo) => setColeta({ ...coleta, telefone: modo })}
          />
          <SeletorDeColeta
            id="canal-chat-coleta-email"
            rotulo={t("E-mail")}
            valor={coleta.email}
            onChange={(modo) => setColeta({ ...coleta, email: modo })}
          />
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            "Oculto: não pede. Opcional: pede, mas o visitante pode pular. Obrigatório: não deixa a conversa começar sem o dado.",
          )}
        </p>
        <div>
          <Button onClick={() => salvar({ config: { coleta } })} disabled={ocupado || !coletaMudou}>
            {t("Salvar coleta")}
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h4 className="text-sm font-medium">{t("Formato da janela")}</h4>
        <p className="text-xs text-muted-foreground">
          {t("Como a janela aparece para quem visita o seu site.")}
        </p>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-formato">{t("Formato")}</Label>
          <select
            id="canal-chat-formato"
            value={formato}
            onChange={(e) => setFormato(e.target.value as FormatoDoChat)}
            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          >
            <option value="bolha">{t("Bolha no canto")}</option>
            <option value="painel">{t("Painel na lateral")}</option>
            <option value="embutido">{t("Embutido numa área do site")}</option>
            <option value="pagina">{t("Página inteira")}</option>
          </select>
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            "Mudou o formato? Cole o código novo no seu site (abaixo). Embutido não mostra a bolha: o iframe fica dentro de um elemento da sua página.",
          )}
        </p>
        <div>
          <Button
            onClick={() =>
              salvar({ config: { formato } })
            }
            disabled={ocupado || !formatoMudou || !formatoValido}
          >
            {t("Salvar formato")}
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h4 className="text-sm font-medium">{t("Posição")}</h4>
        <p className="text-xs text-muted-foreground">
          {t("Lado da tela onde a janela fica aberta.")}
        </p>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-posicao">{t("Posição")}</Label>
          <select
            id="canal-chat-posicao"
            value={posicao}
            onChange={(e) => setPosicao(e.target.value as PosicaoDoChat)}
            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          >
            <option value="direita">{t("Direita")}</option>
            <option value="esquerda">{t("Esquerda")}</option>
          </select>
        </div>
        <p className="text-xs text-muted-foreground">
          {t("Vale para bolha, painel e página inteira.")}
        </p>
        <div>
          <Button
            onClick={() =>
              salvar({ config: { posicao } })
            }
            disabled={ocupado || !posicaoMudou || !posicaoValida}
          >
            {t("Salvar posição")}
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h4 className="text-sm font-medium">{t("Ajustes da janela")}</h4>
        <p className="text-xs text-muted-foreground">
          {t("Como a janela se comporta para quem visita o seu site.")}
        </p>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-avatar">{t("Avatar")}</Label>
          <Input
            id="canal-chat-avatar"
            value={avatarUrl}
            maxLength={300}
            placeholder="https://example.com/avatar.png"
            onChange={(e) => setAvatarUrl(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {t("URL da imagem do avatar (somente https).")}
          </p>
          <p className="text-xs text-muted-foreground">
            {t(
              "Use uma imagem leve, de até uns 200 KB: ela é baixada sempre que a janela do chat carrega. Um GIF pesado atrasa a abertura.",
            )}
          </p>
          {!avatarValida && avatarPreenchido && (
            <p role="alert" className="text-xs text-destructive">
              {t("Use https:// na URL do avatar.")}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-auto-abrir">{t("Abrir sozinho após (segundos)")}</Label>
          <Input
            id="canal-chat-auto-abrir"
            type="number"
            value={autoAbrirSegundos}
            maxLength={3}
            onChange={(e) => setAutoAbrirSegundos(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {t("Vazio ou 0 desliga a abertura automática.")}
          </p>
          {!autoAbrirValido && autoAbrirPreenchido && (
            <p role="alert" className="text-xs text-destructive">
              {t("Use um número inteiro de 0 a 120 segundos.")}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-som">{t("Tocar som ao chegar resposta")}</Label>
          <input
            id="canal-chat-som"
            type="checkbox"
            checked={som}
            onChange={(e) => setSom(e.target.checked)}
            className="h-4 w-4 rounded-sm border-input"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-respostas-rapidas">{t("Respostas rápidas do chat")}</Label>
          <Textarea
            id="canal-chat-respostas-rapidas"
            rows={4}
            value={respostasRapidas}
            placeholder={t("Ex.: Sim")}
            onChange={(e) => setRespostasRapidas(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {t("Uma resposta rápida por linha, até 5, de 1 a 80 caracteres.")}
          </p>
          {!respostasValidas && (
            <p role="alert" className="text-xs text-destructive">
              {t("Use até 5 respostas rápidas, de 1 a 80 caracteres cada.")}
            </p>
          )}
        </div>
        <div>
          <Button
            onClick={() =>
              // Volta com o que o servidor guardou (como "Salvar domínios"): os *Inicial deste render são os de antes.
              salvar({ config: ajustes }, (atualizado) => {
                setAvatarUrl(atualizado.config.avatar_url ?? "");
                setAutoAbrirSegundos(String(atualizado.config.auto_abrir_segundos ?? 0));
                setSom(atualizado.config.som ?? false);
                setRespostasRapidas((atualizado.config.respostas_rapidas ?? []).join("\n"));
              })
            }
            disabled={
              ocupado ||
              !ajustesMudou ||
              !ajustesValidos
            }
          >
            {t("Salvar ajustes")}
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h4 className="text-sm font-medium">{t("Tema da janela")}</h4>
        <p className="text-xs text-muted-foreground">
          {t("Opcional. Sem nada preenchido aqui, a janela fica com o visual de sempre.")}
        </p>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-cor-secundaria">{t("Cor secundária")}</Label>
          <div className="flex items-center gap-2">
            <input
              type="color"
              aria-label={t("Escolher cor secundária")}
              value={CORES_HEX.test(corSecundariaAparada) ? corSecundariaAparada : (estado.config.cor ?? "#000000")}
              onChange={(e) => setCorSecundaria(e.target.value)}
              className="h-9 w-12 cursor-pointer rounded-md border border-input bg-background p-1"
            />
            <Input
              id="canal-chat-cor-secundaria"
              className="font-mono"
              value={corSecundaria}
              placeholder="#rrggbb"
              onChange={(e) => setCorSecundaria(e.target.value)}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              "Vale para o balão do visitante, o botão de enviar e os botões de resposta. Em branco, a janela usa a cor do chat.",
            )}
          </p>
          {!corSecundariaValida && (
            <p role="alert" className="text-xs text-destructive">
              {t("Use o formato #rrggbb, por exemplo #1d4ed8.")}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-texto-sobre-cor">{t("Texto sobre a cor secundária e a cor da bolha")}</Label>
          <select
            id="canal-chat-texto-sobre-cor"
            value={textoSobreCor}
            onChange={(e) => setTextoSobreCor(e.target.value as TextoSobreCor)}
            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          >
            <option value="automatico">{t("Automático (o que se lê melhor)")}</option>
            <option value="claro">{t("Claro (branco)")}</option>
            <option value="escuro">{t("Escuro")}</option>
          </select>
          <p className="text-xs text-muted-foreground">
            {t(
              "Vale para o balão do visitante, a seta de enviar e o × da bolha. No automático, a janela escolhe claro ou escuro pelo contraste com a cor.",
            )}
          </p>
          {(poucoContrasteNaJanela || poucoContrasteNaBolha) && (
            <p role="alert" className="text-xs text-destructive">
              {t(
                "Com esta escolha o texto fica com pouco contraste sobre a cor (abaixo de 4,5 para 1) e pode ficar difícil de ler. Você pode salvar assim mesmo.",
              )}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-fonte">{t("Fonte da janela")}</Label>
          <select
            id="canal-chat-fonte"
            value={fonte}
            onChange={(e) => setFonte(e.target.value as FonteDoChat)}
            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          >
            <option value="sistema">{t("Fonte do aparelho")}</option>
            <option value="sora">Sora</option>
            <option value="inter">Inter</option>
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-avatar-tamanho">{t("Tamanho do avatar")}</Label>
          <select
            id="canal-chat-avatar-tamanho"
            value={tamanhoDoAvatar}
            onChange={(e) => setTamanhoDoAvatar(e.target.value as TamanhoDoAvatar)}
            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          >
            <option value="normal">{t("Normal")}</option>
            <option value="grande">{t("Grande")}</option>
          </select>
          <p className="text-xs text-muted-foreground">
            {t(
              "Grande aumenta o avatar e abre a conversa com um bloco de boas-vindas: avatar, título e saudação. Precisa do avatar preenchido em Ajustes da janela; a imagem pode ser um GIF.",
            )}
          </p>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-online">{t("Mostrar Online no cabeçalho")}</Label>
          <input
            id="canal-chat-online"
            type="checkbox"
            checked={mostrarOnline}
            onChange={(e) => setMostrarOnline(e.target.checked)}
            className="h-4 w-4 rounded-sm border-input"
          />
          <p className="text-xs text-muted-foreground">
            {t("Fora do horário de atendimento, a janela esconde o aviso sozinha.")}
          </p>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-subtitulo">{t("Subtítulo do cabeçalho")}</Label>
          <Input
            id="canal-chat-subtitulo"
            value={subtitulo}
            maxLength={60}
            placeholder={t("Ex.: Atendimento · resposta em minutos")}
            onChange={(e) => setSubtitulo(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {t(
              "A linha debaixo do título. Com tema, o cabeçalho da janela mostra o título e esta linha, e não o nome da marca do CRM.",
            )}
          </p>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-boas-vindas-titulo">{t("Título das boas-vindas")}</Label>
          <Input
            id="canal-chat-boas-vindas-titulo"
            value={tituloDasBoasVindas}
            maxLength={80}
            placeholder={t("Ex.: Olá! Como posso ajudar?")}
            onChange={(e) => setTituloDasBoasVindas(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {t("Aparece no topo da conversa, acima da saudação. Em branco, vale o título do chat.")}
          </p>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-placeholder">{t("Texto de exemplo do campo de mensagem")}</Label>
          <Input
            id="canal-chat-placeholder"
            value={placeholderDoCampo}
            maxLength={60}
            placeholder={t("Digite sua mensagem")}
            onChange={(e) => setPlaceholderDoCampo(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-aceite-ao-enviar">{t("Sem o passo Aceitar e continuar")}</Label>
          <input
            id="canal-chat-aceite-ao-enviar"
            type="checkbox"
            checked={aceiteAoEnviar}
            onChange={(e) => setAceiteAoEnviar(e.target.checked)}
            className="h-4 w-4 rounded-sm border-input"
          />
          <p className="text-xs text-muted-foreground">
            {t(
              "A janela abre direto na conversa, com o aviso de privacidade sempre à vista debaixo do campo. O aceite é registrado na primeira mensagem do visitante, do mesmo jeito que o botão registra. Só vale com Nome, Telefone e E-mail da coleta em Oculto.",
            )}
          </p>
          {aceiteAoEnviar && temAberturas && (
            <p role="alert" className="text-xs text-destructive">
              {t(
                "Este chat abre a conversa por botões de agente (aberturas): com eles, o passo de aceite continua aparecendo.",
              )}
            </p>
          )}
          {aceiteAoEnviar && !coletaTodaOculta && (
            <p role="alert" className="text-xs text-destructive">
              {t(
                "A coleta do visitante tem campo que não está Oculto: o passo de aceite continua aparecendo até a coleta ficar toda em Oculto.",
              )}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-digitando">{t("Mostrar que a resposta está a caminho")}</Label>
          <input
            id="canal-chat-digitando"
            type="checkbox"
            checked={mostrarDigitando}
            onChange={(e) => setMostrarDigitando(e.target.checked)}
            className="h-4 w-4 rounded-sm border-input"
          />
          <p className="text-xs text-muted-foreground">
            {t(
              "Três pontos aparecem depois que o visitante envia, até a resposta chegar ou passarem 20 segundos. Só com o atendimento aberto.",
            )}
          </p>
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            "Botões de opção: quando uma resposta termina com linhas no formato [[Texto do botão]], uma por linha, a janela mostra botões no lugar dessas linhas. Até 8 botões, com até 60 caracteres cada.",
          )}
        </p>
        <div>
          <Button
            onClick={() =>
              salvar({ tema }, (atualizado) => {
                setCorSecundaria(atualizado.tema?.cor_secundaria ?? "");
                setFonte(atualizado.tema?.fonte ?? "sistema");
                setMostrarOnline(atualizado.tema?.mostrar_online ?? false);
                setTamanhoDoAvatar(atualizado.tema?.avatar_tamanho ?? "normal");
                setMostrarDigitando(atualizado.tema?.mostrar_digitando ?? false);
                setSubtitulo(atualizado.tema?.subtitulo ?? "");
                setTituloDasBoasVindas(atualizado.tema?.boas_vindas_titulo ?? "");
                setPlaceholderDoCampo(atualizado.tema?.placeholder ?? "");
                setAceiteAoEnviar(atualizado.tema?.aceite_ao_enviar ?? false);
                setTextoSobreCor(atualizado.tema?.texto_sobre_cor ?? "automatico");
              })
            }
            disabled={ocupado || !temaMudou || !corSecundariaValida}
          >
            {t("Salvar tema")}
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h4 className="text-sm font-medium">{t("Atalhos da boas-vindas")}</h4>
        <p className="text-xs text-muted-foreground">
          {t(
            "Cartões com ícone que o visitante toca no lugar de digitar. O toque envia o texto do atalho como mensagem dele. Aparecem antes da primeira mensagem e tomam o lugar das respostas rápidas.",
          )}
        </p>
        <p className="text-xs text-muted-foreground">{t("Descrição (opcional): segunda linha, pequena, no cartão do atalho. Só aparece na tela; a mensagem enviada continua sendo o texto do atalho.")}</p>
        <p className="text-xs text-muted-foreground">{t("Resposta pronta (opcional): texto fixo que o chat envia na hora quando o visitante toca no atalho como primeira mensagem, sem passar pelo agente de IA. O agente entra a partir da mensagem seguinte. Aceita linhas [[Texto do botão]] e endereços de páginas.")}</p>
        {atalhos.length === 0 && (
          <p className="text-xs text-muted-foreground">{t("Nenhum atalho. A janela abre sem atalhos.")}</p>
        )}
        <ol className="flex flex-col gap-3">
          {atalhos.map((atalho, indice) => (
            <li key={indice} className="flex flex-col gap-2 rounded-md border border-input p-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`canal-chat-atalho-rotulo-${indice}`}>
                  {t("Texto do atalho {n}").replace("{n}", String(indice + 1))}
                </Label>
                <Input
                  id={`canal-chat-atalho-rotulo-${indice}`}
                  value={atalho.rotulo}
                  maxLength={MAXIMO_DO_ROTULO_DO_ATALHO}
                  onChange={(e) => trocarAtalho(indice, { rotulo: e.target.value })}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`canal-chat-atalho-descricao-${indice}`}>
                  {t("Descrição do atalho {n} (opcional)").replace("{n}", String(indice + 1))}
                </Label>
                <Input
                  id={`canal-chat-atalho-descricao-${indice}`}
                  value={atalho.descricao ?? ""}
                  maxLength={MAXIMO_DA_DESCRICAO_DO_ATALHO}
                  onChange={(e) => trocarAtalho(indice, { descricao: e.target.value })}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`canal-chat-atalho-resposta-${indice}`}>
                  {t("Resposta pronta do atalho {n} (opcional)").replace("{n}", String(indice + 1))}
                </Label>
                <Textarea
                  id={`canal-chat-atalho-resposta-${indice}`}
                  rows={3}
                  value={atalho.resposta ?? ""}
                  maxLength={MAXIMO_DA_RESPOSTA_DO_ATALHO}
                  onChange={(e) => trocarAtalho(indice, { resposta: e.target.value })}
                />
              </div>
              <div className="flex flex-wrap items-end gap-3">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`canal-chat-atalho-icone-${indice}`}>
                    {t("Ícone do atalho {n}").replace("{n}", String(indice + 1))}
                  </Label>
                  <select
                    id={`canal-chat-atalho-icone-${indice}`}
                    value={atalho.icone}
                    onChange={(e) => trocarAtalho(indice, { icone: e.target.value as IconeDeAtalho })}
                    className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                  >
                    {ICONES_DE_ATALHO.map((icone) => (
                      <option key={icone} value={icone}>
                        {t(NOME_DO_ICONE[icone])}
                      </option>
                    ))}
                  </select>
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={atalho.secundario === true}
                    onChange={(e) => trocarAtalho(indice, { secundario: e.target.checked })}
                    className="h-4 w-4 rounded-sm border-input"
                  />
                  {t("Secundário (largura total, sem ícone)")}
                </label>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={t("Subir o atalho {n}").replace("{n}", String(indice + 1))}
                    onClick={() => moverAtalho(indice, -1)}
                    disabled={indice === 0}
                  >
                    ↑
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={t("Descer o atalho {n}").replace("{n}", String(indice + 1))}
                    onClick={() => moverAtalho(indice, 1)}
                    disabled={indice === atalhos.length - 1}
                  >
                    ↓
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={t("Remover o atalho {n}").replace("{n}", String(indice + 1))}
                    onClick={() => setAtalhos((lista) => lista.filter((_, i) => i !== indice))}
                  >
                    {t("Remover")}
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ol>
        {!atalhosValidos && (
          <p role="alert" className="text-xs text-destructive">
            {t("Todo atalho precisa de um texto, de 1 a 60 caracteres.")}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            onClick={() => setAtalhos((lista) => [...lista, { rotulo: "", icone: "chat" }])}
            disabled={atalhos.length >= MAXIMO_DE_ATALHOS}
          >
            {t("Adicionar atalho")}
          </Button>
          <Button
            onClick={() =>
              salvar({ tema: { atalhos: atalhosParaEnviar(atalhos) } }, (atualizado) =>
                setAtalhos(atualizado.tema?.atalhos ?? []),
              )
            }
            disabled={ocupado || !atalhosMudaram || !atalhosValidos}
          >
            {t("Salvar atalhos")}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">{t("Até 8 atalhos.")}</p>
      </section>

      <section className="flex flex-col gap-3">
        <h4 className="text-sm font-medium">{t("Bolha no site")}</h4>
        <p className="text-xs text-muted-foreground">
          {t(
            "O botão que fica no canto do seu site. Em branco, ele continua cinza, escrito Chat. A mudança aparece no site em até um minuto, sem trocar o código colado.",
          )}
        </p>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-bolha-frase">{t("Frase da bolha")}</Label>
          <Input
            id="canal-chat-bolha-frase"
            value={fraseDaBolha}
            maxLength={MAXIMO_DA_FRASE_DA_BOLHA}
            placeholder={t("Ex.: Olá! Como posso ajudar?")}
            onChange={(e) => setFraseDaBolha(e.target.value)}
          />
          {!fraseValida && (
            <p role="alert" className="text-xs text-destructive">
              {t("Use até 60 caracteres na frase da bolha.")}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-bolha-imagem">{t("Imagem da bolha")}</Label>
          <Input
            id="canal-chat-bolha-imagem"
            value={imagemDaBolha}
            maxLength={MAXIMO_DA_URL_DE_IMAGEM}
            placeholder="https://example.com/mascote.png"
            onChange={(e) => setImagemDaBolha(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {t(
              "URL de uma imagem PNG ou GIF (somente https). Ela entra no lugar do botão, e a frase vira um balão ao lado.",
            )}
          </p>
          <p className="text-xs text-muted-foreground">
            {t(
              "Use uma imagem leve, de até uns 200 KB: ela é baixada em toda página do seu site, por quem abre o chat e por quem não abre.",
            )}
          </p>
          {!imagemValida && (
            <p role="alert" className="text-xs text-destructive">
              {t("Use https:// na URL da imagem da bolha.")}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-bolha-cor">{t("Cor da bolha")}</Label>
          <div className="flex items-center gap-2">
            <input
              type="color"
              aria-label={t("Escolher cor da bolha")}
              value={CORES_HEX.test(corDaBolhaAparada) ? corDaBolhaAparada : (estado.config.cor ?? "#000000")}
              onChange={(e) => setCorDaBolha(e.target.value)}
              className="h-9 w-12 cursor-pointer rounded-md border border-input bg-background p-1"
            />
            <Input
              id="canal-chat-bolha-cor"
              className="font-mono"
              value={corDaBolha}
              placeholder="#rrggbb"
              onChange={(e) => setCorDaBolha(e.target.value)}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {t("Em branco, a bolha com frase ou imagem usa a cor do chat.")}
          </p>
          {!corDaBolhaValida && (
            <p role="alert" className="text-xs text-destructive">
              {t("Use o formato #rrggbb, por exemplo #1d4ed8.")}
            </p>
          )}
        </div>
        <div>
          <Button
            onClick={() =>
              salvar({ tema: { bolha } }, (atualizado) => {
                setFraseDaBolha(atualizado.tema?.bolha?.texto ?? "");
                setImagemDaBolha(atualizado.tema?.bolha?.imagem_url ?? "");
                setCorDaBolha(atualizado.tema?.bolha?.cor ?? "");
              })
            }
            disabled={ocupado || !bolhaMudou || !bolhaValida}
          >
            {t("Salvar bolha")}
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h4 className="text-sm font-medium">{t("Teto de respostas da IA para visitante anônimo")}</h4>
        <p className="text-xs text-muted-foreground">
          {t(
            "Depois desse número a IA para de responder e a conversa fica para a equipe. Quem deixa telefone ou e-mail sai deste limite.",
          )}
        </p>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-teto-anonimo">{t("Quantas respostas da IA por conversa")}</Label>
          <div className="flex items-center gap-2">
            <Input
              id="canal-chat-teto-anonimo"
              type="number"
              min={1}
              max={TETO_ANONIMO_MAXIMO}
              value={tetoAnonimo}
              placeholder={String(TETO_ANONIMO_PADRAO)}
              onChange={(e) => setTetoAnonimo(e.target.value)}
              className="w-24 font-mono"
            />
            <span className="text-xs text-muted-foreground">
              {t("Deixe em branco para não mudar.")}
            </span>
          </div>
          {!tetoValido && tetoBruto !== "" && (
            <p role="alert" className="text-xs text-destructive">
              {t("Use um número inteiro de 1 a 200.")}
            </p>
          )}
        </div>
        <div>
          <Button
            onClick={() =>
              salvar({ config: { teto_anonimo: tetoNumero } }, () => {
                setTetoAnonimo(tetoNumero !== null ? String(tetoNumero) : "");
              })
            }
            disabled={ocupado || !tetoMudou || !tetoValido}
          >
            {t("Salvar teto")}
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h4 className="text-sm font-medium">{t("Domínios permitidos")}</h4>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="canal-chat-dominios">{t("Domínios, um por linha")}</Label>
          <Textarea
            id="canal-chat-dominios"
            rows={4}
            value={dominios}
            placeholder="https://www.example.com"
            onChange={(e) => setDominios(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {t("Use o endereço completo com https, por exemplo https://www.example.com.")}
          </p>
          {listaDominios.length === 0 && (
            <p role="alert" className="text-xs text-destructive">
              {t("Sem domínios, o chat não abre no seu site. Ele só abre pelo link direto.")}
            </p>
          )}
          {acimaDoLimite && (
            <p role="alert" className="text-xs text-destructive">
              {t("Use até 20 domínios.")}
            </p>
          )}
        </div>
        <div>
          <Button
            onClick={() => {
              const enviado = listaDominios.join("\n");
              salvar({ allowed_origins: listaDominios }, (atualizado) =>
                setDominios((prev) => (prev === enviado ? atualizado.allowed_origins.join("\n") : prev)),
              );
            }}
            disabled={ocupado || !dominiosMudaram || acimaDoLimite}
          >
            {t("Salvar domínios")}
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h4 className="text-sm font-medium">{t("Instalar no site")}</h4>
        {codigoMontado ? (
          <>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="canal-chat-codigo">{t("Código para colar no site")}</Label>
              <Textarea id="canal-chat-codigo" rows={2} readOnly value={codigo} className="font-mono text-xs" />
              <p className="text-xs text-muted-foreground">
                {t("Cole este código em todas as páginas do seu site. Ele coloca o botão do chat no canto da tela.")}
              </p>
              <div>
                <Button variant="outline" size="sm" onClick={() => copiar(codigo)}>
                  {t("Copiar código")}
                </Button>
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="canal-chat-link">{t("Link direto")}</Label>
              <Input id="canal-chat-link" readOnly value={link} className="font-mono text-xs" />
              <p className="text-xs text-muted-foreground">
                {t("Abre a conversa numa página própria. Use quando não puder colar o código no site.")}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => copiar(link)}>
                  {t("Copiar link")}
                </Button>
                <Button variant="outline" size="sm" asChild>
                  <a href={link} target="_blank" rel="noopener noreferrer">
                    {t("Abrir link")}
                  </a>
                </Button>
              </div>
            </div>
          </>
        ) : (
          <p role="alert" className="text-xs text-destructive">
            {t("Não foi possível montar o código para este endereço. Abra o CRM pelo endereço principal.")}
          </p>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <h4 className="text-sm font-medium">{t("Disponibilidade")}</h4>
          {pausado && <Badge variant="outline">{t("Pausado")}</Badge>}
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            "Com o chat pausado, a janela não abre no seu site e ninguém consegue começar uma conversa. As conversas já feitas continuam no Inbox.",
          )}
        </p>
        <div>
          {pausado ? (
            <Button variant="outline" onClick={() => alternarPausa(false)} disabled={ocupado}>
              {t("Retomar o chat")}
            </Button>
          ) : (
            <Button variant="outline" onClick={() => setPausaAberta(true)} disabled={ocupado}>
              {t("Pausar o chat")}
            </Button>
          )}
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h4 className="text-sm font-medium">{t("Chave do chat")}</h4>
        <p className="text-xs text-muted-foreground">
          {t("Gere uma chave nova só se achar que o código vazou.")}
        </p>
        <div>
          <Button variant="outline" onClick={() => setGirarAberto(true)} disabled={ocupado}>
            {t("Gerar nova chave")}
          </Button>
        </div>
      </section>

      <AlertDialog open={girarAberto} onOpenChange={setGirarAberto}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Gerar nova chave?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                "Os sites que ainda têm o código antigo deixam de abrir conversas novas, até você colar o código novo neles. Quem já está conversando segue até a sessão expirar.",
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Cancelar")}</AlertDialogCancel>
            <Button onClick={girar} disabled={ocupado}>
              {ocupado ? t("Gerando…") : t("Sim, gerar nova chave")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={pausaAberta} onOpenChange={setPausaAberta}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Pausar o chat?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                "Enquanto estiver pausado, a janela do chat não abre e quem está conversando vê 'chat indisponível'. As conversas já feitas continuam no Inbox.",
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Cancelar")}</AlertDialogCancel>
            <Button onClick={() => alternarPausa(true)} disabled={ocupado}>
              {t("Sim, pausar o chat")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

function SeletorDeColeta({
  id,
  rotulo,
  valor,
  onChange,
}: {
  id: string;
  rotulo: string;
  valor: ModoDeColeta;
  onChange: (modo: ModoDeColeta) => void;
}) {
  const t = useT();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{rotulo}</Label>
      <select
        id={id}
        value={valor}
        onChange={(e) => onChange(e.target.value as ModoDeColeta)}
        className="h-9 rounded-md border border-input bg-background px-2 text-sm"
      >
        <option value="oculto">{t("Oculto")}</option>
        <option value="opcional">{t("Opcional")}</option>
        <option value="obrigatorio">{t("Obrigatório")}</option>
      </select>
    </div>
  );
}
