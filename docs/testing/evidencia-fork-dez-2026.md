# Evidencia del fork (dez/2026): rediseño Inbox / Mi día, PEN y español

Registro de pruebas hechas por la pantalla, con el app compilado (`next build` + `next start`) sobre una base local fresca y datos sembrados (10 conversaciones, 2 tareas de hoy, 4 negocios).

## Rediseño del Inbox y Mi día

Medición en cada captura: `documentElement.scrollWidth - clientWidth = 0` (sin desplazamiento horizontal). Tamaños: 390x844 vertical, 844x390 horizontal, 768x1024, 1366x768 y 1920x1080; pantallas Inbox, Mi día, Contactos, Tareas y Embudo, en vista simple y completa.

Capturas de conversación abierta con ficha en desplegables:

- `evidence/rediseno-inbox-mi-dia/abierto-1366.png`
- `evidence/rediseno-inbox-mi-dia/abierto-390.png`

Matriz completa (`<vista>-<tamaño>-<pantalla>.png`):

- `evidence/rediseno-inbox-mi-dia/completa-1366-laptop-contactos.png`
- `evidence/rediseno-inbox-mi-dia/completa-1366-laptop-embudo.png`
- `evidence/rediseno-inbox-mi-dia/completa-1366-laptop-inbox-abierto.png`
- `evidence/rediseno-inbox-mi-dia/completa-1366-laptop-inbox.png`
- `evidence/rediseno-inbox-mi-dia/completa-1366-laptop-mi-dia.png`
- `evidence/rediseno-inbox-mi-dia/completa-1366-laptop-tareas.png`
- `evidence/rediseno-inbox-mi-dia/completa-1920-monitor-contactos.png`
- `evidence/rediseno-inbox-mi-dia/completa-1920-monitor-embudo.png`
- `evidence/rediseno-inbox-mi-dia/completa-1920-monitor-inbox-abierto.png`
- `evidence/rediseno-inbox-mi-dia/completa-1920-monitor-inbox.png`
- `evidence/rediseno-inbox-mi-dia/completa-1920-monitor-mi-dia.png`
- `evidence/rediseno-inbox-mi-dia/completa-1920-monitor-tareas.png`
- `evidence/rediseno-inbox-mi-dia/completa-390x844-vertical-contactos.png`
- `evidence/rediseno-inbox-mi-dia/completa-390x844-vertical-embudo.png`
- `evidence/rediseno-inbox-mi-dia/completa-390x844-vertical-inbox-abierto.png`
- `evidence/rediseno-inbox-mi-dia/completa-390x844-vertical-inbox.png`
- `evidence/rediseno-inbox-mi-dia/completa-390x844-vertical-mi-dia.png`
- `evidence/rediseno-inbox-mi-dia/completa-390x844-vertical-tareas.png`
- `evidence/rediseno-inbox-mi-dia/completa-768-tablet-contactos.png`
- `evidence/rediseno-inbox-mi-dia/completa-768-tablet-embudo.png`
- `evidence/rediseno-inbox-mi-dia/completa-768-tablet-inbox-abierto.png`
- `evidence/rediseno-inbox-mi-dia/completa-768-tablet-inbox.png`
- `evidence/rediseno-inbox-mi-dia/completa-768-tablet-mi-dia.png`
- `evidence/rediseno-inbox-mi-dia/completa-768-tablet-tareas.png`
- `evidence/rediseno-inbox-mi-dia/completa-844x390-horizontal-contactos.png`
- `evidence/rediseno-inbox-mi-dia/completa-844x390-horizontal-embudo.png`
- `evidence/rediseno-inbox-mi-dia/completa-844x390-horizontal-inbox-abierto.png`
- `evidence/rediseno-inbox-mi-dia/completa-844x390-horizontal-inbox.png`
- `evidence/rediseno-inbox-mi-dia/completa-844x390-horizontal-mi-dia.png`
- `evidence/rediseno-inbox-mi-dia/completa-844x390-horizontal-tareas.png`
- `evidence/rediseno-inbox-mi-dia/simples-1366-laptop-contactos.png`
- `evidence/rediseno-inbox-mi-dia/simples-1366-laptop-embudo.png`
- `evidence/rediseno-inbox-mi-dia/simples-1366-laptop-inbox-abierto.png`
- `evidence/rediseno-inbox-mi-dia/simples-1366-laptop-inbox.png`
- `evidence/rediseno-inbox-mi-dia/simples-1366-laptop-mi-dia.png`
- `evidence/rediseno-inbox-mi-dia/simples-1366-laptop-tareas.png`
- `evidence/rediseno-inbox-mi-dia/simples-1920-monitor-contactos.png`
- `evidence/rediseno-inbox-mi-dia/simples-1920-monitor-embudo.png`
- `evidence/rediseno-inbox-mi-dia/simples-1920-monitor-inbox-abierto.png`
- `evidence/rediseno-inbox-mi-dia/simples-1920-monitor-inbox.png`
- `evidence/rediseno-inbox-mi-dia/simples-1920-monitor-mi-dia.png`
- `evidence/rediseno-inbox-mi-dia/simples-1920-monitor-tareas.png`
- `evidence/rediseno-inbox-mi-dia/simples-390x844-vertical-contactos.png`
- `evidence/rediseno-inbox-mi-dia/simples-390x844-vertical-embudo.png`
- `evidence/rediseno-inbox-mi-dia/simples-390x844-vertical-inbox-abierto.png`
- `evidence/rediseno-inbox-mi-dia/simples-390x844-vertical-inbox.png`
- `evidence/rediseno-inbox-mi-dia/simples-390x844-vertical-mi-dia.png`
- `evidence/rediseno-inbox-mi-dia/simples-390x844-vertical-tareas.png`
- `evidence/rediseno-inbox-mi-dia/simples-768-tablet-contactos.png`
- `evidence/rediseno-inbox-mi-dia/simples-768-tablet-embudo.png`
- `evidence/rediseno-inbox-mi-dia/simples-768-tablet-inbox-abierto.png`
- `evidence/rediseno-inbox-mi-dia/simples-768-tablet-inbox.png`
- `evidence/rediseno-inbox-mi-dia/simples-768-tablet-mi-dia.png`
- `evidence/rediseno-inbox-mi-dia/simples-768-tablet-tareas.png`
- `evidence/rediseno-inbox-mi-dia/simples-844x390-horizontal-contactos.png`
- `evidence/rediseno-inbox-mi-dia/simples-844x390-horizontal-embudo.png`
- `evidence/rediseno-inbox-mi-dia/simples-844x390-horizontal-inbox-abierto.png`
- `evidence/rediseno-inbox-mi-dia/simples-844x390-horizontal-inbox.png`
- `evidence/rediseno-inbox-mi-dia/simples-844x390-horizontal-mi-dia.png`
- `evidence/rediseno-inbox-mi-dia/simples-844x390-horizontal-tareas.png`

