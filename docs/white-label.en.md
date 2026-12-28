<!-- traduzido-de: docs/white-label.md@767570d212bb -->

[🇧🇷 Português](white-label.md) · 🇺🇸 English · [🇪🇸 Español](white-label.es.md)

# Installing for clients (agencies and resellers)

A guide for whoever installs DeskcommCRM **for other companies** — agency, consultancy, reseller — and charges for it.

The license is MIT: you may modify it, host it for third parties, resell it and charge whatever you want. There is no royalty, no clause forbidding commercial hosting, and there is no paid edition that locks features away from your client.

---

## Changing the brand

**From the screen, and without restarting anything.** In `/admin/marca` you change the **system name** and the **brand color**. You save, you reload, and the whole interface is already repainted — the sidebar, the buttons, the focus ring, the tab title and the browser icon.

The color is **derived**, not applied raw: one hex yields eleven shades in both themes (light and dark), with a contrast floor computed per role and per surface. If the color you picked would be illegible as button text in the dark theme, the system walks the steps it needs and the screen **shows you** which shade each thing will land on, before you save. None of that "I picked yellow and the button turned white on white".

**The logo too.** On the same screen you **upload the file** — PNG or JPG, up to 512 KB. It goes to your own installation's storage and takes effect right away, with no restart and without you hosting an image anywhere. Fixed height, free width, so that artwork of any proportion is not distorted; with no logo, the name shows up as text.

**And the application and browser icon.** Below the logo, this field accepts a square PNG or JPG up to 512 KB, preferably 512×512 or larger. The same image identifies browser tabs, including login, and the installed app. The manifest supplies 192×192 and 512×512 PNGs, rendered from the bounded installation file in Storage; arbitrary URLs are never fetched. Without a valid file, the product symbol or brand initial remains. Removing the file restores that drawing. This is installation branding, not per-organization branding. Browsers may cache an existing installation; reinstall the app to check a new icon.

### Custom CSS

On the same **Installation Brand** page, the installation administrator can add CSS for fine visual adjustments to the login and the screens of every organization. The stylesheet applies globally without restarting the server, and can be removed by clearing the field and saving.

For safety, this is not an unrestricted CSS editor: it accepts class selectors and visual color, border, shadow, and typography properties. It rejects global or ID selectors, `@` rules, URLs and remote loading, functions other than `rgb`/`rgba`/`hsl`/`hsla`/`var`/`calc`/`min`/`max`/`clamp`, comments, escapes, scripts, `!important`, and layout or positioning properties. The limit is 16 KB. If a saved stylesheet no longer passes validation, it is not applied and the Brand page shows the reason. Because this setting belongs to the installation, every organization it serves is affected; review the screens after saving.

The editor has **two fields**. The first applies to both themes; the second, **Dark theme CSS**, applies only while the dark theme is active — it is emitted scoped to the theme, so a rule written there never shows up in the light theme. That is how to pick a color that works in the dark without ruining the light one. Both stylesheets are validated together: if either has an invalid rule, neither is applied and the Brand page says which field to fix.

Example:

```css
.text-muted-foreground {
	color: #52645a;
}

.rounded-md {
	border-radius: 12px;
}
```

**Color per section of the side menu.** The menu has stable classes meant for this CSS. Every group has `nav-grupo`, and each one also has its own: `nav-grupo-atendimento`, `nav-grupo-crm`, `nav-grupo-ia`, `nav-grupo-canais`, `nav-grupo-analise` and `nav-grupo-organizacao` (the footer, with Settings and Help), plus `nav-grupo-modulos` on the Modules group, which only shows up when the organization has an active connected module. Each destination has its own too: `nav-item-inbox`, `nav-item-kanban`, `nav-item-crm` (the "See all in CRM" link), and so on. The item of the open screen — and only it — also carries `nav-item-ativo`. These classes are part of the screen contract and do not change between releases; the Tailwind utility classes do.

