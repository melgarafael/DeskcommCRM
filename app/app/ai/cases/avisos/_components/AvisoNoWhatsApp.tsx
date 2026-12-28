"use client";
/**
 * "AVISO NO WHATSAPP" — a tela que liga o recurso, prova que ele funciona e diz
 * quando ele NÃO vai disparar.
 *
 * ## As três coisas que esta tela faz, nesta ordem
 *
 * 1. **Diz o estado efetivo** (`AlertasDoAviso`): doze situações em que a
 *    configuração é aceita e nenhum aviso chega. Elas vêm antes do formulário
 *    de propósito — ler "seus números não servem para isso" depois de preencher
 *    tudo é a definição de tela que não avisou.
 * 2. **Salva pelo RPC**, que é quem faz as oito guardas na mesma transação — e
 *    **remove** pelo `DELETE`, a ação que devolve o número à ingestão normal
 *    (issue #3338). As duas são coisas diferentes de propósito: desligar o
 *    switch PRESERVA o número e ele continua interno (o que chega dele não vira
 *    atendimento), remover apaga a configuração e o número volta a ser atendido.
 * 3. **Manda um aviso de teste de verdade**, com o preço escrito antes do
 *    clique: ele gasta uma mensagem do número.
 *
 * ## O seletor filtra por CAPACIDADE, nunca por provedor
 *
 * A lista oferece as conexões com `aceitaMensagemLivre` e, desde a migration
 * 9094, as que só mandam modelo mas têm um modelo aprovado que leva o aviso
 * (`conexaoServeParaAviso`). Para essas, a tela pede o modelo — o aviso vai
 * dentro dele. As duas respostas vêm resolvidas de `lib/channels/` e de
 * `lib/escalacao/modelo-do-aviso.ts`. Esta tela não sabe — e não pode saber — o
 * nome de nenhum provedor: `pnpm lint:channels` reprova, inclusive em comentário.
 *
 * ## `aviso_numero_de_cliente` é uma PERGUNTA
 *
 * O número de aviso vira interno: tudo o que chegar dele para de virar
 * atendimento. Se ele já é um cliente, confirmar significa que as mensagens
 * dessa pessoa somem do CRM. O RPC recusa uma vez; a tela mostra a consequência
 * e reenvia com a confirmação. Não é um modal: um modal é lido como obstáculo e
 * despachado com um clique, e este é o único aviso da tela que apaga
 * atendimento.
 */
import { useState } from "react";
import { toast } from "sonner";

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
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import { useTelefoneExemplo } from "@/hooks/contacts/useTelefoneExemplo";
import { usePaisDaOrgAtiva } from "@/hooks/auth/AuthProvider";
import { perfilDoPais } from "@/lib/legal/perfil-do-pais";
import {
  useAvisoDeCaso,
  useRemoverAvisoDeCaso,
  useSalvarAvisoDeCaso,
  useSalvarMarcasDoAviso,
  useTestarAvisoDeCaso,
  type EstadoDoAviso,
} from "@/hooks/ai/useAvisoDeCaso";
import { ApiError } from "@/lib/api/types";
import {
  conexaoServeParaAviso,
  normalizarTelefoneDeAviso,
  telefoneDeAvisoValido,
  type ConexaoParaAviso,
  type MembroDoAvisoNaTela,
} from "@/lib/escalacao/estado-do-aviso";
import { FRASE_DO_ERRO_DO_AVISO } from "@/lib/escalacao/vocabulario-do-aviso";
import { CheckCircle, PaperPlaneTilt, WarningOctagon } from "@/lib/ui/icons";

import { AlertasDoAviso } from "./AlertasDoAviso";
import { EntregasDoAviso } from "./EntregasDoAviso";

/**
 * As duas recusas do teste que NÃO são código de entrega.
 *
 * `espacamento` não existe no vocabulário da tabela de propósito (no motor ele
 * vira adiamento e some), mas aqui há alguém olhando a tela esperando resposta.
 */
const FRASE_EXTRA_DO_TESTE = {
  espacamento:
    "Este número mandou uma mensagem agora há pouco. O WhatsApp exige um intervalo entre elas — tente de novo em alguns segundos.",
} as const;

const RASCUNHO_VAZIO = {
  canal: "",
  telefone: "",
  rotulo: "",
  ligado: false,
  respostaWhatsappHabilitada: false,
  /** COMO escolher quem recebe (#3803). `fixo` é o que a instalação já fazia. */
  destinoModo: "fixo" as "fixo" | "responsavel",
  /** `user_id` → WhatsApp do rascunho. Ausente = "não mexi". */
  whatsapps: {} as Record<string, string>,
  /** O modelo aprovado que leva o aviso pela conexão que só manda modelo. */
  modelo: "",
};
type Rascunho = typeof RASCUNHO_VAZIO;