## PEN y español

- `evidence/fork-pen-y-espanol/1-moneda-pen-elegida.png`
- `evidence/fork-pen-y-espanol/2-nuevo-negocio-en-soles.png`
- `evidence/fork-pen-y-espanol/3-tablero-con-soles.png`
- `evidence/fork-pen-y-espanol/4-editor-vocabulario-es.png`
- `evidence/fork-pen-y-espanol/5-central-de-avisos-es.png`

## Ajuste de tamaño (computadora) y celular horizontal

- `evidence/rediseno-inbox-mi-dia/completa-1366x768-ajuste.png`
- `evidence/rediseno-inbox-mi-dia/completa-1920x1080-ajuste.png`
- `evidence/rediseno-inbox-mi-dia/completa-844x390-ajuste.png`
- `evidence/rediseno-inbox-mi-dia/larga-844x390.png`
- `evidence/rediseno-inbox-mi-dia/simples-1366x768-ajuste.png`
- `evidence/rediseno-inbox-mi-dia/simples-1920x1080-ajuste.png`
- `evidence/rediseno-inbox-mi-dia/simples-844x390-ajuste.png`

## Ajuste 2 (encabezado en celular horizontal, filtros en una fila, ficha recogida en laptop)

- `evidence/rediseno-inbox-mi-dia/completa-1366x768-ajuste2.png`
- `evidence/rediseno-inbox-mi-dia/completa-1920x1080-ajuste2.png`
- `evidence/rediseno-inbox-mi-dia/completa-390x844-ajuste2.png`
- `evidence/rediseno-inbox-mi-dia/completa-844x390-ajuste2.png`
- `evidence/rediseno-inbox-mi-dia/simples-1366x768-ajuste2.png`
- `evidence/rediseno-inbox-mi-dia/simples-1920x1080-ajuste2.png`
- `evidence/rediseno-inbox-mi-dia/simples-390x844-ajuste2.png`
- `evidence/rediseno-inbox-mi-dia/simples-844x390-ajuste2.png`

## Menú ⋯ en celular horizontal

- `evidence/rediseno-inbox-mi-dia/menu-390x844-abierto-final-menu.png`
- `evidence/rediseno-inbox-mi-dia/menu-390x844-abierto-menu.png`
- `evidence/rediseno-inbox-mi-dia/menu-390x844-cerrado-despues-menu.png`
- `evidence/rediseno-inbox-mi-dia/menu-390x844-cerrado-menu.png`
- `evidence/rediseno-inbox-mi-dia/menu-844x390-abierto-final-menu.png`
- `evidence/rediseno-inbox-mi-dia/menu-844x390-abierto-menu.png`
- `evidence/rediseno-inbox-mi-dia/menu-844x390-cerrado-despues-menu.png`
- `evidence/rediseno-inbox-mi-dia/menu-844x390-cerrado-menu.png`

## Otras capturas

- `evidence/rediseno-inbox-mi-dia/abierto-1920.png`
- `evidence/rediseno-inbox-mi-dia/abierto-844h.png`

## Ficha y alto bajo (3 mensajes)

- `evidence/rediseno-inbox-mi-dia/1366x768-3mensajes.png`
- `evidence/rediseno-inbox-mi-dia/1366x768-ficha.png`
- `evidence/rediseno-inbox-mi-dia/390x844-3mensajes.png`
- `evidence/rediseno-inbox-mi-dia/390x844-ficha.png`
- `evidence/rediseno-inbox-mi-dia/844x390-3mensajes.png`
- `evidence/rediseno-inbox-mi-dia/844x390-ficha.png`
