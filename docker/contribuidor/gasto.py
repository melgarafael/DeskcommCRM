"""Quanto a execução já gastou, em milionésimos de dólar, pelo consumo que o fornecedor declara em cada resposta.

O teto não é passado: antes de cada chamada conta-se o máximo que ela pode custar, e a saída é limitada ao que ainda cabe.
Uma chamada paga por vez: com duas ao mesmo tempo, as duas caberiam no que resta e juntas não. Na dúvida, conta para mais
ou não sai: modelo sem preço não roda, e o que o fornecedor não declarou no fim vale pelo máximo autorizado.
"""
import hashlib
import json
import math
import re
import threading

from porteiro import Recusado, ler_json

TETO_MINIMO, TETO_MAXIMO = 0.5, 10  # dólares por execução; os mesmos do contribuidor.sh
SAIDA_MINIMA, SAIDA_MAXIMA = 1024, 64000
TOKENS_FIXOS = 1000  # o que o fornecedor acrescenta por conta própria quando há ferramentas
TOKENS_DA_IMAGEM = 12000  # mais que a maior que os dois aceitam
LIMITE_DA_LEITURA = 16 << 20
TIPOS = ("entrada", "saida", "lido", "curto", "longo")
# Dólares por milhão de tokens, na ordem de TIPOS: entrada, saída, cache lido, cache gravado por pouco e por mais tempo.
# É a tabela de lib/agent-engine/edge/llm/pricing.ts; o teste compara as duas.
PRECOS = {
    "claude-haiku-5-5": (0.1, 0.5, 0.01, 0.125, 0.2),
    "claude-sonnet-5-6": (2, 10, 0.1, 2.5, 4),
    "claude-opus-5-6": (4, 20, 0.2, 5, 8),
    "claude-sonnet-5-5": (2, 10, 0.1, 2.5, 4),
    "claude-opus-5-5": (4, 20, 0.2, 5, 8),
    "claude-sonnet-5": (2, 10, 0.2, 2.5, 4),
    "claude-sonnet-4-6": (3, 15, 0.3, 3.75, 6),
    "claude-sonnet-4-5": (3, 15, 0.3, 3.75, 6),
    "claude-sonnet-4": (3, 15, 0.3, 3.75, 6),
    "claude-haiku-4-5": (1, 5, 0.1, 1.25, 2),
    "claude-opus-5": (5, 25, 0.5, 6.25, 10),
    "claude-opus-4-8": (5, 25, 0.5, 6.25, 10),
    "claude-opus-4-7": (5, 25, 0.5, 6.25, 10),
    "claude-opus-4-6": (5, 25, 0.5, 6.25, 10),
    "claude-opus-4-5": (5, 25, 0.5, 6.25, 10),
    "claude-opus-4-1": (15, 75, 1.5, 18.75, 30),
    "claude-opus-4": (15, 75, 1.5, 18.75, 30),
    "gpt-6-astra": (10, 50, 1, 12.5, 12.5),
    "gpt-6.1-sol": (2, 10, 0.1, 2.5, 2.5),
    "gpt-6.1-terra": (1, 5, 0.05, 1.25, 2.5),
    "gpt-6-luna": (0.1, 0.5, 0.01, 0.125, 0.125),
    "gpt-4o-mini": (0.15, 0.6, 0.075, 0.15, 0.15),
    "gpt-4o": (2.5, 10, 1.25, 2.5, 2.5),
    "gpt-4o-2024-05-13": (5, 15, 5, 5, 5),
    "gpt-5.6-terra": (2, 12, 0.2, 2.5, 2.5),
    "gpt-5.6-sol": (4, 20, 0.4, 5, 5),
    "gpt-5.6-luna": (0.2, 1.2, 0.02, 0.25, 0.25),
    "gpt-5.5": (5, 30, 0.5, 5, 5),
    "gpt-5.5-pro": (30, 180, 30, 30, 30),
    "gpt-5.4": (2.5, 15, 0.25, 2.5, 2.5),
    "gpt-5.4-mini": (0.75, 4.5, 0.075, 0.75, 0.75),
    "gpt-5.4-nano": (0.2, 1.25, 0.02, 0.2, 0.2),
    "gpt-5.4-pro": (30, 180, 30, 30, 30),
}


class SemVerba(Exception):
    pass


def preco(modelo):
    for id in (modelo, re.sub(r"-\d{8}$", "", modelo), re.sub(r"-\d{4}-\d{2}-\d{2}$", "", modelo)):
        if id in PRECOS:
            return id, PRECOS[id]
    return None, None


def precos_da_chamada(modelo, uso):
    """O preço de cada tipo nesta chamada: entrada muito grande encarece a chamada inteira."""
    id, tabela = preco(modelo)
    if not tabela:
        return None
    entrada = sum(uso[t] for t in TIPOS if t != "saida")
    de_entrada, de_saida = (5, 5) if id == "claude-haiku-5-5" and entrada > 100_000 else \
        (2, 1.5) if id.startswith("gpt-") and entrada > 272_000 else (1, 1)
    return {t: p * (de_saida if t == "saida" else de_entrada) for t, p in zip(TIPOS, tabela)}


