<!-- traduzido-de: docs/white-label.md@767570d212bb -->

[🇧🇷 Português](white-label.md) · [🇺🇸 English](white-label.en.md) · 🇪🇸 Español

# Instalar para clientes (agencias y revendedores)

Guía para quien instala DeskcommCRM **para otras empresas** — agencia, consultoría, revendedor — y cobra por ello.

La licencia es MIT: puedes modificarlo, alojarlo para terceros, revenderlo y cobrar lo que quieras. No hay regalías, no hay cláusula que prohíba el alojamiento comercial y no existe una versión de pago que bloquee funciones a tu cliente.

---

## Cambiar la marca

**Desde la pantalla, y sin reiniciar nada.** En `/admin/marca` cambias el **nombre del sistema** y el **color de la marca**. Guardas, recargas, y la interfaz entera ya está repintada — la barra lateral, los botones, el anillo de foco, el título de la pestaña y el icono del navegador.

El color es **derivado**, no aplicado en crudo: de un hex salen once tonos en los dos temas (claro y oscuro), con un piso de contraste calculado por papel y por superficie. Si el color que elegiste quedaría ilegible como texto de botón en el tema oscuro, el sistema recorre los peldaños necesarios y la pantalla **te muestra** en qué tono va a aterrizar cada cosa, antes de guardar. Nada de "elegí amarillo y el botón quedó blanco sobre blanco".

**El logo también.** En la misma pantalla **subes el archivo** — PNG o JPG, hasta 512 KB. Va al almacenamiento de tu propia instalación y pasa a valer al instante, sin reiniciar nada y sin que tengas que alojar la imagen en ningún sitio. Altura fija y ancho libre, para no deformar un arte de cualquier proporción; sin logo, el nombre aparece como texto.

**Y el ícono de la aplicación y del navegador.** Debajo del logo, este campo acepta un PNG o JPG cuadrado de hasta 512 KB, preferiblemente 512×512 o mayor. La misma imagen aparece en las pestañas, incluido el acceso, y en la aplicación instalada. El manifiesto ofrece PNG de 192×192 y 512×512, renderizados desde el archivo limitado de la instalación en Storage; nunca se buscan URL arbitrarias. Sin archivo válido, conserva el símbolo del producto o la inicial de la marca. Quitar el archivo restaura ese dibujo. Es la marca de la instalación, no de cada organización. El navegador puede guardar una instalación anterior en caché; reinstala la aplicación para comprobar un nuevo ícono.

### CSS personalizado

En la misma página **Marca de la instalación**, el administrador de la instalación puede agregar CSS para ajustes visuales finos en el login y en las pantallas de todas las organizaciones. La hoja se aplica globalmente, sin reiniciar el servidor, y se puede quitar borrando el contenido y guardando.

Por seguridad, no es un editor de CSS sin restricciones: acepta selectores de clase y propiedades visuales de color, borde, sombra y tipografía. Rechaza selectores globales o por ID, reglas `@`, URL y cargas remotas, funciones fuera de `rgb`/`rgba`/`hsl`/`hsla`/`var`/`calc`/`min`/`max`/`clamp`, comentarios, escapes, scripts, `!important` y propiedades de diseño o posicionamiento. El límite es 16 KB. Si una hoja guardada deja de superar la validación, no se aplica y la página Marca muestra el motivo. Como esta configuración pertenece a la instalación, también afecta a todas las organizaciones que atiende; revisa las pantallas después de guardar.

El editor tiene **dos campos**. El primero vale en los dos temas; el segundo, **CSS del tema oscuro**, vale solo con el tema oscuro activo — se aplica con el alcance del tema, así que una regla escrita allí no aparece en el claro. Es la forma de elegir un color que funcione en el oscuro sin estropear el claro. Las dos hojas se validan juntas: si cualquiera tiene una regla no válida, no se aplica ninguna y la página Marca indica qué campo corregir.

Ejemplo:

```css
.text-muted-foreground {
	color: #52645a;
}

.rounded-md {
	border-radius: 12px;
}
```

