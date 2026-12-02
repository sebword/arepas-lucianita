// Asistente de pedidos de la página de Arepas Lucianita.
// Conversa con el cliente (botones o texto libre), arma el pedido y al final abre WhatsApp
// con el pedido ya escrito. No usa IA: reglas simples, con el mismo intérprete del bot de WhatsApp.
// Los precios se vuelven a calcular en el servidor (POST /api/pedidos); aquí solo se muestran.
//
// Funciona de dos formas:
//   - Con el servidor del bot (npm start): usa /api/menu y /api/pedidos (guarda el pedido).
//   - Estática, en GitHub Pages (npm run sitio): <html data-modo="estatico">, lee menu.json
//     y arma el mensaje aquí mismo. No guarda pedidos en ninguna base de datos.
import { interpretarPedido, prepararCatalogo, contiene, normalizar } from './js/interprete.js';

const ESTATICO = document.documentElement.dataset.modo === 'estatico';
const $ = (id) => document.getElementById(id);
const GUARDADO = 'lucianita-datos'; // misma clave que el formulario /menu: datos de entrega de la vez pasada
const SESION = 'lucianita-chat'; // la conversación sobrevive si el cliente va a WhatsApp y vuelve
const origen = (new URLSearchParams(location.search).get('src') || '').slice(0, 30);
const pausa = matchMedia('(prefers-reduced-motion: reduce)').matches ? 120 : 520;
const pesos = (n) => '$' + new Intl.NumberFormat('es-CO').format(n);
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

const FRASES = {
  menu: ['menu', 'precios', 'precio', 'carta', 'que tienen', 'que venden', 'productos'],
  reiniciar: ['cancelar', 'empezar de nuevo', 'reiniciar', 'de nuevo', 'borrar todo', 'vaciar'],
  humano: ['asesor', 'humano', 'una persona', 'queja', 'reclamo', 'mayorista', 'ayuda', 'hablar con alguien', 'llamar'],
  listo: ['listo', 'ya', 'es todo', 'eso es todo', 'nada mas', 'solo eso', 'continuar', 'seguir', 'ya esta', 'eso seria todo'],
  si: ['si', 'claro', 'dale', 'ok', 'correcto', 'esa', 'a esa', 'perfecto', 'enviar', 'listo'],
  quitar: ['quitar', 'quita', 'quitale', 'saca', 'sacar', 'elimina', 'eliminar', 'borra', 'sin la', 'sin el'],
  horario: ['horario', 'a que hora', 'abren', 'cierran', 'abiertos'],
  saludo: ['hola', 'buenas', 'buenos dias', 'buenas tardes', 'buenas noches', 'quiero hacer un pedido', 'quiero pedir'],
  ninguna: ['no', 'ninguna', 'nada', 'sin notas', 'no gracias', 'ninguno'],
};
const NUMEROS = { un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, docena: 12 };

let menu; // lo que manda /api/menu
let catalogo;
let productos; // Map id → producto
let e; // estado del pedido
let historial = []; // mensajes ya mostrados (para restaurar la conversación)
let opciones = []; // botones de respuesta rápida visibles
let cola = Promise.resolve(); // los mensajes se atienden en orden, uno a la vez

const estadoInicial = () => ({
  paso: 'productos',
  carrito: {}, // id → cantidad
  ciudad: null,
  barrio: '',
  direccion: '',
  nombre: '',
  pago: null,
  notas: '',
  pendiente: null, // producto al que se le está preguntando la cantidad
  corrigiendo: false, // true: al terminar el paso vuelve al resumen
  fallos: 0,
  pregunta: '', // última pregunta del bot (para repetirla)
  pedidoId: null,
  whatsappUrl: null,
});

// ---------------------------------------------------------------------------
// Pintar la conversación (todo con textContent: nada de lo que escribe el cliente se vuelve HTML)
// ---------------------------------------------------------------------------

/** "*negrita*" y saltos de línea, como en WhatsApp. */
function formatear(texto) {
  const f = document.createDocumentFragment();
  texto.split('\n').forEach((linea, i) => {
    if (i) f.append(document.createElement('br'));
    linea.split(/\*([^*\n]+)\*/g).forEach((parte, j) => {
      if (!parte) return;
      if (j % 2) {
        const b = document.createElement('strong');
        b.textContent = parte;
        f.append(b);
      } else f.append(parte);
    });
  });
  return f;
}

function fila(tabla, izquierda, derecha, clase) {
  const tr = tabla.insertRow();
  if (clase) tr.className = clase;
  tr.insertCell().textContent = izquierda;
  tr.insertCell().textContent = derecha;
}

