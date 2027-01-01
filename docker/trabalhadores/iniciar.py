"""Processo principal do contêiner que roda o programa de IA: iniciar.py [entrar|sair|situacao]

Sem argumento, espera uma execução, roda, avisa o porteiro e sai: o Docker sobe outro contêiner limpo, e nada de
uma execução chega à próxima. Tudo o que ele sabe do mundo vem do porteiro.
"""
import ctypes
import http.client
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

from adaptadores import ADAPTADORES, Indisponivel

PRAZO_LOGIN = 1100  # menor que a janela que o porteiro mantém aberta
INTERVALO_DO_SINAL = 5
ESPERA_DO_PORTEIRO = 60
NOVA_TENTATIVA = 60
MORTES_POR_MEMORIA = Path("/sys/fs/cgroup/memory.events")
SEM_CONTA = {"conta": None, "conta_valida_ate": None, "conta_id": None, "conta_sessao": None}


class Parar(Exception):
    pass


def ao_termo(*_):
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    raise Parar


class Controle:
    """A conversa com o porteiro, numa conexão só. É a primeira coisa que o contêiner abre, e é o que o identifica."""

    def __init__(self, porteiro, porta=8081):
        self.conexao = http.client.HTTPConnection(porteiro, porta, timeout=ESPERA_DO_PORTEIRO)
        self.conexao.connect()
        self.conexao.auto_open = 0  # reabrir sozinha esconderia que o porteiro caiu

    def pedir(self, rota, corpo=None):
        self.conexao.request("GET" if corpo is None else "POST", "/v1/" + rota,
                             None if corpo is None else json.dumps(corpo).encode())
        r = self.conexao.getresponse()
        texto = r.read()
        if r.status == 204:
            return None
        if r.status != 200:
            raise ConnectionError(f"o porteiro respondeu {r.status}")
        return json.loads(texto)


def mortes_por_memoria():
    """Quantos processos deste contêiner o sistema já matou por falta de memória. Sem a contagem, não dá para afirmar."""
    try:
        contagem = re.search(r"^oom_kill (\d+)$", MORTES_POR_MEMORIA.read_text(encoding="ascii"), re.M)
    except OSError:
        return 0
    return int(contagem[1]) if contagem else 0


def encerrar(adaptador, controle, motivo, causa=None, numero=None):
    controle.pedir("fim", {"motivo": motivo, "uso": adaptador.get_usage(), "limite_ate": adaptador.limite_ate,
                           **({"causa": causa, "numero": numero} if causa else {})})


def executar(adaptador, controle, trabalho):
    """Roda uma execução até o fim. Só volta com o programa morto."""
    prazo, mortes = time.monotonic() + trabalho["segundos"], mortes_por_memoria()
    try:
        (adaptador.resume_run if trabalho["ponto"] else adaptador.start_run)(trabalho)
    except Indisponivel:
        return encerrar(adaptador, controle, "erro_do_programa", "programa_nao_abriu")
    acabou, violou = threading.Event(), threading.Event()

    def ler():
        try:
            for tipo, _ in adaptador.stream_events():
                if tipo == "violacao":
                    violou.set()
                    break
        finally:
            acabou.set()

    threading.Thread(target=ler, daemon=True).start()
    motivo, interrompido = None, True
    try:
        while time.monotonic() < prazo and not violou.is_set():
            if acabou.wait(min(INTERVALO_DO_SINAL, max(0, prazo - time.monotonic()))):
                if not violou.is_set():
                    try:
                        adaptador.filho.wait(10)  # fechou a saída; falta terminar
                        interrompido = False
                    except subprocess.TimeoutExpired:
                        pass
                break
            if controle.pedir("sinal", {"uso": adaptador.get_usage()})["ordem"] != "continue":
                break
    except Parar:
        motivo = "executor_caiu"
    finally:
        codigo = adaptador.cancel_run()
    codigo = 0 if interrompido else codigo
    motivo = motivo or adaptador.motivo(codigo) or ("erro_do_programa" if violou.is_set() else None)
    causa = () if motivo != "erro_do_programa" else ("recurso_bloqueado",) if violou.is_set() \
        else adaptador.causa(codigo, mortes_por_memoria() > mortes)
    encerrar(adaptador, controle, motivo, *causa)


