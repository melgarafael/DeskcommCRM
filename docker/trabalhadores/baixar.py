"""Baixa os programas de IA da origem oficial: baixar.py <claude_code|codex>...

Cada um é conferido duas vezes contra VERSOES, no pacote e no programa. O que já está no lugar e confere não usa
a rede. Se algo falhar, o que havia antes continua lá.
"""
import hashlib
import os
import platform
import shutil
import sys
import tarfile
import time
import urllib.request
from pathlib import Path

DESTINO, VERSOES = Path("/programas"), Path(__file__).with_name("VERSOES")
PRAZO = 1500  # total, por programa
LIMITE = 600 << 20
GUARDADAS = 2  # a atual e a anterior


class Falhou(Exception):
    pass


def lista():
    """{programa: (versão, arquitetura, soma do pacote, soma do programa, endereço)}"""
    return {l.split()[0]: tuple(l.split()[1:]) for l in VERSOES.read_text().splitlines() if l.strip()}


def soma(caminho):
    with open(caminho, "rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def baixar(url, destino, abrir=urllib.request.urlopen):
    if not url.startswith("https://"):
        raise Falhou("endereço sem HTTPS")
    prazo, total = time.monotonic() + PRAZO, 0
    with abrir(urllib.request.Request(url, headers={"User-Agent": "instalador"}), timeout=60) as r, open(destino, "wb") as f:
        if not r.geturl().startswith("https://"):
            raise Falhou("o endereço levou para fora do HTTPS")
        while dados := r.read(1 << 20):
            total += len(dados)
            if total > LIMITE or time.monotonic() > prazo:
                raise Falhou("arquivo grande demais" if total > LIMITE else "demorou demais")
            f.write(dados)


def instalar(programa, abrir=urllib.request.urlopen):
    versao, arquitetura, soma_do_pacote, soma_do_programa, url = lista()[programa]
    if platform.machine() != arquitetura:
        raise Falhou(f"este servidor é {platform.machine()}, e o programa só foi conferido em {arquitetura}")
    casa = DESTINO / programa
    pasta = casa / soma_do_programa
    if (pasta / programa).is_file() and soma(pasta / programa) == soma_do_programa:
        os.utime(pasta)
        return print(f"{programa} {versao}: já estava aqui, e confere")
    provisoria = casa / ".baixando"
    shutil.rmtree(provisoria, ignore_errors=True)
    provisoria.mkdir(parents=True)
    try:
        pacote, pronto = provisoria / "pacote", provisoria / programa
        baixar(url, pacote, abrir)
        if soma(pacote) != soma_do_pacote:
            raise Falhou("o que chegou não é o que foi conferido antes: nada foi instalado")
        if url.endswith(".tar.gz"):
            nome = url.rsplit("/", 1)[1].removesuffix(".tar.gz")
            with tarfile.open(pacote) as t:
                membro = t.getmember(nome)
                if not membro.isfile() or membro.size > LIMITE:
                    raise Falhou("pacote fora do esperado")
                with t.extractfile(membro) as origem, open(pronto, "wb") as f:
                    shutil.copyfileobj(origem, f, 1 << 20)
            pacote.unlink()
        else:
            pacote.rename(pronto)
        if soma(pronto) != soma_do_programa:
            raise Falhou("o programa dentro do pacote não é o que foi conferido antes: nada foi instalado")
        pronto.chmod(0o555)
        provisoria.chmod(0o755)
        shutil.rmtree(pasta, ignore_errors=True)
        os.replace(provisoria, pasta)
    finally:
        shutil.rmtree(provisoria, ignore_errors=True)
    velhas = sorted((p for p in casa.iterdir() if p != pasta), key=lambda p: p.stat().st_mtime, reverse=True)
    for velha in velhas[GUARDADAS - 1:]:
        shutil.rmtree(velha)
    print(f"{programa} {versao}: baixado e conferido")


def main(pedidos):
    if not pedidos or any(p not in lista() for p in pedidos):
        raise SystemExit("uso: baixar.py claude_code codex")
    falhas = 0
    for programa in pedidos:
        try:
            instalar(programa)
        except (Falhou, OSError, KeyError, tarfile.TarError) as e:
            falhas += 1
            print(f"{programa}: não deu para baixar ({e})", file=sys.stderr)
    return 1 if falhas else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