`nav-item-ativo` is what solves the contrast of the open item: it is the only one that already has a background in the accent color, and a rule that paints the whole menu (`.nav-grupo-crm .rounded-md:hover`) reaches it too. Since the validator accepts neither attribute selectors nor `:not()`, use the class: give the open item its own color, or repeat the menu's neutral background on it.

```css
.nav-grupo .rounded-md { background-color: #f4f1ea; }
.nav-grupo .rounded-md:hover { background-color: #e9e4d8; }
.nav-grupo .nav-item-ativo, .nav-grupo .nav-item-ativo:hover { background-color: #2f6f8f; color: #ffffff; }
```

Start the open item's selector with `.nav-grupo`, as in the group rule: with equal weight, the later rule wins; `.nav-item-ativo` alone loses to `.nav-grupo .rounded-md`, and the open item ends up with white text on the neutral background.

**Color per section of the content.** Every screen's content container carries `tela-secao` and, when the route is in the navigation registry, the section's class too: `tela-secao-atendimento`, `tela-secao-crm`, `tela-secao-ia`, `tela-secao-canais`, `tela-secao-analise` and `tela-secao-organizacao` — with it, `.tela-secao-crm .rounded-lg { border-top-color: #1d4ed8; }` applies only on CRM screens. A route outside the registry keeps only `tela-secao`.

To color the menu text, target `text-muted-foreground` inside the group, not `rounded-md`. The group title and the links have both, but the item of the open screen only has `rounded-md`: it already has a background in the accent color, and a text color chosen for the menu background can disappear on top of it. Since `text-muted-foreground` comes from Tailwind, check the menu after updating. The color in the example is for the light theme; for the dark one, repeat the rule in the **Dark theme CSS** field with a light color.

```css
.nav-grupo .text-muted-foreground {
	color: #3d4f45;
}

.nav-grupo-crm .text-muted-foreground {
	color: #2f6f8f;
}
```

**If the CSS makes the screens unreadable.** A valid stylesheet can still hide text (transparent color, zero font size) or cover the screen with a shadow — including the login and the Brand page itself. To get out, open the page with `?sem_css=1` in the address: it loads without the custom CSS, only for you. Sign in through `/login?sem_css=1`, then open `/admin/marca?sem_css=1` by typing the address, clear **both** fields (light and dark theme) and save. Without access to the screen, from the server: `psql "$SUPABASE_DB_URL" -c "delete from public.platform_config where chave in ('APP_CUSTOM_CSS', 'APP_CUSTOM_CSS_DARK');"` — both stylesheets stop applying within 30 seconds. Deleting only the light key keeps the dark one active whenever the dark theme is on. Step by step in [`runbooks/css-personalizado.md`](runbooks/css-personalizado.md) (in Portuguese).

The file is accepted **by its bytes, not by its extension**. Renaming an `.svg` to `.png` fools nothing: the system reads the content, refuses it and says why. This is not fussiness — SVG is XML and can carry script, which would run if someone opened the image directly by its address, in a bucket that is public by necessity.

If you would rather host it yourself, you still can, through the `.env`:

```bash
APP_LOGO_URL=https://cdn.yourcompany.com/logo.svg
```

Between the two, **the file uploaded from the screen beats the `.env` URL** — whoever uploaded it expressed the more recent choice. And removing an organization's logo **gives back the installation's**, not "none": the layers fall back onto one another instead of erasing.

### The three `.env` variables, and what they really do

```bash
APP_NAME=Turbo Sales CRM
APP_LOGO_URL=https://cdn.yourcompany.com/logo.svg
APP_ACCENT_HEX=#7a5cd6
```

`install.sh` asks for **two** of them and writes them down: `APP_NAME` (Enter keeps the default) and `APP_ACCENT_HEX` (Enter uses the system color). It does not ask for `APP_LOGO_URL` — the normal path for the logo is uploading the file from the screen, and this key exists for whoever would rather host it themselves.