def custo(modelo, uso):
    precos = precos_da_chamada(modelo, uso)
    return precos and math.ceil(sum(precos[t] * uso[t] for t in TIPOS))


def numero(x):
    return x if type(x) is int and x >= 0 else 0


class Medida:
    """A resposta do fornecedor, igual para quem a lê, enquanto o consumo declarado nela é anotado."""

    def __init__(self, resposta):
        self.resposta, self.eventos = resposta, "event-stream" in (resposta.getheader("Content-Type") or "")
        self.total, self.resto, self.declarado, self.inteiro = 0, bytearray(), {}, False

    def __getattr__(self, nome):
        return getattr(self.resposta, nome)

    def read1(self, n):
        dados = self.resposta.read1(n)
        self.total += len(dados)
        self.resto += dados
        if self.eventos and (b"\n" in dados or not dados):
            *linhas, self.resto = self.resto.split(b"\n") if dados else (self.resto, bytearray())
            for l in linhas:
                if l.startswith(b"data:"):
                    self.ler(l[5:])
        elif not dados:
            self.ler(self.resto)
        if len(self.resto) > LIMITE_DA_LEITURA:
            self.resto = bytearray()  # não deu para ler: vale a estimativa
        return dados

    def ler(self, texto):
        if b'"usage"' not in texto:
            return
        try:
            e = ler_json(bytes(texto))
        except ValueError:
            return
        if not isinstance(e, dict):
            return
        dentro = next((e[c] for c in ("message", "response") if isinstance(e.get(c), dict)), e)
        if isinstance(dentro.get("usage"), dict):
            self.declarado.update({k: v for k, v in dentro["usage"].items() if v is not None})
            self.inteiro = e.get("type") != "message_start"  # é só o começo da resposta da Anthropic

    def uso(self, openai):
        d = self.declarado
        if openai:  # a entrada já inclui o que veio do cache
            detalhe = d["input_tokens_details"] if isinstance(d.get("input_tokens_details"), dict) else {}
            lido = min(numero(detalhe.get("cached_tokens")), numero(d.get("input_tokens")))
            # ela não separa o que gravou no cache: o resto conta pelo preço de gravar, que nunca é menor
            return {"entrada": 0, "lido": lido, "curto": numero(d.get("input_tokens")) - lido, "longo": 0, "saida": numero(d.get("output_tokens"))}
        gravado = numero(d.get("cache_creation_input_tokens"))
        partes = d["cache_creation"] if isinstance(d.get("cache_creation"), dict) else {}
        longo = min(gravado, numero(partes.get("ephemeral_1h_input_tokens")))
        return {"entrada": numero(d.get("input_tokens")), "lido": numero(d.get("cache_read_input_tokens")), "curto": gravado - longo,
                "longo": longo, "saida": numero(d.get("output_tokens"))}


def pecas(itens):
    """A lista em partes, na ordem: cada item e cada bloco dele. O marcador de cache muda de lugar sozinho e não conta.

    O Claude Code manda o mesmo texto ora solto, ora num bloco, para pôr nele o marcador: aqui os dois são iguais.
    """
    for item in itens if isinstance(itens, list) else [itens]:
        blocos = [item]
        if isinstance(item, dict) and isinstance(item.get("content"), (str, list)):
            c = item["content"]
            blocos = [{**item, "content": None}, *([{"type": "text", "text": c}] if isinstance(c, str) else c)]
        for b in blocos:
            yield {k: v for k, v in b.items() if k != "cache_control"} if isinstance(b, dict) else b


def muda_o_anterior(peca, openai):
    """Se a parte pode mudar o custo do que veio antes dela: ferramenta retirada, ou mensagem da Anthropic que traz opção junto."""
    return isinstance(peca, dict) and (peca.get("type") == "tool_removal" or not openai and "role" in peca and not set(peca) <= {"role", "content"})


def resumo(anterior, x):
    return hashlib.sha256(anterior + json.dumps(x, sort_keys=True).encode()).digest()


def sem_imagem(bloco):
    """O bloco sem os bytes das imagens, e quantas eram. Só onde o fornecedor as lê como imagem: noutro lugar, é texto."""
    if not isinstance(bloco, dict):
        return bloco, 0
    for campo in ("content", "output"):  # a resposta de uma ferramenta, nos dois formatos
        if bloco.get("type") in ("tool_result", "function_call_output", "custom_tool_call_output") and isinstance(bloco.get(campo), list):
            dentro = [sem_imagem(b) for b in bloco[campo]]
            return {**bloco, campo: [b for b, _ in dentro]}, sum(n for _, n in dentro)
    origem = bloco.get("source")
    if bloco.get("type") == "image" and isinstance(origem, dict) and origem.get("type") == "base64":
        return {**bloco, "source": {**origem, "data": ""}}, 1
    if bloco.get("type") == "input_image" and isinstance(bloco.get("image_url"), str) and bloco["image_url"].startswith("data:image/"):
        return {**bloco, "image_url": ""}, 1
    if bloco.get("type") in ("document", "input_file") and not (isinstance(origem, dict) and origem.get("type") == "text"):
        raise Recusado(403, "documento embutido: não dá para saber quanto ele custa")
    return bloco, 0