**Color por sección del menú lateral.** El menú tiene clases estables, pensadas para este CSS. Todo grupo lleva `nav-grupo`, y cada uno lleva también la suya: `nav-grupo-atendimento`, `nav-grupo-crm`, `nav-grupo-ia`, `nav-grupo-canais`, `nav-grupo-analise` y `nav-grupo-organizacao` (la del pie, con Configuración y Ayuda), más `nav-grupo-modulos` en el grupo Módulos, que solo aparece cuando la organización tiene un módulo conectado activo. Cada destino tiene la suya: `nav-item-inbox`, `nav-item-kanban`, `nav-item-crm` (el enlace "Ver todo en CRM") y así sucesivamente. El ítem de la pantalla abierta — y solo él — lleva también `nav-item-ativo`. Estas clases forman parte del contrato de la pantalla y no cambian entre versiones; las clases utilitarias de Tailwind, sí.

`nav-item-ativo` es lo que resuelve el contraste del ítem abierto: es el único que ya tiene fondo en el color de destaque, y una regla que pinta el menú entero (`.nav-grupo-crm .rounded-md:hover`) también lo alcanza. Como el validador no acepta selector por atributo ni `:not()`, usa la clase: dale al ítem abierto un color propio, o repite en él el fondo neutro del menú.

```css
.nav-grupo .rounded-md { background-color: #f4f1ea; }
.nav-grupo .rounded-md:hover { background-color: #e9e4d8; }
.nav-grupo .nav-item-ativo, .nav-grupo .nav-item-ativo:hover { background-color: #2f6f8f; color: #ffffff; }
```

Empieza el selector del ítem abierto por `.nav-grupo`, como en la regla del grupo: con el mismo peso, gana la regla que viene después; `.nav-item-ativo` solo pierde ante `.nav-grupo .rounded-md`, y el ítem abierto queda con texto blanco sobre el fondo neutro.

**Color por sección del contenido.** El contenedor del contenido de toda pantalla lleva `tela-secao` y, cuando la ruta está en el registro de navegación, también la de la sección: `tela-secao-atendimento`, `tela-secao-crm`, `tela-secao-ia`, `tela-secao-canais`, `tela-secao-analise` y `tela-secao-organizacao` — con ella, `.tela-secao-crm .rounded-lg { border-top-color: #1d4ed8; }` vale solo en las pantallas de CRM. Una ruta fuera del registro queda solo con `tela-secao`.

Para pintar el texto del menú, apunta a `text-muted-foreground` dentro del grupo, no a `rounded-md`. El título del grupo y los enlaces tienen las dos, pero el ítem de la pantalla abierta solo tiene `rounded-md`: ya tiene fondo en el color de destaque, y un color de texto elegido para el fondo del menú puede desaparecer sobre él. Como `text-muted-foreground` es de Tailwind, revisa el menú después de actualizar. El color del ejemplo es para el tema claro; en el oscuro, repite la regla en el campo **CSS del tema oscuro** con un color claro.

```css
.nav-grupo .text-muted-foreground {
	color: #3d4f45;
}

.nav-grupo-crm .text-muted-foreground {
	color: #2f6f8f;
}
```

**Si el CSS deja las pantallas ilegibles.** Una hoja válida todavía puede ocultar texto (color transparente, fuente de tamaño cero) o cubrir la pantalla con una sombra — incluso el login y la propia página Marca. Para salir, abre la página con `?sem_css=1` en la dirección: carga sin el CSS personalizado, solo para ti. Entra por `/login?sem_css=1`, luego abre `/admin/marca?sem_css=1` escribiendo la dirección, borra **los dos** campos (tema claro y tema oscuro) y guarda. Sin acceso a la pantalla, desde el servidor: `psql "$SUPABASE_DB_URL" -c "delete from public.platform_config where chave in ('APP_CUSTOM_CSS', 'APP_CUSTOM_CSS_DARK');"` — ambas hojas dejan de aplicarse en hasta 30 segundos. Borrar solo la clave del claro mantiene activa la del oscuro cuando el tema oscuro está encendido. Paso a paso en [`runbooks/css-personalizado.md`](runbooks/css-personalizado.md) (en portugués).

El archivo se acepta **por sus bytes, no por su extensión**. Renombrar un `.svg` a `.png` no engaña: el sistema lee el contenido, lo rechaza y dice por qué. Esto no es quisquillosidad — SVG es XML y puede llevar script, que se ejecutaría si alguien abriera la imagen directamente por su dirección, en un bucket que es público por necesidad.