> The color is asked with a validator: only `#` + 6 digits gets through. That is narrower than what the screen accepts, and deliberately so — the **access e-mails** (account confirmation and password recovery) read this key from the `.env`, and they recognize that form only. A `#abc` or a `7a5cd6` would paint the interface with your color and leave the product's green in the first e-mail your client opens.

> ⚠️ **Changing the color from the screen afterwards does NOT rewrite the access e-mails.** Their text lives inside Supabase (GoTrue), not in the CRM, and what pushes it there is `marca-emails.sh` — which reads the **`.env`**, not the database. For the e-mails to follow a color changed in `/admin/marca`: adjust `APP_ACCENT_HEX` in the `.env` as well and run `bash hostgator-setup-kit/marca-emails.sh`. This is why the installer interview matters: it is the only moment when both ends are born identical without anyone having to know about this.

What these variables are, exactly: **seed and rollback floor.**

- **Seed** — on the first read, whatever is in the `.env` is written to the database. That is how a new installation is born already carrying your name.
- **Rollback floor** — if you roll back to an earlier version of the system, `agent.sh` reverts the **image**, not the **database**. The brand that survives any rollback is the one in the `.env`.

After the first read, **the database rules**. Changing the color from the screen does not ask for `docker compose up -d`, does not ask for a restart, does not ask for anything: the read happens on every page load, with a short cache that the screen itself invalidates on save.

### Why this is configuration, and not a code edit

Changing the brand by editing the source files works **once**. On the next `bash update.sh`, the new image overwrites the patch and your client's brand becomes ours again — usually without anyone noticing, until the client does.

Configuration survives every update. That is why the brand is read at runtime and never baked into the build: **a single Docker image serves any brand**. For the same reason there is no "image with your brand": `update.sh` rewrites the `APP_IMAGE` line of the `.env` on every update, and your image would be silently replaced by ours, in a routine update.

---

## Brand per organization

**One installation serves several organizations, and each one may have its own brand.** The admin of each organization opens `Configurações → Marca` (`/app/settings/marca`) and defines its **name**, **color** and **logo** — without needing you, and without seeing the others.

The boundary, which is deliberate:

| Where | Which brand shows up |
|---|---|
| `/login`, sign-up, password recovery, two-step verification | The **installation's** (yours) |
| Inside the system (`/app/...`), after signing in | The **organization's**, if it has one; otherwise the installation's |
| Access e-mails (account confirmation, password recovery) | The **installation's** |
| Team invite, LGPD e-mails | The **organization's** that sent them |
| OpenAI consent screen (AI › Credentials › Connect the ChatGPT subscription) | The **organization's**, if it has one; otherwise the installation's |

The reason login is left out is not a limitation: **before the person signs in, the system does not know which organization they belong to.** Painting the login with the color of one of them would be picking one in the dark.

**The suggested name in the ChatGPT subscription login also follows the brand** — and it is still only a suggestion. The “Name” field on OpenAI's consent screen opens with your brand's name (the organization's, if it has one; otherwise the installation's), and whoever connects can change it right there before continuing. The connection panel shows the name that will appear and says it can be edited.

This does not make the dedicated installation obsolete — see the comparison below, which still holds on infrastructure, isolation and sales pitch.

### What is not configurable yet

Straight to the point, so that you do not find out in front of the client. Each line carries the measured reason, not the excuse:

- **Domain per organization.** One installation, one domain. There is no domain column in the schema, the host-based branching in `proxy.ts` is a declared NOOP (it exists only as documentation of the intended topology), and at the Edge there is no database to query before deciding whom that host belongs to. A client who demands their own domain is asking for a **dedicated installation**.
- **Font.** Typography is the same in every installation. `next/font` resolves at **build** time, and the image your VPS downloads already arrives built — a font picker in the panel would save a value that nothing would read. (The font is Atkinson Hyperlegible, chosen by the Braille Institute for legibility; swapping it does not change brand perception and makes reading worse for whoever spends the day inside the system.)
- **Theme.** The light/dark pair belongs to the design system. Your brand moves the **accent** — what is action, highlight and focus — and deliberately does **not** move the page background: the background is the same under every brand, and that is why the browser bar color is too.
- **The LGPD data-subject report does not carry your brand — and that is on purpose.** See its own section below.
- **The AI budget alarm** still goes out with our brand. It is the only known leak, and it stays: today that alarm has no schedule wired to it at all, so fixing its brand would change nothing anyone sees. It goes out when the alarm gets a real cron.
- **Two technical names do not change**: the `X-Deskcomm-Signature` header of outbound webhooks and the session cookie. The first is a contract with third-party systems that already check that name; renaming it would break a client's integration **silently** — the receiver raises no error, it merely stops recognizing.

