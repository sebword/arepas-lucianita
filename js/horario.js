// Horario de atención (hora de Colombia).
import { normalizar } from './interprete.js';

const DIAS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];

function ahoraEn(zona, fecha) {
  const partes = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: zona, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    })
      .formatToParts(fecha)
      .map((p) => [p.type, p.value]),
  );
  const dia = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(partes.weekday);
  return { dia, minutos: Number(partes.hour) * 60 + Number(partes.minute) };
}

const aMinutos = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

function horaBonita(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const sufijo = h < 12 ? 'a.m.' : 'p.m.';
  const h12 = h % 12 || 12;
  return `${h12}${m ? ':' + String(m).padStart(2, '0') : ''} ${sufijo}`;
}

/** { abierto: true } o { abierto: false, proximaApertura: "mañana 7 a.m." }. */
export function estadoHorario(horario, fecha = new Date()) {
  if (!horario?.dias) return { abierto: true };
  const dias = Object.fromEntries(Object.entries(horario.dias).map(([k, v]) => [normalizar(k), v]));
  const { dia, minutos } = ahoraEn(horario.zona_horaria || 'America/Bogota', fecha);

  const hoy = dias[DIAS[dia]];
  if (hoy && minutos >= aMinutos(hoy[0]) && minutos < aMinutos(hoy[1])) return { abierto: true };

  if (hoy && minutos < aMinutos(hoy[0])) {
    return { abierto: false, proximaApertura: `hoy a las ${horaBonita(hoy[0])}` };
  }
  for (let i = 1; i <= 7; i++) {
    const d = DIAS[(dia + i) % 7];
    if (dias[d]) {
      const cuando = i === 1 ? 'mañana' : `el ${d.replace('miercoles', 'miércoles').replace('sabado', 'sábado')}`;
      return { abierto: false, proximaApertura: `${cuando} a las ${horaBonita(dias[d][0])}` };
    }
  }
  return { abierto: false, proximaApertura: null };
}