Quien prefiera alojarlo por su cuenta puede seguir haciéndolo, por el `.env`:

```bash
APP_LOGO_URL=https://cdn.tuempresa.com/logo.svg
```

Entre los dos, **el archivo subido desde la pantalla gana a la URL del `.env`** — quien lo subió expresó la elección más reciente. Y quitar el logo de una organización **devuelve el de la instalación**, no "ninguno": las capas caen una sobre otra en vez de borrarse.

### Las tres variables del `.env`, y su papel real

```bash
APP_NAME=Ventas Turbo CRM
APP_LOGO_URL=https://cdn.tuempresa.com/logo.svg
APP_ACCENT_HEX=#7a5cd6
```

El `install.sh` pregunta **dos** de ellas y las graba: el `APP_NAME` (Enter mantiene el valor por defecto) y el `APP_ACCENT_HEX` (Enter usa el color del sistema). No pregunta por `APP_LOGO_URL` — el camino normal del logo es subir el archivo desde la pantalla, y esa clave existe para quien prefiera alojarlo por su cuenta.

> El color se pide con validador: solo pasa `#` + 6 dígitos. Es más estrecho de lo que acepta la pantalla, y es a propósito — los **correos de acceso** (confirmación de cuenta y recuperación de contraseña) leen esa clave del `.env`, y solo reconocen esa forma. Un `#abc` o un `7a5cd6` pintaría la interfaz con tu color y dejaría el verde del producto en el primer correo que abre tu cliente.

> ⚠️ **Cambiar el color por la pantalla después NO reescribe los correos de acceso.** Su texto vive dentro de Supabase (GoTrue), no en el CRM, y quien lo empuja hasta allí es el `marca-emails.sh` — que lee el **`.env`**, no la base de datos. Para que los correos acompañen un color cambiado en `/admin/marca`: ajusta también el `APP_ACCENT_HEX` en el `.env` y ejecuta `bash hostgator-setup-kit/marca-emails.sh`. Por eso importa la entrevista del instalador: es el único momento en que las dos puntas nacen iguales sin que nadie necesite saber esto.

Qué son exactamente esas variables: **semilla y piso de rollback.**

- **Semilla** — en la primera lectura, lo que esté en el `.env` se graba en la base de datos. Así una instalación nueva ya nace con tu nombre.
- **Piso de rollback** — si vuelves a una versión anterior del sistema, el `agent.sh` revierte la **imagen**, no la **base de datos**. La marca que sobrevive a cualquier vuelta atrás es la que está en el `.env`.

Después de la primera lectura, **manda la base de datos**. Cambiar el color por la pantalla no pide `docker compose up -d`, no pide reinicio, no pide nada: la lectura se hace en cada carga de página, con una caché corta que la propia pantalla invalida al guardar.

### Por qué esto es configuración, y no una edición de código

Cambiar la marca editando los archivos fuente funciona **una vez**. En el siguiente `bash update.sh`, la imagen nueva sobrescribe el parche y la marca de tu cliente vuelve a ser la nuestra — normalmente sin que nadie lo note, hasta que lo ve el cliente.

La configuración sobrevive a toda actualización. Por eso la marca se lee en tiempo de ejecución y nunca se incrusta en la compilación: **una única imagen Docker sirve para cualquier marca**. Por la misma razón no existe "imagen con tu marca": el `update.sh` reescribe la línea `APP_IMAGE` del `.env` en cada actualización, y tu imagen sería sustituida por la nuestra en silencio, en una actualización de rutina.

---

## Marca por organización

**Una instalación atiende a varias organizaciones, y cada una puede tener su propia marca.** El admin de cada organización abre `Configurações → Marca` (`/app/settings/marca`) y define el **nombre**, el **color** y el **logo** de ella — sin necesitarte, y sin ver a las demás.

La frontera, que es deliberada:

| Dónde | Qué marca aparece |
|---|---|
| `/login`, registro, recuperación de contraseña, verificación en dos pasos | La de la **instalación** (la tuya) |
| Dentro del sistema (`/app/...`), después de entrar | La de la **organización**, si la tiene; si no, la de la instalación |
| Correos de acceso (confirmación de cuenta, recuperación de contraseña) | La de la **instalación** |
| Invitación de equipo, correos de LGPD | La de la **organización** que los envió |
| Pantalla de consentimiento de OpenAI (IA › Credenciales › Conectar la suscripción de ChatGPT) | La de la **organización**, si la tiene; si no, la de la instalación |

