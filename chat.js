// Asistente de pedidos de la página de Arepas Lucianita.
// Conversa con el cliente (botones o texto libre) y arma el pedido. No usa IA: reglas simples, con el
// mismo intérprete del bot de WhatsApp. Los precios se recalculan en el servidor; aquí solo se muestran.
//
// Con servidor (la página del servidor, o la de GitHub Pages conectada a él con "servidor" en menu.json):
//   el cliente tiene que crear su cuenta (o entrar) antes de usar el asistente. Sus datos quedan en la
//   zona de Clientes del panel, y al tocar "Enviar pedido" el pedido entra solo al tablero en "Ingresó":
//   no hay salto a WhatsApp; el cliente se queda aquí viendo la confirmación y en qué etapa va.
// Sin servidor (GitHub Pages sin servidor, o si el servidor no responde): sin cuentas; el pedido
//   se arma aquí y se abre WhatsApp con el mensaje listo, como respaldo para no perder pedidos.
import { interpretarPedido, prepararCatalogo, contiene, normalizar } from './js/interprete.js';

const ESTATICO = document.documentElement.dataset.modo === 'estatico'; // copia de GitHub Pages
let sinServidor = ESTATICO; // true: sin cuentas, el pedido sale por WhatsApp
let BASE = ''; // dirección del servidor cuando la página está en GitHub Pages (otro dominio)
const TOKEN = 'lucianita-sesion'; // sesión del cliente en la página de GitHub Pages
const leerToken = () => {
  try {
    return localStorage.getItem(TOKEN) || '';
  } catch {
    return '';
  }
};
const guardarToken = (t) => {
  try {
    if (t) localStorage.setItem(TOKEN, t);
    else localStorage.removeItem(TOKEN);
  } catch {}
};
const $ = (id) => document.getElementById(id);
const GUARDADO = 'lucianita-datos'; // solo modo estático: datos de entrega de la vez pasada (con servidor van en la cuenta)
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
  estado: ['como va mi pedido', 'como va', 'estado de mi pedido', 'estado del pedido', 'mis pedidos', 'donde va mi pedido', 'donde esta mi pedido', 'seguimiento', 'rastrear'],
};
const NUMEROS = { un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, docena: 12 };

let menu; // lo que manda /api/menu
let catalogo;
let productos; // Map id → producto
let e; // estado del pedido
let historial = []; // mensajes ya mostrados (para restaurar la conversación)
let opciones = []; // botones de respuesta rápida visibles
let cola = Promise.resolve(); // los mensajes se atienden en orden, uno a la vez
let cliente = null; // con servidor: { usuario, nombre, celular, correo, ciudad, barrio, direccion, faltan, descuento… } si entró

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
  trasCuenta: null, // qué hacer cuando entre a su cuenta: 'continuar' o 'enviar'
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
  if (d.descuento) fila(tabla, '⭐ Descuento perfil', `-${pesos(d.descuento)}`, 'suave');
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
    sessionStorage.setItem(SESION, JSON.stringify({ e, historial: historial.slice(-80), opciones, pasos }));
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

// ---------- Atrás: volver al paso anterior del pedido ----------
// Cada pregunta del pedido se guarda con el estado de ese momento. "← Atrás" vuelve a la anterior
// con los datos que había entonces, para corregir lo que se respondió mal.
let pasos = []; // [{ e, partes, opciones }]
const SIN_ATRAS = ['cuenta', 'cantidad', 'fin', 'cerrado'];
const BOTON_ATRAS = { id: 'atras', titulo: '← Atrás', clase: 'naranja' };
const FRASES_ATRAS = ['atras', 'volver', 'regresar', 'devolver', 'paso anterior', 'me equivoque', 'volver atras', 'ir atras'];
const copia = (x) => JSON.parse(JSON.stringify(x));
const conAtras = (lista) => (pasos.length > 1 && !SIN_ATRAS.includes(e.paso) ? [...lista.filter((o) => o.id !== 'atras'), BOTON_ATRAS] : lista);

function recordarPaso(partes, nuevasOpciones) {
  if (e.paso === 'productos' && !unidades()) pasos = []; // empieza un pedido
  if (['fin', 'cerrado', 'cuenta'].includes(e.paso)) pasos = [];
  if (SIN_ATRAS.includes(e.paso)) return;
  const paso = { e: copia(e), partes: copia(partes), opciones: copia(nuevasOpciones.filter((o) => o.id !== 'atras')) };
  // La misma pregunta repetida (ej. el carrito después de sumar algo) reemplaza a la anterior.
  if (pasos.at(-1)?.e.paso === e.paso) pasos[pasos.length - 1] = paso;
  else pasos.push(paso);
  if (pasos.length > 30) pasos.shift();
}