---

## The e-mails

### The access e-mails — the first artifact your client's client receives

Account confirmation and password recovery **are not sent by the system**: what assembles and fires them is Supabase's authentication service. No code of ours runs in there — it is text that has to be **pushed** over there by API.

That is why the kit ships a script of its own:

```bash
bash hostgator-setup-kit/marca-emails.sh
```

It uploads the subject and the body of both e-mails with **your** name and **your** color, and on top of that configures the link's return address (which no script configured before, and which is a prerequisite for the link to work at all). `install.sh` calls it by itself, right after creating the Supabase project; `update.sh` calls it too, so that an old installation receives this on its first update.

**If it does not have the Supabase API access key** (`SUPABASE_ACCESS_TOKEN`), it does not fail and does not take the installation down: it prints exactly what to do by hand in the Supabase dashboard and exits successfully. That is the case of whoever created the project from the dashboard and pasted the credentials, instead of letting the installer create it.

> ⚠️ **If you are going to do it by hand, mind the character.** The template link must carry `&token_hash=`, with **`&`**, never `?`. With `?` the address ends up with two question marks, the system loses the token and the user lands on a screen saying the link expired — when the problem is the template. In that case the system now **names the cause** instead of merely saying "invalid link".

### Team invite and LGPD e-mails

They go out with the brand of the **organization** that originated them — because whoever processed the request, inside your client's product, is your client's system.

To send them, fill in the two variables (`install.sh` asks for both):

```bash
RESEND_API_KEY=re_...
RESEND_FROM_EMAIL=no-reply@yourcompany.com
```

**The address has to belong to a domain verified in YOUR Resend account.** That is the one piece the brand does not solve: the name that shows up in the inbox is the brand; the address belongs to whoever hosts.

**Leaving them blank is a supported choice, not a defect.** Without them the system does not try to send and does not fail silently: the invite shows the acceptance link **on the screen itself**, for you to copy and send however you like, and the LGPD export stays pending review instead of vanishing. Before, a blank address made every send fail over at Resend with an opaque message, and the operator would go hunting network, container and key because of an empty variable.

### The support address your clients see

```bash
SUPPORT_EMAIL=support@yourcompany.com
```

It shows up on the suspended-account and billing screens. **Empty means empty:** the screen simply shows no address at all — it never falls back to ours. On a suspended-account screen that matters: whoever suspended it was you, not us.

---

## The LGPD report is the only thing that does NOT carry your brand

When a data subject exercises the right in Art. 18 II of the LGPD — Brazil's data protection law — the system generates a PDF report. That document **carries no brand at all** — not ours, not yours, no logo, no color. It names the **controller**: the organization's legal name, plus the data protection officer (DPO).

This is a product decision, not a forgotten item. In a document that answers a legal right, whoever is named answers for the data. **You are the processor, not the controller.** Changing the name there to your brand would not be "completing the whitelabel" — it would make things worse: today the name that appeared was obviously the software's, and afterwards it would look like the declaration of who is legally liable for those people's data.

**What that asks of you at install time:** check the **Razão social** — the legal name — of each organization in `Configurações → Empresa`. It is born equal to the trade name (that is what the installer has to give it), and a trade name printed as legal name in a legal document is the kind of error that only shows up when somebody complains.