El motivo de que el login quede fuera no es una limitación: **antes de que la persona entre, el sistema no sabe de qué organización es.** Pintar el login con el color de alguna de ellas sería elegir una a ciegas.

**El nombre sugerido en el inicio de sesión de la suscripción de ChatGPT también sigue la marca** — y sigue siendo solo una sugerencia. El campo “Nombre” de la pantalla de consentimiento de OpenAI se abre con el nombre de tu marca (el de la organización, si tiene uno; si no, el de la instalación), y quien conecta puede cambiarlo ahí mismo antes de continuar. El panel de conexión muestra el nombre que va a aparecer y avisa que se puede editar.

Esto no vuelve obsoleta la instalación dedicada — ver la comparación de abajo, que sigue valiendo por infraestructura, aislamiento y discurso de venta.

### Lo que todavía no es configurable

Directo, para que no lo descubras delante del cliente. Cada línea trae la razón medida, no la excusa:

- **Dominio por organización.** Una instalación, un dominio. No hay columna de dominio en el esquema, la bifurcación por host en `proxy.ts` es un NOOP declarado (existe solo como documentación de la topología pretendida), y en el Edge no hay base de datos que consultar antes de decidir a quién pertenece ese host. El cliente que exige su propio dominio pide **instalación dedicada**.
- **Tipografía.** La tipografía es la misma en toda instalación. `next/font` resuelve en tiempo de **build**, y la imagen que baja tu VPS ya viene construida — un selector de fuente en el panel guardaría un valor que nadie leería. (La fuente es la Atkinson Hyperlegible, elegida por el Braille Institute por legibilidad; cambiarla no altera la percepción de marca y empeora la lectura de quien pasa el día dentro del sistema.)
- **Tema.** El par claro/oscuro es del design system. Tu marca mueve el **accent** — lo que es acción, destaque y foco — y deliberadamente **no** mueve el fondo de la página: el fondo es el mismo en toda marca, y por eso el color de la barra del navegador también.
- **El informe de LGPD del titular no lleva tu marca — y es a propósito.** Ver la sección propia más abajo.
- **La alarma de presupuesto de IA** todavía sale con nuestra marca. Es la única fuga conocida, y se queda: hoy esa alarma no tiene ninguna programación conectada, así que arreglar su marca no cambiaría nada que alguien vea. Sale cuando la alarma tenga un cron de verdad.
- **Dos nombres técnicos no cambian**: la cabecera `X-Deskcomm-Signature` de los webhooks de salida y la cookie de sesión. El primero es un contrato con sistemas de terceros que ya verifican ese nombre; renombrarlo tumbaría la integración de un cliente **en silencio** — el receptor no da error, simplemente deja de reconocer.

---

## Los correos

### Los correos de acceso — el primer artefacto que recibe el cliente de tu cliente

La confirmación de cuenta y la recuperación de contraseña **no las envía el sistema**: quien las monta y las dispara es el servicio de autenticación de Supabase. Ningún código nuestro corre ahí dentro — es texto que hay que **empujar** hasta allá por API.

Por eso el kit trae un script propio:

```bash
bash hostgator-setup-kit/marca-emails.sh
```

Sube el asunto y el cuerpo de los dos correos con **tu** nombre y **tu** color, y de paso configura la dirección de retorno del enlace (que ningún script configuraba antes, y es requisito para que el enlace funcione). El `install.sh` lo llama solo, justo después de crear el proyecto Supabase; el `update.sh` también lo llama, para que una instalación antigua reciba esto en la primera actualización.

**Si no tiene la clave de acceso de la API de Supabase** (`SUPABASE_ACCESS_TOKEN`), no falla y no tumba la instalación: imprime exactamente qué hacer a mano en el panel de Supabase y sale con éxito. Ese es el caso de quien creó el proyecto por el panel y pegó las credenciales, en vez de dejar que lo creara el instalador.

> ⚠️ **Si vas a hacerlo a mano, atención al carácter.** El enlace de la plantilla tiene que llevar `&token_hash=`, con **`&`**, nunca `?`. Con `?` la dirección queda con dos signos de interrogación, el sistema pierde el token y el usuario cae en una pantalla que dice que el enlace expiró — cuando el problema es la plantilla. En ese caso el sistema ahora **nombra la causa** en vez de decir solo "enlace inválido".

