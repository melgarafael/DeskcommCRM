"""Teste do baixar.py: python3 test_baixar.py. A internet é falsa."""
import contextlib
import hashlib
import io
import os
import platform
import tarfile
import tempfile
from pathlib import Path

import baixar

tmp = Path(tempfile.mkdtemp(prefix="baixar-"))
baixar.DESTINO, baixar.VERSOES = tmp / "programas", tmp / "VERSOES"
arquitetura = platform.machine()


def soma(b):
    return hashlib.sha256(b).hexdigest()


def pacote(nome, dados):
    b = io.BytesIO()
    with tarfile.open(fileobj=b, mode="w:gz") as t:
        for n, d in [("../fora", b"mau"), (nome, dados)]:
            i = tarfile.TarInfo(n)
            i.size = len(d)
            t.addfile(i, io.BytesIO(d))
    return b.getvalue()


class Resposta(io.BytesIO):
    final = "https://exemplo.test/x"

    def geturl(self):
        return self.final


web, pedidos = {}, []


def abrir(pedido, timeout):
    pedidos.append(pedido.full_url)
    if pedido.full_url not in web:
        raise OSError("sem rede")
    return Resposta(web[pedido.full_url])


def versoes(claude, codex_tar, codex, arq=arquitetura):
    baixar.VERSOES.write_text(f"claude_code 1 {arq} {claude} {claude} https://exemplo.test/claude\n"
                              f"codex 1 {arq} {codex_tar} {codex} https://exemplo.test/cx.tar.gz\n")


def pedir(*nomes):
    e = io.StringIO()
    with contextlib.redirect_stdout(e), contextlib.redirect_stderr(e):
        velho, baixar.instalar.__defaults__ = baixar.instalar.__defaults__, (abrir,)
        try:
            return baixar.main(list(nomes)), e.getvalue()
        finally:
            baixar.instalar.__defaults__ = velho


def instalados(p):
    return sorted(x.name for x in (baixar.DESTINO / p).iterdir())


A, B, C, T = b"claude um", b"claude dois", b"claude tres", pacote("cx", b"codex um")
web = {"https://exemplo.test/claude": A, "https://exemplo.test/cx.tar.gz": T}
versoes(soma(A), soma(T), soma(b"codex um"))
assert pedir("claude_code", "codex")[0] == 0
f = baixar.DESTINO / "codex" / soma(b"codex um") / "codex"
assert f.read_bytes() == b"codex um" and f.stat().st_mode & 0o777 == 0o555
assert not (tmp / "fora").exists() and not (baixar.DESTINO / "fora").exists()
pedidos.clear()
web.clear()
assert pedir("claude_code", "codex")[0] == 0 and pedidos == []  # já está lá e confere: não usa a rede

# versão nova: sem rede, com pacote trocado e com programa trocado, a de antes continua
versoes(soma(B), soma(T), soma(b"outro"))
os.utime(baixar.DESTINO / "claude_code" / soma(A), (1, 1))
assert pedir("claude_code")[0] == 1 and instalados("claude_code") == [soma(A)]
web = {"https://exemplo.test/claude": B + b"!", "https://exemplo.test/cx.tar.gz": T + b"!"}
assert pedir("claude_code")[0] == 1 and instalados("claude_code") == [soma(A)]
saiu, texto = pedir("codex")  # recusado antes de abrir o pacote
assert saiu == 1 and "o que chegou não é" in texto, texto
web["https://exemplo.test/cx.tar.gz"] = T
assert pedir("codex")[0] == 1 and instalados("codex") == [soma(b"codex um")]
Resposta.final = "http://exemplo.test/x"
web["https://exemplo.test/claude"] = B
assert pedir("claude_code")[0] == 1
Resposta.final = "https://exemplo.test/x"
limite, baixar.LIMITE = baixar.LIMITE, 3
assert pedir("claude_code")[0] == 1
baixar.LIMITE = limite
assert pedir("claude_code")[0] == 0 and instalados("claude_code") == sorted([soma(A), soma(B)])
os.utime(baixar.DESTINO / "claude_code" / soma(B), (2, 2))
web["https://exemplo.test/claude"] = C  # a terceira leva a mais velha embora
versoes(soma(C), soma(T), soma(b"outro"))
assert pedir("claude_code")[0] == 0 and instalados("claude_code") == sorted([soma(B), soma(C)])
# instalado e estragado: baixa de novo
f = baixar.DESTINO / "claude_code" / soma(C) / "claude_code"
f.chmod(0o755)
f.write_bytes(b"estragado")
assert pedir("claude_code")[0] == 0 and f.read_bytes() == C
versoes(soma(A), soma(T), soma(b"outro"), arq="outra")
web["https://exemplo.test/claude"] = A
pedidos.clear()
assert pedir("claude_code")[0] == 1 and pedidos == []
# o VERSOES de verdade tem a forma certa
for l in Path(__file__).with_name("VERSOES").read_text().splitlines():
    p, v, arq, s1, s2, url = l.split()
    assert arq == "x86_64" and len(s1) == len(s2) == 64 and url.startswith("https://") and v in url
print("ok")
