"""A cópia do código em que se trabalha: igual à baixada, com as dependências dela por atalho."""
import os
import shutil
import subprocess
from pathlib import Path

BASE = Path("/base/repo")
GIT = {"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": "/tmp", "LANG": "C.UTF-8", "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
       **{f"GIT_{q}_{o}": "contribuidor" + ("@localhost" if o == "EMAIL" else "") for q in ("AUTHOR", "COMMITTER") for o in ("NAME", "EMAIL")}}
FORA = ("node_modules", ".git")


def git(onde, *args, **opcoes):
    # sem ganchos: a pasta pode ter sido mexida por um programa em que não confiamos
    return subprocess.run(["git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", *args], cwd=onde, env=GIT,
                          capture_output=True, **{"check": True, **opcoes})


def montar(destino, de=BASE):
    shutil.copytree(de, destino, symlinks=True, ignore=shutil.ignore_patterns(*FORA))
    if (de / "node_modules").is_dir():
        (destino / "node_modules").symlink_to(de / "node_modules")
    git(destino, "init", "-q")
    git(destino, "add", "-A")
    git(destino, "commit", "-q", "--no-verify", "-m", "como estava")
    return destino


def andar(raiz):
    """{caminho: (é arquivo comum?, tamanho, executa?)}, sem seguir atalho."""
    achados, pilha = {}, [raiz]
    while pilha:
        with os.scandir(pilha.pop()) as itens:
            for i in itens:
                if i.name in FORA:
                    continue
                if i.is_dir(follow_symlinks=False):
                    pilha.append(i.path)
                    continue
                s = i.stat(follow_symlinks=False)
                achados[os.path.relpath(i.path, raiz)] = (i.is_file(follow_symlinks=False), s.st_size, bool(s.st_mode & 0o100))
    return achados
