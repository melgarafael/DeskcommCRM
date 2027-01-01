import type { ClasseDeEfeito } from "../contratos";
import type { CtxOperacao, EfeitoPrevisto, Impedimento } from "./tipos";

const VARIAVEL = /\{\{[^{}]*\}\}/g;
const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;
const EMAIL = /[\p{L}\p{N}_.%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/giu;
/** Com `https://` ou sem ele, quando o domínio tem um final conhecido e um caminho. */
const ENDERECO = /(?:(?:https?|whatsapp):\/\/|mailto:|www\.)[\p{L}\p{N}_.:@%-]*(?:[/?#]\S*)?|(?<![\p{L}\p{N}_.-]|[\p{L}\p{N}_.%+-]@)(?:[\p{L}\p{N}-]+\.)+(?:com|net|org|app|br|io|me|link|site|store|shop|online|co|ly|gl|ai|info)\.*(?::\d*)?[/?]\S*/giu;
/** Nestes endereços o número do caminho é o próprio destino. Ponto no fim do nome e porta não mudam o endereço. */
const CONVERSA = /(?<![\w.-])(?:(?:www\.)?wa\.me|(?:(?:api|web|www|m)\.)?whatsapp\.com|t\.me(?=\.*(?::\d*)?\/+\+))\.*(?::\d*)?(\/.*)/i;
/** Só nestes o parâmetro de texto é uma mensagem pronta. Em outro endereço ele pode ser uma busca. */
const LEVA_MENSAGEM = /(?<![\w.-])(?:whatsapp:|mailto:|(?:(?:www\.)?wa\.me|(?:(?:api|web|www|m)\.)?whatsapp\.com|t\.me)\.*(?:[:/?]|$))/i;
/** Produto, convite e código de mensagem têm número próprio. */
const OUTRO_NUMERO_DA_CONVERSA = /\/(?:p|product|message|qr|channel|invite)\/[^/]*/gi;
const NUMERO_NO_CAMINHO = /\/[+(]*(\d[\d.()-]{6,18}\d)/g;
/** O nome fala do telefone de alguém. `smartphone` e `categoria_celular` são outra coisa. */
const PALAVRA_DE_TELEFONE = /^(?:(?:tele|cell|customer)?phone(?:number|no)?|telefones?|celular|whats(?:app)?(?:number)?|tel|cel|fone|sms|wpp|zap|mobile)$/i;
const OUTRA_COISA = /^(?:categoria|category|campanha|campaign|id|modelo|model|produto|product|utm|sku|code|codigo|version|versao|source|ad|capa)$/i;
const ehTelefone = (nome: string) => {
  const partes = nome.replace(/(?<=\p{Ll})(?=\p{Lu})/gu, "_").replace(/\d+$/, "").split(/[_.-]/);
  return partes.some((x) => PALAVRA_DE_TELEFONE.test(x)) && !partes.some((x) => OUTRA_COISA.test(x));
};
const PARAMETRO_DE_TEXTO = /^(?:text|texto|body|message|mensagem|msg)$/i;
const NUMERO_DO_PARAMETRO = /\d[\d\s().-]{6,18}\d/;
const LINK_DE_TELEFONE = /(?<!\w)(?:tel|sms|callto):\+?(\d[\d.()-]{6,18}\d)/gi;

/** Preço, data, CNPJ, CEP e 0800 não têm estas formas. */
const DEPOIS = String.raw`(?![\p{L}\p{N}_]|\/\d{4}-\d\d(?!\d)|[.,-]\d)`;
const ANTES = String.raw`(?<![\p{L}\p{N}_+]|\d[.,/-])`;
const COM_PAIS_OU_PARENTESES = [
  /(?<![\p{L}\p{N}_+])\+\d[\d\s().-]{7,18}\d(?![\p{L}\p{N}_])/gu,
  new RegExp(String.raw`${ANTES}(?:55[\s.-]?)?0?\(0?[1-9][1-9]\)[\s.-]{0,3}(?:9[\s.-]?)?\d{4}[\s.-]?\d{4}${DEPOIS}`, "gu"),
];
const CELULAR = new RegExp(String.raw`${ANTES}(?:55[\s.-]?)?(?:0?[1-9][1-9][\s.-]{0,3})?9[\s.-]?\d{4}[\s.-]?\d{4}${DEPOIS}`, "gu");
const FIXO = new RegExp(String.raw`${ANTES}(?:(?:55[\s.-]?)?0?[1-9][1-9][\s.-]{0,3}\d{4}[\s.-]?|[2-5]\d{3}-)\d{4}${DEPOIS}`, "gu");
/** Com DDD e separador, já não é um código. */
const INTEIRO = /^(?:55[\s.-]?)?0?\d\d[\s.-]/;
const MEDIDA = /^\s*(?:m2?|metros?|km|cm|kg|hectares?|litros?)(?!\p{L})/iu;
const COM_DDD_E_HIFEN = /\d\d[\s.-]{1,3}[2-5]\d{3}-\d{4}$/;
/** Um número colado no outro por vírgula ou barra. CNPJ não é isso. */
const LISTA = /(?<=\d{4})[,;/](?!\d{4}-\d\d(?!\d))(?=\+?\(?\d\d[\d)\s.-]{6})/g;
const MILHARES = /^\+\d{1,3}(?:\.\d{3})+$/;

/** O que vem logo antes do número diz o que ele é. */
const DINHEIRO = /(?:R\$|US\$|€)\s*$/;
/** `987654321` ou a faixa `2500-3000`. Com DDD ou separado como telefone, já não é valor. */
const ehValor = (n: string) => {
  const [de, ate] = n.split("-");
  return /^\d{1,9}$/.test(n) || (/^\d{4}-\d{4}$/.test(n) && Number(de) < Number(ate));
};
/** O nome de uma coisa que tem número próprio. Também é o que se pede por telefone: "faça sua reserva no…". */
const ITEM = /^(?:c[óo]d|produtos?|it(?:em|ens)|im[óo]ve(?:l|is)|an[úu]ncios?|reserva|chamados?|tickets?|ordem|ordens|os|senhas?|cupom|cupons)$/iu;
const CODIGO = new RegExp(String.raw`(?<!\p{L})(?:pedidos?|protocolos?|registros?|c[óo]digos?|turmas?|matr[íi]culas?|processos?|contratos?|lotes?|notas?|nf|ref(?:er[êe]ncia)?|sku|cpf|cnpj|cep|rg|s[ée]rie|or[çc]amentos?|boletos?|id|prontu[áa]rios?|carteirinhas?|guias?|rastreio|rastreamento|contas?|ap[óo]lices?|crm|cro|creci|${ITEM.source.slice(1, -1)})(?!\p{L})`, "giu");
const E_CONTATO = /(?<!\p{L})(?:lig(?:ue|ar|a|o|uei|ação)|telefon\p{L}*|tel|fones?|celular|cel|whats?(?:app)?|wpp|zap|contatos?|cham(?:e|ar|a|ou)|fal(?:e|ar|a|ou)|escrev(?:a|er)|mand(?:e|ar|a)|disqu\p{L}*|sms|phone)(?!\p{L})[^.!?\n]{0,30}$/iu;
/** "2024-2025" e "1400-1800" são anos e horas. */
const ANOS_OU_HORAS = /(?:(?:19|20)\d\d[\s.-](?:19|20)\d\d|(?:[01]\d|2[0-3])[0-5]\d[\s.-](?:[01]\d|2[0-3])[0-5]\d)$/;

/** "Protocolo de atendimento 98765 4321": até duas palavras depois da que indica código, na mesma frase. */
function ehCodigo(antes: string, numero: string): boolean {
  // "os" é artigo. A ordem de serviço é "OS", e "ligue para OS" não fala dela.
  const palavra = [...antes.matchAll(CODIGO)].findLast((x) => x[0].toLowerCase() !== "os" || (x[0] === "OS" && !E_CONTATO.test(antes)));
  if (!palavra) return false;
  // "Chame no zap e faça sua reserva 988887777": o que se pede é o contato. "Ligue e diga o protocolo 987654321", não.
  if (E_CONTATO.test(antes) && (ITEM.test(palavra[0]) || /\D/.test(numero))) return false;
  const resto = antes.slice(palavra.index + palavra[0].length);
  // "Reserva pelo 98888-7777" diz por onde pedir, e não o número da reserva.
  if (/(?<!\p{L})(?:pel[oa]|via)\s*$/iu.test(resto)) return false;
  if (ITEM.test(palavra[0]) && /(?<!\p{L})n[oa]\s*$/iu.test(resto) && /\D/.test(numero)) return false;
  const meio = resto
    .replace(/^\s*\(\s*$/, "")
    .replace(/(?<!\p{L})n[o°]?\.?[\s:]*$/iu, "")
    // "Protocolos 1234 e 5678": o outro número da lista é o mesmo assunto.
    .replace(/^[\s:#.-]*(?:\d[\d\s.-]*(?:[,/]|\s(?:e|ou)\s)\s*)+/iu, "");
  const nomeia = /:\s*\p{L}/u.test(meio) || /[\d,;!?()\n]|\.\s*\p{L}/u.test(meio);
  return !nomeia && !E_CONTATO.test(meio) && (meio.match(/\p{L}{3,}/gu) ?? []).length <= 2;
}

const soDigitos = (texto: string) => texto.replace(/\D/g, "");
/** `%40` e `%2B` dizem o mesmo que `@` e `+`. Escrito errado, fica como está. */
const decodificar = (texto: string) => texto.replace(/(?:%[0-9a-f]{2})+/gi, (x) => {
  try {
    return decodeURIComponent(x);
  } catch {
    return x;
  }
});
/** Até não haver mais o que abrir: `%2540` também vira `@`. `%252525…` se abre de uma vez, e cada volta encurta o texto. */
const abrirTudo = (texto: string): string => {
  for (let antes = ""; antes !== texto; ) {
    antes = texto;
    texto = decodificar(texto.replace(/%(?:25)+(?=[0-9a-f]{2})/gi, "%"));
  }
  return texto;
};
/** O texto sem enfeite: negrito, aspas, marcação de link, letras e traços de outro tipo. */
const limpar = (texto: string) =>
  texto.replace(VARIAVEL, " ").replace(UUID, " ")
    .normalize("NFKC")
    // O caractere invisível some entre dois números, e separa uma letra do número.
    .replace(/(?<=\p{L})\p{Cf}+(?=\d)/gu, " ")
    .replace(/[\p{Cf}\u{FE0F}\u{20E3}\\]/gu, "")
    .replace(/\p{Pd}/gu, "-")
    .replace(/[*~`"'“”‘’«»<>[\]{}|]|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}_])/gu, " ")
    // "11 - 98888 - 7777": entre dois números, vários separadores valem um.
    .replace(/(?<=(?<!\d)[2-5]\d{3})[ \t]*-[ \t]*(?=\d{4}(?!\d))/g, "-")
    .replace(/(?<=\d)[ \t.-]{2,}(?=\d)/g, " ");

export interface ContatosNoTexto {
  /** Telefone ou e-mail, sem dúvida. */
  certos: string[];
  /** Número com cara de telefone que também pode ser um código: quem aprova é que sabe. */
  duvidosos: string[];
}

/** Um link dentro de outro vem codificado de novo: até aqui se abre um dentro do outro. */
const NIVEIS = 4;

function contatosDe(texto: string): ContatosNoTexto {
  const certos: string[] = [];
  const duvidosos: string[] = [];
  /** O telefone inteiro, ou pedido como contato, é certo em qualquer lugar. O número solto vai para `solto`. */
  const ler = (cru: string, solto: string[], nivel: number): void => {
    const trecho = limpar(cru).replace(ENDERECO, (endereco) => lerEndereco(endereco, nivel));
    const aberto = decodificar(trecho);
    if (aberto !== trecho && nivel > 0) return ler(aberto, solto, nivel - 1);
    for (const [, numero] of trecho.matchAll(LINK_DE_TELEFONE)) certos.push(numero!);
    let resto = trecho.replace(EMAIL, (email) => (certos.push(email), "x")).replace(LISTA, ", ");
    for (const forma of COM_PAIS_OU_PARENTESES) resto = resto.replace(forma, (n, onde: number) => {
      const milhares = MILHARES.test(n);
      const digitos = soDigitos(n).length;
      const pedeContato = E_CONTATO.test(resto.slice(0, onde));
      // "+100.000.000 de vendas" é uma conta. Com dez dígitos ou mais, também pode ser um telefone de fora.
      if (milhares && !pedeContato && digitos < 10) return n;
      (milhares && !(pedeContato && digitos > 10) ? duvidosos : certos).push(n);
      return " ";
    });
    resto = resto.replace(CELULAR, (n, onde: number) => {
      const antes = resto.slice(0, onde);
      const dinheiro = DINHEIRO.test(antes);
      if (dinheiro && ehValor(n)) return n;
      const pedeContato = E_CONTATO.test(antes);
      const duvida = (dinheiro && !/\D/.test(n)) || (!pedeContato && !INTEIRO.test(n) && MEDIDA.test(resto.slice(onde + n.length)))
        || (!INTEIRO.test(n) && ((/(?:#|\p{L}-)$/u.test(antes) && !pedeContato) || ehCodigo(antes, n)));
      (duvida ? duvidosos : INTEIRO.test(n) || pedeContato ? certos : solto).push(n);
      return " ";
    });
    for (const { 0: n, index } of resto.matchAll(FIXO)) {
      const antes = resto.slice(0, index);
      if (DINHEIRO.test(antes) && ehValor(n)) continue;
      const pedeContato = E_CONTATO.test(antes);
      if (ANOS_OU_HORAS.test(n)) {
        if (pedeContato) duvidosos.push(n);
        continue;
      }
      const certo = COM_DDD_E_HIFEN.test(n)
        ? pedeContato || !MEDIDA.test(resto.slice(index + n.length))
        : pedeContato && soDigitos(n).length > 8 && !ehCodigo(antes, n);
      (certo ? certos : duvidosos).push(n);
    }
  };
  // O caminho de um endereço comum não é contato de ninguém: `https://exemplo.com/agenda/5511…`.
  const lerEndereco = (endereco: string, nivel: number): string => {
    // As partes se separam antes de abrir a codificação: `%3F` e `%26` são letras da mensagem.
    const [inicio, ...partes] = endereco.split(/(?=[?&#;])/);
    const base = abrirTudo(inicio!);
    if (/[?&#;]/.test(base) && nivel > 0) return lerEndereco(base.replace(/\s/g, "%20") + endereco.slice(inicio!.length), nivel - 1);
    certos.push(...(base.match(EMAIL) ?? []));
    const caminho = CONVERSA.exec(base)?.[1]?.replace(OUTRO_NUMERO_DA_CONVERSA, "") ?? "";
    certos.push(...[...caminho.matchAll(NUMERO_NO_CAMINHO)].map((x) => x[1]!));
    // O que vem depois de um espaço já não é caminho.
    ler(/\s.*/s.exec(base)?.[0] ?? "", certos, nivel - 1);
    const mensagem = LEVA_MENSAGEM.test(endereco);
    let nome = "";
    let ehMensagem = false;
    for (const parte of partes) {
      const parametro = parte.slice(1);
      // Sem nome, ou depois de outro `?`, é a continuação da mensagem: "Tudo bem? Ligue…".
      const igual = ehMensagem && parte[0] === "?" ? -1 : parametro.indexOf("=");
      if (igual >= 0) {
        nome = abrirTudo(parametro.slice(0, igual));
        // "?text=Oi?11988887777=ok": o que parece nome ainda é a mensagem.
        ler(nome, ehMensagem ? certos : duvidosos, nivel - 1);
      }
      ehMensagem = mensagem && PARAMETRO_DE_TEXTO.test(nome);
      // O `+` é um espaço, menos onde só pode ser o do país: no começo ou depois de outro espaço.
      let valor = decodificar(parametro.slice(igual + 1).replace(ehMensagem ? /(?<!^|%20)\+/g : /(?<=\w)(?<!%20)\+/g, " "));
      // O parâmetro que é um endereço vai até o fim: os espaços são dele.
      if (!ehMensagem && valor.search(ENDERECO) === 0) valor = valor.replace(/\s/g, "%20");
      if (ehTelefone(nome)) certos.push(...(NUMERO_DO_PARAMETRO.exec(valor) ?? []));
      // Fora do telefone e da mensagem, o número pode ser o do produto ou o do anúncio.
      ler(valor, ehMensagem ? certos : duvidosos, nivel - 1);
    }
    return " ";
  };
  ler(texto, certos, NIVEIS);
  return { certos, duvidosos };
}

/** Os telefones e e-mails que estão no texto novo e em nenhum dos conhecidos. */
export function contatosNovos(texto: string, conhecidos: string): ContatosNoTexto {
  const { certos, duvidosos } = contatosDe(texto);
  // O mesmo número se escreve com ou sem país, DDD e pontuação: vale o final.
  const jaTem = decodificar(decodificar(limpar(conhecidos)));
  const emails = new Set([...(jaTem.match(EMAIL) ?? []), ...contatosDe(conhecidos).certos].map((c) => c.toLowerCase()));
  const numeros = limpar(jaTem).replace(/(?<=\d)[\s().+-]{1,3}(?=\d)/g, "");
  const novos = (lista: string[]) =>
    [...new Set(lista.map((c) => c.trim()))].filter((c) => (c.includes("@") ? !emails.has(c.toLowerCase()) : !numeros.includes(soDigitos(c).slice(-8))));
  return { certos: novos(certos), duvidosos: novos(duvidosos) };
}

/** Tudo o que é texto dentro de um valor (o desenho de uma sequência, por exemplo). */
export const textosDe = (valor: unknown): string =>
  typeof valor === "string" ? valor
  : valor && typeof valor === "object" ? Object.values(valor).map(textosDe).filter(Boolean).join("\n")
  : "";

/**
 * O texto que todo cliente vai ler, ou que orienta a IA, não leva o contato de um deles. O que já estava escrito e o
 * contato da própria empresa seguem valendo. Na dúvida, a proposta segue e avisa quem aprova.
 */
export async function conferirContato(
  ctx: CtxOperacao, texto: string, jaEscrito: string, onde: string, classe: ClasseDeEfeito = "muda_atendimento_da_ia",
): Promise<{ impedimentos: Impedimento[]; avisos: EfeitoPrevisto[] }> {
  const semDados = contatosNovos(texto, jaEscrito);
  if (semDados.certos.length + semDados.duvidosos.length === 0) return { impedimentos: [], avisos: [] };
  const lidos = await Promise.all([
    ctx.admin.from("organizations").select("dpo_email, settings").eq("id", ctx.orgId),
    ctx.admin.from("channel_sessions").select("phone_number").eq("organization_id", ctx.orgId),
    ctx.admin.from("org_memory_entries").select("title, body").eq("organization_id", ctx.orgId).eq("status", "active"),
    ctx.admin.from("ai_agent_versions").select("system_prompt").eq("organization_id", ctx.orgId).eq("status", "published"),
  ]);
  const erro = lidos.find((r) => r.error)?.error;
  if (erro) throw new Error(`dados da empresa: ${erro.message}`);
  const { certos, duvidosos } = contatosNovos(texto, `${jaEscrito}\n${textosDe(lidos.map((r) => r.data))}`);
  return {
    // O valor não volta no detalhe: ele iria para o registro da tarefa.
    impedimentos: certos.length > 0
      ? [{ codigo: "dado_de_contato", onde, detalhe: "Tire o telefone ou o e-mail: só vale o contato da própria empresa que já está no CRM." }]
      : [],
    avisos: duvidosos.length > 0 ? [{ classe, codigo: "numero_que_pode_ser_telefone", quantidade: duvidosos.length }] : [],
  };
}
