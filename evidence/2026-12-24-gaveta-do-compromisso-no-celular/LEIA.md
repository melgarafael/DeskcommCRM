# Gaveta do compromisso no celular: antes e depois

Medido em Chromium headless, em 390 × 844 (toque) e 1280 × 800. Os componentes e o `app/globals.css`
são os do repositório; a API é simulada na rede e os dados são fictícios. **Não é** a aplicação
inteira com banco: a bancada monta só `DetalheDoCompromisso` e um `Dialog`.

- `antes-*`: `components/agenda`, `sheet.tsx` e `dialog.tsx` da `main` (`269ef3fe48`).
- `depois-*`: os mesmos arquivos nesta branch.
- `sem-destino`: compromisso com Meet e nenhuma agenda de destino escolhida.
- `em-dia`: sincronizado, com o link do Meet pronto.
- `dialogo`: janela com título comprido, aberta por toque (390) ou clique (1280).

Os números estão em `medidas.json`. `xCobreTitulo` compara o retângulo do texto do título com o do
botão de fechar; `horarioY` é a posição do horário ao abrir; `xVisivelAposRolar` é medido com o
conteúdo rolado até o fim.