def trabalhar(adaptador, porteiro):
    while True:
        try:
            controle = Controle(porteiro)
            try:
                adaptador.check_health()
            except (Indisponivel, subprocess.TimeoutExpired) as e:
                print("ainda não dá para trabalhar:", e, flush=True)
                controle.pedir("estado", {"saudavel": False, **SEM_CONTA})
                controle.conexao.close()
                time.sleep(NOVA_TENTATIVA)
                continue
            conta = adaptador.estado_da_conta() if adaptador.modalidade == "conta" else SEM_CONTA
            controle.pedir("estado", {"saudavel": True, **conta})
            while (trabalho := controle.pedir("proxima")) is None:
                pass
        except (OSError, http.client.HTTPException):  # o porteiro ainda não subiu, ou está sendo trocado
            time.sleep(INTERVALO_DO_SINAL)
            continue
        return executar(adaptador, controle, trabalho)


def entrar(adaptador, porteiro):
    """Só depois que o porteiro sabe da entrada nova é que o código dela existe."""
    print("Uma conta que já estivesse aqui sai agora, e a nova só trabalha depois do código na tela do CRM.", flush=True)
    if not adaptador.authenticate(PRAZO_LOGIN):
        print("A conta não ficou conectada. Rode o mesmo comando de novo.")
        return 1
    try:
        controle = Controle(porteiro)
        controle.pedir("estado", {"saudavel": True, **adaptador.estado_da_conta()})
        controle.conexao.close()
    except (OSError, http.client.HTTPException):
        print("A conta entrou, mas o código dela ainda não saiu. Espere um minuto e rode:\n"
              f"  bash hostgator-setup-kit/trabalhadores.sh codigo {adaptador.programa.removesuffix('_code')}")
        return 1
    print("Conta conectada.")
    return 0


def main():
    if os.getpid() != 1:  # cancelar mata tudo o que enxerga
        raise SystemExit("só roda como processo principal do contêiner")
    modo = sys.argv[1] if len(sys.argv) > 1 else "trabalhar"
    if len(sys.argv) > 2 or modo not in ("trabalhar", "entrar", "sair", "situacao"):
        raise SystemExit("uso: iniciar.py [entrar|sair|situacao]")
    ctypes.CDLL(None).prctl(4, 0, 0, 0, 0)  # PR_SET_DUMPABLE: o programa roda com o mesmo usuário e não lê a nossa memória
    signal.signal(signal.SIGTERM, ao_termo)
    porteiro, modalidade = os.environ["PORTEIRO"], os.environ["MODALIDADE"]
    adaptador = ADAPTADORES[os.environ["PROGRAMA"]](porteiro, modalidade=modalidade)
    if modalidade == "conta":
        adaptador.limpar_login()
    elif modo != "trabalhar":
        raise SystemExit("este contêiner trabalha com a chave de API e não tem conta")
    try:
        if modo == "trabalhar":
            trabalhar(adaptador, porteiro)
            return 0
        versao = adaptador.check_health()
        if modo == "entrar":
            return entrar(adaptador, porteiro)
        if modo == "sair":
            limpo = adaptador.disconnect()
            print("Conta desconectada deste servidor." if limpo else "Sobrou alguma coisa da conta neste servidor. Rode de novo.")
            return 0 if limpo else 1
        print(json.dumps({"versao": versao, "conta": adaptador.situacao_da_conta()["conta"], **adaptador.get_capabilities()}))
        return 0
    except Indisponivel as e:
        raise SystemExit(f"Não deu: {e}.") from None
    except (subprocess.TimeoutExpired, KeyboardInterrupt):
        raise SystemExit("\nNão terminou a tempo, ou foi interrompido. Rode o mesmo comando de novo.") from None
    except Parar:
        return 0


if __name__ == "__main__":
    sys.exit(main())
