"""Processo principal do contêiner do programa: recebe o pedido pela entrada, roda o programa uma vez e sai.

Aqui o programa TEM terminal e mexe em arquivos, ao contrário dos trabalhadores do CRM. Por isso nada do que ele
não pode ver existe neste contêiner: nem chave, nem conta, nem dado do CRM. A única saída é a porta.
"""
import contextlib
import ctypes
import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

AQUI = Path(__file__).resolve().parent
sys.path.append(str(AQUI.parent / "trabalhadores"))
import adaptadores  # noqa: E402
from adaptadores import Indisponivel  # noqa: E402
from arvore import montar  # noqa: E402
from modelos import MODELOS  # noqa: E402

TRABALHO = Path("/trabalho/repo")
SEGUNDOS = 3300  # menos que o prazo da porta
LIMITE_DO_PEDIDO = 40000
FERRAMENTAS = ("buscar_prs", "buscar_issues", "buscar_correcoes", "ler_item", "entregar")
CAMINHO = f"{TRABALHO}/node_modules/.bin:/usr/local/bin:/usr/bin:/bin"
DO_CLAUDE = "Bash,Read,Edit,Write,Glob,Grep"


class ComTerminal:
    """O que muda em relação ao trabalhador do CRM: começa dentro do código e pode usar terminal e arquivos."""

    onde = TRABALHO

    def ambiente(self, modalidade):
        return {**super().ambiente(modalidade), "PATH": CAMINHO,
                "CI": "1", "NODE_OPTIONS": "--max-old-space-size=1100", "TMPDIR": "/tmp"}

    def ler_evento(self, e):
        return ((t, v) for t, v in super().ler_evento(e) if v != "ferramenta fora do combinado")


class ClaudeCode(ComTerminal, adaptadores.ClaudeCode):
    def argumentos(self, t):
        a = super().argumentos(t)
        a[a.index("--tools") + 1] = DO_CLAUDE
        a[a.index("--allowedTools") + 1] += "," + DO_CLAUDE
        return [*a, "--max-budget-usd", os.environ["TETO"]]  # quem manda é a porta; isto é a conta do próprio programa


class Codex(ComTerminal, adaptadores.Codex):
    def configurar(self, modalidade, instrucoes, ferramentas):
        super().configurar(modalidade, instrucoes, ferramentas)
        arquivo = self.pasta(modalidade) / "config.toml"
        texto = arquivo.read_text(encoding="utf-8").replace("shell_tool = false", "shell_tool = true", 1)
        arquivo.write_text(texto + "tool_timeout_sec = 300\n", encoding="utf-8")

    def argumentos(self, t):
        a = super().argumentos(t)
        # a cerca é o contêiner; a do próprio programa exige permissões que tiramos dele
        return [a[0], "--dangerously-bypass-approvals-and-sandbox", *a[1:]]


def rodar(adaptador, pedido, segundos=SEGUNDOS):
    adaptador.start_run({"modalidade": "chave", "modelo": MODELOS[adaptador.programa][0], "ponto": None, "pedido": pedido, "ferramentas": list(FERRAMENTAS),
                         "instrucoes": (AQUI / "instrucoes.md").read_text(encoding="utf-8")})
    violou, inicio = threading.Event(), time.monotonic()

    def ler():
        for tipo, _ in adaptador.stream_events():
            if tipo == "violacao":
                violou.set()
                return

    leitor = threading.Thread(target=ler, daemon=True)
    leitor.start()
    minutos = 0
    try:
        while leitor.is_alive() and not violou.is_set() and time.monotonic() - inicio < segundos:
            leitor.join(1)
            if (time.monotonic() - inicio) // 60 > minutos:
                minutos += 1
                print(f"  trabalhando há {minutos} min", flush=True)
    finally:
        demorou = leitor.is_alive() and not violou.is_set()
        if not demorou:
            with contextlib.suppress(subprocess.TimeoutExpired):
                adaptador.filho.wait(10)  # fechou a saída; falta terminar
        codigo = adaptador.cancel_run()
    return "prazo_esgotado" if demorou else adaptador.motivo(codigo)


def main():
    if os.getpid() != 1:
        raise SystemExit("só roda como processo principal do contêiner")
    ctypes.CDLL(None).prctl(4, 0, 0, 0, 0)
    signal.signal(signal.SIGTERM, lambda *_: os._exit(143))
    pedido = sys.stdin.read(LIMITE_DO_PEDIDO + 1)
    if not pedido.strip() or len(pedido) > LIMITE_DO_PEDIDO:
        raise SystemExit("o pedido está vazio ou grande demais")
    casa = Path(os.environ["HOME"])
    casa.mkdir(parents=True, exist_ok=True)
    (casa / ".profile").write_text(f"export PATH={CAMINHO}\n")  # o Codex abre um shell de login, e o /etc/profile zera o PATH
    adaptador = {"claude_code": ClaudeCode, "codex": Codex}[os.environ["PROGRAMA"]]("porta", modalidade="chave")
    try:
        versao = adaptador.check_health()
    except Indisponivel as e:
        raise SystemExit(f"o programa não abriu: {e}") from None
    print(f"  programa {versao} pronto; copiando o código", flush=True)
    montar(TRABALHO)
    motivo = rodar(adaptador, pedido)
    if motivo:
        # o porquê, em palavras, quem diz é o comando do servidor, pelo que a porta anotou
        raise SystemExit("  o programa passou do tempo máximo" if motivo == "prazo_esgotado" else "  o programa parou antes do fim")


if __name__ == "__main__":
    main()