function pintarTarjeta(d) {
  const div = document.createElement('div');
  div.className = 'burbuja bot tarjeta';
  const h = document.createElement('h3');
  h.textContent = d.titulo;
  div.append(h);
  const tabla = document.createElement('table');
  for (const l of d.lineas || []) fila(tabla, l[0], l[1]);
  if (d.subtotal !== undefined && d.envio !== undefined) {
    fila(tabla, 'Subtotal', pesos(d.subtotal), 'suave');
    fila(tabla, 'Domicilio', d.envio === null ? 'por confirmar' : d.envio === 0 ? 'gratis' : pesos(d.envio), 'suave');
  }
  if (d.total) fila(tabla, d.envio === null ? 'Total + domicilio' : 'Total', pesos(d.total), 'total');
  div.append(tabla);
  if (d.datos?.length) {
    const dl = document.createElement('dl');
    for (const [k, v] of d.datos) {
      const dt = document.createElement('dt');
      dt.textContent = k;
      const dd = document.createElement('dd');
      dd.textContent = v;
      dl.append(dt, dd);
    }
    div.append(dl);
  }
  return div;
}

function pintar(m) {
  let el;
  if (m.tarjeta) el = pintarTarjeta(m.tarjeta);
  else {
    el = document.createElement('div');
    el.className = `burbuja ${m.de}`;
    el.append(formatear(m.texto));
  }
  $('mensajes').append(el);
  $('mensajes').scrollTop = $('mensajes').scrollHeight;
}

function pintarOpciones() {
  const cont = $('opciones');
  cont.replaceChildren();
  for (const o of opciones) {
    let b;
    if (o.href) {
      b = document.createElement('a');
      b.href = o.href;
      if (/^https?:/.test(o.href)) b.rel = 'noopener';
    } else {
      b = document.createElement('button');
      b.type = 'button';
      b.addEventListener('click', () => tocar(o));
    }
    b.className = `opcion ${o.clase || ''}`;
    b.textContent = o.titulo;
    if (o.sub) {
      const s = document.createElement('small');
      s.textContent = o.sub;
      b.append(s);
    }
    cont.append(b);
  }
  // Los botones cambian el alto del chat: que el último mensaje quede a la vista.
  $('mensajes').scrollTop = $('mensajes').scrollHeight;
}

function guardarSesion() {
  try {
    sessionStorage.setItem(SESION, JSON.stringify({ e, historial: historial.slice(-80), opciones }));
  } catch {}
}

function mostrar(m) {
  historial.push(m);
  pintar(m);
}

/** Habla el bot: "escribiendo…", luego cada mensaje, luego los botones. */
async function bot(partes, nuevasOpciones = [], { fallo = false } = {}) {
  if (!fallo) e.fallos = 0;
  opciones = [];
  pintarOpciones();
  for (const p of [partes].flat().filter(Boolean)) {
    const puntos = document.createElement('div');
    puntos.className = 'burbuja bot escribiendo';
    puntos.setAttribute('aria-label', 'Escribiendo');
    puntos.append(document.createElement('span'), document.createElement('span'), document.createElement('span'));
    $('mensajes').append(puntos);
    $('mensajes').scrollTop = $('mensajes').scrollHeight;
    await esperar(pausa);
    puntos.remove();
    mostrar(typeof p === 'string' ? { de: 'bot', texto: p } : { de: 'bot', tarjeta: p });
  }
  opciones = nuevasOpciones;
  pintarOpciones();
  guardarSesion();
}

/** Igual que bot(), pero recuerda la pregunta para poder repetirla. */
function preguntar(partes, nuevasOpciones) {
  const lista = [partes].flat().filter(Boolean);
  e.pregunta = typeof lista.at(-1) === 'string' ? lista.at(-1) : '';
  return bot(lista, nuevasOpciones);
}

// ---------------------------------------------------------------------------
// El pedido
// ---------------------------------------------------------------------------

const ciudadActual = () => menu.ciudades.find((c) => c.id === e.ciudad);
const itemsCarrito = () =>
  Object.entries(e.carrito)
    .filter(([id, n]) => productos.has(id) && n > 0)
    .map(([id, n]) => ({ p: productos.get(id), n }));
const subtotal = () => itemsCarrito().reduce((s, { p, n }) => s + p.precio * n, 0);
const unidades = () => itemsCarrito().reduce((s, { n }) => s + n, 0);
const lineas = () => itemsCarrito().map(({ p, n }) => [`${n} × ${p.nombre}`, pesos(p.precio * n)]);

function costoEnvio() {
  const c = ciudadActual();
  if (!c) return null;
  if (menu.envioGratisDesde && subtotal() >= menu.envioGratisDesde) return 0;
  const b = c.barrios.find((x) => normalizar(x.nombre) === normalizar(e.barrio));
  if (b && Number.isInteger(b.costo)) return b.costo;
  return c.costoPorDefecto;
}