### Invitación de equipo y correos de LGPD

Salen con la marca de la **organización** que los originó — porque quien procesó la solicitud, dentro del producto de tu cliente, es el sistema de tu cliente.

Para enviarlos, rellena las dos variables (el `install.sh` pregunta las dos):

```bash
RESEND_API_KEY=re_...
RESEND_FROM_EMAIL=no-responder@tuempresa.com
```

**La dirección tiene que ser de un dominio verificado en TU cuenta de Resend.** Ese es el único pedazo que la marca no resuelve: el nombre que aparece en la bandeja de entrada es la marca; la dirección es de quien aloja.

**Dejarlas en blanco es una elección soportada, no un defecto.** Sin ellas, el sistema no intenta enviar y no falla callado: la invitación muestra el enlace de aceptación **en la propia pantalla**, para que lo copies y lo mandes por donde quieras, y la exportación de LGPD queda pendiente de revisión en vez de desaparecer. Antes, una dirección en blanco hacía que todo envío fallara allá en Resend con un mensaje opaco, y el operador se iba a cazar red, contenedor y clave por culpa de una variable vacía.

### La dirección de soporte que ven tus clientes

```bash
SUPPORT_EMAIL=soporte@tuempresa.com
```

Aparece en las pantallas de cuenta suspendida y de cobro. **Vacío significa vacío:** la pantalla simplemente no muestra ninguna dirección — nunca cae de vuelta en la nuestra. En una pantalla de cuenta suspendida eso importa: quien suspendió fuiste tú, no nosotros.

---

## El informe de LGPD es lo único que NO lleva tu marca

Cuando un titular de datos ejerce el derecho del Art. 18 II de la LGPD — la ley brasileña de protección de datos —, el sistema genera un informe en PDF. Ese documento **no lleva marca ninguna** — ni la nuestra, ni la tuya, ni logo, ni color. Nombra al **controlador**: la razón social de la organización, más el encargado (DPO).

Esto es decisión de producto, no un ítem olvidado. En un documento que responde a un derecho legal, quien es nombrado responde por los datos. **Tú eres operador, no controlador.** Cambiar el nombre ahí por tu marca no sería "completar el whitelabel" — sería empeorar: hoy el nombre que aparecía era obviamente el del software, y después parecería la declaración de quien responde jurídicamente por los datos de esas personas.

**Lo que eso te pide en la instalación:** revisa la **Razão social** — la razón social — de cada organización en `Configurações → Empresa`. Nace igual al nombre comercial (es lo que el instalador tiene para darle), y un nombre comercial impreso como razón social en un documento jurídico es el tipo de error que solo aparece cuando alguien reclama.

El correo que entrega el enlace de la exportación es otra cosa y sí lleva la marca de la organización: dice quién **operó**. El PDF dice quién **responde**. Son papeles distintos, y por eso los dos cargan nombres distintos.

---

## ¿Un cliente por instalación, o todos en una sola?

El sistema es multi-tenant desde la primera línea: una instalación atiende a varias organizaciones, y el aislamiento entre ellas se verifica en el CI en cada cambio — un usuario de una organización no ve ninguna fila de otra. No es promesa de marketing: es el test `tests/invariants/rls-isolation.test.ts`, que crea dos organizaciones y prueba la no-filtración por el mismo camino de autenticación que usa producción.

Aun así, los dos modelos sirven a propósitos diferentes:

| | Una instalación por cliente | Una instalación para todos |
|---|---|---|
| **Marca** | La de cada cliente, incluso en la pantalla de entrada | La tuya en el login; la de cada organización dentro del sistema |
| **Coste de infraestructura** | Una VPS por cliente | Una VPS |
| **Fallo** | Aislado | Alcanza a todos |
| **Actualización** | Una por vez, se puede escalonar | Todos de una vez |
| **Datos del cliente** | Físicamente separados | Separados por RLS |
| **Mejor para** | Revender con la marca del cliente | Tu propia operación atendiendo varias cuentas |

Si tu cliente pregunta "¿dónde quedan mis datos?", la instalación dedicada tiene la respuesta más simple de dar — y de defender.

