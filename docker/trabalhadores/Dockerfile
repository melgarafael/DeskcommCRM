# Trabalhadores de IA (peça opcional): uma imagem para o porteiro, para o contêiner do programa e para quem o baixa.
# Os programas de IA NÃO vão aqui dentro: são de terceiros, e republicá-los não é nosso direito. O baixar.py os
# traz da origem oficial, na versão e na soma de VERSOES.
# O Contribuidor (docker-compose.contribuidor.yml) usa esta mesma imagem.
FROM python:3.14.11-slim-trixie@sha256:6d1ef73b35eb9aa9e2e268517bc82e2e8ec7a74dbac397b46c70b020331084d0

LABEL org.opencontainers.image.source="https://github.com/melgarafael/DeskcommCRM" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.title="DeskcommCRM trabalhadores"

# /login, /programas e as quatro do Contribuidor nascem com dono certo: é daqui que o Docker copia a permissão do volume vazio.
RUN useradd -u 1000 -m trabalhador && useradd -u 1001 -M porteiro && useradd -u 1002 -M baixador \
 && install -d -o 1000 -g 1000 -m 700 /login && install -d -o 1002 -g 1002 -m 755 /programas \
 && install -d -o 1002 -g 1002 -m 755 /base /saida && install -d -o 1000 -g 1000 -m 755 /trabalho \
 && install -d -o 1003 -g 1003 -m 755 /prova

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY docker/trabalhadores/codex-requirements.toml /etc/codex/requirements.toml
COPY docker/trabalhadores/VERSOES docker/trabalhadores/porteiro.py docker/trabalhadores/iniciar.py \
     docker/trabalhadores/adaptadores.py docker/trabalhadores/baixar.py docker/trabalhadores/claude-settings.json \
     docker/trabalhadores/codex-config.toml /opt/trabalhadores/
COPY docker/contribuidor/porta.py docker/contribuidor/instalar.py docker/contribuidor/preparar.py \
     docker/contribuidor/arvore.py docker/contribuidor/trabalhar.py docker/contribuidor/conferir.py \
     docker/contribuidor/gasto.py docker/contribuidor/modelos.py docker/contribuidor/ocultos.py \
     docker/contribuidor/instrucoes.md /opt/contribuidor/
RUN chmod -R a+rX /opt/trabalhadores /opt/contribuidor /etc/codex

ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION

USER 1000:1000
CMD ["python3", "/opt/trabalhadores/iniciar.py"]
