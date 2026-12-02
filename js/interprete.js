// Entiende lo que escribe el cliente, sin IA: reglas simples y predecibles.
// Ej: "2 rellenas de queso y una chía", "rellena x3, 2 telitas sin sal".

const NUMEROS = {
  un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7,
  ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, quince: 15, veinte: 20,
  docena: 12, media: 0.5, par: 2,
};

// Palabras que no cambian el sentido del pedido.
const RELLENO = new Set([
  'de', 'del', 'con', 'la', 'las', 'el', 'los', 'y', 'e', 'a', 'al', 'por', 'para', 'paquete',
  'paquetes', 'paq', 'arepa', 'arepas', 'porfa', 'favor', 'tambien', 'mas', 'otro', 'otra',
]);

/** Minúsculas, sin tildes, sin signos; "x3" → "x 3", "2x" → "2 x". */
export function normalizar(texto) {
  return (texto || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/(\d)\s*x\b/g, '$1 x')
    .replace(/\bx\s*(\d)/g, 'x $1')
    .replace(/[^a-z0-9ñ\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Plural a singular, suficiente para el menú ("rellenas" → "rellena", "telitas" → "telita"). */
function singular(palabra) {
  if (palabra.length > 3 && palabra.endsWith('s') && !palabra.endsWith('ss')) return palabra.slice(0, -1);
  return palabra;
}

function tokens(texto) {
  return normalizar(texto)
    .split(' ')
    .filter(Boolean)
    .map((t) => (t in NUMEROS || /^\d+$/.test(t) ? t : singular(t)))
    .filter((t) => !RELLENO.has(t));
}

const valorNumero = (t) => (/^\d+$/.test(t) ? Number(t) : NUMEROS[t]);

/** Prepara los alias de los productos para buscarlos rápido (los más largos primero). */
export function prepararCatalogo(productos) {
  const alias = [];
  for (const p of productos) {
    for (const a of new Set([p.nombre, ...(p.alias || [])])) {
      const t = tokens(a);
      if (t.length) alias.push({ producto: p, tokens: t });
    }
  }
  alias.sort((a, b) => b.tokens.length - a.tokens.length);
  return alias;
}

/**
 * Busca productos y cantidades en un mensaje.
 * Devuelve { items: [{ producto, cantidad }], sinReconocer: [palabras sueltas] }.
 */
export function interpretarPedido(texto, catalogo) {
  const t = tokens(texto);
  const items = [];
  const sinReconocer = [];
  let cantidadPendiente = null;
  let i = 0;

  while (i < t.length) {
    const encontrado = catalogo.find((a) => a.tokens.every((tok, k) => t[i + k] === tok));
    if (encontrado) {
      i += encontrado.tokens.length;
      let cantidad = cantidadPendiente ?? 1;
      cantidadPendiente = null;
      // Cantidad después del producto: "rellena x 3"
      if (t[i] === 'x' && valorNumero(t[i + 1]) !== undefined) {
        cantidad = valorNumero(t[i + 1]);
        i += 2;
      }
      items.push({ producto: encontrado.producto, cantidad });
      continue;
    }
    const n = valorNumero(t[i]);
    if (n !== undefined) {
      // "media docena" = 6
      if (t[i] === 'media' && t[i + 1] === 'docena') {
        cantidadPendiente = 6;
        i += 2;
        continue;
      }
      cantidadPendiente = n;
    } else if (t[i] !== 'x') {
      sinReconocer.push(t[i]);
    }
    i++;
  }

  // Une repetidos y descarta cantidades raras (0, medias)
  const unidos = new Map();
  for (const it of items) {
    if (!Number.isInteger(it.cantidad) || it.cantidad <= 0) continue;
    const previo = unidos.get(it.producto.id);
    unidos.set(it.producto.id, { producto: it.producto, cantidad: (previo?.cantidad || 0) + it.cantidad });
  }
  return { items: [...unidos.values()], sinReconocer };
}

/** true si el texto contiene alguna de las frases (comparación sin tildes ni mayúsculas). */
export function contiene(texto, frases) {
  const n = ` ${normalizar(texto)} `;
  return frases.some((f) => n.includes(` ${normalizar(f)} `));
}

/** Busca el nombre de un barrio configurado dentro de una dirección. */
export function buscarBarrio(direccion, zonas) {
  const n = ` ${normalizar(direccion)} `;
  let mejor = null;
  for (const zona of zonas || []) {
    for (const barrio of zona.barrios || []) {
      const b = normalizar(barrio);
      if (b && n.includes(` ${b} `) && (!mejor || b.length > mejor.largo)) {
        mejor = { zona, barrio, largo: b.length };
      }
    }
  }
  return mejor && { zona: mejor.zona, barrio: mejor.barrio };
}