async function volverAtras() {
  if (pasos.length < 2) return bot(['No hay un paso anterior 🙂.', e.pregunta].filter(Boolean), opciones);
  pasos.pop();
  const anterior = pasos.at(-1);
  e = { ...copia(anterior.e), fallos: 0 };
  return bot(['↩️ Volvamos al paso anterior.', ...anterior.partes], conAtras(anterior.opciones));
}

/** Igual que bot(), pero recuerda la pregunta para poder repetirla (y volver a ella con "← Atrás"). */
function preguntar(partes, nuevasOpciones) {
  const lista = [partes].flat().filter(Boolean);
  e.pregunta = typeof lista.at(-1) === 'string' ? lista.at(-1) : '';
  recordarPaso(lista, nuevasOpciones);
  return bot(lista, conAtras(nuevasOpciones));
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
  if (!sinServidor) {
    if (cliente?.direccion && menu.ciudades.some((c) => c.id === cliente.ciudad)) {
      return { ciudad: cliente.ciudad, barrio: cliente.barrio || '', direccion: cliente.direccion, nombre: cliente.nombre };
    }
    return null;
  }
  try {
    const d = JSON.parse(localStorage.getItem(GUARDADO) || 'null');
    if (d && menu.ciudades.some((c) => c.id === d.ciudad) && d.direccion && d.nombre) return d;
  } catch {}
  return null;
}

const nombreSugerido = () => (sinServidor ? leerGuardado()?.nombre : cliente?.nombre) || '';
const primerNombre = () => (cliente?.nombre || cliente?.usuario || '').split(' ')[0];

/** Descuento (en pesos) que se aplicará al pedido actual: perfil completo y sin usar. */
const descuentoPedido = () =>
  !sinServidor && cliente?.descuento?.disponible ? Math.min(subtotal(), Math.round((subtotal() * cliente.descuento.porcentaje) / 100)) : 0;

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
  if (!sinServidor) return BASE + '/hablar' + (e?.ciudad ? `?ciudad=${e.ciudad}` : '');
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
  const partes = [cliente ? `¡Hola, ${primerNombre()}! 👋 Qué bueno verte en *${menu.negocio.nombre}* 🌽` : `¡Hola! 👋 Bienvenido a *${menu.negocio.nombre}* 🌽`];
  if (!h.aceptaPedidos) {
    partes.push(`⏰ En este momento estamos cerrados${h.proximaApertura ? `; abrimos ${h.proximaApertura}` : ''}. ¡Te esperamos!`);
    e.paso = 'cerrado';
    return bot(partes, [hablar()]);
  }
  if (!h.abierto) {
    partes.push(`⏰ Ahora estamos cerrados${h.proximaApertura ? ` (abrimos ${h.proximaApertura})` : ''}, pero puedes dejar tu pedido y lo despachamos apenas abramos.`);
  }
  if (cliente && !sinServidor && invitacionPerfil()) partes.push(invitacionPerfil());
  partes.push('Soy el asistente de pedidos. Toca las arepas que quieres o escríbeme, por ejemplo: *2 rellenas y 1 de chía*.');
  e.paso = 'productos';
  return preguntar(partes, cliente ? [...opcionesProductos(), opcionEstado()] : opcionesProductos());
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
  if (!sinServidor && !cliente) return pedirCuenta('continuar');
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
  const sugerido = nombreSugerido();
  return preguntar('¿A nombre de quién va el pedido?', sugerido ? [{ id: 'nombre-guardado', titulo: sugerido }] : []);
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

