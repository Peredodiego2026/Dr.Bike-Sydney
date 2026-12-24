// v138 (2026-10-04): la tienda de escritorio (shop.html, css/shop-desktop.css,
// js/shop-desktop.js) y el interruptor SHOP_IS_PUBLIC. Cambian js/shop.js y
// js/shop-ui.js, que se importan sin ?v=: los enlaces de la landing ahora van a
// shop.html en vez de a la pantalla del celular. Y los dos diccionarios.
// v137 (2026-10-03): js/shop-ui.js cambio en #465 - la pantalla de error de
// la tienda gano la flecha de atras y "Ir al inicio" - y ese PR no subio este
// numero. shop-ui.js se importa sin ?v=, asi que el unico que entrega la
// version nueva a quien ya visito el sitio es este cache. Sin subirlo, Diego
// podia seguir viendo la pantalla de error sin salida.
// v136 (2026-10-02): entra la tienda de repuestos LEBYCLE, visible solo para
// quien el servidor deja (api/shop.js). Nuevos: js/shop.js, js/shop-ui.js y
// css/shop.css. Cambian index.html (la franja del inicio, cuatro pantallas y
// el tab Shop oculto), js/router.js, js/app.js y los dos diccionarios, que
// suman 38 cadenas de la tienda.
// v128 (2026-09-26): el panel de Track se reordena. Fuera el "Dr. Bike Sydney"
// debajo del nombre del mecanico (era el respaldo de la linea de servicios y
// rating cuando el mecanico no tiene ninguno de los dos); ahora dice "Your
// mechanic" arriba y el nombre abajo. La hora de llegada pasa a una linea
// propia y grande, con el tiempo en horas cuando los minutos dejan de leerse
// (1876 min -> 31 h). El codigo de llegada pasa a un cuadro rojo suave. El
// mapa baja de 50% a 45% del espacio para que los botones no queden bajo la
// barra. Cambian js/app.js, css/main.css y los dos diccionarios.
// v127 (2026-09-25): el mapa de Track seguia tapando todo despues de v126.
// v126 cambio el CSS, y el CSS no era quien decidia: despues de cargar
// Leaflet, renderTracking le fija una altura en pixeles al mapa. Ese calculo
// medía el panel de abajo con mapEl.nextElementSibling, que dejo de ser el
// panel cuando se metio el <p> para lectores de pantalla entre los dos.
// Medía ~0, asi que el mapa se llevaba 83% de la pantalla y los botones
// quedaban abajo del corte. Ahora toma la mitad y no mide nada.
// v126 (2026-09-25): en Track el mapa se comia la pantalla. Era el unico
// elemento que crecia, asi que se quedaba con todo lo que el panel de abajo
// no necesitaba - 63% de la pantalla en un iPhone 14, 65% en un 14 Plus.
// Ahora mapa y panel se reparten el espacio mitad y mitad: 43-45%. Cambia
// js/app.js, que ya lleva su ?v= nuevo; el cache sube para que la copia
// vieja no quede ocupando lugar.
// v125 (2026-09-23): fuera del area del mismo dia la pantalla de cotizacion
// decia "Pay online now $0.00" arriba de un boton que dice "Ask for my price".
// Ahora ese caso muestra el service fee como referencia y no promete ningun
// cobro. Cambian js/app.js y los dos diccionarios.
// v124 (2026-09-23): la pantalla de cotizacion deja de sumar el service fee y
// la visita en un solo "Total". Ahora "Pay online now" muestra solo lo que
// Stripe cobra hoy, y "Then, at your door" (rojo suave, ya no gris) explica
// que el service fee se paga despues, en la puerta. Cambian js/app.js y los
// dos diccionarios.
// v123 (2026-09-10): los contadores de resenas dejan de estar escritos a mano.
// La landing y la home los leen de /api/chat?type=site-stats; el de Google lo
// carga Diego en Admin > Settings, el propio se calcula solo. Cambian
// js/app.js, js/admin.js y los dos diccionarios. PENDIENTES 107.
// v122 (2026-09-10): el boton "Leave a Google Review" abria la ficha de Maps en
// vez del cuadro de escribir resena. Cambian js/app.js y js/landing-inline.js,
// y los dos ya llevan su `?v=` nuevo - el HTML es network-first, asi que con eso
// alcanzaba. El nombre del cache sube igual para que la copia vieja de esos dos
// archivos no quede ocupando lugar para siempre. PENDIENTES 106.
// v121 (2026-09-03): el invitado no podia dejar su resena. El link del email
// lleva ahora el tracking_token (`&t=`), y submitReview lo manda cuando no hay
// sesion. Cambian js/app.js, js/supabase.js y los dos diccionarios, asi que el
// cache viejo tiene que irse. PENDIENTES 89.
// v120 (2026-09-03): red de seguridad por pantalla. Un render que revienta
// antes de escribir ya no deja la pagina en blanco: muestra una tarjeta de
// error con reintento. Cambian js/app.js, css/main.css y los dos
// diccionarios, asi que el cache viejo tiene que irse. PENDIENTES 85.
// v118 (2026-09-03): la pantalla en blanco de verdad. renderServiceSummary
// leia calloutFee y serviceTotal 44 y 12 lineas arriba de su propio const,
// dentro de un if (window.posthog): ReferenceError antes del primer
// innerHTML, y el div de la pantalla quedaba vacio. Solo reventaba con las
// cookies aceptadas, que es por que ninguna prueba lo veia. PENDIENTES 81.
// v117 (2026-09-02): la pantalla en blanco a mitad de una reserva. Al
// desplegar, este mismo worker hace skipWaiting(), BORRA los caches viejos y
// llama a clients.claim(): toma el control de una pestana que sigue corriendo
// el JS anterior, y el primer modulo que esa pagina pide ya no esta. El import
// falla y la pantalla queda blanca, sin error ni spinner. Le pasa a cualquier
// cliente que tenga la app abierta durante un deploy. index.html y
// js/landing-inline.js ahora recargan una vez al cambiar de controlador.
// v116 (2026-09-02): cuando falla la carga de horarios en el paso 2 de la
// reserva, el aviso se pintaba al final de la pantalla, debajo del boton fijo
// de Continuar y de la barra inferior. Se alcanzaba scrolleando, pero lo que
// se veia sin moverse era una frase cortada y ningun boton. Ahora el aviso se
// trae a la vista. Toca js/app.js.
// v115 (2026-09-02): en Admin > Clientes cada bici se veia como "undefined".
// El codigo leia b.nickname y b.bike_type, que NO son columnas de la tabla:
// se llaman name y type. Lo mismo decia scripts/create-bikes-table.sql, que
// era la mitad peligrosa - recrear la tabla con ese script habria roto Mis
// Bicis entera, lecturas y escrituras.
// v114 (2026-09-02): tres pantallas del admin mostraban la palabra "Client"
// en vez del nombre, para toda reserva cargada por telefono: el calendario en
// vista mes y en vista dia, y el reporte financiero que se imprime. Leian solo
// profiles.full_name, y una reserva telefonica no tiene perfil. Ademas el
// titulo de Analytics salia en minuscula por faltar en el mapa `titles`.
// v113 (2026-09-02): las resenas de Google llegan a la SPA movil. El #382 las
// puso solo en landing.html, asi que el escritorio mostraba 2 resenas de 5
// estrellas y el movil - por donde entra la mayoria - seguia diciendo "Be the
// first to leave a review". Tambien hello@ pasa a contact@ (send-push y el pie
// del reporte del admin) y el tagline suelto del sidebar entra en el bloque
// de marca. Toca index.html, admin.html, js/admin.js y api/send-push.js.
// v112 (2026-09-02): los campos del login y del 2FA del admin seguian sin
// leerse en modo oscuro. #380 arreglo la tarjeta y la clase .inp, pero estos
// tres inputs se arman con estilo inline y NO declaraban fondo: el navegador
// les pone blanco y el texto es var(--navy), que en oscuro es casi blanco.
// Encontrado renderizando la pagina con npm run look, no leyendola.
// v107 (2026-08-31): la landing muestra las resenas de Google. Son las 2 reales
// del perfil, citadas a mano y textuales, con link al perfil para que cualquiera
// las verifique. Se quito el empty state "Be the first to leave a review", que
// contradecia lo que el visitante ve. Toca landing.html, js/landing-inline.js
// y js/i18n.js (que se importa sin ?v=, solo este bump lo renueva).
// v106 (2026-08-31): el arreglo de v104 no servia. `async = false` ordena los
// scripts con src ENTRE SI; un script inline corre apenas se inserta y no
// espera a ninguno, asi que el init de Sentry seguia ganandole a su loader.
// Ahora es un solo bloque que carga el SDK el mismo y arranca en su onload.
// Toca landing.html, index.html y js/consent.js.
// v105 (2026-08-31): la pantalla de login y 2FA del admin era ilegible en modo
// oscuro. La tarjeta era background:#fff escrito a mano y su texto es
// var(--navy), que en oscuro es #eef2f7: 1.12:1, casi blanco sobre blanco.
// El fondo tenia el bug espejo (var(--navy) usado como fondo). Toca
// js/admin.js, css/admin.css (mas .inp) y js/mechanic.js.
// v104 (2026-08-31): aceptar las cookies tiraba `Sentry is not defined` desde
// consent.js. Un <script> creado con createElement es async POR DEFECTO, asi
// que el loader clonado corria DESPUES del bloque de init que lo necesita, y
// Sentry quedaba sin inicializar para todo el que aceptaba. Toca js/consent.js
// (que no lleva ?v=, solo este bump lo renueva), manifest.json y el meta
// mobile-web-app-capable de admin/index/landing.
// v103 (2026-08-31): la landing no tenia NINGUN boton funcionando para quien
// no aceptaba cookies. js/landing-inline.js llamaba Sentry.onLoad() en la linea
// 9 y el loader de Sentry esta detras del consentimiento: ReferenceError, y el
// archivo entero (un solo scope) moria antes de enganchar un solo listener.
// El init de Sentry y el bootstrap de gtag vuelven al HTML, gateados. Toca
// landing.html, admin.html, mechanic.html, js/landing-inline.js, js/admin.js
// y js/mechanic.js.
// v102 (2026-08-31): el catalogo de servicios de Supabase se traduce. Las 33
// descripciones y 11 de los 33 nombres salian en ingles porque son DATOS de la
// tabla `services`, no markup, y scripts/i18n-check.mjs no los ve. Tambien el
// boton del hero pasa de "What does a visit cost?" a "Check my diagnosis fee".
// Toca js/i18n.js, que se importa sin ?v= y solo este bump lo renueva.
// v90 (2026-08-26): el fee pasa a llamarse "Visita y diagnostico" en las 21
// superficies, con la explicacion de que cubre arriba del boton de pagar.
// Toca js/i18n.js, que se importa sin ?v= y solo este bump lo renueva.
// v88 (2026-08-25): el saludo de cumpleanos gana profundidad real (capas en
// translateZ, entrada escalonada, salida propia) y el email deja de perderse
// si el envio falla. Toca css/main.css y js/app.js.
// v87 (2026-08-25): la gift card pasa a js/gift-card.js, un modulo nuevo que
// comparten la landing y la SPA. Se importa sin ?v=, asi que solo este bump lo
// renueva. Tambien cambia css/main.css (el modal) y js/landing-inline.js.
// v79 (2026-08-25): el "What does a visit cost" fuera de zona seguia mostrando el
// callejon viejo: la copia que se usa esta en js/app.js, y landing.html
// tambien carga ese archivo, asi que fallaba en las dos superficies.
// v78 (2026-08-25): las tarjetas de membresia entran en una pantalla (1356px
// -> 851px) y ganan profundidad 3D discreta. Toca css/home.css, que comparten
// la landing y la SPA.
// v77 (2026-08-25): FAQ, chatbot y terminos explican que el precio va por
// tiempo de manejo; el "What does a visit cost" fuera de zona ahora invita a seguir
// con la consulta gratis en vez de mandar a llamar. Toca js/i18n.js.
// v76 (2026-08-25): la barra "Trusted by" con marcas de fabricantes tambien
// estaba en la SPA, no solo en la landing. Toca index.html y css/home.css.
// v75 (2026-08-25): el boton "Leave us a review" apuntaba a un link de
// Google muerto desde 2022 (nombre corto retirado) - caia en google.com a
// secas. Toca js/app.js y js/landing-inline.js.
// v74 (2026-08-25): flujo de consulta de precio para fuera de zona - toca
// js/app.js, js/router.js y js/i18n.js.
// v73 (2026-08-24): el autocompletado de direcciones dejo de llamar a
// Nominatim desde el navegador de cada cliente (5-10 consultas por direccion
// tipeada, sin User-Agent porque el navegador lo descarta) y pasa por el
// servidor con cache. Toca js/app.js.
// v72 (2026-08-24): the "we don't service that address" message was a toast
// with `white-space: nowrap` - an 85-character string (longer in es/zh) blew
// past both screen edges and was unreadable, then vanished after 3s leaving a
// dead button with no explanation. Now a panel that stays put and offers
// WhatsApp. Touches css/main.css and js/i18n.js, so the cache has to move.
// v71 (2026-08-23): audit fixes touched js/supabase.js (getCalloutFee /
// getMechanicInfo now log instead of swallowing), js/app.js (reschedule
// date-picker timezone) and js/i18n.js (3 dead "$20 visit & diagnosis fee" keys
// removed). supabase.js and i18n.js are imported as ES modules with no ?v=,
// so only a cache bump reaches them - the ?v= tags on app.js/landing-inline.js/
// landing.css are bumped in their pages too, this covers the modules.
// v70 (2026-08-24): the My Bikes bottom-nav icon went 28px -> 22px in v69 to
// match its siblings exactly, but Diego then said it read as too small - the
// bike PNG traces its silhouette with more internal padding than the stroke
// SVGs use, so identical bounding boxes don't read as identical visual
// weight. Settled on 25px. Same reasoning as v69: js/components.js's
// createBottomNav() has no `?v=`, so this bump is what actually delivers it.
//
// v69 (2026-08-24): the My Bikes bottom-nav icon was 28px next to its four
// 22px siblings (Home/Bookings/Track/Profile), reported by Diego as
// mismatched size AND height - a taller flex item shifts where its label
// sits relative to the others even though the label's own font-size never
// changed. Fixed in both places it's defined, index.html's static markup
// and js/components.js's createBottomNav() - the second is imported with no
// `?v=` (same reasoning as js/i18n.js, see CLAUDE.md), so only this cache
// bump actually delivers it to a returning browser.
//
// v68 (2026-08-18, docs/PENDIENTES.md 3.2-cache): the 3.2 landing.html diet
// (PR #291) moved ~2155 lines of inline <script> content out into two real
// files, js/landing-inline.js and js/landing-modules.js, loaded with NO ?v=
// at all. Before that PR the code was inline in landing.html itself, which
// this file serves NETWORK FIRST (see below), so it was never stale; once it
// became separate .js files this file's own STATIC_ASSETS comment applies to
// them too ("give new scripts a ?v= in the page - do not rely on this
// list") - cache-first with no version query meant they froze on any browser
// that had already visited, from the PR's first deploy. landing.html now
// loads both with a content-hash ?v= (scripts/versioned-assets-check.mjs
// enforces it stays correct), but browsers that cached the un-versioned
// files under the OLD cache name would never have picked that up on their
// own - this bump is what actually clears them.
//
// v67 (#235): #223 replaced the "Ride Happy" step-4 icon with the real bike and
// Diego kept seeing the old mangled SVG after a Ctrl+Shift+R. Bumping the cache
// names is the right cure - activate() drops the old CACHE_PAGES, which is the
// only place a pre-#223 landing.html can still live on a returning device.
//
// The original note here went further and said that stale copy was what
// returning browsers were being drawn. It is not, and the correction matters
// because the next person to debug "I deployed it and still see the old page"
// will start from this comment: HTML is served NETWORK FIRST (see the fetch
// handler below), and it has been since the service worker's first commit
// (b93bac6) - no client ever ran a cache-first-HTML version. On a load that
// reaches the network the cached page is never consulted. It is a fallback for
// a failed fetch, so it can only surface offline, on a dropped connection, or
// on a PWA cold start with no network.
//
// Re-verified on 16-Aug against production, and every server-side suspect came
// back clean: the root URL, www, /landing.html and /index.html all return the
// mask markup and zero copies of the old SVG path, for Firefox, Chrome, Edge,
// Safari and iPhone user agents (the page is edge-cached with
// `Vary: User-Agent`, so each one is a separate CDN entry and had to be checked
// separately); images/bike-icon.png is RGBA with a real alpha channel (78.5%
// transparent, a bike silhouette, not an opaque square, so the mask has
// something to cut out); and i18n only rewrites text nodes, so it cannot swap
// an icon back. What Diego's browser was holding was never captured, so the
// cache bump is the cure, not the proven diagnosis.
// v129: js/stripe.js changed. It is imported by js/app.js as a bare module
// specifier with no ?v=, so nothing but this number delivers the new file -
// and what changed in it is the wallet error path, which is the half of the
// "nobody could pay" fix that Apple Pay and Google Pay go through.
// v130: js/consent.js changed. It is loaded bare, with no ?v=, so this number
// is the only thing that delivers the new file - and what changed in it is
// what stops the cookie card sitting on top of the booking buttons.
// v131: js/i18n-es.js y js/i18n-zh.js cambiaron. Se importan sin ?v=, asi que
// este numero es lo unico que entrega las cadenas nuevas - si no, el cliente
// que ya entro sigue viendo el mensaje viejo en su idioma.
// v132: y cambiaron otra vez, por el cartel de "completos hasta el ___".
// v133: los diccionarios cambiaron otra vez, por el boton de WhatsApp en el
// cartel de "completos hasta el ___". Se importan sin ?v=.
// v134: "Photo unavailable", para una foto del chat que no se pudo firmar.
// v135: la casilla "puede mostrar esta foto en su sitio web" de la resena, y
// js/supabase.js manda la respuesta (photo_web_ok).
// v153: el triage de la reserva. js/i18n-es.js y js/i18n-zh.js cambiaron (las
// preguntas, el encabezado del panel y la copy de la foto) y
// js/triage-questions.js es nuevo y gano despues un export (sortAnswerIds, el
// orden en que el Admin lee las respuestas). Los tres se importan sin ?v=, asi
// que este numero es lo unico que los entrega - y con el catalogo viejo en
// cache ese export no existe, de ahi la guarda typeof en js/admin.js.
// El numero se movio tres veces (v151, v152, v153) porque main llego al mismo
// valor mientras esta rama estaba abierta, las dos veces. Dos contenidos
// distintos bajo un mismo nombre de cache es un navegador que ya tiene el de
// main y nunca recibe estos archivos: el bug que este numero existe para
// evitar. Si main vuelve a alcanzarlo antes del merge, sube otra vez.
// v154: servicios ocultos desde Admin (`active` false) y el Bike Wash.
// js/supabase.js filtra los ocultos y se importa sin ?v=, igual que los dos
// diccionarios, que ganaron el Bike Wash y la cuenta de ahorro con el lavado
// a $50. Sin este numero los navegadores que ya visitaron siguen listando un
// servicio oculto en la reserva y leyendo el ahorro viejo en es/zh.
// v155: la lista publica de precios de repuestos (js/parts-prices.js, un modulo
// nuevo que se importa sin ?v=) y sus textos en los dos diccionarios. Sin este
// numero, quien ya visito el sitio no tiene el modulo y el link no abre nada.
// v156: todo trabajo termina a las 17:00 (el Ultimate Overhaul empieza hasta la
// 1pm) y la hora de fin estimada; cambian los dos diccionarios, que se importan
// sin ?v=.
// v157: la hora de fin en el seguimiento cuando el mecanico llego; cambian los
// dos diccionarios, que se importan sin ?v=.
// v158: la landing une "About" con los mecanicos y suma la seccion de
// cobertura (estudio de conversion, fase 2); sus textos en los dos diccionarios.
// v159: la visita a unos 45 minutos pasa de $55 a $60 ("Up to $60" en los dos
// diccionarios).
// v160: Hornsby sale de "a unos 45 minutos" (cobertura y preguntas frecuentes,
// en los dos diccionarios): el sistema lo mide a 52 minutos y lo cotiza.
// v161: garantia de 14 dias (franja bajo "How it works", lista del equipo y
// chip del celular) en los dos diccionarios; "5 Star Rated" pasa a ser la
// garantia y el cierre deja de prometer "hundreds of satisfied cyclists".
// v162: la pantalla de resena de la app pide la resena de Google con cualquier
// cantidad de estrellas (antes solo con 5); textos nuevos en los dos diccionarios.
// v163: "Next available" bajo el boton de reservar (las dos paginas), con
// sus tres textos en los dos diccionarios.
// v164: fuera "Verified Mechanic", "Background Checked", "Fully Insured",
// "Qualified/Certified" y las cifras de flotas (Diego: no son ciertas); entran
// los 10 anos de experiencia, en los dos diccionarios.
// v165: la portada del telefono nueva (barra de datos, Diego, la IA, el
// suburbio, "Good to know", hablar con Dr. Bike); sus textos en los dos
// diccionarios.
// v166: los tramos de flota pasan a 1-3/4-8/9-15/16+ y
// "Custom rates for 5+ bikes" a "from 4 bikes", en los dos diccionarios.
// v167: la visita se cobra aparte del servicio: "All prices include a visit &
// diagnosis fee" pasa a "Plus a visit & diagnosis fee", en los dos diccionarios.
// v168: Trails HQ (Hamilton Island) en "Who Comes to Your Home" y en "Our
// story" del celular, en los dos diccionarios.
// v169: fuera "Qualified & background-checked" de la tarjeta del mecanico (no
// es cierto) y de los dos diccionarios.
// v170: "within 2 business hours" -> "within one business day" en el
// formulario de flotas (landing) y su mensaje de gracias, en los dos diccionarios.
// v171: fuera "van" de lo que ve el cliente (el vehiculo es una Musso):
// "Fully Equipped Workshop", FAQ de repuestos, pista de la foto y
// "Mechanic" en el seguimiento, en los dos diccionarios.
// v172: js/i18n.js junta los espacios antes de buscar en el diccionario: 8
// frases de index.html partidas en dos lineas salian en ingles en es y zh.
// v173: la visita pasa a tres tramos ($35 hasta 20 min, $45 de 20 a 35, $60 de
// 35 a 45): filas nuevas en 'Areas We Cover', en los dos diccionarios.
// v175: "Photos of our work" (el carrusel de fotos de Diego en la portada de
// landing.html), en los dos diccionarios.
// v177: drbikesydney.com.au/reviews - la pagina de resenas propia (form,
// fotos, errores del servidor) y "Read all reviews", en los dos diccionarios.
// v180: e-bike prices print "From $169" / "From $35" (en los dos diccionarios
// y en js/components.js), y el estimado fuera de zona va sin centavos.
const CACHE_STATIC = 'drbike-static-v180';
const CACHE_PAGES  = 'drbike-pages-v78';

