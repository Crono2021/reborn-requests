# reborn-requests

Web de peticiones de películas y series para los colaboradores de reborn.
Es **independiente del coordinador**: no comparte código ni datos con él. Lo
único que hace, si se configura `REBORN_API_BASE`, es leer su API Newznab
pública (la misma que usa cualquier cliente, sin token) para marcar lo que
Reborn ya tiene y no dejar pedirlo. Se despliega aparte (pensada para
`https://peticiones.reborn.dns.army`; también responde en el antiguo
`https://reborn-peticiones.duckdns.org`).

- **Cualquiera** (`/`), sin cuenta: busca en TMDB o pega el enlace de TMDB,
  pide una película, una serie completa o una temporada (con un apodo
  opcional) y vota lo que ya han pedido otros.
- **Colaboradores**: en la misma página entran con un token propio de esta
  web (`rq_…`) y aceptan, rechazan o marcan como hechas las peticiones, con
  una nota opcional. Queda a la vista quién lo decidió.
- **Administración** (`/admin`): con la contraseña de `ADMIN_PASSWORD`. Crea y
  revoca los tokens de los colaboradores y puede hacer lo mismo que ellos con
  las peticiones, además de borrarlas.

Pedir algo no crea nada en el coordinador: «hecha» lo marca un colaborador
a mano.

## Requisitos

Node.js 24 o posterior. No tiene dependencias de ejecución: usa `node:sqlite`
y el soporte de TypeScript integrado en Node. TypeScript solo se instala para
`npm run typecheck`.

```sh
npm install        # solo dependencias de desarrollo (typecheck)
npm test           # pruebas de extremo a extremo con un TMDB falso
ADMIN_PASSWORD=una-contraseña-larga npm start   # http://127.0.0.1:8090
```

## Configuración (variables de entorno)

| Variable | Por defecto | Para qué |
|---|---|---|
| `ADMIN_PASSWORD` / `ADMIN_PASSWORD_FILE` | — (obligatoria, 12+ caracteres) | acceso a `/admin` |
| `DATA_DIR` | `./data` | carpeta de la base `requests.db` |
| `BIND`, `PORT` | `127.0.0.1`, `8090` | dónde escucha |
| `TRUST_PROXY` | desactivado | `1` para usar `X-Forwarded-For` (solo detrás de tu propio proxy) |
| `TMDB_API_KEY` | vacía | activa la búsqueda por título y los títulos/portadas; sin ella se pide pegando el enlace de TMDB |
| `TMDB_LANGUAGE` | `es-ES` | idioma de los títulos |
| `REBORN_API_BASE` | vacía | URL de Reborn (p. ej. `https://coordinator.reborn.dns.army`): lo que ya tiene sale como «Ya en Reborn» y no se puede pedir. Solo se lee su API Newznab pública (`/api`), sin token; si no responde, se puede pedir igual |

## Límites y seguridad

- Cada dirección puede hacer 10 peticiones o votos al día y 20 búsquedas por
  minuto (con caché de 10 min). Solo cuenta un voto por dirección, título y
  día. Hay un máximo de 2000 peticiones pendientes. Estos contadores viven
  solo en memoria: **no se guarda ninguna IP**.
- Los tokens son aleatorios de 256 bits; en la base solo se guarda su
  SHA-256 y se muestran una única vez al crearlos.
- La sesión de administración vive en memoria (12 h). No se usan cookies,
  así que no hay CSRF.
- Tras 10 intentos fallidos de token o contraseña, la dirección queda
  bloqueada 15 min (responde 429).
- La CSP es estricta (`script-src 'self'`) y todo el texto se pinta con
  `textContent`.
- Detrás de Caddy hay que poner `TRUST_PROXY=1` para que los límites se
  apliquen a la dirección real de cada visitante y no a la del proxy.

## Despliegue en la VPS (systemd + Caddy)

La unidad usa `/usr/local/bin/node` (Node 24; en la VPS, el binario oficial de
nodejs.org en `/opt/node`, comprobado con `SHASUMS256.txt`).

```sh
sudo useradd --system --home /var/lib/reborn-requests --create-home reborn-requests
sudo mkdir -p /opt/reborn-requests /etc/reborn-requests
sudo cp -r package.json src public /opt/reborn-requests/
sudo cp deploy/requests.env.example /etc/reborn-requests/requests.env   # edítalo
sudo chmod 600 /etc/reborn-requests/requests.env
sudo cp deploy/reborn-requests.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now reborn-requests
```

Añade `deploy/Caddyfile.snippet` al Caddyfile y recarga Caddy
(`sudo systemctl reload caddy`). El dominio de DuckDNS debe apuntar a la IP
de la VPS.

Copias de la base: `sqlite3 /var/lib/reborn-requests/requests.db "VACUUM INTO '/ruta/copia.db'"`.

Con Docker (p. ej. Dokploy) también vale el `Dockerfile`, con un volumen en
`/data` y las mismas variables.