### Socio con su propia cartera de clientes

Existe un nivel intermedio entre el administrador de la instalación y el cliente, y **no** es un `platform_admin` con menos poder: es una **organización habilitada como agencia**. Quien administra esa organización crea las organizaciones de sus propios clientes y entra en ellas para administrarlas, sin ver tus organizaciones ni las de otra agencia.

El módulo `agencias` nace **apagado** (`lib/instalacao/modulos.ts`, clave `MODULO_AGENCIAS`). Apagado, la pantalla no existe, las rutas responden 404 y la base rechaza (`fn_agencias_ligado`). Encendido, habilitas la organización en **Admin de la plataforma → Tenants → [organización]** (`app/admin/(protected)/tenants/[id]/page.tsx`), defines el **límite de clientes** y eliges si esos clientes entran en el acuerdo comercial de la agencia.

- **Qué ve.** Solo su propia cartera: `Configuración → Empresa → Organizaciones clientes` (`app/app/settings/organizacoes/page.tsx`) lista los vínculos de esa agencia, y la policy `agencia_clientes_leitura` no devuelve ninguna fila de otra.
- **Qué crea.** `fn_agencia_criar_cliente` crea la organización, el vínculo con la agencia y el recibo de la creación en la misma transacción, dentro del límite. Con cobro activo, solo crea si marcaste los clientes como incluidos.
- **Cómo entra.** No se vuelve miembro: abre una sesión de hasta una hora (`fn_agencia_abrir_cliente`) con el nombre de la agencia en la auditoría (`agency.session_started`), y el vínculo no puede convertirse en invitación, membership ni token permanente (`fn_agencia_barrar_acesso_permanente`).
- **La prueba.** `tests/invariants/agencias.test.ts` prueba, por el camino de autenticación que usa producción, que la agencia no lee la organización ajena ni abre el cliente de otra agencia.

**Lo que este nivel no hace:** no factura a los clientes del socio (el cobro del revendedor es otra cosa, [ADR-0004](adr/0004-cobranca-do-revendedor.md)); no entrega la organización creada a un responsable — la creación no pide correo, así que la organización nace sin nadie con acceso, e invitar a quien va a usarla es un paso aparte; no da dominio propio por organización; y no es una jerarquía de varios niveles (una agencia no crea otra agencia, `agencia_cliente_nao_pode_ser_agencia`). Para operar la cartera con salud, modelo de agente y aceptación por cliente, lo que existe es la administración de la plataforma — la consola de agencia sigue siendo un [borrador](specs/19-spec-console-de-agencia.md).

---

## El argumento jurídico que cierra ventas en Brasil

La **Resolución CD/ANPD nº 19/2024** volvió obligatorias las cláusulas contractuales estándar para la **transferencia internacional de datos personales**, con el plazo de adecuación cerrado el **23 de agosto de 2025**.

Todo cliente tuyo que use un CRM extranjero realiza esa transferencia y necesita el artefacto contractual. Alojando en una VPS en Brasil, **el CRM en sí no transfiere datos fuera del país** — y, para él, la obligación no se aplica.

⚠️ **La salvedad es la IA, y vale para casi toda instalación.** La frase de arriba solo es completa mientras ningún proveedor de IA extranjero esté activado. La atención automática envía la conversación al proveedor que el cliente conectó (Anthropic, OpenAI, Google, DeepSeek u OpenRouter, todos fuera de Brasil). Jev, cuando el administrador lo activa en IA › Proveedores, envía cada mensaje de los clientes a TypeSafe AI, en Estados Unidos, uno por vez y sin el resto de la conversación, después de borrar CPF, teléfono y correo electrónico. Cada tarea de Jev tiene su finalidad — medir el clima de la conversación, notar intentos de manipular la atención automática, elegir qué agente atiende, notar pedidos de hablar con una persona o de dejar de recibir mensajes y leer la respuesta del cliente a un seguimiento — y todas usan solo ese mensaje, por separado. Para elegir el agente, van junto las intenciones que la propia empresa registró en el enrutador; para leer la respuesta al seguimiento, las salidas y la pista que creó en el paso “Clasificar (IA)” del flujo (textos de ella, no del cliente). En esos flujos hay transferencia internacional, y las cláusulas estándar valen para ellos. Jev viene desactivado y pide el consentimiento de quien administra antes de enviar nada; la IA de atención, no. Fuera de la IA hay un solo caso: cuando el administrador registra una clave de Mapas en IA › Proveedores (desactivado por defecto), las coordenadas del pin de ubicación que el cliente envía por WhatsApp van a Google, fuera de Brasil, para volver con la calle y la ciudad aproximadas — y ese flujo también es transferencia internacional.