def tokens(peca):
    """O máximo que a parte pode virar. Um token tem ao menos um byte, e texto denso chega perto disso."""
    texto, imagens = sem_imagem(peca)
    return len(json.dumps(texto, ensure_ascii=False).encode("utf-8", "surrogatepass")) + imagens * TOKENS_DA_IMAGEM


class Gasto:
    def __init__(self, dolares, openai):
        self.teto, self.campo, self.openai = round(dolares * 1_000_000), "max_output_tokens" if openai else "max_tokens", openai
        self.total, self.vez = 0, threading.Lock()
        # quantos tokens o fornecedor contou em cada pedido, pelo resumo das opções e da conversa dele, em ordem
        self.contagens, self.enviado = {}, None

    def estimar(self, pedido):
        """O que ele já contou vale pelo que ele disse; só o que veio depois vai pelo máximo.

        Vale a contagem mais longa que seja o começo exato deste pedido, com as mesmas opções e ferramentas. Se algo saiu,
        mudou ou trocou de lugar, ou se o que chegou muda o custo do que veio antes, conta tudo de novo.
        """
        # client_metadata é só a identificação que o Codex manda, e muda no meio da sessão: não vai ao modelo nem é cobrado.
        opcoes = {k: v for k, v in pedido.items() if k not in ("messages", "input", "client_metadata")}
        ferramentas = {f["name"]: f for f in pedido.get("tools") or [] if isinstance(f.get("name"), str)}
        # `desde`: o que ele contou até aqui, mais o máximo do que veio depois. None: nada contado serve.
        ate = resumo(b"", opcoes)
        inteiro, desde = TOKENS_FIXOS + tokens(opcoes), self.contagens.get(ate)
        for p in (x for campo in ("messages", "input") if campo in pedido for x in pecas(pedido[campo])):
            ate, custa = resumo(ate, p), tokens(p)
            if isinstance(p, dict) and p.get("type") == "tool_addition":  # a definição dela só entra na conta agora
                custa += tokens(ferramentas[p["tool"]["name"]])
            inteiro += custa
            desde = self.contagens.get(ate, None if desde is None or muda_o_anterior(p, self.openai) else desde + custa)
        self.enviado = ate
        return inteiro if desde is None else min(inteiro, desde)

    def preparar(self, corpo):
        """Com a vez na mão. Devolve o corpo com a saída limitada ao que cabe, o modelo e o máximo que a chamada pode consumir."""
        pedido = ler_json(corpo)
        if pedido.get("background") or any(pedido.get(c) is not None for c in ("previous_response_id", "conversation", "inference_geo")):
            raise Recusado(403, "opção que esconde ou muda o gasto")
        modelo = pedido["model"] if isinstance(pedido.get("model"), str) else ""
        if not preco(modelo)[0]:
            raise Recusado(403, "modelo sem preço conhecido")
        mudou = False
        for campo, comuns in (("service_tier", ("auto", "default", "flex", "standard_only")), ("speed", ("standard",))):
            if pedido.get(campo) is not None and pedido[campo] not in comuns:  # mais rápido e mais caro
                del pedido[campo]
                mudou = True
        # Tudo pelo preço de gravar no cache, o maior: se ele ainda estará lá só se sabe depois.
        previsto = {**dict.fromkeys(TIPOS, 0), "longo" if '"1h"' in json.dumps(pedido) else "curto": self.estimar(pedido)}
        pediu = numero(pedido.get(self.campo)) or SAIDA_MAXIMA
        cabe = min(pediu, int((self.teto - self.total - custo(modelo, previsto)) / precos_da_chamada(modelo, previsto)["saida"]))
        pensar = pedido["thinking"] if isinstance(pedido.get("thinking"), dict) else {}
        if cabe < max(min(pediu, SAIDA_MINIMA), numero(pensar.get("budget_tokens")) + 1):
            raise SemVerba
        mudou |= pedido.get(self.campo) != cabe
        pedido[self.campo] = cabe
        return json.dumps(pedido).encode() if mudou else corpo, modelo, {**previsto, "saida": cabe}

    def somar(self, modelo, previsto, resposta):
        """`resposta` None: foi enviado e a conexão caiu. O fornecedor pode ter cobrado, e conta o máximo."""
        if resposta and resposta.status != 200:
            return 0
        uso, d = previsto, resposta.declarado if resposta else {}
        if type(d.get("input_tokens")) is int:
            uso = resposta.uso(self.openai)
            if contados := sum(uso[t] for t in TIPOS if t != "saida"):
                self.contagens[self.enviado] = max(contados, self.contagens.get(self.enviado, 0))
        if not (d and resposta.inteiro and type(d.get("output_tokens")) is int):
            uso = {**uso, "saida": previsto["saida"]}
        deste = custo(modelo, uso)
        self.total += deste
        return deste