function leerGuardado() {
  try {
    const d = JSON.parse(localStorage.getItem(GUARDADO) || 'null');
    if (d && menu.ciudades.some((c) => c.id === d.ciudad) && d.direccion && d.nombre) return d;
  } catch {}
  return null;
}

function numeroEn(texto) {
  const n = normalizar(texto);
  const d = n.match(/\d+/);
  if (d) return Number(d[0]);
  if (n.includes('media docena')) return 6;
  for (const palabra of n.split(' ')) if (NUMEROS[palabra]) return NUMEROS[palabra];
  return null;
}

const opcionesProductos = () =>
  [...productos.values()].map((p) => ({ id: `prod:${p.id}`, titulo: p.nombre, sub: pesos(p.precio) }));

function enlaceHablar() {
  if (!ESTATICO) return '/hablar' + (e?.ciudad ? `?ciudad=${e.ciudad}` : '');
  const numero = menu.whatsapp || (menu.ciudades.find((c) => c.id === e?.ciudad) || menu.ciudades[0]).whatsapp;
  return `https://api.whatsapp.com/send?phone=${numero}&text=${encodeURIComponent('Hola, tengo una pregunta')}`;
}
const hablar = () => ({ href: enlaceHablar(), titulo: '💬 Hablar con una persona', clase: 'whatsapp' });

/** Suma productos; si alguno pasa del máximo no lo suma y devuelve false. */
function agregar(items) {
  for (const { producto, cantidad } of items) {
    if ((e.carrito[producto.id] || 0) + cantidad > menu.maximoPorProducto) return false;
  }
  for (const { producto, cantidad } of items) e.carrito[producto.id] = (e.carrito[producto.id] || 0) + cantidad;
  return true;
}

const tarjetaCarrito = () => ({ titulo: '🛒 Tu pedido', lineas: lineas(), total: subtotal() });

function mostrarCarrito(intro) {
  if (!unidades()) {
    e.paso = 'productos';
    return preguntar([intro, 'Tu pedido está vacío. ¿Qué arepas quieres?'], opcionesProductos());
  }
  e.paso = 'productos';
  return preguntar(
    [intro, tarjetaCarrito(), '¿Quieres algo más? Toca otra arepa o *Continuar* para la entrega.'],
    [{ id: 'continuar', titulo: 'Continuar ✅', clase: 'principal', sub: pesos(subtotal()) }, ...opcionesProductos(), { id: 'vaciar', titulo: '🗑️ Vaciar', clase: 'naranja' }],
  );
}

function pedidoGrande() {
  return bot(
    [`Para más de ${menu.maximoPorProducto} paquetes de un mismo producto te atendemos directamente 🙏. Escríbenos y te damos precio especial.`],
    [hablar(), ...opciones.filter((o) => !o.href)],
  );
}

// ---------- Pasos de la conversación ----------

async function saludar() {
  const h = menu.horario;
  const partes = [`¡Hola! 👋 Bienvenido a *${menu.negocio.nombre}* 🌽`];
  if (!h.aceptaPedidos) {
    partes.push(`⏰ En este momento estamos cerrados${h.proximaApertura ? `; abrimos ${h.proximaApertura}` : ''}. ¡Te esperamos!`);
    e.paso = 'cerrado';
    return bot(partes, [hablar()]);
  }
  if (!h.abierto) {
    partes.push(`⏰ Ahora estamos cerrados${h.proximaApertura ? ` (abrimos ${h.proximaApertura})` : ''}, pero puedes dejar tu pedido y lo despachamos apenas abramos.`);
  }
  partes.push('Soy el asistente de pedidos. Toca las arepas que quieres o escríbeme, por ejemplo: *2 rellenas y 1 de chía*.');
  e.paso = 'productos';
  return preguntar(partes, opcionesProductos());
}

function preguntarCantidad(p) {
  e.paso = 'cantidad';
  e.pendiente = p.id;
  return preguntar(`¿Cuántos paquetes de *${p.nombre}*? (${pesos(p.precio)} c/u)`, [
    ...[1, 2, 3, 4, 5, 6].map((n) => ({ id: `n:${n}`, titulo: String(n) })),
    { id: 'volver', titulo: '← Volver', clase: 'naranja' },
  ]);
}