// Only URLs the pages actually request. The CSS and JS used to be listed here
// too, without their query, and every one of those entries was dead weight:
// caches.match() keys on the full URL, the pages always ask for
// `app.js?v=...`, so a cached `/js/app.js` could never match. They were
// downloaded on every install and never served once.
//
// Which is also the rule for anything added below the fetch handler: every
// local .js and .css is served CACHE FIRST, so a file requested without a
// `?v=` is frozen on returning devices until CACHE_STATIC changes name. Give
// new scripts a `?v=` in the page - do not rely on this list.
const STATIC_ASSETS = [
  '/index.html',
  '/mechanic.html',
  // The `?v=` matters here: every .png and .svg is served
  // `max-age=31536000, immutable` (vercel.json), so a browser that already
  // holds the old icon will never revalidate it. The query is the only thing
  // that dislodges it. Keep these identical to the hrefs in the pages and the
  // srcs in manifest.json - caches.match() keys on the full URL, so a mismatch
  // silently precaches a file that is never served.
  // (Unrelated to the js/i18n.js `?v=` ban in CLAUDE.md: that one was about ES
  // modules getting a second instance. These are images.)
  '/icon-192.png?v=2',
  '/icon-512.png?v=2',
  '/icon-512.svg?v=2',
  '/favicon-32.png?v=2',
  '/apple-touch-icon.png?v=2',
];

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(
    caches.open(CACHE_STATIC).then(cache =>
      Promise.allSettled(STATIC_ASSETS.map(url => cache.add(url).catch(() => {})))
    )
  );
});