const TEXTO_ENVIAR = () => (sinServidor
  ? '¿Todo bien? Toca *Enviar pedido* y se abre WhatsApp con tu pedido ya escrito: solo dale *Enviar* ✅'
  : '¿Todo bien? Toca *Enviar pedido* y nos llega de una ✅');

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
      { titulo: '🧾 Resumen de tu pedido', lineas: lineas(), subtotal: subtotal(), envio, descuento: descuentoPedido(), total: subtotal() + (envio || 0) - descuentoPedido(), datos },
      envio === null
        ? `El valor del domicilio te lo confirmamos antes de despacharlo. ${TEXTO_ENVIAR()}`
        : TEXTO_ENVIAR(),
    ],
    [
      { id: 'enviar', titulo: sinServidor ? '📲 Enviar pedido por WhatsApp' : '✅ Enviar pedido', clase: 'principal' },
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
  if (sinServidor) return pedidoListo(pedidoEstatico());
  let r;
  let datos;
  try {
    ({ datos, ...r } = await api('/api/pedidos', {
      items: itemsCarrito().map(({ p, n }) => ({ id: p.id, cantidad: n })),
      ciudad: e.ciudad,
      barrio: e.barrio,
      direccion: e.direccion,
      nombre: e.nombre,
      pago: e.pago,
      notas: e.notas,
      origen,
    }));
  } catch {
    return bot('Uy, no pude comunicarme con el servidor de pedidos 😕. Intenta de nuevo en un momento.', [
      { id: 'enviar', titulo: '🔁 Intentar de nuevo', clase: 'principal' },
      hablar(),
    ]);
  }
  if (r.status === 401 && datos?.cuenta) {
    cliente = null;
    guardarToken('');
    pintarCabecera();
    return pedirCuenta('enviar', 'Tu sesión se cerró 🙈. Entra otra vez y enviamos tu pedido.');
  }
  if (!r.ok || !datos.ok) {
    return bot(datos?.error || 'No pude enviar el pedido 😕.', [{ id: 'corregir', titulo: '✏️ Corregir', clase: 'principal' }, hablar()]);
  }
  return pedidoListo(datos);
}

async function pedidoListo(datos) {
  e.paso = 'fin';
  e.pedidoId = datos.pedidoId;
  if (sinServidor) {
    // Respaldo sin servidor: el pedido sale por WhatsApp.
    try {
      localStorage.setItem(GUARDADO, JSON.stringify({ ciudad: e.ciudad, barrio: e.barrio, direccion: e.direccion, nombre: e.nombre }));
    } catch {}
    e.whatsappUrl = datos.whatsappUrl;
    await bot(
      [`¡Listo! Tu pedido *#${datos.pedidoId}* ya está escrito en WhatsApp 🎉`, 'Solo falta que toques *Enviar* allá para que nos llegue. ¡Gracias por pedir a Arepas Lucianita! 🌽'],
      opcionesFin(),
    );
    setTimeout(() => (location.href = datos.whatsappUrl), 900);
    return;
  }
  // Con servidor: el pedido ya quedó guardado y está en el tablero. Nada de WhatsApp.
  e.whatsappUrl = null;
  try {
    cliente = (await api('/api/cuenta')).datos.cliente || cliente; // dirección y descuento al día
  } catch {}
  pintarCabecera();
  await bot(
    [
      `¡Listo${cliente ? ', ' + primerNombre() : ''}! Recibimos tu pedido *#${datos.pedidoId}* 🎉`,
      datos.descuento ? `Se aplicó tu descuento por perfil completo: *-${pesos(datos.descuento)}* ⭐` : null,
      'Ya está en nuestra lista, en la etapa *Ingresó*. Toca *¿Cómo va mi pedido?* cuando quieras para ver cómo avanza.',
      '¡Gracias por pedir a Arepas Lucianita! 🌽',
    ].filter(Boolean),
    opcionesFin(),
  );
}

const opcionesFin = () =>
  sinServidor
    ? [{ href: e.whatsappUrl, titulo: '📲 Abrir WhatsApp', clase: 'whatsapp' }, { id: 'nuevo', titulo: 'Hacer otro pedido' }]
    : [opcionEstado(), { id: 'nuevo', titulo: 'Hacer otro pedido' }, { ...hablar(), titulo: '💬 Escribirnos por WhatsApp' }];

// ---------------------------------------------------------------------------
// Cuenta del cliente (solo con servidor): crear cuenta, entrar, salir y ver sus pedidos
// ---------------------------------------------------------------------------

const opcionEstado = () => ({ id: 'estado', titulo: '📦 ¿Cómo va mi pedido?' });