async function continuar() {
  if (!unidades()) return mostrarCarrito();
  if (subtotal() < (menu.pedidoMinimo || 0)) {
    return mostrarCarrito(`El pedido mínimo para domicilio es ${pesos(menu.pedidoMinimo)} 🙏. ¿Le agregas algo más?`);
  }
  if (e.corrigiendo) return mostrarResumen();
  const g = !e.direccion && leerGuardado();
  if (g) {
    e.paso = 'misDatos';
    const ciudad = menu.ciudades.find((c) => c.id === g.ciudad);
    return preguntar(
      [
        { titulo: '📍 Tus datos de la vez pasada', datos: [['Ciudad', ciudad.nombre], ['Barrio', g.barrio || '—'], ['Dirección', g.direccion], ['Recibe', g.nombre]] },
        '¿Te lo llevamos ahí mismo?',
      ],
      [{ id: 'si', titulo: 'Sí, a esa dirección', clase: 'principal' }, { id: 'no', titulo: 'Otra dirección' }],
    );
  }
  return preguntarCiudad();
}

function preguntarCiudad() {
  if (menu.ciudades.length === 1) {
    e.ciudad = menu.ciudades[0].id;
    return preguntarBarrio();
  }
  e.paso = 'ciudad';
  return preguntar('¿A qué ciudad te lo llevamos? 🛵', menu.ciudades.map((c) => ({ id: `ciudad:${c.id}`, titulo: c.nombre })));
}

function preguntarBarrio() {
  e.paso = 'barrio';
  const c = ciudadActual();
  const lista = c.barrios.slice(0, 12).map((b, i) => ({ id: `barrio:${i}`, titulo: b.nombre }));
  const pista = lista.length ? ' Toca uno o escríbelo.' : '';
  return preguntar(`¿En qué *barrio* de ${c.nombre}?${pista}`, lista);
}

function preguntarDireccion() {
  e.paso = 'direccion';
  return preguntar('Escríbeme la *dirección completa*, con número.\nEj: Calle 10 # 5-20, apto 301', []);
}

function preguntarNombre() {
  e.paso = 'nombre';
  const g = leerGuardado();
  return preguntar('¿A nombre de quién va el pedido?', g?.nombre ? [{ id: 'nombre-guardado', titulo: g.nombre }] : []);
}

function preguntarPago() {
  e.paso = 'pago';
  return preguntar('¿Cómo vas a pagar? 💵', menu.pagos.map((p) => ({ id: `pago:${p.id}`, titulo: p.nombre })));
}

function preguntarNotas() {
  e.paso = 'notas';
  return preguntar('¿Alguna indicación para el domicilio? (torre, timbre, con cuánto pagas…) Escríbela o toca *Sin notas*.', [
    { id: 'sin-notas', titulo: 'Sin notas', clase: 'principal' },
  ]);
}

/** Después de un paso: sigue el orden normal, o vuelve al resumen si estaba corrigiendo. */
const despues = (siguiente) => (e.corrigiendo ? mostrarResumen() : siguiente());

function mostrarResumen() {
  e.paso = 'resumen';
  e.corrigiendo = false;
  const c = ciudadActual();
  const envio = costoEnvio();
  const pago = menu.pagos.find((p) => p.id === e.pago);
  const datos = [
    ['Ciudad', c.nombre],
    ['Barrio', e.barrio || '—'],
    ['Dirección', e.direccion],
    ['Recibe', e.nombre],
    ['Pago', pago.nombre],
  ];
  if (e.notas) datos.push(['Notas', e.notas]);
  return preguntar(
    [
      { titulo: '🧾 Resumen de tu pedido', lineas: lineas(), subtotal: subtotal(), envio, total: subtotal() + (envio || 0), datos },
      envio === null
        ? 'El valor del domicilio te lo confirmamos por WhatsApp. ¿Todo bien? Toca *Enviar pedido* y se abre WhatsApp con tu pedido ya escrito: solo dale *Enviar* ✅'
        : '¿Todo bien? Toca *Enviar pedido* y se abre WhatsApp con tu pedido ya escrito: solo dale *Enviar* ✅',
    ],
    [
      { id: 'enviar', titulo: '📲 Enviar pedido por WhatsApp', clase: 'principal' },
      { id: 'corregir', titulo: '✏️ Corregir algo' },
    ],
  );
}

// ---------- Modo estático (GitHub Pages): sin servidor, el mensaje se arma aquí ----------
// Mismo formato que mensajeParaSede() de src/web.js. Si cambias uno, cambia el otro.

const enlaceWhatsApp = (numero, mensaje) => `https://api.whatsapp.com/send?phone=${numero}&text=${encodeURIComponent(mensaje)}`;