self.addEventListener('activate', e => {
  const keep = new Set([CACHE_STATIC, CACHE_PAGES]);
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => !keep.has(k)).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);

  if (e.request.method !== 'GET') return;
  if (url.protocol === 'chrome-extension:' || url.protocol === 'moz-extension:') return;
  if (url.hostname.includes('supabase.co')) return;
  if (url.hostname.includes('stripe.com')) return;
  if (url.hostname.includes('googleapis.com')) return;
  if (url.hostname.includes('twilio.com')) return;
  if (url.hostname.includes('unpkg.com')) return;
  if (url.hostname.includes('cdn.jsdelivr.net')) return;
  if (url.pathname.startsWith('/api/')) return;

  // Images and fonts: cache first. They are immutable in practice (a new logo
  // gets a new filename) and they are the heavy ones, so serving them straight
  // from the cache is the whole point.
  if (url.pathname.match(/\.(png|svg|ico|woff2?|jpg|jpeg|webp|gif)$/) && url.hostname === self.location.hostname) {
    e.respondWith(
      caches.match(e.request).then(cached => {
        if (cached) return cached;
        return fetch(e.request).then(res => {
          if (res.ok) {
            const clone = res.clone();
            caches.open(CACHE_STATIC).then(c => c.put(e.request, clone)).catch(() => {});
          }
          return res;
        }).catch(() => cached || new Response('', { status: 408 }));
      })
    );
    return;
  }

  // Our own JS and CSS: stale-while-revalidate. Cache first was wrong for
  // these. A page asks for `app.js?v=...`, so a `?v=` bump did dodge the cache
  // - but everything a module imports (`./router.js`, `./i18n.js`) is asked
  // for WITHOUT a query, and those URLs were frozen until CACHE_STATIC changed
  // name. The whole class of "I deployed it and the phone still runs the old
  // one" lived here, and it depended on a human remembering to bump this file.
  //
  // Now the cached copy is served immediately (so the app still starts fast,
  // and works offline once a file has been fetched at least once - which cache
  // first never actually managed for the JS, because the precache stored
  // query-less URLs the pages never request), and the network copy replaces it
  // in the background for the next load.
  if (url.pathname.match(/\.(js|css)$/) && url.hostname === self.location.hostname) {
    e.respondWith(
      caches.match(e.request).then(cached => {
        const fresh = fetch(e.request)
          .then(res => {
            if (res.ok) {
              const clone = res.clone();
              caches.open(CACHE_STATIC).then(c => c.put(e.request, clone)).catch(() => {});
            }
            return res;
          })
          .catch(() => cached || new Response('', { status: 408 }));
        return cached || fresh;
      })
    );
    return;
  }

  // HTML: network first, cache fallback
  if (e.request.headers.get('accept')?.includes('text/html')) {
    e.respondWith(
      fetch(e.request)
        .then(res => {
          if (res.ok) {
            const clone = res.clone();
            caches.open(CACHE_PAGES).then(c => c.put(e.request, clone)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(e.request).then(c => c || caches.match('/index.html')))
    );
    return;
  }
});

self.addEventListener('push', e => {
  let p = { title: 'Dr. Bike', body: 'New update', icon: '/icon-512.png?v=2', url: '/' };
  try { p = Object.assign(p, e.data?.json()); } catch {}
  e.waitUntil(self.registration.showNotification(p.title, {
    body: p.body,
    icon: p.icon,
    badge: '/icon-192.png?v=2',
    vibrate: [200, 100, 200],
    tag: p.tag || 'drbike',
    renotify: true,
    data: { url: p.url },
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = e.notification.data?.url || '/';
  e.waitUntil(
    clients.matchAll({ type: 'window' }).then(wins => {
      const m = wins.find(w => w.url.includes(url));
      return m ? m.focus() : clients.openWindow(url);
    })
  );
});