The e-mail that delivers the export link is a different thing and does carry the organization's brand: it says who **operated**. The PDF says who **answers**. They are different roles, and that is why the two carry different names.

---

## One client per installation, or all of them in one?

The system is multi-tenant from the first line: one installation serves several organizations, and the isolation between them is verified in CI on every change — a user of one organization sees no row of another. This is not a marketing promise: it is the test `tests/invariants/rls-isolation.test.ts`, which creates two organizations and proves the non-leak through the same authentication path production uses.

Even so, the two models serve different purposes:

| | One installation per client | One installation for everyone |
|---|---|---|
| **Brand** | Each client's, including on the sign-in screen | Yours at login; each organization's inside the system |
| **Infrastructure cost** | One VPS per client | One VPS |
| **Failure** | Isolated | Hits everyone |
| **Update** | One at a time, can be staggered | Everyone at once |
| **Client data** | Physically separated | Separated by RLS |
| **Best for** | Reselling under the client's brand | Your own operation serving several accounts |

If your client asks "where does my data live?", the dedicated installation has the simpler answer to give — and to defend.

### A partner with its own client book

There is a level between the installation administrator and the client, and it is **not** a `platform_admin` with less power: it is an **organization enabled as an agency**. Whoever administers that organization creates the organizations of its own clients and enters them to manage them, without seeing your organizations or another agency's.

The `agencias` module ships **off** (`lib/instalacao/modulos.ts`, key `MODULO_AGENCIAS`). Off, the screen does not exist, the routes answer 404 and the database refuses (`fn_agencias_ligado`). With it on, you enable the organization in **Platform Admin → Tenants → [organization]** (`app/admin/(protected)/tenants/[id]/page.tsx`), set the **client limit** and choose whether those clients are included in the agency's commercial agreement.

- **What it sees.** Only its own book: `Settings → Company → Client organizations` (`app/app/settings/organizacoes/page.tsx`) lists that agency's links, and the `agencia_clientes_leitura` policy returns no row from another one.
- **What it creates.** `fn_agencia_criar_cliente` creates the organization, the link to the agency and the creation receipt in the same transaction, within the limit. With billing on, it only creates if you marked the clients as included.
- **How it enters.** It does not become a member: it opens a session of up to one hour (`fn_agencia_abrir_cliente`) with the agency's name in the audit trail (`agency.session_started`), and the link cannot become an invite, a membership or a permanent token (`fn_agencia_barrar_acesso_permanente`).
- **The proof.** `tests/invariants/agencias.test.ts` proves, through the authentication path production uses, that the agency cannot read another organization or open another agency's client.

**What this level does not do:** it does not bill the partner's clients (reseller billing is another thing, [ADR-0004](adr/0004-cobranca-do-revendedor.md)); it does not hand the created organization over to a responsible person — creation does not ask for an e-mail, so the organization is born with no one able to log in, and inviting whoever will use it is a separate step; it does not give each organization its own domain; and it is not a multi-level hierarchy (an agency cannot create another agency, `agencia_cliente_nao_pode_ser_agencia`). To run the book with health, agent template and per-client acceptance, what exists is the platform administration — the agency console is still a [draft](specs/19-spec-console-de-agencia.md).

---

## The legal argument that closes deals in Brazil

**Resolution CD/ANPD nº 19/2024** made standard contractual clauses mandatory for **international transfers of personal data**, with the compliance deadline closing on **23 August 2025**.

Every client of yours who uses a foreign CRM performs such a transfer and needs the contractual artifact. Hosting on a VPS in Brazil, **the CRM itself transfers no data out of the country** — and, for the CRM, the obligation does not apply.