⚠️ **No lo vendas como "servidor en Brasil = conformidad con la LGPD".** Eso es falso y un abogado lo desmonta en la primera pregunta: la conformidad depende de base legal, finalidad, seguridad y derechos del titular. El argumento correcto y defendible es el de arriba: sin transferencia internacional, no hay exigencia de cláusulas estándar.

---

## Operación

Cada instalación trae los scripts en `hostgator-setup-kit/`:

| Comando | Qué hace |
|---|---|
| `bash update.sh` | Actualiza. Hace copia de seguridad de la base de datos **antes**, reaplica el esquema de forma idempotente y verifica la salud al final |
| `bash backup.sh` / `restore.sh` | Copia de seguridad y restauración |
| `bash reset-password.sh` | Redefine la contraseña de un usuario |
| `bash reset-mfa.sh` | Quita la verificación en dos pasos a quien perdió el aparato |
| `bash healthcheck.sh` | Diagnóstico de la instalación |

¿Tienes clientes usando el sistema? Antes de actualizar, lee [Atualizar com cliente no ar](ATUALIZANDO.md#atualizar-com-cliente-no-ar) (solo en portugués): cuánto esperar, cómo elegir la versión y cómo volver atrás.

El `reset-mfa.sh` es el que más vas a usar: la verificación en dos pasos es obligatoria para administradores, y cambiar de móvil sin guardar los códigos de recuperación es la llamada de soporte más común.

---

## Requisitos por instalación

**4 GB de RAM recomendados** (la stack levanta con 2 GB, pero opera al límite — el WAHA usa ~150 MB por sesión de WhatsApp), puertos 80 y 443, Docker Compose v2 y un dominio con registro A apuntando a la IP. La VPS no compila nada — baja una imagen lista. El certificado HTTPS se emite automáticamente en el primer acceso.

Guía completa de instalación: [`hostgator-setup-kit/README.md`](../hostgator-setup-kit/README.md).

---

*Última actualización: 14 de agosto de 2026 — revisión completa después del épico de marca propia. Las dos frases más citadas de este documento ("colores, tipografías y tema no son configurables" y "la marca es por instalación, no por organización") dejaron de ser verdaderas y fueron reescritas con el límite honesto de hoy.*

*Este documento existe en tres idiomas, y el requisito que la versión anterior de este pie nombraba fue pagado: las traducciones llevan en la primera línea un sello con el hash del original, y editar `docs/white-label.md` sin volver a sellar reprueba `pnpm test:unit`. Después de traducir, vuelve a sellar con `pnpm exec tsx scripts/selar-traducao.ts --todas`.*

*Los tres README quedaron **fuera** del sello a propósito. Son el archivo más editado del repositorio: con sello, cada arreglo se volvería un PR bloqueado hasta que ~490 líneas fueran retraducidas dos veces — y el desenlace realista de eso no es traducción al día, es alguien volviendo a sellar sin traducir, que es la única manera de que el sello muera. Entran cuando alguien quiera pagar ese coste con los ojos abiertos.*

## Un logo para cada tema

En **Marca**, **Logo** sigue siendo la imagen predeterminada (tema claro y correo electrónico). **Logo para el tema oscuro (opcional)** acepta una segunda imagen PNG o JPG de hasta 512 KB, preparada para fondos oscuros. Aparece sin marco blanco en el menú lateral, la pantalla de acceso de la instalación y la vista previa. Sin la segunda imagen, el logo predeterminado conserva la protección blanca en el tema oscuro. Cada archivo se elimina por separado; quitar el oscuro restaura el comportamiento anterior.

Una organización que sube su propio logo predeterminado deja de heredar la imagen oscura de la instalación, evitando mezclar marcas. Sin logos propios, hereda el par de la instalación. El acceso siempre usa la marca de la instalación. [Compatibilidad y reversión](runbooks/logo-por-tema.md).