function rascunhoDoEstado(estado: EstadoDoAviso | undefined): Rascunho {
  /**
   * Os números da equipe são carregados SEMPRE — com e sem configuração salva.
   *
   * Era AQUI o defeito da #3935: no ramo `!estado.config` o rascunho voltava com
   * `whatsapps: {}`, os campos apareciam vazios e o envio mandava `null` para
   * cada membro — apagando do banco o WhatsApp de quem a tela nem tinha
   * mostrado. A equipe chega no MESMO GET que a configuração; não há motivo para
   * escondê-la só porque a configuração foi removida.
   */
  const whatsapps = whatsappsDoRascunho(estado);
  if (!estado?.config) return { ...RASCUNHO_VAZIO, whatsapps };
  return {
    canal: estado.config.channel_session_id ?? "",
    telefone: estado.config.telefone,
    rotulo: estado.config.rotulo ?? "",
    ligado: estado.config.ligado,
    respostaWhatsappHabilitada: estado.config.resposta_whatsapp_habilitada,
    destinoModo: estado.config.destino_modo ?? "fixo",
    whatsapps,
    modelo: estado.config.modelo_id ?? "",
  };
}

/**
 * O QUE VAI PARA O BANCO sobre a marca "Não enviar aviso de caso" (#4989):
 * SÓ os interruptores que a pessoa MEXEU e que ficaram diferentes do que o
 * servidor diz AGORA. O rascunho da marca não é uma cópia do estado: é a lista
 * de toques. Quem ninguém tocou mostra e mantém o valor do servidor — inclusive
 * depois de uma releitura que o trouxe de volta de uma falha. Ninguém mais
 * viaja: um membro que a tela não mostrou não perde a marca por omissão (a
 * lição do #3935). Nada a mandar = `undefined`.
 */
/**
 * Tira dos toques só o que acabou de ser gravado com aquele valor: um
 * interruptor mexido ENQUANTO a gravação ia e voltava continua pendente.
 */
function semOsGravados(
  mexidas: Record<string, boolean>,
  gravados: ReadonlyArray<{ user_id: string; nao_avisar: boolean }>,
): Record<string, boolean> {
  const resto = { ...mexidas };
  for (const g of gravados) if (resto[g.user_id] === g.nao_avisar) delete resto[g.user_id];
  return resto;
}

function marcasQueMudaram(
  equipe: MembroDoAvisoNaTela[],
  mexidas: Record<string, boolean>,
): Array<{ user_id: string; nao_avisar: boolean }> | undefined {
  const mudaram = equipe
    .filter((m) => Object.prototype.hasOwnProperty.call(mexidas, m.user_id))
    .filter((m) => mexidas[m.user_id] !== (m.nao_avisar === true))
    .map((m) => ({ user_id: m.user_id, nao_avisar: mexidas[m.user_id] === true }));
  return mudaram.length > 0 ? mudaram : undefined;
}

/**
 * A pessoa mexeu em algo do formulário além da marca? Comparado com o rascunho
 * em que o formulário NASCEU, e não com o estado de agora: uma releitura que
 * trouxe o número novo de um colega não é edição desta pessoa — e mandar o
 * `PUT` por causa dela tocaria a revisão da configuração e regravaria o número
 * antigo. Sem configuração salva não há `PATCH`: o `PUT` é a primeira gravação.
 */
function soAMarcaMudou(rascunho: Rascunho, inicial: Rascunho, estado: EstadoDoAviso): boolean {
  if (!estado.config) return false;
  return JSON.stringify(rascunho) === JSON.stringify(inicial);
}

/**
 * O rascunho dos números da equipe: o que está GRAVADO, e não o que veio da
 * tela — quem não cadastrou aparece com campo vazio, e salvar sem digitar nada
 * não apaga o número de ninguém.
 */
function whatsappsDoRascunho(estado: EstadoDoAviso | undefined): Record<string, string> {
  const mapa: Record<string, string> = {};
  // `?? []`: um estado em cache de antes desta versão não tem `equipe`, e a tela
  // não pode quebrar por causa de um pacote de JS antigo no navegador de alguém.
  for (const membro of estado?.equipe ?? []) mapa[membro.user_id] = membro.whatsapp ?? "";
  return mapa;
}

/**
 * O QUE VAI PARA O BANCO sobre os números da equipe.
 *
 * Só quem a tela MOSTROU viaja. Quem está no rascunho e está sem número vai com
 * `null` — é a afirmação "esta pessoa não tem WhatsApp", e é como se apaga de
 * propósito o número que a pessoa viu e limpou.
 *
 * Membro que o rascunho não conhece sai SEM a chave `whatsapp`: o contrato do
 * banco lê chave ausente como "não fale deste número" e preserva o que está
 * gravado. Inventar `null` para quem não foi exibido é o defeito da #3935 —
 * "a tela não mostrou" não é "a pessoa apagou".
 */