⚠️ **The caveat is AI, and it applies to almost every installation.** The sentence above only holds while no foreign AI provider is switched on. Automated customer service sends the conversation to the provider the client connected (Anthropic, OpenAI, Google, DeepSeek or OpenRouter, all outside Brazil). Jev, once the administrator switches it on under AI › Providers, sends every message a customer writes to TypeSafe AI, in the United States, one at a time and without the rest of the conversation, after stripping CPF, phone number and email. Each Jev task has its own purpose — measuring the mood of the conversation, noticing attempts to manipulate the automated service, choosing which agent answers, noticing requests to talk to a person or to stop receiving messages, and reading the customer's reply to a follow-up — and all of them use only that one message, on its own. To choose the agent, the intents the company itself registered in the router go along; to read the follow-up reply, the outputs and the hint it created in the flow's “Classify (AI)” step (the company's text, not the customer's). Those flows are international transfers, and the standard clauses apply to them. Jev ships switched off and asks for the administrator's consent before sending anything; the customer-service AI does not. Outside AI there is a single case: when the administrator registers a Maps key in AI › Providers (off by default), the coordinates of the location pin the customer sends over WhatsApp go to Google, outside Brazil, to come back with the approximate street and city — and that flow is an international transfer too.

⚠️ **Do not sell this as "server in Brazil = LGPD compliance".** That is false, and a lawyer takes it apart on the first question: compliance depends on legal basis, purpose, security and data-subject rights. The correct and defensible argument is the one above: with no international transfer, there is no requirement for standard clauses.

---

## Operation

Every installation ships the scripts in `hostgator-setup-kit/`:

| Command | What it does |
|---|---|
| `bash update.sh` | Updates. Backs up the database **first**, reapplies the schema idempotently and checks health at the end |
| `bash backup.sh` / `restore.sh` | Backup and restore |
| `bash reset-password.sh` | Resets a user's password |
| `bash reset-mfa.sh` | Removes two-step verification from whoever lost the device |
| `bash healthcheck.sh` | Diagnoses the installation |

Do you have clients using the system? Before updating, read [Atualizar com cliente no ar](ATUALIZANDO.md#atualizar-com-cliente-no-ar) (Portuguese only): how long to wait, how to choose the version and how to go back.

`reset-mfa.sh` is the one you will use the most: two-step verification is mandatory for administrators, and changing phones without saving the recovery codes is the most common support call.

---

## Requirements per installation

**4 GB of RAM recommended** (the stack comes up with 2 GB, but runs at the limit — WAHA uses ~150 MB per WhatsApp session), ports 80 and 443, Docker Compose v2 and a domain with an A record pointing to the IP. The VPS compiles nothing — it downloads a ready-made image. The HTTPS certificate is issued automatically on first access.

Full installation guide: [`hostgator-setup-kit/README.md`](../hostgator-setup-kit/README.md).

---

*Last updated: 14 August 2026 — full revision after the own-brand epic. The two most quoted sentences in this document ("colors, fonts and theme are not configurable" and "the brand is per installation, not per organization") stopped being true and were rewritten with today's honest limit.*

*This document exists in three languages, and the prerequisite that the previous version of this footer named has been paid for: the translations carry, on their first line, a seal with the hash of the original, and editing `docs/white-label.md` without re-sealing fails `pnpm test:unit`. After translating, re-seal with `pnpm exec tsx scripts/selar-traducao.ts --todas`.*

*The three READMEs were deliberately left **out** of the seal. They are the most edited file in the repository: with a seal, every fix would become a PR blocked until ~490 lines were re-translated twice — and the realistic outcome of that is not up-to-date translations, it is somebody re-sealing without translating, which is the only way for the seal to die. They come in when someone chooses to pay that cost with their eyes open.*

## A logo for each theme

In **Brand**, **Logo** remains the default image (light theme and email). **Logo for dark theme (optional)** accepts a second PNG or JPG image up to 512 KB, designed for dark backgrounds. It appears without a white frame in the sidebar, installation sign-in screen and preview. Without the second image, the default logo keeps its white protection in dark mode. Each image has its own removal control; removing the dark image restores the previous behavior.

An organization that uploads its own default logo stops inheriting the installation’s dark image, preventing accidental mixing of brands. Without its own logos, it inherits the installation’s pair. Sign-in always uses the installation brand. [Compatibility and rollback](runbooks/logo-por-tema.md).