async function api(ruta, cuerpo) {
  const headers = {};
  if (BASE && leerToken()) headers.Authorization = `Bearer ${leerToken()}`;
  if (cuerpo !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(BASE + ruta, cuerpo === undefined
    ? { cache: 'no-store', headers }
    : { method: 'POST', headers, body: JSON.stringify(cuerpo) });
  let datos = null;
  try {
    datos = await r.json();
  } catch {}
  if (datos?.token) guardarToken(datos.token); // página de GitHub Pages: la sesión va en el token
  return { ok: r.ok, status: r.status, datos: datos || {} };
}

function pintarCabecera() {
  if (sinServidor) return;
  $('boton-cuenta').hidden = false;
  $('boton-perfil').hidden = !cliente;
  $('boton-perfil').textContent = cliente?.faltan?.length && cliente.descuento?.porcentaje && !cliente.descuento.usado ? '⭐ Mi perfil' : 'Mi perfil';
  $('boton-cuenta').textContent = cliente ? 'Salir' : 'Entrar';
  $('boton-cuenta').setAttribute('aria-label', cliente ? 'Salir de mi cuenta' : 'Entrar a mi cuenta');
  $('chat-saludo').textContent = cliente ? `Hola, ${primerNombre()} 👋` : 'Te ayuda a armar tu pedido';
}

function pedirCuenta(siguiente, intro) {
  e.paso = 'cuenta';
  e.trasCuenta = siguiente;
  return preguntar(
    [intro, 'Para enviar tu pedido necesitas tu cuenta de Lucianita 🔐. Así guardamos tu dirección para la próxima y puedes ver cómo va tu pedido.', '¿Ya tienes cuenta?'],
    [
      { id: 'cuenta:crear', titulo: 'Crear cuenta', clase: 'principal' },
      { id: 'cuenta:entrar', titulo: 'Ya tengo cuenta' },
    ],
  );
}

const TEXTOS_CUENTA = {
  crear: { ayuda: 'Para pedir necesitas tu cuenta: crea tu usuario, tu celular y una contraseña.', boton: 'Crear cuenta', autocompletar: 'new-password' },
  entrar: { ayuda: 'Entra con tu usuario o tu celular, y tu contraseña.', boton: 'Entrar', autocompletar: 'current-password' },
};
let modoCuenta = 'crear';

function abrirCuenta(modo) {
  modoCuenta = modo;
  const t = TEXTOS_CUENTA[modo];
  $('pestana-crear').setAttribute('aria-selected', String(modo === 'crear'));
  $('pestana-entrar').setAttribute('aria-selected', String(modo === 'entrar'));
  $('campo-celular').hidden = modo !== 'crear';
  $('nota-usuario').hidden = modo !== 'crear';
  $('nota-clave').hidden = modo !== 'crear';
  $('etiqueta-usuario').textContent = modo === 'crear' ? 'Usuario' : 'Usuario o celular';
  $('cuenta-usuario').placeholder = modo === 'crear' ? 'Ej. ana.gomez' : 'Ej. ana.gomez o 318 123 4567';
  $('cuenta-ayuda').textContent = t.ayuda;
  $('cuenta-enviar').textContent = e?.paso === 'cuenta' ? `${t.boton} y seguir` : t.boton;
  $('cuenta-clave').autocomplete = t.autocompletar;
  $('cuenta-error').hidden = true;
  $('cuenta-cerrar').hidden = !cliente && e?.trasCuenta === 'saludar'; // sin cuenta no hay bot
  $('cuenta').hidden = false;
  $('perfil').hidden = true;
  (!$('cuenta-usuario').value ? $('cuenta-usuario') : modo === 'crear' && !$('cuenta-celular').value ? $('cuenta-celular') : $('cuenta-clave')).focus();
}

function cerrarCuenta() {
  $('cuenta').hidden = true;
  $('cuenta-clave').value = '';
  $('cuenta-clave').type = 'password';
  $('ver-clave').textContent = 'Ver';
  $('ver-clave').setAttribute('aria-pressed', 'false');
  $('texto').focus();
}

function errorCuenta(texto) {
  $('cuenta-error').textContent = texto;
  $('cuenta-error').hidden = false;
}

async function enviarCuenta(ev) {
  ev.preventDefault();
  $('cuenta-error').hidden = true;
  const usuario = $('cuenta-usuario').value.trim();
  const celular = $('cuenta-celular').value;
  const clave = $('cuenta-clave').value;
  if (modoCuenta === 'crear') {
    if (!/^[a-zA-Z0-9._-]{3,30}$/.test(usuario)) return errorCuenta('El usuario debe tener de 3 a 30 letras o números, sin espacios ni tildes.');
    if (celular.replace(/\D/g, '').length < 10) return errorCuenta('Escribe tu celular de 10 dígitos.');
    if (clave.length < 8) return errorCuenta('La contraseña debe tener mínimo 8 caracteres.');
  } else if (!usuario) return errorCuenta('Escribe tu usuario o tu celular.');
  if (!clave) return errorCuenta('Escribe tu contraseña.');
  $('cuenta-enviar').disabled = true;
  let r;
  try {
    r = modoCuenta === 'crear'
      ? await api('/api/cuenta/registro', { usuario, celular, clave })
      : await api('/api/cuenta/entrar', { usuario, clave });
  } catch {
    r = { ok: false, datos: { error: 'No pude comunicarme con el servidor de pedidos. Intenta de nuevo en un momento.' } };
  } finally {
    $('cuenta-enviar').disabled = false;
  }
  if (!r.ok) {
    if (r.status === 409) abrirCuenta('entrar'); // ya tenía cuenta: que entre
    return errorCuenta(r.datos.error || 'No se pudo. Intenta de nuevo.');
  }
  const nueva = modoCuenta === 'crear';
  cliente = r.datos.cliente;
  cerrarCuenta();
  pintarCabecera();
  cola = cola.then(() => trasEntrar(nueva)).catch((err) => console.error(err));
}

/** Sin cuenta no se puede usar el bot: se pide crearla o entrar. */
function exigirCuenta() {
  e = estadoInicial();
  e.paso = 'cuenta';
  e.trasCuenta = 'saludar';
  historial = [];
  $('mensajes').replaceChildren();
  abrirCuenta('crear');
  return preguntar(
    [`¡Hola! 👋 Bienvenido a *${menu.negocio.nombre}* 🌽`, 'Para hacer tu pedido primero crea tu cuenta (o entra si ya tienes una) 🔐. Así guardamos tus datos y puedes ver cómo va tu pedido.'],
    [
      { id: 'cuenta:crear', titulo: 'Crear cuenta', clase: 'principal' },
      { id: 'cuenta:entrar', titulo: 'Ya tengo cuenta' },
    ],
  );
}

const debeEntrar = () => !sinServidor && !cliente;

const invitacionPerfil = () => {
  const d = cliente?.descuento;
  return d?.porcentaje && !d.usado && cliente.faltan?.length
    ? `⭐ Completa tu perfil en *Mi perfil* (nombre completo, correo y tu dirección en el mapa) y tienes *${d.porcentaje}% de descuento* en tu próximo pedido.`
    : null;
};

async function trasEntrar(nueva) {
  if (e.trasCuenta === 'saludar') {
    e.trasCuenta = null;
    if (nueva) await bot(`¡Listo, ${primerNombre()}! Tu cuenta quedó creada ✅`);
    return saludar();
  }
  const saludo = nueva ? `¡Bienvenido, ${primerNombre()}! Tu cuenta quedó creada 🙌` : `¡Hola de nuevo, ${primerNombre()}! 🙌`;
  if (e.paso !== 'cuenta') return bot(saludo, opciones);
  const siguiente = e.trasCuenta;
  e.trasCuenta = null;
  await bot(saludo);
  return siguiente === 'enviar' ? mostrarResumen() : continuar();
}

async function salir() {
  try {
    await api('/api/cuenta/salir', {});
  } catch {}
  cliente = null;
  guardarToken('');
  $('perfil').hidden = true;
  pintarCabecera();
  try {
    sessionStorage.removeItem(SESION);
  } catch {}
  cola = cola.then(reiniciar);
}

// ---------- Mi perfil: datos para el descuento y la dirección confirmada en el mapa ----------

let mapaTimer;
const textoDireccion = () => {
  const ciudad = menu.ciudades.find((c) => c.id === $('perfil-ciudad').value);
  const direccion = $('perfil-direccion').value.trim();
  if (!ciudad || direccion.length < 6) return '';
  return [direccion, $('perfil-barrio').value.trim(), ciudad.nombre, 'Valle del Cauca', 'Colombia'].filter(Boolean).join(', ');
};

/** Muestra la dirección en Google Maps para que el cliente confirme que es ahí. */
function pintarMapa() {
  const texto = textoDireccion();
  const mapa = $('perfil-mapa');
  $('perfil-confirmar-caja').hidden = !texto;
  if (!texto) {
    mapa.hidden = true;
    mapa.removeAttribute('src');
    $('perfil-mapa-nota').textContent = 'Escribe tu ciudad y tu dirección para verla en el mapa.';
    return;
  }
  const src = `https://www.google.com/maps?q=${encodeURIComponent(texto)}&z=17&output=embed`;
  if (mapa.getAttribute('src') !== src) mapa.src = src;
  mapa.hidden = false;
  $('perfil-mapa-nota').textContent = '¿El punto quedó en tu casa? Si no, corrige la dirección (agrega el barrio o el número).';
}

function cambioDireccion() {
  $('perfil-confirmar').checked = false; // otra dirección: hay que confirmarla de nuevo
  clearTimeout(mapaTimer);
  mapaTimer = setTimeout(pintarMapa, 700);
}

function pintarDescuento() {
  const d = cliente.descuento;
  const caja = $('perfil-descuento');
  caja.hidden = !d?.porcentaje;
  caja.classList.toggle('listo', Boolean(cliente.perfilCompleto));
  if (!d?.porcentaje) return;
  caja.textContent = d.disponible
    ? `✅ ¡Perfil completo! Tienes ${d.porcentaje}% de descuento en tu próximo pedido.`
    : d.usado
      ? '✅ Perfil completo. Ya usaste tu descuento de bienvenida.'
      : `⭐ Completa tu perfil y obtén ${d.porcentaje}% de descuento en tu próximo pedido. Te falta: ${cliente.faltan.join(', ')}.`;
}

function abrirPerfil() {
  if (!cliente) return abrirCuenta('entrar');
  $('cuenta').hidden = true;
  $('perfil-usuario').textContent = cliente.usuario || cliente.celular;
  const sel = $('perfil-ciudad');
  if (sel.options.length <= 1) for (const c of menu.ciudades) sel.append(new Option(c.nombre, c.id));
  $('perfil-nombre').value = cliente.nombre || '';
  $('perfil-celular').value = cliente.celular ? cliente.celular.replace(/^57/, '') : '';
  $('perfil-correo').value = cliente.correo || '';
  sel.value = cliente.ciudad || '';
  $('perfil-barrio').value = cliente.barrio || '';
  $('perfil-direccion').value = cliente.direccion || '';
  $('perfil-confirmar').checked = Boolean(cliente.direccionConfirmada);
  $('perfil-error').hidden = true;
  pintarDescuento();
  pintarMapa();
  $('perfil').hidden = false;
  $('perfil').scrollTop = 0;
  $('perfil-nombre').focus();
}

function cerrarPerfil() {
  $('perfil').hidden = true;
  $('texto').focus();
}

async function guardarPerfil(ev) {
  ev.preventDefault();
  const error = $('perfil-error');
  error.hidden = true;
  const correo = $('perfil-correo').value.trim();
  if (correo && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(correo)) {
    error.textContent = 'Ese correo no parece válido (ej. ana@gmail.com).';
    error.hidden = false;
    return;
  }
  $('perfil-guardar').disabled = true;
  let r;
  try {
    r = await api('/api/cuenta/perfil', {
      nombre: $('perfil-nombre').value,
      celular: $('perfil-celular').value,
      correo,
      ciudad: $('perfil-ciudad').value,
      barrio: $('perfil-barrio').value,
      direccion: $('perfil-direccion').value,
      direccionConfirmada: $('perfil-confirmar').checked,
    });
  } catch {
    r = { ok: false, datos: { error: 'No pude comunicarme con el servidor. Intenta de nuevo en un momento.' } };
  } finally {
    $('perfil-guardar').disabled = false;
  }
  if (r.status === 401) {
    cliente = null;
    guardarToken('');
    pintarCabecera();
    $('perfil').hidden = true;
    return abrirCuenta('entrar');
  }
  if (!r.ok) {
    error.textContent = r.datos.error || 'No se pudo guardar. Intenta de nuevo.';
    error.hidden = false;
    return;
  }
  cliente = r.datos.cliente;
  pintarCabecera();
  cerrarPerfil();
  const d = cliente.descuento;
  const texto = r.datos.recienCompleto && d?.disponible
    ? `¡Perfil completo, ${primerNombre()}! 🎉 Tienes *${d.porcentaje}% de descuento* en tu próximo pedido; se aplica solo al enviarlo.`
    : cliente.faltan.length && d?.porcentaje && !d.usado
      ? `Guardé tu perfil 👍. Para el descuento te falta: ${cliente.faltan.join(', ')}.`
      : 'Guardé tu perfil 👍';
  cola = cola.then(() => bot([texto, e.pregunta].filter(Boolean), opciones)).catch((err) => console.error(err));
}

const ICONO_ETAPA = (i, actual) => (i < actual ? '✅' : i === actual ? '👉' : '▫️');

async function verPedidos() {
  if (sinServidor) return bot([e.pregunta].filter(Boolean), opciones);
  const volver = opciones; // se quedan los mismos botones (incluido este, para volver a mirar)
  let r;
  try {
    r = await api('/api/cuenta/pedidos');
  } catch {
    return bot('No pude conectarme 😕. Intenta de nuevo en un momento.', opciones);
  }
  if (r.status === 401) {
    cliente = null;
    pintarCabecera();
    return bot('Para ver tus pedidos entra a tu cuenta 🔐', [{ id: 'abrir:entrar', titulo: 'Entrar a mi cuenta', clase: 'principal' }, ...volver]);
  }
  const { pedidos = [], etapas = [] } = r.datos;
  if (!pedidos.length) return bot(['Todavía no tienes pedidos con tu cuenta. ¡Arma el primero! 🌽', e.pregunta].filter(Boolean), volver);
  const [p, ...otros] = pedidos;
  const actual = etapas.findIndex((x) => x.id === p.etapa);
  const fecha = new Date(p.creado).toLocaleString('es-CO', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const partes = [
    { titulo: `📦 Pedido #${p.id} · ${fecha}`, lineas: p.items.map((i) => [`${i.cantidad} ×`, i.nombre]), datos: [['Va en', p.etapaNombre]] },
    etapas.map((x, i) => `${ICONO_ETAPA(i, actual)} ${i === actual ? `*${x.nombre}*` : x.nombre}`).join('\n'),
  ];
  if (otros.length) partes.push('Tus pedidos anteriores:\n' + otros.map((o) => `• #${o.id}: ${o.etapaNombre}`).join('\n'));
  if (e.pregunta && e.paso !== 'fin') partes.push(e.pregunta);
  return bot(partes, volver);
}

function noEntendi(pista) {
  e.fallos += 1;
  const sinHumano = opciones.filter((o) => !o.href);
  if (e.fallos >= 2) {
    return bot('Sigo sin entenderte 🙈. Toca una de las opciones, o si prefieres te atiende una persona por WhatsApp:', [...sinHumano, hablar()], { fallo: true });
  }
  return bot(pista || 'No te entendí 🙈. Toca una de las opciones de abajo 👇', sinHumano, { fallo: true });
}

function reiniciar() {
  if (debeEntrar()) return exigirCuenta();
  e = estadoInicial();
  historial = [];
  $('mensajes').replaceChildren();
  return saludar();
}

// ---------- Qué hacer con cada respuesta, según el paso ----------

const PASOS = {
  async cuenta(m) {
    const t = m.texto || '';
    if (m.id === 'cuenta:crear' || (!m.id && contiene(t, ['crear', 'registrar', 'registrarme', 'nueva', 'no tengo']))) return abrirCuenta('crear');
    if (m.id === 'cuenta:entrar' || (!m.id && contiene(t, ['ya tengo', 'tengo cuenta', 'entrar', 'iniciar sesion', 'si']))) return abrirCuenta('entrar');
    return noEntendi('Toca *Crear cuenta* si es tu primera vez, o *Ya tengo cuenta* 👇');
  },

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
    const n = (m.id === 'nombre-guardado' ? nombreSugerido() : m.texto || '').trim().replace(/\s+/g, ' ').slice(0, 60);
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
    return noEntendi('Toca *Enviar pedido* para terminar, o *Corregir algo* 👇');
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
    return bot(
      sinServidor
        ? `Tu pedido *#${e.pedidoId}* ya está listo. Si no se abrió WhatsApp, toca *Abrir WhatsApp* 👇`
        : `Ya recibimos tu pedido *#${e.pedidoId}*. Toca *¿Cómo va mi pedido?* para ver en qué etapa va 👇`,
      opcionesFin(),
    );
  },

  async cerrado() {
    return bot('En este momento estamos cerrados 🙏. Si necesitas algo, escríbenos:', [hablar()]);
  },
};

async function atender(m) {
  const texto = m.texto || '';
  if (m.id === 'atras' || (!m.id && pasos.length > 1 && !SIN_ATRAS.includes(e.paso) && FRASES_ATRAS.includes(normalizar(texto)))) return volverAtras();
  if (m.id === 'estado' || (!m.id && !sinServidor && contiene(texto, FRASES.estado))) return verPedidos();
  if (m.id?.startsWith('abrir:')) return abrirCuenta(m.id.slice(6));
  if (m.id === 'perfil') return abrirPerfil();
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
  if (debeEntrar()) return abrirCuenta($('cuenta').hidden ? 'crear' : modoCuenta);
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

/** Pide el menú al servidor de pedidos; si no responde en 6 s, null. */
async function menuDelServidor(servidor) {
  try {
    const r = await fetch(`${servidor}/api/menu`, { cache: 'no-store', signal: AbortSignal.timeout(6000) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

async function iniciar() {
  try {
    const r = await fetch(ESTATICO ? 'menu.json' : '/api/menu', { cache: 'no-cache' });
    if (!r.ok) throw new Error(String(r.status));
    menu = await r.json();
    // Página de GitHub Pages con servidor de pedidos: los pedidos llegan directo al tablero.
    const servidor = ESTATICO && /^https:\/\/[^/\s]+$/.test(menu.servidor || '') ? menu.servidor : '';
    const delServidor = servidor ? await menuDelServidor(servidor) : null;
    if (delServidor) {
      menu = { ...delServidor, servidor };
      BASE = servidor;
      sinServidor = false;
    }
    if (ESTATICO) document.querySelectorAll('a[data-hablar]').forEach((a) => (a.href = enlaceHablar()));
    if (sinServidor) {
      // Sin servidor, el horario se calcula aquí con la hora de Colombia.
      const { estadoHorario } = await import('./js/horario.js');
      const h = estadoHorario(menu.horarioConfig, new Date());
      menu.horario = { abierto: h.abierto, proximaApertura: h.proximaApertura || null, aceptaPedidos: h.abierto || menu.horarioConfig?.aceptar_pedidos_fuera_de_horario !== false };
    }
  } catch {
    $('mensajes').append(Object.assign(document.createElement('div'), { className: 'burbuja bot', textContent: 'No pude cargar el menú 😕. Recarga la página en un momento.' }));
    $('productos').replaceChildren(Object.assign(document.createElement('li'), { className: 'cargando', textContent: 'No pude cargar el menú. Recarga la página.' }));
    return;
  }
  productos = new Map(menu.productos.map((p) => [p.id, p]));
  catalogo = prepararCatalogo(menu.productos);
  pintarMenuPagina();

  if (!sinServidor) {
    try {
      cliente = (await api('/api/cuenta')).datos.cliente || null;
    } catch {}
    pintarCabecera();
    $('cuenta').addEventListener('submit', enviarCuenta);
    $('pestana-crear').addEventListener('click', () => abrirCuenta('crear'));
    $('pestana-entrar').addEventListener('click', () => abrirCuenta('entrar'));
    $('cuenta-cerrar').addEventListener('click', cerrarCuenta);
    $('cuenta').addEventListener('keydown', (ev) => ev.key === 'Escape' && cerrarCuenta());
    $('ver-clave').addEventListener('click', () => {
      const ver = $('cuenta-clave').type === 'password';
      $('cuenta-clave').type = ver ? 'text' : 'password';
      $('ver-clave').textContent = ver ? 'Ocultar' : 'Ver';
      $('ver-clave').setAttribute('aria-pressed', String(ver));
    });
    $('boton-cuenta').addEventListener('click', () => (cliente ? salir() : abrirCuenta('entrar')));
    $('boton-perfil').addEventListener('click', abrirPerfil);
    $('perfil').addEventListener('submit', guardarPerfil);
    $('perfil-cerrar').addEventListener('click', cerrarPerfil);
    $('perfil').addEventListener('keydown', (ev) => ev.key === 'Escape' && cerrarPerfil());
    for (const id of ['perfil-ciudad', 'perfil-barrio', 'perfil-direccion']) $(id).addEventListener('input', cambioDireccion);
  }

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
    if (s?.historial?.length && s.e && !debeEntrar()) {
      e = { ...estadoInicial(), ...s.e };
      // Productos que ya no existen o cambiaron de precio: se usan los del menú actual.
      for (const id of Object.keys(e.carrito)) if (!productos.has(id)) delete e.carrito[id];
      historial = s.historial;
      historial.forEach(pintar);
      opciones = s.opciones || [];
      pasos = Array.isArray(s.pasos) ? s.pasos : [];
      pintarOpciones();
      return;
    }
  } catch {}
  e = estadoInicial();
  cola = cola.then(debeEntrar() ? exigirCuenta : saludar);
}

iniciar();