function mensajeEstatico(codigo) {
  const envio = costoEnvio();
  const total = subtotal() + (envio || 0);
  const pago = menu.pagos.find((p) => p.id === e.pago);
  return [
    'Hola, quiero hacer un pedido.',
    '',
    `*PEDIDO #${codigo}*`,
    ...itemsCarrito().map(({ p, n }) => `• ${n} × ${p.nombre} — ${pesos(p.precio * n)}`),
    '',
    `Subtotal: ${pesos(subtotal())}`,
    `Domicilio: ${envio === null ? 'por confirmar' : envio === 0 ? 'gratis' : pesos(envio)}`,
    `*Total: ${envio === null ? `${pesos(total)} + domicilio` : pesos(total)}*`,
    '',
    `*Ciudad:* ${ciudadActual().nombre}`,
    e.barrio ? `*Barrio:* ${e.barrio}` : null,
    `*Dirección:* ${e.direccion}`,
    `*Recibe:* ${e.nombre}`,
    `*Pago:* ${pago.nombre}`,
    e.notas ? `*Notas:* ${e.notas}` : null,
    origen ? `(Origen: ${origen})` : null,
  ]
    .filter((l) => l !== null)
    .join('\n');
}

function pedidoEstatico() {
  // Sin base de datos no hay consecutivo: un código corto de fecha y hora (día, hora, minuto + 2 letras).
  const f = new Date();
  const dos = (n) => String(n).padStart(2, '0');
  const codigo = `${dos(f.getDate())}${dos(f.getHours())}${dos(f.getMinutes())}${Math.random().toString(36).slice(2, 4).toUpperCase()}`;
  const ciudad = ciudadActual();
  return { pedidoId: codigo, whatsappUrl: enlaceWhatsApp(menu.whatsapp || ciudad.whatsapp, mensajeEstatico(codigo)) };
}

async function enviarPedido() {
  $('opciones').querySelectorAll('button').forEach((b) => (b.disabled = true));
  if (ESTATICO) return pedidoListo(pedidoEstatico());
  let r;
  let datos;
  try {
    r = await fetch('/api/pedidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: itemsCarrito().map(({ p, n }) => ({ id: p.id, cantidad: n })),
        ciudad: e.ciudad,
        barrio: e.barrio,
        direccion: e.direccion,
        nombre: e.nombre,
        pago: e.pago,
        notas: e.notas,
        origen,
      }),
    });
    datos = await r.json();
  } catch {
    return bot('Uy, no pude conectarme 😕. Revisa tu internet y vuelve a intentarlo.', [
      { id: 'enviar', titulo: '🔁 Intentar de nuevo', clase: 'principal' },
      hablar(),
    ]);
  }
  if (!r.ok || !datos.ok) {
    return bot(datos?.error || 'No pude enviar el pedido 😕.', [{ id: 'corregir', titulo: '✏️ Corregir', clase: 'principal' }, hablar()]);
  }
  return pedidoListo(datos);
}

async function pedidoListo(datos) {
  try {
    localStorage.setItem(GUARDADO, JSON.stringify({ ciudad: e.ciudad, barrio: e.barrio, direccion: e.direccion, nombre: e.nombre }));
  } catch {}
  e.paso = 'fin';
  e.pedidoId = datos.pedidoId;
  e.whatsappUrl = datos.whatsappUrl;
  await bot(
    [`¡Listo! Tu pedido *#${datos.pedidoId}* ya está escrito en WhatsApp 🎉`, 'Solo falta que toques *Enviar* allá para que nos llegue. ¡Gracias por pedir a Arepas Lucianita! 🌽'],
    opcionesFin(),
  );
  setTimeout(() => (location.href = datos.whatsappUrl), 900);
}

const opcionesFin = () => [
  { href: e.whatsappUrl, titulo: '📲 Abrir WhatsApp', clase: 'whatsapp' },
  { id: 'nuevo', titulo: 'Hacer otro pedido' },
];

function noEntendi(pista) {
  e.fallos += 1;
  const sinHumano = opciones.filter((o) => !o.href);
  if (e.fallos >= 2) {
    return bot('Sigo sin entenderte 🙈. Toca una de las opciones, o si prefieres te atiende una persona por WhatsApp:', [...sinHumano, hablar()], { fallo: true });
  }
  return bot(pista || 'No te entendí 🙈. Toca una de las opciones de abajo 👇', sinHumano, { fallo: true });
}

function reiniciar() {
  e = estadoInicial();
  historial = [];
  $('mensajes').replaceChildren();
  return saludar();
}

// ---------- Qué hacer con cada respuesta, según el paso ----------

