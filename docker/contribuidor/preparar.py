"""Baixa o código do produto num commit fixo e as dependências dele. Não vê a tarefa, nem chave nenhuma.

Os programas de instalação que vêm dentro das dependências não rodam (--ignore-scripts).
"""
import os
import re
import shutil
import subprocess
import sys
import tarfile
import urllib.error
import urllib.request
from pathlib import Path

sys.path.append(str(Path(__file__).resolve().parent.parent / "trabalhadores"))
from baixar import Falhou, baixar  # noqa: E402

REPOSITORIO = "melgarafael/DeskcommCRM"
API, PACOTE = "https://api.github.com", "https://codeload.github.com"
BASE = Path("/base")
LIMITE_ABERTO = 2 << 30


def ultimo_commit(abrir=urllib.request.urlopen):
    pedido = urllib.request.Request(f"{API}/repos/{REPOSITORIO}/commits/main",
                                    headers={"User-Agent": "contribuidor", "Accept": "application/vnd.github.sha"})
    try:
        with abrir(pedido, timeout=60) as r:
            commit = r.read(100).decode("ascii", "replace").strip()
    except urllib.error.HTTPError as e:
        if e.code in (403, 429):
            raise Falhou("o GitHub limitou as consultas deste servidor. Tente de novo em uma hora") from None
        raise
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise Falhou("o GitHub não disse qual é a versão atual")
    return commit


def abrir_pacote(pacote, destino):
    """Tira a pasta de cima do pacote. O filtro da biblioteca recusa caminho e atalho que saia do destino."""
    total = 0
    with tarfile.open(pacote) as t:
        for m in t:
            m.name = m.name.partition("/")[2]
            if not m.name:
                continue
            if m.islnk():
                raise Falhou("pacote fora do esperado")
            total += m.size
            if total > LIMITE_ABERTO:
                raise Falhou("o código é grande demais")
            t.extract(m, destino, filter="data")


def dependencias(repo):
    if not (repo / "package.json").is_file():
        return
    casa = BASE / "casa"
    casa.mkdir()
    ambiente = {"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": str(casa), "CI": "1", "COREPACK_ENABLE_DOWNLOAD_PROMPT": "0",
                "npm_config_store_dir": str(casa / "loja"), "npm_config_update_notifier": "false"}
    r = subprocess.run(["corepack", "pnpm", "install", "--frozen-lockfile", "--ignore-scripts"], cwd=repo, env=ambiente,
                       stdout=subprocess.DEVNULL, timeout=2400)
    if r.returncode:
        raise Falhou("as dependências não puderam ser baixadas")
    shutil.rmtree(casa)


def main(abrir=urllib.request.urlopen):
    os.umask(0o022)
    try:
        commit, pacote = ultimo_commit(abrir), BASE / "pacote.tar.gz"
        baixar(f"{PACOTE}/{REPOSITORIO}/tar.gz/{commit}", pacote, abrir)
        repo = BASE / "repo"
        repo.mkdir()
        abrir_pacote(pacote, repo)
        pacote.unlink()
        dependencias(repo)
    except (Falhou, OSError, tarfile.TarError, subprocess.TimeoutExpired) as e:
        raise SystemExit(f"não deu para baixar o código: {e}") from None
    (BASE / "commit").write_text(commit)
    print(commit)


if __name__ == "__main__":
    main()