function responsaveisDoRascunho(
  equipe: MembroDoAvisoNaTela[],
  whatsapps: Record<string, string>,
): Array<{ user_id: string; whatsapp?: string | null }> {
  return equipe
    .filter((membro) => Object.prototype.hasOwnProperty.call(whatsapps, membro.user_id))
    .map((membro) => {
      const bruto = (whatsapps[membro.user_id] ?? "").trim();
      return {
        user_id: membro.user_id,
        whatsapp: bruto === "" ? null : normalizarTelefoneDeAviso(bruto),
      };
    });
}

/**
 * O modelo que entra quando a pessoa troca de conexão: o único, se só há um —
 * escolher por ela o que não tem alternativa poupa um clique sem decidir nada.
 * Trocar de conexão sempre descarta o modelo anterior: ele é DAQUELA conexão.
 */
function modeloAoTrocarDeConexao(conexao: ConexaoParaAviso | undefined): string {
  if (!conexao || conexao.aceitaMensagemLivre) return "";
  const modelos = conexao.modelos ?? [];
  return modelos.length === 1 ? modelos[0]!.id : "";
}

export function AvisoNoWhatsApp() {
  const t = useT();
  const { data: estado, isLoading, error } = useAvisoDeCaso();

  if (isLoading) {
    return (
      <div className="flex flex-col gap-3">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (error || !estado) {
    return (
      <Card className="flex items-start gap-3 p-4">
        <WarningOctagon className="mt-0.5 h-5 w-5 shrink-0 text-destructive" weight="duotone" />
        <p className="text-sm">
          {t(
            "Não foi possível abrir esta tela agora. Atualize a página; se continuar, avise quem instalou o sistema.",
          )}
        </p>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <AlertasDoAviso avisos={estado.avisos} />

      {/* ⚠️ `key` e não `useEffect`: o formulário é CONTROLADO, e preenchê-lo de
          dentro de um efeito é `setState` em cascata (o ESLint do projeto acusa,
          com razão). Com a chave, ele nasce já preenchido a partir do servidor e
          RENASCE quando o servidor confirma uma gravação — que é exatamente
          quando o rascunho deve ser descartado. Enquanto ninguém salva, o que a
          pessoa está digitando não é atropelado por nenhuma re-consulta. */}
      <FormularioDoAviso key={estado.config?.atualizado_em ?? "sem-configuracao"} estado={estado} />

      {/* F1 da revisão: dizer quando o aviso sai e quando NÃO sai. Sem esta frase,
          a equipe conclui que o sistema parou de avisar quando o cliente responde
          — e passa a não confiar no que chega. Desde a migration 9240 há um aviso
          por resposta do cliente, e a fronteira vencida é o caso em que ele não sai. */}
      <p className="text-xs text-muted-foreground">
        {t(
          "O aviso sai quando o assistente abre o caso e sai de novo quando ele registra a resposta do cliente ao que a equipe perguntou. Se a conversa foi reaberta ou o próximo passo mudou nesse meio-tempo, esse segundo aviso não sai: o caso volta a esperar você e a cobrança segue pela Central de alertas.",
        )}
      </p>
      <p className="text-xs text-muted-foreground">
        {t(
          "Nas transferências para atendimento humano, só as conexões que aceitam texto livre fazem uma tentativa de aviso por episódio, sem resumo da conversa. Depois de retomar o atendimento automático, uma nova transferência pode gerar outro aviso. Consulte o resultado na Central de alertas e responda ao cliente pelo CRM.",
        )}
      </p>

      <EntregasDoAviso
        entregas={estado.entregas}
        laco={estado.laco}
        // O que está SALVO, não o rascunho: a lista fala de avisos que já saíram.
        algumMembroSemAviso={
          estado.config?.destino_modo === "responsavel" && estado.algum_membro_sem_aviso === true
        }
      />
    </div>
  );
}

/**
 * O formulário — montado só quando há estado, e reiniciado por `key` a cada
 * gravação confirmada. Ver o comentário na chave acima.
 */
function FormularioDoAviso({ estado }: { estado: EstadoDoAviso }) {
  const t = useT();
  const telefoneExemplo = useTelefoneExemplo();
  const noBrasil = perfilDoPais(usePaisDaOrgAtiva()).codigo === "BR";
  const salvar = useSalvarAvisoDeCaso();
  const salvarMarcas = useSalvarMarcasDoAviso();
  const testar = useTestarAvisoDeCaso();
  const remover = useRemoverAvisoDeCaso();

  const [rascunho, setRascunho] = useState<Rascunho>(() => rascunhoDoEstado(estado));
  /** O rascunho em que o formulário nasceu — a régua de "a pessoa editou?". */
  const [rascunhoInicial] = useState<Rascunho>(() => rascunhoDoEstado(estado));
  /** Os interruptores de "Não enviar aviso de caso" que a pessoa TOCOU (#4989). */
  const [marcasMexidas, setMarcasMexidas] = useState<Record<string, boolean>>({});
  /** A pergunta do número que já é cliente. `null` = não foi feita. */
  const [confirmarContato, setConfirmarContato] = useState<string | null>(null);
  /**
   * A confirmação da REMOÇÃO. Estado próprio, e não o `confirmarContato`: uma é
   * sobre um número que vai ENTRAR (e pode ser cancelada escolhendo outro), a
   * outra sobre a configuração que vai SAIR. Compartilhar as duas faria a
   * primeira pergunta reagir ao clique da segunda.
   */
  const [confirmarRemocao, setConfirmarRemocao] = useState(false);

  // A conexão SALVA fica na lista mesmo quando deixou de servir (o modelo dela
  // voltou para revisão): sem ela o seletor apareceria vazio com uma
  // configuração gravada, e o bloco do modelo não teria onde dizer o que falta.
  const salva = estado.config?.channel_session_id ?? null;
  const oferecidas = estado.conexoes.filter((c) => conexaoServeParaAviso(c) || c.id === salva);
  const telefoneOk = telefoneDeAvisoValido(rascunho.telefone);
  /**
   * Os números da equipe: vazio é ACEITO (a pessoa não cadastrou, e o elo cai
   * para o próximo); preenchido e incompleto NÃO é — salvar um número torto faria
   * o aviso falhar no transporte, longe daqui.
   */
  const numerosDaEquipeOk = Object.values(rascunho.whatsapps).every(
    (n) => n.trim() === "" || telefoneDeAvisoValido(n),
  );
  const equipe = estado.equipe ?? [];
  /**
   * A leitura dos números da equipe FALHOU: `equipe` está vazia por erro, não
   * por falta de gente (o servidor declara isso em `equipe_indisponivel`).
   *
   * Em `responsavel` o destino é o WhatsApp de cada pessoa — configurar isso
   * sem saber quem tem número é configurar às cegas. Aqui a tela diz o que
   * aconteceu e não deixa salvar; o que ela NÃO faz é mandar `null` no lugar
   * dos números que não conseguiu mostrar (#3935, falha aberta).
   */
  const equipeIndisponivel = estado.equipe_indisponivel === true;
  const salvarTravadoPelaEquipe = equipeIndisponivel && rascunho.destinoModo === "responsavel";
  /**
   * A marca "Não enviar aviso de caso" não pôde ser lida (#4989): os
   * interruptores travam e salvar não manda nada sobre ela. Mostrá-los
   * desligados deixaria alguém "desmarcar" quem nunca viu marcado.
   */
  const marcaIndisponivel = estado.nao_avisar_indisponivel === true;
  /** O que o interruptor mostra: o toque da pessoa, ou o que o servidor diz agora. */
  const semAvisoNaTela = (m: MembroDoAvisoNaTela) => marcasMexidas[m.user_id] ?? m.nao_avisar === true;
  const alguemSemAviso = equipe.some(semAvisoNaTela);
  const marcasParaSalvar = marcaIndisponivel ? undefined : marcasQueMudaram(equipe, marcasMexidas);
  const comNumero = equipe.filter((m) => (rascunho.whatsapps[m.user_id] ?? "").trim() !== "").length;
  const escolhida = oferecidas.find((c) => c.id === rascunho.canal);
  /** A conexão escolhida só manda modelo: o aviso precisa de um (migration 9094). */
  const precisaModelo = escolhida !== undefined && !escolhida.aceitaMensagemLivre;
  const modelosDaConexao = precisaModelo ? (escolhida.modelos ?? []) : [];
  const modeloEscolhido = modelosDaConexao.find((m) => m.id === rascunho.modelo);
  const modeloOk = !precisaModelo || modeloEscolhido !== undefined;
  const podeSalvar =
    rascunho.canal !== "" &&
    telefoneOk &&
    numerosDaEquipeOk &&
    modeloOk &&
    !salvarTravadoPelaEquipe &&
    !salvar.isPending &&
    !salvarMarcas.isPending;
  /**
   * O switch, e por que ele NÃO é `estado.pode_ligar` sozinho nem um `||` com o
   * rascunho.
   *
   * `pode_ligar` responde sobre o que está SALVO; o rascunho é o que a pessoa
   * está digitando agora, e ela precisa conseguir ligar junto com a primeira
   * gravação. Mas as duas condições não são alternativas: um `||` destravaria o
   * switch assim que houvesse conexão e número **mesmo sem endereço público** —
   * e aí o aviso nasceria ligado com um link que não abre nada, que é
   * exatamente o que o estado bloqueante existe para impedir.
   *
   * Então: o veto do servidor (endereço público) vale SEMPRE, e sobre ele o
   * rascunho precisa ter uma conexão que serve e um número completo.
   */
  const semEnderecoPublico = estado.avisos.some((a) => a.codigo === "sem_endereco_publico");
  const canalServe = escolhida !== undefined && modeloOk;
  const podeLigar = !semEnderecoPublico && canalServe && telefoneOk;
  const jaSalvo = Boolean(estado.config?.channel_session_id);

  async function enviar(confirma: boolean) {
    // Só a marca mudou (#4989): o `PATCH`, que não passa pelo RPC — passar por
    // ele tocaria a revisão da configuração e derrubaria os avisos de resposta
    // do cliente já enfileirados para outras pessoas.
    if (!confirma && marcasParaSalvar && soAMarcaMudou(rascunho, rascunhoInicial, estado)) {
      try {
        await salvarMarcas.mutateAsync({ nao_avisar: marcasParaSalvar });
        setMarcasMexidas((atual) => semOsGravados(atual, marcasParaSalvar));
        toast.success(t("Aviso salvo."));
      } catch (erro) {
        toast.error(
          erro instanceof ApiError
            ? erro.message
            : t("Não foi possível salvar o aviso. Tente de novo."),
        );
      }
      return;
    }
    try {
      await salvar.mutateAsync({
        channel_session_id: rascunho.canal,
        telefone: rascunho.telefone,
        rotulo: rascunho.rotulo.trim() === "" ? null : rascunho.rotulo.trim(),
        ligado: rascunho.ligado,
        resposta_whatsapp_habilitada: rascunho.respostaWhatsappHabilitada,
        destino_modo: rascunho.destinoModo,
        // Quem foi EXIBIDO, e só: membro fora do rascunho sai sem a chave
        // `whatsapp` (o banco não mexe), e quem foi exibido e está vazio vai com
        // `null` — "apague o meu" continua sendo um gesto explícito (#3935).
        responsaveis: responsaveisDoRascunho(equipe, rascunho.whatsapps),
        // Só quem a pessoa mexeu (#4989); nada quando a marca não pôde ser lida.
        nao_avisar: marcasParaSalvar,
        // Sempre enviado, inclusive `null`: é o que tira o modelo de uma conexão
        // antiga quando a pessoa troca para uma de texto livre.
        modelo_id: precisaModelo ? rascunho.modelo : null,
        ...(confirma ? { confirma_contato: true } : {}),
      });
      setConfirmarContato(null);
      if (marcasParaSalvar) setMarcasMexidas((atual) => semOsGravados(atual, marcasParaSalvar));
      toast.success(t("Aviso salvo."));
    } catch (erro) {
      if (erro instanceof ApiError && erro.code === "aviso_numero_de_cliente") {
        setConfirmarContato(erro.message);
        return;
      }
      toast.error(
        erro instanceof ApiError
          ? erro.message
          : t("Não foi possível salvar o aviso. Tente de novo."),
      );
    }
  }

  async function mandarTeste() {
    try {
      const r = await testar.mutateAsync();
      if (r.enviado) {
        toast.success(t("Aviso de teste enviado. Confira o WhatsApp desse número."));
        return;
      }
      const codigo = r.codigo;
      const frase =
        codigo && codigo in FRASE_EXTRA_DO_TESTE
          ? FRASE_EXTRA_DO_TESTE[codigo as keyof typeof FRASE_EXTRA_DO_TESTE]
          : codigo && codigo in FRASE_DO_ERRO_DO_AVISO
            ? FRASE_DO_ERRO_DO_AVISO[codigo as keyof typeof FRASE_DO_ERRO_DO_AVISO]
            : null;
      toast.error(frase ? t(frase) : t("O aviso de teste não saiu."));
    } catch (erro) {
      toast.error(
        erro instanceof ApiError ? erro.message : t("Não foi possível mandar o teste agora."),
      );
    }
  }

  async function removerDestinatario() {
    try {
      await remover.mutateAsync();
      setConfirmarRemocao(false);
      toast.success(t("Destinatário removido."));
    } catch (erro) {
      toast.error(
        erro instanceof ApiError
          ? erro.message
          : t("Não foi possível remover o destinatário. Tente de novo."),
      );
    }
  }

  return (
    <Card className="flex flex-col gap-4 p-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="conexao">{t("Conexão que envia os avisos")}</Label>
        <Select
          value={rascunho.canal}
          onValueChange={(v) =>
            setRascunho((r) => ({
              ...r,
              canal: v,
              modelo: modeloAoTrocarDeConexao(oferecidas.find((c) => c.id === v)),
            }))
          }
          disabled={oferecidas.length === 0}
        >
          <SelectTrigger id="conexao" className="w-full sm:w-96">
            <SelectValue placeholder={t("Escolha um número conectado")} />
          </SelectTrigger>
          <SelectContent>
            {oferecidas.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.aceitaMensagemLivre ? c.nome : `${c.nome} · ${t("só modelo aprovado")}`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          {t(
            "Aparecem aqui os números que mandam mensagem a qualquer hora e os números oficiais que já têm um modelo aprovado com uma variável.",
          )}
        </p>
      </div>

      {precisaModelo ? (
        <div className="flex flex-col gap-1.5" data-testid="bloco-do-modelo">
          <p className="text-sm font-medium">
            {t(
              "O modelo leva os avisos de casos, o teste e as automações com a ação \"Mensagem para a equipe\". Esta conexão não envia avisos de transferência para atendimento humano.",
            )}
          </p>
          <Label htmlFor="modelo">{t("Modelo aprovado que leva o aviso")}</Label>
          <Select
            value={rascunho.modelo}
            onValueChange={(v) => setRascunho((r) => ({ ...r, modelo: v }))}
          >
            <SelectTrigger id="modelo" className="w-full sm:w-96">
              <SelectValue placeholder={t("Escolha um modelo aprovado")} />
            </SelectTrigger>
            <SelectContent>
              {modelosDaConexao.map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {`${m.nome} · ${m.idioma}`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {modelosDaConexao.length === 0 ? (
            <p className="text-xs text-destructive" data-testid="conexao-sem-modelo">
              {t(
                "Esta conexão não tem nenhum modelo aprovado com uma variável. Crie um na aba de modelos do número, em Conexões, ou escolha outra conexão.",
              )}
            </p>
          ) : null}
          {modeloEscolhido ? (
            <p
              className="whitespace-pre-line rounded-md border bg-muted/40 p-2 text-xs"
              data-testid="previa-do-modelo"
            >
              {modeloEscolhido.corpo}
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground">
            {t(
              "Fora das 24 horas este número só manda modelo aprovado. O aviso vai dentro dele, numa linha só, no lugar da variável. Cada aviso é uma mensagem cobrada pela plataforma do número oficial.",
            )}
          </p>
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="telefone">{t("Número que recebe os avisos")}</Label>
        <Input
          id="telefone"
          inputMode="tel"
          className="w-full sm:w-72"
          placeholder={telefoneExemplo}
          value={rascunho.telefone}
          onChange={(e) =>
            setRascunho((r) => ({ ...r, telefone: normalizarTelefoneDeAviso(e.target.value) }))
          }
          aria-invalid={rascunho.telefone !== "" && !telefoneOk}
        />
        <p className="text-xs text-muted-foreground">
          {/* A explicação brasileira fica para o Brasil; fora dele, o exemplo do país da organização. */}
          {noBrasil
            ? t("Comece pelo código do país. Um celular do Brasil fica assim: +55, DDD e o número.")
            : t("Comece pelo código do país, por exemplo {exemplo}.").replace("{exemplo}", () => telefoneExemplo)}
        </p>
        {rascunho.telefone !== "" && !telefoneOk ? (
          <p className="text-xs text-destructive" data-testid="telefone-invalido">
            {t("Esse número ainda não está completo.")}
          </p>
        ) : null}
      </div>

      {/* ── PARA QUEM VAI O AVISO (#3803) ────────────────────────────────
          O modo vem ANTES do switch porque ele muda o significado do número
          acima: em `fixo` ele é o destinatário; em `responsavel` ele é o último
          recurso. Ler o número sem saber disso é ler a tela errado. */}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="destino-modo">{t("Quem recebe os avisos")}</Label>
        <Select
          value={rascunho.destinoModo}
          onValueChange={(v) =>
            setRascunho((r) => ({ ...r, destinoModo: v as Rascunho["destinoModo"] }))
          }
        >
          <SelectTrigger id="destino-modo" className="w-full sm:w-96">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="fixo">{t("Sempre o número da empresa")}</SelectItem>
            <SelectItem value="responsavel">{t("Quem está com o atendimento")}</SelectItem>
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          {rascunho.destinoModo === "responsavel"
            ? t(
                "O aviso vai para quem está com a conversa; se essa pessoa não tiver WhatsApp cadastrado, para quem é dono do negócio; depois, para o dono da carteira do contato. Se ninguém tiver, vai para o número acima. Se nessa ordem a vez chegar a alguém com \"Não enviar aviso de caso\" ligado — mesmo depois de pular quem não tem número —, o aviso do caso não sai para ninguém, nem para o número acima.",
              )
            : t("Todo aviso vai para o número acima, como sempre foi.")}
        </p>
        {rascunho.destinoModo === "responsavel" ? (
          <p className="text-xs text-muted-foreground">
            {t(
              "O aviso de proposta vai para o responsável pelo negócio dela. Sem responsável, ou sem WhatsApp cadastrado, vai para o número acima.",
            )}
          </p>
        ) : null}
      </div>

      {rascunho.destinoModo === "responsavel" ? (
        <div className="flex flex-col gap-2 rounded-lg border p-3" data-testid="whatsapp-da-equipe">
          <p className="text-sm font-medium">{t("WhatsApp de cada pessoa da equipe")}</p>
          <p className="text-xs text-muted-foreground">
            {t(
              "É este número que recebe o aviso quando a pessoa é a responsável. Sem número, ela é pulada e o aviso segue para o próximo da ordem. Com \"Não enviar aviso de caso\" ligado, o aviso do caso para nela e não sai.",
            )}
          </p>
          <p
            className="text-xs text-muted-foreground"
            data-testid="membro-que-tambem-e-cliente"
          >
            {t(
              "A pessoa pode ser cliente da própria empresa — a equipe que viaja pela própria agência, por exemplo. Nesse caso o número ainda recebe o aviso e continua entrando no CRM: diferente de um número interno, que deixa de virar atendimento.",
            )}
          </p>
          {marcaIndisponivel && !equipeIndisponivel ? (
            <p className="text-xs text-destructive" data-testid="nao-avisar-indisponivel">
              {t(
                "Não foi possível ler quem está com \"Não enviar aviso de caso\" ligado. Atualize a página para mudar essa opção; salvar agora não mexe nela.",
              )}
            </p>
          ) : null}
          {equipeIndisponivel ? (
            <p className="text-xs text-destructive" data-testid="equipe-indisponivel">
              {t(
                "Não foi possível ler os números da equipe agora. Atualize a página antes de salvar: sem eles a tela não sabe para quem os avisos vão.",
              )}
            </p>
          ) : equipe.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t("Ainda não há outras pessoas nesta organização.")}
            </p>
          ) : (
            equipe.map((membro) => {
              const valor = rascunho.whatsapps[membro.user_id] ?? "";
              const ok = valor.trim() === "" || telefoneDeAvisoValido(valor);
              const semAviso = semAvisoNaTela(membro);
              const nome = membro.nome ?? t("Sem nome");
              return (
                <div key={membro.user_id} className="flex flex-col gap-1">
                  <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
                    <span className="w-full truncate text-sm sm:w-44">
                      {nome}
                    </span>
                    <Input
                      inputMode="tel"
                      className="w-full sm:w-64"
                      placeholder={telefoneExemplo}
                      value={valor}
                      onChange={(e) =>
                        setRascunho((r) => ({
                          ...r,
                          whatsapps: {
                            ...r.whatsapps,
                            [membro.user_id]: normalizarTelefoneDeAviso(e.target.value),
                          },
                        }))
                      }
                      aria-invalid={!ok}
                      aria-label={membro.nome ?? membro.user_id}
                    />
                    {/* "Não enviar aviso de caso" (#4989). O número NÃO é travado nem
                        riscado: ele continua valendo para o aviso de proposta, e
                        desligar a marca o traz de volta como estava. */}
                    <label className="flex items-center gap-2 text-xs">
                      <Switch
                        checked={semAviso}
                        disabled={marcaIndisponivel || salvar.isPending || salvarMarcas.isPending}
                        onCheckedChange={(v) =>
                          setMarcasMexidas((atual) => ({ ...atual, [membro.user_id]: v }))
                        }
                        aria-label={`${t("Não enviar aviso de caso")}: ${nome}`}
                      />
                      {t("Não enviar aviso de caso")}
                    </label>
                    {ok ? null : (
                      <span className="text-xs text-destructive">
                        {t("Esse número ainda não está completo.")}
                      </span>
                    )}
                  </div>
                  {semAviso ? (
                    <p className="text-xs text-muted-foreground sm:pl-[11.75rem]">
                      {t("Os casos desta pessoa não geram aviso no WhatsApp. Continuam no painel Casos.")}
                    </p>
                  ) : null}
                </div>
              );
            })
          )}
          {comNumero === 0 ? (
            <p className="text-xs text-muted-foreground">
              {alguemSemAviso || marcaIndisponivel || estado.algum_membro_sem_aviso === true
                ? t(
                    "Ninguém da equipe tem WhatsApp cadastrado: os avisos vão continuar saindo para o número acima, menos os casos de quem está com \"Não enviar aviso de caso\" ligado.",
                  )
                : t(
                    "Ninguém da equipe tem WhatsApp cadastrado: os avisos vão continuar saindo para o número acima.",
                  )}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="flex items-start gap-3 rounded-lg border p-3">
        <Switch
          id="resposta-whatsapp-habilitada"
          checked={rascunho.respostaWhatsappHabilitada}
          disabled={!jaSalvo || salvar.isPending}
          onCheckedChange={(v) => setRascunho((r) => ({ ...r, respostaWhatsappHabilitada: v }))}
          aria-label={t("Responder casos por este WhatsApp")}
        />
        <div className="space-y-1">
          <Label htmlFor="resposta-whatsapp-habilitada" className="text-sm font-medium">
            {t("Responder casos por este WhatsApp")}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t("Permite usar RESPONDER ou PERGUNTAR no número que recebe os avisos. Desligado por padrão.")}
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="rotulo">{t("Como chamar esse número (opcional)")}</Label>
        <Input
          id="rotulo"
          className="w-full sm:w-72"
          maxLength={60}
          placeholder={t("Plantão da Ana")}
          value={rascunho.rotulo}
          onChange={(e) => setRascunho((r) => ({ ...r, rotulo: e.target.value }))}
        />
      </div>

      <div className="flex items-start gap-3 rounded-lg border p-3">
        <Switch
          id="ligado"
          checked={rascunho.ligado}
          disabled={!podeLigar}
          onCheckedChange={(v) => setRascunho((r) => ({ ...r, ligado: v }))}
          aria-label={t("Receber avisos no WhatsApp")}
        />
        <div className="space-y-1">
          <Label htmlFor="ligado" className="text-sm font-medium">
            {t("Receber avisos no WhatsApp")}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t(
              "Os avisos podem sair fora do horário comercial e respeitam a conexão e os limites de envio do número.",
            )}
          </p>
        </div>
      </div>

      {confirmarContato ? (
        <div
          className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3"
          data-testid="confirmar-numero-de-cliente"
        >
          <p className="text-sm font-medium">{confirmarContato}</p>
          <p className="text-xs text-muted-foreground">
            {t(
              "Esse número passa a ser só da equipe: o que ele mandar deixa de virar atendimento.",
            )}
          </p>
          <div className="flex gap-2">
            <Button variant="destructive" size="sm" onClick={() => void enviar(true)}>
              {t("Usar mesmo assim")}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirmarContato(null)}>
              {t("Escolher outro número")}
            </Button>
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => void enviar(false)} disabled={!podeSalvar}>
          {salvar.isPending ? t("Salvando…") : t("Salvar")}
        </Button>
        <Button
          variant="outline"
          onClick={() => void mandarTeste()}
          disabled={!jaSalvo || testar.isPending}
        >
          <PaperPlaneTilt className="mr-2 h-4 w-4" />
          {testar.isPending ? t("Enviando…") : t("Enviar aviso de teste")}
        </Button>
        {testar.data?.enviado ? (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <CheckCircle className="h-4 w-4" weight="duotone" />
            {t("Enviado para")} {testar.data.destinoMascarado}
          </span>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">
        {t(
          "O teste manda uma mensagem de verdade e conta no limite diário desse número. Salve antes de testar.",
        )}
      </p>

      {/* ── A REMOÇÃO DO DESTINATÁRIO (issue #3338) ────────────────────────
          No FIM do cartão, e não ao lado de Salvar: uma ação que apaga a
          configuração não pode ficar a um clique de distância de quem só queria
          salvar. Só aparece com configuração SALVA — antes disso não há
          destinatário para remover, e um botão que não faz nada ensina a não
          confiar nos botões. */}
      {jaSalvo ? (
        confirmarRemocao ? (
          <div
            className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3"
            data-testid="confirmar-remocao"
          >
            <p className="text-sm font-medium">{t("Remover o destinatário dos avisos?")}</p>
            <p className="text-xs text-muted-foreground">
              {t(
                "A configuração de avisos é apagada e este número volta a ser um número comum: o que ele mandar passa a virar atendimento no Inbox. O histórico de entregas desta tela continua aqui.",
              )}
            </p>
            <p className="text-xs text-muted-foreground">
              {t(
                "Também param de sair, até você cadastrar um número de novo: os avisos de transferência para atendimento humano, os avisos da Agenda que usam o mesmo número dos casos e as automações com a ação \"Mensagem para a equipe\".",
              )}
            </p>
            <div className="flex gap-2">
              <Button
                variant="destructive"
                size="sm"
                onClick={() => void removerDestinatario()}
                disabled={remover.isPending}
              >
                {remover.isPending ? t("Removendo…") : t("Remover destinatário")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setConfirmarRemocao(false)}
                disabled={remover.isPending}
              >
                {t("Manter")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            <Button
              variant="outline"
              size="sm"
              className="self-start"
              onClick={() => setConfirmarRemocao(true)}
            >
              {t("Remover destinatário")}
            </Button>
            <p className="text-xs text-muted-foreground">
              {t(
                "Diferente de desligar os avisos: aqui o número sai da configuração e volta a entrar no Inbox.",
              )}
            </p>
          </div>
        )
      ) : null}
    </Card>
  );
}