const PASOS = {
  async productos(m) {
    if (m.id === 'continuar') return continuar();
    if (m.id === 'vaciar') {
      e.carrito = {};
      return mostrarCarrito('🗑️ Listo, vacié tu pedido.');
    }
    if (m.id?.startsWith('prod:')) return preguntarCantidad(productos.get(m.id.slice(5)));

    const { items, sinReconocer } = interpretarPedido(m.texto, catalogo);
    if (items.length && contiene(m.texto, FRASES.quitar)) {
      for (const { producto } of items) delete e.carrito[producto.id];
      return mostrarCarrito('Listo, lo quité 👍');
    }
    // Palabra que no alcanza ("telita" → ¿con o sin sal?): se pregunta, aunque venga con otros productos.
    const palabraDudosa = sinReconocer.find((p) => menu.ambiguos?.[p]);
    const preguntarDuda = (intro) => {
      const relacionados = opcionesProductos().filter((o) => normalizar(o.titulo).includes(palabraDudosa));
      return bot([intro, menu.ambiguos[palabraDudosa]].filter(Boolean), relacionados.length ? relacionados : opcionesProductos());
    };
    if (items.length) {
      if (!agregar(items)) return pedidoGrande();
      const agregado = `Agregué ${items.map((x) => `${x.cantidad} × ${x.producto.nombre}`).join(', ')} 👍`;
      if (palabraDudosa) return preguntarDuda(agregado);
      return mostrarCarrito(agregado);
    }
    if (palabraDudosa) return preguntarDuda();
    if (contiene(m.texto, FRASES.listo) && unidades()) return continuar();
    if (contiene(m.texto, FRASES.saludo)) {
      return unidades() ? mostrarCarrito('¡Hola! 👋') : bot('¡Hola! 👋 Toca las arepas que quieres o escríbeme qué necesitas.', opcionesProductos());
    }
    return noEntendi('No reconocí el producto 🙈. Toca una arepa de las opciones o escríbelo así: *2 rellenas y 1 de chía*.');
  },

  async cantidad(m) {
    const p = productos.get(e.pendiente);
    if (m.id === 'volver' || !p) {
      e.pendiente = null;
      return mostrarCarrito();
    }
    let n = m.id?.startsWith('n:') ? Number(m.id.slice(2)) : null;
    if (n === null) {
      // ¿Escribió otro producto completo? ("2 rellenas")
      if (interpretarPedido(m.texto, catalogo).items.length) {
        e.paso = 'productos';
        e.pendiente = null;
        return PASOS.productos(m);
      }
      n = numeroEn(m.texto);
    }
    if (!Number.isInteger(n) || n <= 0) return noEntendi('Escríbeme solo el número de paquetes, por ejemplo *3* 🙂');
    e.pendiente = null;
    if (!agregar([{ producto: p, cantidad: n }])) {
      e.paso = 'productos';
      return pedidoGrande();
    }
    return mostrarCarrito(`Agregué ${n} × ${p.nombre} 👍`);
  },

  async misDatos(m) {
    const si = m.id === 'si' || (!m.id && contiene(m.texto, FRASES.si));
    const no = m.id === 'no' || (!m.id && contiene(m.texto, ['no', 'otra', 'otra direccion', 'cambiar']));
    const g = leerGuardado();
    if (si && g) {
      Object.assign(e, { ciudad: g.ciudad, barrio: g.barrio || '', direccion: g.direccion, nombre: g.nombre });
      return preguntarPago();
    }
    if (no || si) return preguntarCiudad();
    return noEntendi();
  },

  async ciudad(m) {
    const c = m.id?.startsWith('ciudad:')
      ? menu.ciudades.find((x) => x.id === m.id.slice(7))
      : menu.ciudades.find((x) => contiene(m.texto, [x.nombre, x.id]));
    if (!c) return noEntendi('Por ahora llevamos domicilios a ' + menu.ciudades.map((x) => `*${x.nombre}*`).join(' y ') + '. Toca una 👇');
    if (c.id !== e.ciudad) e.barrio = '';
    e.ciudad = c.id;
    return preguntarBarrio();
  },

  async barrio(m) {
    const c = ciudadActual();
    let barrio = m.id?.startsWith('barrio:') ? c.barrios[Number(m.id.slice(7))]?.nombre : m.texto.trim().replace(/\s+/g, ' ').slice(0, 60);
    const conocido = c.barrios.find((b) => normalizar(b.nombre) === normalizar(barrio || ''));
    if (conocido) barrio = conocido.nombre;
    if (!barrio || barrio.length < 2) return noEntendi('Escríbeme el nombre del barrio, por ejemplo *San Fernando*.');
    if (c.validarBarrio && !conocido) {
      return bot(`Mmm, no tengo *${barrio}* en las zonas de ${c.nombre} 🤔. Toca tu barrio en la lista, o escríbenos para confirmar si llegamos.`, [...opciones.filter((o) => !o.href), hablar()]);
    }
    e.barrio = barrio;
    return preguntarDireccion();
  },

  async direccion(m) {
    const d = m.texto.trim().replace(/\s+/g, ' ').slice(0, 160);
    if (d.length < 6 || !/\d/.test(d)) return noEntendi('Necesito la dirección completa *con número* 🙏\nEj: Calle 10 # 5-20, apto 301');
    e.direccion = d;
    return despues(preguntarNombre);
  },

  async nombre(m) {
    const n = (m.id === 'nombre-guardado' ? leerGuardado()?.nombre : m.texto || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    if (n.length < 2) return noEntendi('Escríbeme el nombre de quien recibe 🙂');
    e.nombre = n;
    return despues(preguntarPago);
  },

  async pago(m) {
    const p = m.id?.startsWith('pago:')
      ? menu.pagos.find((x) => x.id === m.id.slice(5))
      : menu.pagos.find((x) => contiene(m.texto, [x.nombre, x.id]));
    if (!p) return noEntendi('Toca cómo vas a pagar 👇');
    e.pago = p.id;
    return despues(preguntarNotas);
  },

  async notas(m) {
    const t = (m.texto || '').trim().replace(/\s+/g, ' ').slice(0, 200);
    e.notas = m.id === 'sin-notas' || (contiene(t, FRASES.ninguna) && t.split(' ').length <= 3) ? '' : t;
    return mostrarResumen();
  },

  async resumen(m) {
    if (m.id === 'enviar' || (!m.id && contiene(m.texto, FRASES.si))) return enviarPedido();
    if (m.id === 'corregir' || (!m.id && contiene(m.texto, ['corregir', 'cambiar', 'editar', 'modificar']))) {
      e.paso = 'corregir';
      return preguntar('¿Qué quieres corregir?', [
        { id: 'c:productos', titulo: '🛒 Productos' },
        { id: 'c:direccion', titulo: '📍 Dirección' },
        { id: 'c:nombre', titulo: '🙋 Quién recibe' },
        { id: 'c:pago', titulo: '💵 Pago' },
        { id: 'c:notas', titulo: '📝 Notas' },
        { id: 'c:nada', titulo: 'Nada, está bien', clase: 'principal' },
      ]);
    }
    return noEntendi('Toca *Enviar pedido por WhatsApp* para terminar, o *Corregir algo* 👇');
  },

  async corregir(m) {
    const que = m.id?.slice(2);
    if (que === 'nada') return mostrarResumen();
    e.corrigiendo = true;
    if (que === 'productos') return mostrarCarrito('Dale 👍. Agrega lo que quieras, o escribe *quitar* y el producto.');
    if (que === 'direccion') return preguntarCiudad();
    if (que === 'nombre') return preguntarNombre();
    if (que === 'pago') return preguntarPago();
    if (que === 'notas') return preguntarNotas();
    e.corrigiendo = false;
    return noEntendi();
  },

  async fin(m) {
    if (m.id === 'nuevo' || (!m.id && contiene(m.texto, ['otro pedido', 'nuevo pedido', 'pedir otra vez']))) return reiniciar();
    return bot(`Tu pedido *#${e.pedidoId}* ya está listo. Si no se abrió WhatsApp, toca *Abrir WhatsApp* 👇`, opcionesFin());
  },

  async cerrado() {
    return bot('En este momento estamos cerrados 🙏. Si necesitas algo, escríbenos:', [hablar()]);
  },
};

async function atender(m) {
  const texto = m.texto || '';
  if (!m.id) {
    if (contiene(texto, FRASES.humano)) {
      return bot('¡Claro! 🙌 Toca aquí y te atiende la familia Lucianita por WhatsApp:', [hablar(), ...opciones.filter((o) => !o.href)]);
    }
    if (contiene(texto, FRASES.reiniciar) && !interpretarPedido(texto, catalogo).items.length && e.paso !== 'fin') {
      e = { ...estadoInicial() };
      return bot('Listo, empezamos de nuevo 👍. ¿Qué arepas quieres?', opcionesProductos());
    }
    if (contiene(texto, FRASES.menu) && !interpretarPedido(texto, catalogo).items.length) {
      const tabla = { titulo: '🌽 Nuestro menú (precio por paquete)', lineas: [...productos.values()].map((p) => [p.nombre, pesos(p.precio)]) };
      if (e.paso === 'productos' || e.paso === 'cantidad') {
        e.paso = 'productos';
        return bot([tabla, 'Toca la que quieras o escríbeme, ej: *2 rellenas y 1 de chía*.'], opcionesProductos());
      }
      return bot([tabla, e.pregunta], opciones);
    }
    if (contiene(texto, FRASES.horario)) {
      const h = menu.horario;
      const t = h.abierto ? '¡Estamos atendiendo! 🌽' : `Ahora estamos cerrados${h.proximaApertura ? `; abrimos ${h.proximaApertura}` : ''}.`;
      return bot([t, e.pregunta], opciones);
    }
  }
  return (PASOS[e.paso] || PASOS.productos)(m);
}

/** El cliente tocó un botón de respuesta rápida. */
function tocar(o) {
  mostrar({ de: 'yo', texto: o.titulo });
  cola = cola.then(() => atender({ id: o.id, texto: o.titulo })).catch((err) => console.error(err));
}

/** El cliente escribió. */
function escribir(texto) {
  mostrar({ de: 'yo', texto });
  cola = cola.then(() => atender({ texto })).catch((err) => console.error(err));
}

/** "Agregar" desde las tarjetas del menú de la página. */
function agregarDesdeMenu(id) {
  const p = productos.get(id);
  $('chat').scrollIntoView({ block: 'start' });
  cola = cola.then(async () => {
    if (e.paso === 'fin' || e.paso === 'cerrado') {
      if (e.paso === 'cerrado') return;
      e = estadoInicial();
    }
    if (e.paso === 'productos' || e.paso === 'cantidad') {
      mostrar({ de: 'yo', texto: `Quiero ${p.nombre}` });
      return preguntarCantidad(p);
    }
    // En medio de la entrega: suma 1 paquete y vuelve a la pregunta en la que iba.
    if (!agregar([{ producto: p, cantidad: 1 }])) return pedidoGrande();
    mostrar({ de: 'yo', texto: `Agregar 1 × ${p.nombre}` });
    if (e.paso === 'resumen') return mostrarResumen();
    return bot([`Sumé 1 × ${p.nombre} a tu pedido 👍`, tarjetaCarrito(), e.pregunta], opciones);
  });
}

// ---------------------------------------------------------------------------
// Arranque
// ---------------------------------------------------------------------------

function pintarMenuPagina() {
  const ul = $('productos');
  ul.replaceChildren();
  for (const p of productos.values()) {
    const li = document.createElement('li');
    li.className = 'producto';
    const icono = document.createElement('span');
    icono.className = 'producto-icono';
    icono.setAttribute('aria-hidden', 'true');
    const h = document.createElement('h3');
    h.textContent = p.nombre;
    const pie = document.createElement('div');
    pie.className = 'producto-pie';
    const precio = document.createElement('span');
    precio.className = 'precio';
    precio.textContent = pesos(p.precio);
    const paq = document.createElement('small');
    paq.textContent = ' / paquete';
    precio.append(paq);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'agregar';
    b.textContent = 'Agregar';
    b.setAttribute('aria-label', `Agregar ${p.nombre} al pedido`);
    b.addEventListener('click', () => agregarDesdeMenu(p.id));
    pie.append(precio, b);
    li.append(icono, h, pie);
    ul.append(li);
  }
}

async function iniciar() {
  try {
    const r = await fetch(ESTATICO ? 'menu.json' : '/api/menu', { cache: 'no-cache' });
    if (!r.ok) throw new Error(String(r.status));
    menu = await r.json();
    if (ESTATICO) {
      // Sin servidor, el horario se calcula aquí con la hora de Colombia.
      const { estadoHorario } = await import('./js/horario.js');
      const h = estadoHorario(menu.horarioConfig, new Date());
      menu.horario = { abierto: h.abierto, proximaApertura: h.proximaApertura || null, aceptaPedidos: h.abierto || menu.horarioConfig?.aceptar_pedidos_fuera_de_horario !== false };
      document.querySelectorAll('a[data-hablar]').forEach((a) => (a.href = enlaceHablar()));
    }
  } catch {
    $('mensajes').append(Object.assign(document.createElement('div'), { className: 'burbuja bot', textContent: 'No pude cargar el menú 😕. Recarga la página en un momento.' }));
    $('productos').replaceChildren(Object.assign(document.createElement('li'), { className: 'cargando', textContent: 'No pude cargar el menú. Recarga la página.' }));
    return;
  }
  productos = new Map(menu.productos.map((p) => [p.id, p]));
  catalogo = prepararCatalogo(menu.productos);
  pintarMenuPagina();

  $('entrada').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const t = $('texto').value.trim();
    if (!t) return;
    $('texto').value = '';
    escribir(t.slice(0, 200));
  });
  $('reiniciar').addEventListener('click', () => {
    cola = cola.then(reiniciar);
  });

  // ¿Ya había una conversación en esta pestaña? (ej. fue a WhatsApp y volvió)
  try {
    const s = JSON.parse(sessionStorage.getItem(SESION) || 'null');
    if (s?.historial?.length && s.e) {
      e = { ...estadoInicial(), ...s.e };
      // Productos que ya no existen o cambiaron de precio: se usan los del menú actual.
      for (const id of Object.keys(e.carrito)) if (!productos.has(id)) delete e.carrito[id];
      historial = s.historial;
      historial.forEach(pintar);
      opciones = s.opciones || [];
      pintarOpciones();
      return;
    }
  } catch {}
  e = estadoInicial();
  cola = cola.then(saludar);
}

iniciar();
