# reborn-requests

Web de peticiones de películas y series para los colaboradores de reborn.
Es **independiente del coordinador**: no comparte código, datos ni red con él,
y nunca lo contacta. Se despliega aparte (pensada para
`https://reborn-peticiones.duckdns.org`).

- **Colaboradores** (`/`): entran con un token propio de esta web (`rq_…`),
  buscan en TMDB o pegan el enlace de TMDB, piden una película, una serie
  completa o una temporada, y votan lo que ya han pedido otros.
- **Administración** (`/admin`): con la contraseña de `ADMIN_PASSWORD`. Desde
  ahí se crean y revocan tokens y se marca cada petición como aprobada,
  disponible o rechazada, con una nota opcional que ven los colaboradores.

Pedir algo no crea nada en el coordinador. Cuando el contenido esté
disponible, el administrador lo marca a mano.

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

## Límites y seguridad

- Tokens aleatorios de 256 bits; en la base solo se guarda su SHA-256. El
  token se muestra una única vez al crearlo.
- La sesión de administración vive en memoria (12 h). No se usan cookies,
  así que no hay CSRF.
- 10 intentos fallidos de token o contraseña por dirección cada 15 min; luego
  responde 429.
- Cada colaborador puede crear 10 títulos nuevos al día; votar no tiene
  límite (un voto por petición). Hay 30 búsquedas por minuto, con caché de
  10 min. Se admiten hasta 2000 peticiones pendientes.
- No se guarda ninguna IP. La CSP es estricta (`script-src 'self'`) y todo
  el texto se pinta con `textContent`.

## Despliegue en la VPS (systemd + Caddy)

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
