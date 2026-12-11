/* ======================================================================
   MYRIEDESIGN - CONTROL DE VENTAS
   App de una sola página. Usa Firebase (gratis) como base de datos
   compartida para que ambos celulares vean la misma información.
   ====================================================================== */

/* -------------------- 1) CONFIGURACIÓN DE FIREBASE --------------------
   Reemplazá el objeto de abajo con el que te da tu proyecto de Firebase
   (Configuración del proyecto > Tus apps > Config). Ver SETUP.md.
------------------------------------------------------------------------ */
const firebaseConfig = {
  apiKey: "AIzaSyBBgbmT8oIOTBI8ZSj0JG-sGlwjCZTI3Jo",
  authDomain: "myriedesign-ee80b.firebaseapp.com",
  projectId: "myriedesign-ee80b",
  storageBucket: "myriedesign-ee80b.firebasestorage.app",
  messagingSenderId: "570181552736",
  appId: "1:570181552736:web:9daa9f8bad541cdb911105"
};

let db, auth;
let firebaseReady = false;
let unsubTasaBcv = null;
let unsubCotizaciones = null;
let unsubVentas = null;
let unsubNegocio = null;
let fotosCachePorVenta = {};
let fotosPromesaPorVenta = {};
let cargandoFotosVenta = false;
let precargaFotosTimer = null;

function limpiarListenersFirestore(){
  if(unsubTasaBcv){ unsubTasaBcv(); unsubTasaBcv = null; }
  if(unsubCotizaciones){ unsubCotizaciones(); unsubCotizaciones = null; }
  if(unsubVentas){ unsubVentas(); unsubVentas = null; }
  if(unsubNegocio){ unsubNegocio(); unsubNegocio = null; }
  fotosCachePorVenta = {};
  fotosPromesaPorVenta = {};
  cargandoFotosVenta = false;
}

function initFirebase(){
  if(firebaseConfig.apiKey.indexOf("PEGA_AQUI") !== -1){
    document.getElementById('config-warning').classList.remove('hidden');
    return;
  }
  firebase.initializeApp(firebaseConfig);
  auth = firebase.auth();
  db = firebase.firestore();
  // Modo sin conexión: el celular guarda una copia de los datos y lo que se cambia sin
  // internet queda guardado y se sube solo cuando vuelve la conexión.
  db.enablePersistence({ synchronizeTabs: true }).catch(function(err){
    console.warn('Sin modo sin conexión en este navegador:', err && err.code);
  });
  firebaseReady = true;

  auth.onAuthStateChanged(function(user){
    limpiarListenersFirestore();
    if(user){
      currentUser = user;
      document.getElementById('login-screen').classList.add('hidden');
      document.getElementById('app-screen').classList.remove('hidden');
      document.getElementById('user-email-label').textContent = user.email;
      cargarCotizacionesPendientes();
      cargarVentas();
      cargarTasaBcvDia();
      cargarConfigNegocio();
      restaurarBorradorCot();
    } else {
      currentUser = null;
      document.getElementById('app-screen').classList.add('hidden');
      document.getElementById('login-screen').classList.remove('hidden');
    }
  });
}

/* Escucha en tiempo real el documento compartido con la Tasa BCV del día, para que
   ambos celulares vean siempre la misma tasa sin tener que escribirla dos veces.
   Se autocompleta en Cotizador (cot-tasa) y Abonos (ab-tasa) solo cuando esos
   campos están vacíos, así no pisa una tasa distinta que alguien ya haya puesto
   a mano para un caso puntual. */
/* Pinta al toque el último valor conocido (guardado en este celular) mientras
   Firestore responde, para que la Tasa BCV nunca se vea en 0 al abrir la app. */
function pintarTasaBcvCache(){
  try{
    const cache = JSON.parse(localStorage.getItem('myriedesign_tasaBcv') || 'null');
    if(cache && cache.valor){
      tasaBcvDia = Number(cache.valor) || 0;
      const inputGlobal = document.getElementById('tasa-bcv-global');
      if(inputGlobal && !inputGlobal.value) inputGlobal.value = tasaBcvDia;
      const metaEl = document.getElementById('tasa-bcv-meta');
      if(metaEl && cache.fecha){
        metaEl.textContent = textoMetaTasa(cache);
      }
      const cotTasa = document.getElementById('cot-tasa');
      if(cotTasa && !cotTasa.value){
        cotTasa.value = tasaBcvDia;
        actualizarMontosCotizacion();
      }
      const abTasa = document.getElementById('ab-tasa');
      if(abTasa && !abTasa.value){ abTasa.value = tasaBcvDia; }
    }
  }catch(e){}
}
/* El BCV publica una tasa en la mañana y otra en la tarde: se usa siempre la más reciente.
   La app la vuelve a consultar al abrirse, al volver a la app y cada hora (como mucho una vez
   cada 10 minutos). Si alguien la puso a mano hoy, no se toca hasta el día siguiente. */
let tasaBcvDoc = {};            // último documento config/tasaBcv (valor, fecha, origen, ...)
let ultimaConsultaTasa = 0;     // ms de la última consulta automática a la API
let tasaBcvEscuchando = false;
function textoMetaTasa(d){
  if(!d || !d.fecha) return 'Todavía no se ha cargado.';
  if(d.origen === 'manual') return 'Puesta a mano el '+fmtFecha(d.fecha)+(d.actualizadoPor ? ' por '+d.actualizadoPor : '')+' · no se actualiza sola hoy';
  let hora = '';
  if(d.actualizadoEnMs){
    hora = ' '+new Date(d.actualizadoEnMs).toLocaleTimeString('es-VE', { hour:'numeric', minute:'2-digit', hour12:true });
  }
  return 'Automática'+(d.fechaValor ? ' · tasa BCV del '+fmtFecha(d.fechaValor) : '')+' · actualizada el '+fmtFecha(d.fecha)+hora;
}
function cargarTasaBcvDia(){
  if(!db) return;
  pintarTasaBcvCache();
  if(!tasaBcvEscuchando){
    tasaBcvEscuchando = true;
    setInterval(function(){ cargarTasaBcvAutomatica(false); }, 60*60*1000);
    document.addEventListener('visibilitychange', function(){
      if(document.visibilityState === 'visible') cargarTasaBcvAutomatica(false);
    });
  }
  if(unsubTasaBcv){ unsubTasaBcv(); unsubTasaBcv = null; }
  unsubTasaBcv = db.collection('config').doc('tasaBcv').onSnapshot(function(doc){
    const data = doc.data() || {};
    data.actualizadoEnMs = (data.actualizadoEn && data.actualizadoEn.toMillis) ? data.actualizadoEn.toMillis() : Date.now();
    tasaBcvDoc = data;
    tasaBcvDia = Number(data.valor) || 0;
    if(tasaBcvDia && data.fecha){
      try{ localStorage.setItem('myriedesign_tasaBcv', JSON.stringify({valor:tasaBcvDia, fecha:data.fecha, actualizadoPor:data.actualizadoPor||'', origen:data.origen||'', actualizadoEnMs:data.actualizadoEnMs})); }catch(e){}
    }
    const inputGlobal = document.getElementById('tasa-bcv-global');
    if(inputGlobal && document.activeElement !== inputGlobal){
      inputGlobal.value = tasaBcvDia || '';
    }
    const metaEl = document.getElementById('tasa-bcv-meta');
    if(metaEl) metaEl.textContent = textoMetaTasa(data);
    // La cotización que se está armando sigue la tasa nueva aunque la haya cambiado el otro
    // celular (antes solo se llenaba si estaba vacía). No se toca una cotización guardada
    // que se está editando ni el campo mientras alguien escribe en él.
    const cotTasa = document.getElementById('cot-tasa');
    if(cotTasa && tasaBcvDia && String(cotTasa.value) !== String(tasaBcvDia) &&
       (!cotTasa.value || (!cotizacionEditandoId && document.activeElement !== cotTasa))){
      cotTasa.value = tasaBcvDia;
      actualizarMontosCotizacion();
    }
    const abTasa = document.getElementById('ab-tasa');
    if(abTasa && !abTasa.value){
      abTasa.value = tasaBcvDia || '';
    }
    // Al abrir la app se busca la tasa más reciente (la función decide si corresponde).
    cargarTasaBcvAutomatica(false);
  }, function(err){
    console.error('No se pudo leer la Tasa BCV del día:', err);
  });
}
/* Trae la tasa oficial BCV del día desde una API pública gratuita (sin API key,
   no somos afiliados al BCV, solo republican su dato oficial). Si forzado=false
   (carga automática al abrir la app) solo la aplica cuando todavía no hay una
   tasa cargada hoy y nadie está escribiendo en el campo en ese momento, para no
   pisar lo que alguien ya puso a mano. Si forzado=true (botón "Actualizar"),
   siempre la trae de nuevo y avisa el resultado. */
/* La tasa más nueva que publicó el BCV. En la tarde el BCV publica la tasa del día hábil
   siguiente (ej. el viernes en la tarde, la del lunes): "/dolares/oficial" sigue dando la del
   día hasta el otro día, pero el histórico ya la trae con su fecha valor. Se toma la última
   del histórico; si falla, la oficial. Devuelve { tasa, fechaValor }. */
let tasaFechaValorNueva = '';
function traerUltimaTasaBcv(){
  return fetch('https://ve.dolarapi.com/v1/historicos/dolares/oficial')
    .then(function(res){ return res.json(); })
    .then(function(lista){
      const ultima = (lista || []).reduce(function(m, x){ return (!m || (x.fecha||'') > (m.fecha||'')) ? x : m; }, null);
      const tasa = ultima ? Number(ultima.promedio || ultima.venta || ultima.compra) : 0;
      if(!tasa || isNaN(tasa)) throw new Error('Histórico sin tasa válida');
      return { tasa: tasa, fechaValor: ultima.fecha || '' };
    })
    .catch(function(){
      return fetch('https://ve.dolarapi.com/v1/dolares/oficial')
        .then(function(res){ return res.json(); })
        .then(function(data){
          const tasa = Number(data.promedio || data.venta || data.compra);
          if(!tasa || isNaN(tasa)) throw new Error('Respuesta sin tasa válida');
          return { tasa: tasa, fechaValor: String(data.fechaActualizacion || '').slice(0,10) };
        });
    });
}
function cargarTasaBcvAutomatica(forzado){
  if(!forzado){
    if(!currentUser) return;
    // Puesta a mano hoy: se respeta hasta mañana.
    if(tasaBcvDoc.fecha === hoyLocalISO() && tasaBcvDoc.origen === 'manual') return;
    if(Date.now() - ultimaConsultaTasa < 10*60*1000) return;
  }
  ultimaConsultaTasa = Date.now();
  traerUltimaTasaBcv()
    .then(function(r){
      const tasa = r.tasa;
      tasaFechaValorNueva = r.fechaValor;
      const inputGlobal = document.getElementById('tasa-bcv-global');
      if(!inputGlobal) return;
      // Misma tasa que ya está guardada hoy: no hace falta escribir nada.
      const igual = Math.abs(tasa - tasaBcvDia) < 0.005 && tasaBcvDoc.fecha === hoyLocalISO();
      if(forzado || (!igual && document.activeElement !== inputGlobal)){
        inputGlobal.value = tasa.toFixed(2);
        guardarTasaBcvDia('auto');
      }
      // El botón "Actualizar" es una acción explícita: también refresca la
      // Tasa BCV del Cotizador y de Abonos, aunque ya tuvieran un valor cargado.
      if(forzado){
        const cotTasa = document.getElementById('cot-tasa');
        if(cotTasa && document.activeElement !== cotTasa && !cotizacionEditandoId){
          cotTasa.value = tasa.toFixed(2);
          actualizarMontosCotizacion();
        }
        const abTasa = document.getElementById('ab-tasa');
        if(abTasa && document.activeElement !== abTasa){
          abTasa.value = tasa.toFixed(2);
          previsualizarAbonoBs();
        }
      }
      if(forzado) mostrarToast('Tasa BCV actualizada: '+tasa.toFixed(2)+' Bs.');
    })
    .catch(function(err){
      console.error('No se pudo obtener la tasa BCV automática:', err);
      if(forzado) mostrarToast('No se pudo traer la tasa automática ahora mismo. Cargala a mano si hace falta.');
    });
}
/* origen: 'manual' (escrita arriba a mano) o 'auto' (traída de la API). */
function guardarTasaBcvDia(origen){
  const val = parseFloat(document.getElementById('tasa-bcv-global').value) || 0;
  // Si alguien cambia la tasa de arriba a mano, la Tasa BCV del Cotizador (y la
  // de Abonos, si el modal de venta está abierto) la siguen al toque, salvo que
  // esté escribiendo ahí mismo en ese momento.
  const cotTasa = document.getElementById('cot-tasa');
  if(cotTasa && document.activeElement !== cotTasa && !cotizacionEditandoId){
    cotTasa.value = val || '';
    actualizarMontosCotizacion();
  }
  const abTasa = document.getElementById('ab-tasa');
  if(abTasa && document.activeElement !== abTasa){
    abTasa.value = val || '';
    previsualizarAbonoBs();
  }
  clearTimeout(guardarTasaBcvTimeout);
  guardarTasaBcvTimeout = setTimeout(function(){
    if(!db || !currentUser) return;
    db.collection('config').doc('tasaBcv').set({
      valor: val,
      fecha: hoyLocalISO(),
      origen: origen === 'auto' ? 'auto' : 'manual',
      fechaValor: origen === 'auto' ? (tasaFechaValorNueva || '') : '',
      actualizadoPor: currentUser.email,
      actualizadoEn: firebase.firestore.FieldValue.serverTimestamp()
    });
  }, 500);
}

/* -------------------- 2) ESTADO GLOBAL -------------------- */
let currentUser = null;
let cotizacionItems = [];       // items de la cotización en construcción
let abonarManual = false;       // true si el usuario tocó "Monto a abonar" a mano (deja de forzar 50%)
let cotizacionEditandoId = null; // id de la cotización pendiente que se está editando (null = nueva)
let todasLasVentas = [];        // cache local de ventas para filtros de reporte
let ventaActualId = null;       // id de la venta que se está editando (null = nueva)
let ventaItems = [];            // items de la venta en el modal
let ventaAbonos = [];           // abonos de la venta en el modal
let abonosRegistrados = 0;      // cuántos de ventaAbonos ya venían registrados (no se pueden quitar)
let ventaFotos = { productoFinal: [], guiaEnvio: [] };
let cotizacionOrigenId = null;
let cotPiezaEditando = null;    // índice de la pieza del Cotizador que se está editando (null = ninguna)  // si la venta viene de una cotización, guardamos su id
// Tipografía elegida por cada campo de texto (nombre/adic/frontal/posterior) en cada formulario (cot / v)
let fuentesSel = { cotNombre:'', cotAdic:'', cotFrontal:'', cotPosterior:'', vNombre:'', vAdic:'', vFrontal:'', vPosterior:'' };
// Tipo de pieza activo en cada formulario: 'personalizado' o 'grabado'
let tipoPiezaActual = { cot: 'personalizado', 'v-item': 'personalizado' };
// Tasa BCV del día: compartida entre los dos celulares (Firestore), se fija una vez
// arriba de la pantalla y se usa como valor por defecto en cotizaciones y abonos.
let tasaBcvDia = 0;
let guardarTasaBcvTimeout = null;

/* Datos del negocio para los mensajes (valores por defecto; se sincronizan con
   Firestore config/negocio para poder editarlos desde Ventas > Más opciones). */
const PAGO_INFO = { metodo: 'Pago Movil', banco: 'Banesco', ci: '12664111', telefono: '04143939905' };
let ENVIOS_EMPRESAS = 'MRW, ZOOM, TEALCA';
let WHATSAPP_MYRIED = '584143939905';
let CATALOGO_URL = 'https://drive.google.com/file/d/1BrFP1DWBJ5XVphT1dmZ1eZOaP6jSRXRA/view?usp=drivesdk';

function rellenarFormNegocio(){
  const set = function(id, v){ const el = document.getElementById(id); if(el) el.value = v || ''; };
  set('neg-metodo', PAGO_INFO.metodo);
  set('neg-banco', PAGO_INFO.banco);
  set('neg-ci', PAGO_INFO.ci);
  set('neg-telefono', PAGO_INFO.telefono);
  set('neg-envios', ENVIOS_EMPRESAS);
  set('neg-whatsapp', WHATSAPP_MYRIED);
  set('neg-catalogo', CATALOGO_URL);
}
function cargarConfigNegocio(){
  if(!db) return;
  if(unsubNegocio){ unsubNegocio(); unsubNegocio = null; }
  unsubNegocio = db.collection('config').doc('negocio').onSnapshot(function(doc){
    if(!doc.exists) return;
    const d = doc.data() || {};
    if(d.metodo) PAGO_INFO.metodo = d.metodo;
    if(d.banco) PAGO_INFO.banco = d.banco;
    if(d.ci) PAGO_INFO.ci = d.ci;
    if(d.telefono) PAGO_INFO.telefono = d.telefono;
    if(d.envios) ENVIOS_EMPRESAS = d.envios;
    if(d.whatsapp) WHATSAPP_MYRIED = d.whatsapp;
    if(d.catalogoUrl) CATALOGO_URL = d.catalogoUrl;
    rellenarFormNegocio();
  }, function(err){
    console.error('No se pudo leer config/negocio:', err);
  });
}
function guardarConfigNegocio(){
  if(!db || !currentUser){ mostrarToast('Iniciá sesión primero.', 'error'); return; }
  const val = function(id){ return (document.getElementById(id).value || '').trim(); };
  const datos = {
    metodo: val('neg-metodo') || 'Pago Movil',
    banco: val('neg-banco') || 'Banesco',
    ci: val('neg-ci') || '12664111',
    telefono: val('neg-telefono') || '04143939905',
    envios: val('neg-envios') || 'MRW, ZOOM, TEALCA',
    whatsapp: val('neg-whatsapp').replace(/\D/g,'') || '584143939905',
    catalogoUrl: val('neg-catalogo') || CATALOGO_URL,
    actualizadoPor: currentUser.email,
    actualizadoEn: firebase.firestore.FieldValue.serverTimestamp()
  };
  confirmarEscritura(db.collection('config').doc('negocio').set(datos, { merge: true })).then(function(r){
    PAGO_INFO.metodo = datos.metodo;
    PAGO_INFO.banco = datos.banco;
    PAGO_INFO.ci = datos.ci;
    PAGO_INFO.telefono = datos.telefono;
    ENVIOS_EMPRESAS = datos.envios;
    WHATSAPP_MYRIED = datos.whatsapp;
    CATALOGO_URL = datos.catalogoUrl;
    mostrarToast('Datos del negocio guardados ✓'+(r.aviso || ''));
  }).catch(function(err){
    mostrarToast('Error guardando datos del negocio: '+(err.message || err), 'error');
  });
}

/* Tipografías de vista previa para el grabado del nombre.
   Estas son las 11 fuentes REALES del negocio (exactas, no aproximaciones),
   incrustadas en base64 más arriba en el <style> — se extrajeron directo del
   prototipo "Toma de Pedidos" que Victor ya tenía funcionando, así que se ven
   pixel-perfect iguales y funcionan 100% offline (no dependen de Google Fonts). */
const FONTS = [
  { label: 'Adelia',               family: "'TP Adelia', cursive" },
  { label: 'Ananda',                family: "'TP Ananda', cursive" },
  { label: 'Birds of Paradise',     family: "'TP Birds of Paradise', cursive" },
  { label: 'Cream Cake',            family: "'TP Cream Cake', cursive" },
  { label: 'Daily',                 family: "'TP Daily', cursive" },
  { label: 'Floraison des Amours',  family: "'TP Floraison des Amours', cursive" },
  { label: 'Joseph Sophia',         family: "'TP Joseph Sophia', cursive" },
  { label: 'Madina',                family: "'TP Madina', cursive" },
  { label: 'Nova Quinta',           family: "'TP Nova Quinta', cursive" },
  { label: 'Sephora Hayden',        family: "'TP Sephora Hayden', cursive" },
  { label: 'Tempting',              family: "'TP Tempting', cursive" },
  { label: 'Mont Heavy',            family: "'Montserrat', sans-serif", weight: 900 }
];

function construirGridFuentes(gridId){
  const el = document.getElementById(gridId);
  el.innerHTML = FONTS.map(function(f){
    const estilo = 'font-family:'+f.family+(f.weight?';font-weight:'+f.weight:'');
    return '<div class="font-card" data-label="'+escapeHtml(f.label)+'">'+
      '<div class="font-sample" style="'+estilo+'" data-sample>Nombre</div>'+
      '<div class="font-card-label">'+escapeHtml(f.label)+'</div></div>';
  }).join('');
}
function initFontGridClicks(gridId, key, requiredInputId){
  document.getElementById(gridId).addEventListener('click', function(e){
    const card = e.target.closest('.font-card');
    if(!card) return;
    if(requiredInputId){
      const campo = document.getElementById(requiredInputId);
      if(campo && !campo.value.trim()){
        mostrarToast('Completá el campo de texto primero para poder elegir la tipografía.');
        return;
      }
    }
    this.querySelectorAll('.font-card').forEach(function(c){ c.classList.remove('selected'); });
    card.classList.add('selected');
    fuentesSel[key] = card.dataset.label;
  });
}
function limpiarSeleccionFuente(gridId){
  document.querySelectorAll('#'+gridId+' .font-card').forEach(function(c){ c.classList.remove('selected'); });
}
function seleccionarFuenteEnGrid(gridId, label, key){
  if(!label) return;
  document.querySelectorAll('#'+gridId+' .font-card').forEach(function(c){
    c.classList.toggle('selected', c.dataset.label === label);
  });
  fuentesSel[key] = label;
}
function actualizarMuestraGrid(inputId, gridId){
  const val = document.getElementById(inputId).value.trim() || 'Nombre';
  document.querySelectorAll('#'+gridId+' [data-sample]').forEach(function(el){ el.textContent = val; });
}
function elegirTipoPieza(prefix, tipo){
  tipoPiezaActual[prefix] = tipo;
  document.getElementById(prefix+'-tipo-personalizado').className = (tipo==='personalizado') ? 'btn full' : 'btn secondary full';
  document.getElementById(prefix+'-tipo-bisuteria').className = (tipo==='bisuteria') ? 'btn full' : 'btn secondary full';
  document.getElementById(prefix+'-tipo-grabado').className = (tipo==='grabado') ? 'btn full' : 'btn secondary full';
  document.getElementById(prefix+'-fieldset-personalizado').classList.toggle('hidden', tipo!=='personalizado');
  document.getElementById(prefix+'-fieldset-bisuteria').classList.toggle('hidden', tipo!=='bisuteria');
  document.getElementById(prefix+'-fieldset-grabado').classList.toggle('hidden', tipo!=='grabado');
}
/* Rellena visiblemente el formulario "Detalle de la pieza" del modal de Venta
   con los datos de una pieza (usado al convertir una cotización en venta,
   para que no haya que volver a escribir todo). */
function precargarPiezaVenta(it){
  if(!it) return;
  elegirTipoPieza('v-item', it.tipo || 'personalizado');
  document.getElementById('v-item-cadena').value = it.cadena || '';
  document.getElementById('v-item-notas').value = it.notas || '';
  document.getElementById('v-item-cantidad').value = it.cantidad || 1;
  document.getElementById('v-item-precio').value = (it.precio !== undefined && it.precio !== null) ? it.precio : '';
  if(it.tipo === 'grabado'){
    document.getElementById('v-item-tipo-medalla').value = it.tipoMedalla || '';
    document.getElementById('v-item-cara-frontal').value = it.caraFrontal || '';
    document.getElementById('v-item-cara-posterior').value = it.caraPosterior || '';
    seleccionarFuenteEnGrid('v-item-font-grid-frontal', it.tipografiaFrontal, 'vFrontal');
    seleccionarFuenteEnGrid('v-item-font-grid-posterior', it.tipografiaPosterior, 'vPosterior');
    actualizarMuestraGrid('v-item-cara-frontal','v-item-font-grid-frontal');
    actualizarMuestraGrid('v-item-cara-posterior','v-item-font-grid-posterior');
  } else if(it.tipo === 'bisuteria'){
    document.getElementById('v-item-bisuteria-tipo').value = it.tipoBisuteria || '';
  } else {
    document.getElementById('v-item-nombre').value = it.nombre || '';
    document.getElementById('v-item-nombre-adic').value = it.nombreAdicional || '';
    document.getElementById('v-item-dijes').value = it.dijes || '';
    seleccionarFuenteEnGrid('v-item-font-grid-nombre', it.tipografiaNombre, 'vNombre');
    seleccionarFuenteEnGrid('v-item-font-grid-adic', it.tipografiaAdicional, 'vAdic');
    actualizarMuestraGrid('v-item-nombre','v-item-font-grid-nombre');
    actualizarMuestraGrid('v-item-nombre-adic','v-item-font-grid-adic');
  }
}
function fmtBs(n){
  return Number(n||0).toLocaleString('es-VE', { minimumFractionDigits:2, maximumFractionDigits:2 });
}
function fmtDolar(n){
  const v = Math.round(Number(n||0)*100)/100;
  return (v % 1 === 0) ? String(v) : v.toFixed(2);
}
function nombreProducto(it){
  if(it.tipo === 'grabado') return it.caraFrontal || (it.tipoMedalla ? 'Imagen ('+it.tipoMedalla+')' : 'Imagen');
  return it.nombre || '(sin nombre)';
}

/* -------------------- 3) LOGIN / LOGOUT -------------------- */
function doLogin(){
  const email = document.getElementById('login-email').value.trim();
  const pass = document.getElementById('login-pass').value;
  const errEl = document.getElementById('login-error');
  errEl.textContent = '';
  if(!email || !pass){ errEl.textContent = 'Completá correo y contraseña.'; return; }
  auth.signInWithEmailAndPassword(email, pass).catch(function(err){
    errEl.textContent = 'No se pudo iniciar sesión: ' + err.message;
  });
}
function doLogout(){ auth.signOut(); }

/* -------------------- 4) NAVEGACIÓN DE PESTAÑAS -------------------- */
function mostrarTab(nombre){
  ['hoy','cotizar','ventas'].forEach(function(t){
    document.getElementById('tab-'+t).classList.toggle('hidden', t !== nombre);
    document.getElementById('navbtn-'+t).classList.toggle('active', t === nombre);
  });
  // La Tasa BCV solo se muestra en Cotizar.
  if(nombre === 'hoy'){ renderHoy(); }
  document.getElementById('tasa-bcv-card').classList.toggle('hidden', nombre !== 'cotizar');
}

/* Nombre y color visual del tipo de pieza (Personalizado/Bisutería/Grabado),
   usados en Ventas y el mensaje de WhatsApp. */
function tipoPiezaTexto(tipo){
  if(tipo === 'grabado') return 'Grabado';
  if(tipo === 'bisuteria') return 'Bisutería';
  return 'Personalizado';
}
function tipoPiezaColor(tipo){
  if(tipo === 'grabado') return 'var(--info)';
  if(tipo === 'bisuteria') return '#F472B6';
  return '#C084FC';
}
function detalleItem(it){
  if(it.tipo === 'grabado'){
    return [it.cadena, it.tipoMedalla?('Medalla: '+it.tipoMedalla):'', it.caraPosterior?('Posterior: '+it.caraPosterior):''].filter(Boolean).join(' · ');
  }
  return [it.cadena, it.dijes, it.tipografiaNombre?('Fuente: '+it.tipografiaNombre):''].filter(Boolean).join(' · ');
}
/* Versión corta del detalle (sin "Posterior"), usada en la tarjeta de "Ventas registradas". */
function detalleCorto(it){
  if(it.tipo === 'grabado'){
    return [it.cadena, it.tipoMedalla?('Medalla: '+it.tipoMedalla):''].filter(Boolean).join(' · ');
  }
  return [it.cadena, it.dijes].filter(Boolean).join(' · ');
}
/* Campos con su etiqueta, usada en la tarjeta de "Ventas registradas":
   Personalizado → Pieza, Nombre, Nombre adic., Dijes.
   Grabado → Pieza, Tipo, Cara frontal, Cara posterior.
   Cada texto grabado lleva su tipografía al lado (ej. "Nombre: Karley (Tempting)"). */
function conTipografia(texto, fuente){
  return fuente ? (texto+' ('+fuente+')') : texto;
}
function camposArray(it){
  if(it.tipo === 'grabado'){
    return [
      it.cadena ? ('Pieza: '+it.cadena) : '',
      it.tipoMedalla ? ('Tipo: '+it.tipoMedalla) : '',
      it.caraFrontal ? ('Cara frontal: '+conTipografia(it.caraFrontal, it.tipografiaFrontal)) : '',
      it.caraPosterior ? ('Cara posterior: '+conTipografia(it.caraPosterior, it.tipografiaPosterior)) : ''
    ].filter(Boolean);
  }
  if(it.tipo === 'bisuteria'){
    return [
      it.cadena ? ('Pieza: '+it.cadena) : '',
      it.tipoBisuteria ? ('Tipo: '+it.tipoBisuteria) : ''
    ].filter(Boolean);
  }
  return [
    it.cadena ? ('Pieza: '+it.cadena) : '',
    it.nombre ? ('Nombre: '+conTipografia(it.nombre, it.tipografiaNombre)) : '',
    it.nombreAdicional ? ('Nombre adic.: '+conTipografia(it.nombreAdicional, it.tipografiaAdicional)) : '',
    it.dijes ? ('Dijes: '+it.dijes) : ''
  ].filter(Boolean);
}
/* Resumen completo de una pieza, con la tipografía al lado de cada texto
   (ej. "Nombre: Karley · Tempting"). Usado en las tarjetas de piezas de la venta. */
function resumenPiezaLineas(it){
  const conFuente = function(etiqueta, texto, fuente){
    return texto ? '<b>'+etiqueta+':</b> '+escapeHtml(texto)+(fuente ? ' <span style="color:var(--gold)">· '+escapeHtml(fuente)+'</span>' : '') : '';
  };
  const simple = function(etiqueta, texto){ return texto ? '<b>'+etiqueta+':</b> '+escapeHtml(texto) : ''; };
  let lineas;
  if(it.tipo === 'grabado'){
    lineas = [simple('Pieza', it.cadena), simple('Tipo', it.tipoMedalla),
      conFuente('Cara frontal', it.caraFrontal, it.tipografiaFrontal),
      conFuente('Cara posterior', it.caraPosterior, it.tipografiaPosterior)];
  } else if(it.tipo === 'bisuteria'){
    lineas = [simple('Pieza', it.cadena), simple('Tipo', it.tipoBisuteria)];
  } else {
    lineas = [simple('Pieza', it.cadena),
      conFuente('Nombre', it.nombre, it.tipografiaNombre),
      conFuente('Nombre adic.', it.nombreAdicional, it.tipografiaAdicional),
      simple('Dijes', it.dijes)];
  }
  lineas.push(simple('Notas', it.notas));
  return lineas.filter(Boolean).join('<br>');
}
function camposConEtiqueta(it){
  return camposArray(it).join(' · ');
}
/* Igual que camposConEtiqueta pero cada campo en su propia línea (HTML),
   usada en la lista de piezas agregadas del Cotizador y la Venta. */
function camposConEtiquetaLineas(it){
  return camposArray(it).map(escapeHtml).join('<br>');
}

/* -------------------- 6) COTIZADOR -------------------- */
function limpiarCamposPiezaCot(){
  ['cot-cadena','cot-nombre','cot-nombre-adic','cot-dijes','cot-tipo-medalla','cot-cara-frontal','cot-cara-posterior','cot-bisuteria-tipo','cot-notas'].forEach(function(id){
    document.getElementById(id).value = '';
  });
  document.getElementById('cot-cantidad').value = 1;
  document.getElementById('cot-precio').value = '';
  ['cotNombre','cotAdic','cotFrontal','cotPosterior'].forEach(function(k){ fuentesSel[k] = ''; });
  ['cot-font-grid-nombre','cot-font-grid-adic','cot-font-grid-frontal','cot-font-grid-posterior'].forEach(limpiarSeleccionFuente);
  actualizarMuestraGrid('cot-nombre','cot-font-grid-nombre');
  actualizarMuestraGrid('cot-nombre-adic','cot-font-grid-adic');
  actualizarMuestraGrid('cot-cara-frontal','cot-font-grid-frontal');
  actualizarMuestraGrid('cot-cara-posterior','cot-font-grid-posterior');
}
function agregarItemCotizacion(){
  const tipo = tipoPiezaActual.cot;
  const item = {
    tipo: tipo,
    cadena: document.getElementById('cot-cadena').value.trim(),
    nombre:'', nombreAdicional:'', dijes:'', tipografiaNombre:'', tipografiaAdicional:'',
    tipoMedalla:'', caraFrontal:'', caraPosterior:'', tipografiaFrontal:'', tipografiaPosterior:'',
    tipoBisuteria:'',
    notas: document.getElementById('cot-notas').value.trim(),
    cantidad: parseInt(document.getElementById('cot-cantidad').value) || 1,
    precio: parseFloat(document.getElementById('cot-precio').value) || 0
  };
  if(tipo === 'personalizado'){
    item.nombre = document.getElementById('cot-nombre').value.trim();
    if(!item.nombre){ mostrarToast('El nombre a grabar es obligatorio.'); return; }
    item.nombreAdicional = document.getElementById('cot-nombre-adic').value.trim();
    item.dijes = document.getElementById('cot-dijes').value.trim();
    item.tipografiaNombre = fuentesSel.cotNombre || '';
    item.tipografiaAdicional = item.nombreAdicional ? (fuentesSel.cotAdic || '') : '';
  } else if(tipo === 'bisuteria'){
    item.tipoBisuteria = document.getElementById('cot-bisuteria-tipo').value.trim();
  } else {
    item.tipoMedalla = document.getElementById('cot-tipo-medalla').value.trim();
    item.caraFrontal = document.getElementById('cot-cara-frontal').value.trim();
    item.caraPosterior = document.getElementById('cot-cara-posterior').value.trim();
    item.tipografiaFrontal = fuentesSel.cotFrontal || '';
    item.tipografiaPosterior = fuentesSel.cotPosterior || '';
  }
  if(cotPiezaEditando !== null){
    cotizacionItems[cotPiezaEditando] = item;   // reemplaza la pieza que se estaba editando
  } else {
    cotizacionItems.push(item);
  }
  cotPiezaEditando = null;
  cotFormPiezaAbierto = false;
  limpiarCamposPiezaCot();
  actualizarBotonesPiezaCot();
  renderItemsCotizacion();
}
/* Edición de una pieza ya agregada: la pieza queda en la lista (marcada) mientras se
   corrige abajo; "Guardar cambios de la pieza" la reemplaza y "Cancelar" la deja igual.
   El índice en edición está en cotPiezaEditando (declarado con las demás variables globales).
   Como en la venta, el formulario de pieza se esconde cuando ya hay piezas y se abre con
   "+ Agregar otra pieza" o "Editar". */
let cotFormPiezaAbierto = false;   // true = se tocó "+ Agregar otra pieza"
function actualizarBotonesPiezaCot(){
  const editando = cotPiezaEditando !== null;
  const abierto = editando || cotFormPiezaAbierto || cotizacionItems.length === 0;
  document.getElementById('cot-pieza-form').classList.toggle('hidden', !abierto);
  document.getElementById('cot-btn-abrir-form-pieza').classList.toggle('hidden', abierto);
  document.getElementById('cot-pieza-form-titulo').textContent = editando ? 'Editando pieza '+(cotPiezaEditando+1) : 'Nueva pieza';
  document.getElementById('cot-btn-agregar-pieza').textContent = editando
    ? '✓ Guardar cambios de la pieza '+(cotPiezaEditando+1) : '+ Agregar pieza a la cotización';
  // Sin piezas no hay nada que cancelar: el formulario queda abierto.
  document.getElementById('cot-btn-cancelar-pieza').classList.toggle('hidden', !editando && cotizacionItems.length === 0);
}
function abrirFormPiezaCot(){
  cotFormPiezaAbierto = true;
  limpiarCamposPiezaCot();
  elegirTipoPieza('cot', 'personalizado');
  actualizarBotonesPiezaCot();
}
function cancelarEdicionPiezaCot(){
  cotPiezaEditando = null;
  cotFormPiezaAbierto = false;
  limpiarCamposPiezaCot();
  actualizarBotonesPiezaCot();
  renderItemsCotizacion();
}
function avisarSiEditandoPiezaCot(){
  if(cotPiezaEditando === null) return false;
  mostrarToast('Estás editando una pieza: tocá "Guardar cambios de la pieza" o "Cancelar" primero.');
  return true;
}
function onFechaCotChange(){
  const f = document.getElementById('cot-fecha').value;
  if(f) document.getElementById('cot-fecha-entrega').value = siguienteDiaHabil(sumarDias(f, 15));
  actualizarResumenesCot();
}
function onFechaCotEntregaChange(){
  const input = document.getElementById('cot-fecha-entrega');
  const val = input.value;
  if(val){
    const ajustada = siguienteDiaHabil(val);
    if(ajustada !== val){
      input.value = ajustada;
      mostrarToast('La fecha caía en fin de semana; se ajustó al lunes '+fmtFecha(ajustada)+'.');
    }
  }
  actualizarResumenesCot();
}
/* Resumen de arriba y líneas de cada sección cerrada del Cotizador. */
function actualizarResumenesCot(){
  const ref = document.getElementById('cot-referencia').value.trim();
  const cel = document.getElementById('cot-celular').value.trim();
  const fecha = document.getElementById('cot-fecha').value;
  const fechaEntrega = document.getElementById('cot-fecha-entrega').value;
  const tasa = parseFloat(document.getElementById('cot-tasa').value) || 0;
  const total = cotizacionItems.reduce(function(s,it){ return s + it.precio*it.cantidad; }, 0);
  const abonar = parseFloat(document.getElementById('cot-abonar').value) || 0;
  const n = cotizacionItems.length;
  document.getElementById('cot-res-ref').textContent = ref || '(sin referencia)';
  document.getElementById('cot-res-contacto').textContent = [cel, fecha ? fmtFecha(fecha) : '', fechaEntrega ? 'Entrega '+fmtFecha(fechaEntrega) : '', tasa ? 'Tasa '+fmtDolar(tasa) : ''].filter(Boolean).join(' · ');
  document.getElementById('cot-res-total').textContent = '$'+total.toFixed(2);
  document.getElementById('cot-res-abona').textContent = '$'+abonar.toFixed(2);
  document.getElementById('cot-res-restante').textContent = '$'+(total-abonar).toFixed(2);
  document.getElementById('cot-sum-cliente').textContent = [ref, cel, fechaEntrega ? 'Entrega '+fmtFecha(fechaEntrega) : (fecha ? fmtFecha(fecha) : '')].filter(Boolean).join(' · ') || 'Falta completar';
  document.getElementById('cot-sum-piezas').textContent = n ? n+' pieza'+(n===1?'':'s')+' · '+descripcionPiezas(cotizacionItems) : 'Sin piezas';
  document.getElementById('cot-sum-montos').textContent = 'Abona $'+abonar.toFixed(2)+(tasa ? ' · Bs. '+fmtBs(abonar*tasa) : '');
}
/* Qué secciones quedan abiertas: nueva cotización = Cliente y Piezas; al editar una guardada, todas cerradas. */
function abrirSeccionesCot(editando){
  document.getElementById('cot-sec-cliente').open = !editando;
  document.getElementById('cot-sec-piezas').open = !editando;
  document.getElementById('cot-sec-montos').open = false;
}
function renderItemsCotizacion(){
  const el = document.getElementById('cot-items-list');
  el.innerHTML = cotizacionItems.map(function(it, idx){
    const subtotal = it.precio * it.cantidad;
    const campos = camposConEtiquetaLineas(it);
    const editando = idx === cotPiezaEditando;
    return '<div class="item-row item-row-pieza" style="flex-direction:column;align-items:stretch'+(editando?';border:1px solid #FF6EC7':'')+'">'+
      '<div style="font-weight:700">Pieza '+(idx+1)+(editando?' <span style="color:#FF6EC7">· editando abajo</span>':'')+'</div>'+
      '<div style="line-height:1.5;margin-top:4px">'+(campos?campos+'<br>':'')+'Cantidad: '+it.cantidad+'<br>$'+subtotal.toFixed(2)+'</div>'+
      '<div class="row" style="margin-top:8px">'+
        '<button type="button" class="btn secondary small" onclick="editarItemCotizacion('+idx+')">✏️ Editar</button>'+
        '<button type="button" class="btn secondary small" style="color:var(--danger)" onclick="quitarItemCotizacion('+idx+')">✕ Quitar</button>'+
      '</div></div>';
  }).join('');
  const total = cotizacionItems.reduce(function(s,it){ return s + it.precio*it.cantidad; }, 0);
  document.getElementById('cot-total').textContent = '$'+total.toFixed(2);
  actualizarMontosCotizacion();
}
function quitarItemCotizacion(idx){
  if(idx === cotPiezaEditando){ cotPiezaEditando = null; limpiarCamposPiezaCot(); }
  else if(cotPiezaEditando !== null && idx < cotPiezaEditando){ cotPiezaEditando--; }
  cotizacionItems.splice(idx,1);
  actualizarBotonesPiezaCot();
  renderItemsCotizacion();
}
/* Rellena "Detalle de la pieza" del Cotizador con los datos de una pieza ya
   agregada, para poder corregirla (ej. un precio mal puesto) sin reescribir
   todo. Usada por editarItemCotizacion(). */
function precargarPiezaCotizacion(it){
  if(!it) return;
  elegirTipoPieza('cot', it.tipo || 'personalizado');
  document.getElementById('cot-cadena').value = it.cadena || '';
  document.getElementById('cot-notas').value = it.notas || '';
  document.getElementById('cot-cantidad').value = it.cantidad || 1;
  document.getElementById('cot-precio').value = (it.precio !== undefined && it.precio !== null) ? it.precio : '';
  if(it.tipo === 'grabado'){
    document.getElementById('cot-tipo-medalla').value = it.tipoMedalla || '';
    document.getElementById('cot-cara-frontal').value = it.caraFrontal || '';
    document.getElementById('cot-cara-posterior').value = it.caraPosterior || '';
    seleccionarFuenteEnGrid('cot-font-grid-frontal', it.tipografiaFrontal, 'cotFrontal');
    seleccionarFuenteEnGrid('cot-font-grid-posterior', it.tipografiaPosterior, 'cotPosterior');
    actualizarMuestraGrid('cot-cara-frontal','cot-font-grid-frontal');
    actualizarMuestraGrid('cot-cara-posterior','cot-font-grid-posterior');
  } else if(it.tipo === 'bisuteria'){
    document.getElementById('cot-bisuteria-tipo').value = it.tipoBisuteria || '';
  } else {
    document.getElementById('cot-nombre').value = it.nombre || '';
    document.getElementById('cot-nombre-adic').value = it.nombreAdicional || '';
    document.getElementById('cot-dijes').value = it.dijes || '';
    seleccionarFuenteEnGrid('cot-font-grid-nombre', it.tipografiaNombre, 'cotNombre');
    seleccionarFuenteEnGrid('cot-font-grid-adic', it.tipografiaAdicional, 'cotAdic');
    actualizarMuestraGrid('cot-nombre','cot-font-grid-nombre');
    actualizarMuestraGrid('cot-nombre-adic','cot-font-grid-adic');
  }
}
function editarItemCotizacion(idx){
  const it = cotizacionItems[idx];
  if(!it) return;
  limpiarCamposPiezaCot();
  precargarPiezaCotizacion(it);
  cotPiezaEditando = idx;
  actualizarBotonesPiezaCot();
  renderItemsCotizacion();
  document.getElementById('cot-sec-piezas').open = true;
  document.getElementById('cot-pieza-form').scrollIntoView({ behavior:'smooth', block:'start' });
}

/* Si el usuario escribe un monto distinto en "Monto a abonar", dejamos de
   pisarlo con el 50% automático hasta que se guarde/reinicie la cotización. */
function onAbonarManualChange(){
  abonarManual = true;
  actualizarMontosCotizacion();
}
function actualizarMontosCotizacion(){
  const total = cotizacionItems.reduce(function(s,it){ return s + it.precio*it.cantidad; }, 0);
  const tasa = parseFloat(document.getElementById('cot-tasa').value) || 0;
  const abonarInput = document.getElementById('cot-abonar');
  // Si el monto manual quedó por encima del nuevo total (ej. al quitar piezas), vuelve al 50%.
  if(abonarManual && total > 0 && (parseFloat(abonarInput.value) || 0) > total + 0.004){
    abonarManual = false;
  }
  if(!abonarManual){
    abonarInput.value = (total*0.5).toFixed(2);
  }
  const abonar = parseFloat(abonarInput.value) || 0;
  const pct = total > 0 ? Math.round((abonar/total)*100) : 50;
  document.getElementById('cot-abonar-label').textContent = 'Monto a abonar $ ('+pct+'%)';
  document.getElementById('cot-total-2').value = total.toFixed(2);
  document.getElementById('cot-total-bs').value = (total*tasa).toFixed(2);
  document.getElementById('cot-abonar-bs').value = (abonar*tasa).toFixed(2);
  document.getElementById('cot-restante').value = (total-abonar).toFixed(2);
  actualizarResumenesCot();
  // Si el mensaje ya estaba generado en pantalla, se refresca al instante con las piezas y montos nuevos.
  const wrap = document.getElementById('cot-mensaje-wrap');
  if(wrap && !wrap.classList.contains('hidden')){
    if(cotizacionItems.length === 0){ wrap.classList.add('hidden'); }
    else if(cotPiezaEditando === null){ generarMensajeCotizacion(true); }
  }
}

function generarMensajeCotizacion(silencioso){
  if(!silencioso && avisarSiEditandoPiezaCot()) return;
  if(cotizacionItems.length === 0){ if(!silencioso) mostrarToast('Agregá al menos una pieza.'); return; }
  let msg = '';
  cotizacionItems.forEach(function(it){
    msg += tipoPiezaTexto(it.tipo)+'\n\n';
    if(it.cadena) msg += '-'+it.cadena+'\n\n';
    if(it.tipo === 'grabado'){
      if(it.tipoMedalla) msg += 'Tipo: '+it.tipoMedalla+'\n';
      if(it.caraFrontal){
        msg += 'Cara Frontal:\n'+it.caraFrontal+'\n';
        msg += it.tipografiaFrontal ? ('Tipografía: '+it.tipografiaFrontal+'\n') : 'Tipografía por definir\n';
      } else {
        msg += 'Cara Frontal: Imagen\n';
      }
      if(it.caraPosterior){
        msg += 'Cara Posterior: '+it.caraPosterior+'\n';
        msg += it.tipografiaPosterior ? ('Tipografía: '+it.tipografiaPosterior+'\n') : 'Tipografía por definir\n';
      }
    } else if(it.tipo === 'bisuteria'){
      if(it.tipoBisuteria) msg += 'Tipo: '+it.tipoBisuteria+'\n';
    } else {
      msg += 'Nombre:\n✅'+it.nombre+'\n';
      msg += it.tipografiaNombre ? ('Tipografía: '+it.tipografiaNombre+'\n') : 'Tipografía por definir\n';
      if(it.nombreAdicional){
        msg += 'Nombre Adic.:\n✅'+it.nombreAdicional+'\n';
        msg += it.tipografiaAdicional ? ('Tipografía: '+it.tipografiaAdicional+'\n') : 'Tipografía por definir\n';
      }
      if(it.dijes) msg += '✅Dijes: '+it.dijes+'\n';
    }
    if(it.notas) msg += 'Notas: '+it.notas+'\n';
    msg += '\n';
  });

  const total = cotizacionItems.reduce(function(s,it){ return s + it.precio*it.cantidad; }, 0);
  const tasa = parseFloat(document.getElementById('cot-tasa').value) || 0;
  const abonar = parseFloat(document.getElementById('cot-abonar').value) || (total*0.5);
  const abonarBs = abonar*tasa;
  const pct = total > 0 ? Math.round((abonar/total)*100) : 50;
  const fecha = document.getElementById('cot-fecha').value || hoyISO();
  const rawCotEntrega = document.getElementById('cot-fecha-entrega').value;
  const fechaEntrega = rawCotEntrega ? siguienteDiaHabil(rawCotEntrega) : siguienteDiaHabil(sumarDias(fecha, 15));
  if(fechaEntrega !== rawCotEntrega){
    document.getElementById('cot-fecha-entrega').value = fechaEntrega;
  }

  msg += 'Total: $'+fmtDolar(total)+'\n';
  msg += 'Monto a Abonar para agendar '+pct+'%:\n';
  msg += '$'+abonar.toFixed(2)+'\n';
  msg += 'Bs. '+fmtBs(abonarBs)+'\n\n';
  msg += PAGO_INFO.metodo+'\n'+PAGO_INFO.banco+'\nC.I '+PAGO_INFO.ci+'\n'+PAGO_INFO.telefono+'\n\n';
  msg += 'Realizamos envios por:\n'+ENVIOS_EMPRESAS+'\n\n';
  msg += 'Fecha: '+fmtFecha(fecha)+'\n';
  if(fechaEntrega) msg += 'Fecha aproximada de entrega: '+fmtFecha(fechaEntrega)+'\n';
  msg += '\n';
  msg += 'Monto en Bs. Valido hasta 5:00pm de hoy\n\n';
  msg += 'La diferencia del '+(100-pct)+'% se cancela inmediatamente al terminar su pieza o en un plazo máximo de 5 días después de terminada esta.';

  document.getElementById('cot-mensaje').value = msg;
  const wrap = document.getElementById('cot-mensaje-wrap');
  wrap.classList.remove('hidden');
  if(!silencioso){
    wrap.open = true;
    wrap.scrollIntoView({ behavior:'smooth', block:'start' });
  }
}
function copiarMensajeCotizacion(){ copiarTexto(document.getElementById('cot-mensaje')); }
function enviarWhatsAppCotizacion(){
  const msg = document.getElementById('cot-mensaje').value;
  if(!msg){ mostrarToast('Generá el mensaje primero.'); return; }
  // Igual que en Hoy: con el celular (o un número dentro de la referencia) abre directo el chat del cliente.
  const numero = numeroWhatsApp(celularCot({ celular: document.getElementById('cot-celular').value, referencia: document.getElementById('cot-referencia').value }));
  window.open(linkWhatsApp(numero, msg.normalize('NFC')), '_blank');
}
/* Link para abrir un chat de WhatsApp. En el celular usa wa.me (abre la app); en la
   compu va directo a WhatsApp Web, porque wa.me ahí se queda en una página intermedia
   si no está instalado WhatsApp de escritorio. */
function esCelular(){
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}
function linkWhatsApp(numero, mensaje){
  const texto = mensaje ? encodeURIComponent(mensaje) : '';
  if(esCelular()){
    return 'https://wa.me/'+(numero||'')+(texto ? '?text='+texto : '');
  }
  const params = [];
  if(numero) params.push('phone='+numero);
  if(texto) params.push('text='+texto);
  return 'https://web.whatsapp.com/send'+(params.length ? '?'+params.join('&') : '');
}

/* Sin internet, Firebase guarda el cambio en el celular al instante, pero su promesa no
   termina hasta que el servidor lo confirma (cuando vuelva la conexión). Para no dejar la
   pantalla esperando: si no hay conexión (o tarda mucho) se da por guardado en el celular.
   Devuelve { valor, aviso }: valor = lo que devolvió la promesa (si terminó), aviso = texto
   a agregar al mensaje cuando quedó pendiente de subir. Los errores reales se siguen avisando. */
function confirmarEscritura(promesa){
  const espera = navigator.onLine ? 8000 : 300;
  return Promise.race([
    promesa.then(function(v){ return { valor: v, aviso: '' }; }),
    new Promise(function(res){ setTimeout(function(){
      res({ valor: undefined, aviso: '\n\n📴 Sin conexión: quedó guardado en el celular y se sube solo cuando vuelva internet.' });
    }, espera); })
  ]);
}
function actualizarAvisoConexion(){
  const el = document.getElementById('aviso-offline');
  if(el) el.classList.toggle('hidden', navigator.onLine);
}
window.addEventListener('online', actualizarAvisoConexion);
window.addEventListener('offline', actualizarAvisoConexion);
actualizarAvisoConexion();
if('serviceWorker' in navigator && location.protocol !== 'file:'){
  window.addEventListener('load', function(){
    navigator.serviceWorker.register('sw.js').catch(function(err){ console.warn('No se pudo activar el modo sin conexión:', err); });
  });
}

/* Mientras se guarda, el botón queda bloqueado: con conexión lenta, tocar Guardar
   varias veces creaba una cotización (o venta) repetida por cada toque. */
function bloquearBotonGuardando(boton, guardando, textoNormal){
  boton.disabled = guardando;
  boton.style.opacity = guardando ? '.6' : '';
  boton.textContent = guardando ? '⏳ Guardando...' : textoNormal;
}
let guardandoCotizacion = false;
function guardarCotizacion(){
  if(guardandoCotizacion) return;
  if(avisarSiEditandoPiezaCot()) return;
  if(cotizacionItems.length === 0){ mostrarToast('Agregá al menos una pieza antes de guardar.'); return; }
  const referencia = document.getElementById('cot-referencia').value.trim();
  const total = cotizacionItems.reduce(function(s,it){ return s + it.precio*it.cantidad; }, 0);
  const tasa = parseFloat(document.getElementById('cot-tasa').value) || 0;
  const abonarInput = parseFloat(document.getElementById('cot-abonar').value);
  const abonar = isNaN(abonarInput) ? (total*0.5) : abonarInput;
  const totalBsVal = parseFloat(document.getElementById('cot-total-bs').value);
  const fechaCot = document.getElementById('cot-fecha').value || hoyISO();
  const rawCotEntrega = document.getElementById('cot-fecha-entrega').value;
  const fechaEntregaCot = rawCotEntrega ? siguienteDiaHabil(rawCotEntrega) : siguienteDiaHabil(sumarDias(fechaCot, 15));
  if(fechaEntregaCot !== rawCotEntrega){
    document.getElementById('cot-fecha-entrega').value = fechaEntregaCot;
  }
  const data = {
    referencia: referencia,
    celular: document.getElementById('cot-celular').value.trim(),
    fecha: fechaCot,
    fechaEntrega: fechaEntregaCot,
    tasaBcv: tasa,
    totalBs: isNaN(totalBsVal) ? null : totalBsVal,
    abonar: abonar,
    abonarBs: abonar*tasa,
    items: cotizacionItems,
    total: total
  };
  const editandoId = cotizacionEditandoId;
  const btn = document.getElementById('cot-guardar-btn');
  const textoBtn = btn.textContent;
  guardandoCotizacion = true;
  bloquearBotonGuardando(btn, true);
  let promesa, nuevaRef = null;
  if(editandoId){
    promesa = db.collection('cotizaciones').doc(editandoId).update(data);
  } else {
    data.status = 'Cotizado';
    data.seguimiento = sumarDias(data.fecha, 2);
    data.creadoPor = currentUser.email;
    data.creadoEn = firebase.firestore.FieldValue.serverTimestamp();
    nuevaRef = db.collection('cotizaciones').doc();
    promesa = nuevaRef.set(data);
  }
  const enVentana = !document.getElementById('modal-cot').classList.contains('hidden');
  confirmarEscritura(promesa).then(function(r){
    const ref = nuevaRef;
    guardandoCotizacion = false;
    bloquearBotonGuardando(btn, false, textoBtn);
    if(enVentana){
      // Editar cotización (ventana): se cierra al guardar.
      cancelarEdicionCotizacion();
      mostrarToast('Cotización actualizada.'+r.aviso);
      return;
    }
    // En Cotizar la cotización queda en pantalla para generar el mensaje. Desde ahora
    // "Guardar" actualiza esa misma cotización (no crea otra).
    if(!editandoId) cotizacionEditandoId = ref.id;
    limpiarBorradorCot();
    btn.textContent = '✓ Guardar cambios';
    document.getElementById('cot-titulo').textContent = 'Cotización guardada ✓';
    document.getElementById('cot-btn-nueva').classList.remove('hidden');
    document.getElementById('cot-btn-limpiar').classList.add('hidden');
    mostrarToast((editandoId ? 'Cambios guardados.' : 'Cotización guardada. Ya podés generar el mensaje.')+r.aviso);
  }).catch(function(err){
    guardandoCotizacion = false;
    bloquearBotonGuardando(btn, false, textoBtn);
    if(err && err.code === 'not-found'){
      cancelarEdicionCotizacion();
      mostrarToast('Esta cotización ya no existe (se eliminó o se convirtió en venta). No se guardaron los cambios.');
      return;
    }
    mostrarToast('Error guardando la cotización: '+err.message);
  });
}
/* Abre una cotización ya guardada en la ventana "Editar cotización" (desde Ventas u Hoy).
   Usa el mismo formulario de Cotizar, que se muda a la ventana mientras dura la edición;
   guardarCotizacion() actualiza el mismo documento en vez de crear uno nuevo. */
function moverFormCot(aVentana){
  const cuerpo = document.getElementById('cot-form-cuerpo');
  const destino = aVentana ? document.getElementById('modal-cot-cuerpo') : document.querySelector('#tab-cotizar .card');
  if(cuerpo.parentNode !== destino) destino.appendChild(cuerpo);
  // Los botones de abajo: en la ventana quedan fijos al pie de la ventana, en Cotizar encima de las pestañas.
  cuerpo.querySelector('.v-footer').classList.toggle('cot-footer', !aVentana);
  document.getElementById('modal-cot').classList.toggle('hidden', !aVentana);
}
function editarCotizacionPendiente(id){
  const c = cotizacionesCache.find(function(x){ return x.id === id; });
  if(!c) return;
  // Una cotización nueva a medio hacer en Cotizar se perdería al usar el mismo formulario.
  const hayBorrador = !cotizacionEditandoId && (cotizacionItems.length > 0 ||
    document.getElementById('cot-referencia').value.trim() || document.getElementById('cot-celular').value.trim());
  if(hayBorrador && !confirm('Tenés una cotización nueva sin guardar en Cotizar. Si editás esta, se pierde lo que estabas cargando. ¿Continuar?')) return;
  limpiarBorradorCot();
  cotizacionEditandoId = id;
  cotizacionItems = (c.items || []).slice();
  cotFormPiezaAbierto = false;
  cotPiezaEditando = null;
  limpiarCamposPiezaCot();
  actualizarBotonesPiezaCot();
  renderItemsCotizacion();
  document.getElementById('cot-referencia').value = c.referencia || '';
  document.getElementById('cot-celular').value = c.celular || '';
  document.getElementById('cot-fecha').value = c.fecha || hoyISO();
  document.getElementById('cot-fecha-entrega').value = c.fechaEntrega ? siguienteDiaHabil(c.fechaEntrega) : siguienteDiaHabil(sumarDias(c.fecha || hoyISO(), 15));
  document.getElementById('cot-tasa').value = c.tasaBcv || '';
  // Cotización de otro día: el monto en Bs. ya no vale, se recalcula con la tasa de hoy.
  const avisoTasa = document.getElementById('cot-aviso-tasa');
  avisoTasa.classList.add('hidden');
  if(tasaBcvDia && c.fecha && c.fecha !== hoyLocalISO() && Math.abs(tasaBcvDia - Number(c.tasaBcv||0)) >= 0.005){
    document.getElementById('cot-tasa').value = tasaBcvDia;
    avisoTasa.textContent = '🔄 Tasa actualizada: '+(c.tasaBcv ? fmtDolar(c.tasaBcv)+' ('+fmtFecha(c.fecha)+')' : 'sin tasa')+' → hoy '+fmtDolar(tasaBcvDia)+'. Los Bs. ya están recalculados.';
    avisoTasa.classList.remove('hidden');
  }
  document.getElementById('cot-total-bs').value = (c.totalBs !== undefined && c.totalBs !== null) ? c.totalBs : '';
  // Solo marcamos abonarManual si el abono guardado era distinto al 50% estándar;
  // así, si se quitan o agregan piezas al editar, el 50% se recalcula solo.
  const totalCot = cotizacionItems.reduce(function(s,it){ return s + it.precio*it.cantidad; }, 0);
  const abonoGuardado = (c.abonar !== undefined && c.abonar !== null && c.abonar !== '') ? Number(c.abonar) : null;
  abonarManual = (abonoGuardado !== null && Math.abs(abonoGuardado - totalCot*0.5) > 0.01);
  document.getElementById('cot-abonar').value = abonoGuardado !== null ? abonoGuardado : '';
  document.getElementById('cot-mensaje-wrap').classList.add('hidden');
  actualizarMontosCotizacion();
  document.getElementById('cot-guardar-btn').textContent = '✓ Guardar cambios';
  document.getElementById('cot-btn-eliminar').classList.remove('hidden');
  document.getElementById('cot-btn-limpiar').classList.add('hidden');
  abrirSeccionesCot(true);
  actualizarResumenesCot();
  moverFormCot(true);
  document.querySelector('#modal-cot .modal-box').scrollTop = 0;
}
function eliminarCotizacion(){
  const id = cotizacionEditandoId;
  if(!id) return;
  if(!confirm('¿Eliminar esta cotización? Esta acción no se puede deshacer.')) return;
  // El formulario se vacía al toque: si quedaba cargado mientras Firebase confirmaba,
  // tocar Guardar intentaba actualizar una cotización ya borrada ("No document to update").
  cancelarEdicionCotizacion();
  confirmarEscritura(db.collection('cotizaciones').doc(id).delete()).then(function(r){
    mostrarToast('Cotización eliminada.'+r.aviso);
  }).catch(function(err){ mostrarToast('Error eliminando la cotización: '+err.message); });
}
function cancelarEdicionCotizacion(){
  cotizacionEditandoId = null;
  abonarManual = false;
  cotizacionItems = [];
  cotFormPiezaAbierto = false;
  cotPiezaEditando = null;
  limpiarCamposPiezaCot();
  actualizarBotonesPiezaCot();
  renderItemsCotizacion();
  document.getElementById('cot-referencia').value = '';
  document.getElementById('cot-celular').value = '';
  const hoy = hoyISO();
  document.getElementById('cot-fecha').value = hoy;
  document.getElementById('cot-fecha-entrega').value = siguienteDiaHabil(sumarDias(hoy, 15));
  document.getElementById('cot-tasa').value = tasaBcvDia || '';
  document.getElementById('cot-total-bs').value = '';
  document.getElementById('cot-abonar').value = '';
  document.getElementById('cot-mensaje-wrap').classList.add('hidden');
  document.getElementById('cot-guardar-btn').textContent = '✓ Guardar cotización';
  document.getElementById('cot-btn-eliminar').classList.add('hidden');
  document.getElementById('cot-btn-limpiar').classList.remove('hidden');
  document.getElementById('cot-titulo').textContent = 'Nueva cotización';
  document.getElementById('cot-btn-nueva').classList.add('hidden');
  document.getElementById('cot-aviso-tasa').classList.add('hidden');
  moverFormCot(false);
  abrirSeccionesCot(false);
  actualizarMontosCotizacion();
  limpiarBorradorCot();
}
function limpiarCotizacion(){
  if(!confirm('¿Limpiar todos los datos de esta cotización?')) return;
  elegirTipoPieza('cot', 'personalizado');
  cancelarEdicionCotizacion();
  mostrarToast('🧹 Cotización limpiada');
}

/* -------------------- BORRADOR AUTOMÁTICO DE COTIZACIÓN --------------------
   Guarda en localStorage la cotización nueva en curso para que, si el celular
   recarga la app al ir a WhatsApp y volver, no se pierda ninguna pieza ni campo. */
const BORRADOR_COT_KEY = 'myriedesign_borrador_cot';
let borradorCotRestaurado = false;
function limpiarBorradorCot(){
  try{ localStorage.removeItem(BORRADOR_COT_KEY); }catch(e){}
}
function guardarBorradorCot(){
  if(cotizacionEditandoId) return;
  try{
    const val = function(id){ const el = document.getElementById(id); return el ? el.value : ''; };
    const pieza = {
      tipo: tipoPiezaActual.cot || 'personalizado',
      cadena: val('cot-cadena'),
      nombre: val('cot-nombre'),
      nombreAdicional: val('cot-nombre-adic'),
      dijes: val('cot-dijes'),
      tipografiaNombre: fuentesSel.cotNombre || '',
      tipografiaAdicional: fuentesSel.cotAdic || '',
      tipoMedalla: val('cot-tipo-medalla'),
      caraFrontal: val('cot-cara-frontal'),
      caraPosterior: val('cot-cara-posterior'),
      tipografiaFrontal: fuentesSel.cotFrontal || '',
      tipografiaPosterior: fuentesSel.cotPosterior || '',
      tipoBisuteria: val('cot-bisuteria-tipo'),
      notas: val('cot-notas'),
      cantidad: val('cot-cantidad'),
      precio: val('cot-precio')
    };
    const hayPiezaEnCurso = Boolean(
      pieza.cadena.trim() || pieza.nombre.trim() || pieza.nombreAdicional.trim() ||
      pieza.dijes.trim() || pieza.tipoMedalla.trim() || pieza.caraFrontal.trim() ||
      pieza.caraPosterior.trim() || pieza.tipoBisuteria.trim() || pieza.notas.trim() ||
      pieza.precio
    );
    const ref = val('cot-referencia');
    const cel = val('cot-celular');
    if(cotizacionItems.length === 0 && !ref.trim() && !cel.trim() && !hayPiezaEnCurso){
      limpiarBorradorCot();
      return;
    }
    const borrador = {
      guardadoEn: Date.now(),
      referencia: ref,
      celular: cel,
      fecha: val('cot-fecha'),
      fechaEntrega: val('cot-fecha-entrega'),
      tasa: val('cot-tasa'),
      abonar: val('cot-abonar'),
      abonarManual: !!abonarManual,
      items: cotizacionItems,
      formPiezaAbierto: !!cotFormPiezaAbierto,
      pieza: hayPiezaEnCurso ? pieza : null
    };
    localStorage.setItem(BORRADOR_COT_KEY, JSON.stringify(borrador));
  }catch(e){}
}
function restaurarBorradorCot(){
  if(borradorCotRestaurado || cotizacionEditandoId) return;
  borradorCotRestaurado = true;
  let b = null;
  try{ b = JSON.parse(localStorage.getItem(BORRADOR_COT_KEY) || 'null'); }catch(e){}
  if(!b) return;
  const tieneItems = Array.isArray(b.items) && b.items.length > 0;
  const tieneDatos = tieneItems || (b.referencia && b.referencia.trim()) || (b.celular && b.celular.trim()) || !!b.pieza;
  if(!tieneDatos){ limpiarBorradorCot(); return; }

  cotizacionItems = tieneItems ? b.items.slice() : [];
  cotFormPiezaAbierto = !!b.formPiezaAbierto || !!b.pieza;
  cotPiezaEditando = null;
  document.getElementById('cot-referencia').value = b.referencia || '';
  document.getElementById('cot-celular').value = b.celular || '';
  if(b.fecha) document.getElementById('cot-fecha').value = b.fecha;
  if(b.fechaEntrega) document.getElementById('cot-fecha-entrega').value = siguienteDiaHabil(b.fechaEntrega);
  if(b.tasa) document.getElementById('cot-tasa').value = b.tasa;
  abonarManual = !!b.abonarManual;
  if(b.abonar !== undefined && b.abonar !== '') document.getElementById('cot-abonar').value = b.abonar;

  if(b.pieza){
    precargarPiezaCotizacion(b.pieza);
  } else {
    limpiarCamposPiezaCot();
  }
  actualizarBotonesPiezaCot();
  renderItemsCotizacion();
  abrirSeccionesCot(false);
  mostrarTab('cotizar');
  const n = cotizacionItems.length;
  mostrarToast('📝 Borrador de cotización recuperado'+(n ? ' ('+n+' pieza'+(n===1?'':'s')+')' : '')+' ✓');
}
(function initAutoguardadoCot(){
  const cont = document.getElementById('cot-form-cuerpo');
  if(cont){
    cont.addEventListener('input', guardarBorradorCot);
    cont.addEventListener('change', guardarBorradorCot);
    cont.addEventListener('click', function(){ setTimeout(guardarBorradorCot, 0); });
  }
  document.addEventListener('visibilitychange', function(){
    if(document.visibilityState === 'hidden') guardarBorradorCot();
  });
  window.addEventListener('pagehide', guardarBorradorCot);
})();

let cotizacionesCache = [];
function cargarCotizacionesPendientes(){
  if(unsubCotizaciones){ unsubCotizaciones(); unsubCotizaciones = null; }
  unsubCotizaciones = db.collection('cotizaciones').where('status','==','Cotizado').onSnapshot(function(snap){
    cotizacionesCache = [];
    snap.forEach(function(doc){ cotizacionesCache.push(Object.assign({id:doc.id}, doc.data())); });
    cotizacionesCache.sort(function(a,b){
      const ta = a.creadoEn && a.creadoEn.seconds ? a.creadoEn.seconds : 0;
      const tb = b.creadoEn && b.creadoEn.seconds ? b.creadoEn.seconds : 0;
      return tb - ta;
    });
    hoyCotizacionesListas = true;
    // Si la cotización que se está editando ya no existe (se borró o se convirtió en venta,
    // por ejemplo desde el otro celular), se sale de la edición para no guardar sobre ella.
    if(cotizacionEditandoId && !guardandoCotizacion &&
       !cotizacionesCache.some(function(c){ return c.id === cotizacionEditandoId; })){
      cancelarEdicionCotizacion();
    }
    renderCotizacionesPendientes();
  }, function(err){
    console.error('No se pudieron cargar las cotizaciones pendientes:', err);
    const el = document.getElementById('ventas-list');
    if(el) el.innerHTML = '<div class="empty-state">Error cargando cotizaciones: '+escapeHtml(err.message||String(err))+'</div>';
  });
}
/* Las cotizaciones pendientes ya no se listan en Cotizar: aparecen como "Negociando"
   en Ventas y en Hoy, y desde su ficha se convierten en venta o se editan. */
function renderCotizacionesPendientes(){
  renderHoy();
  renderClientesLista();
}
function convertirEnVenta(cotizacionId){
  const c = cotizacionesCache.find(function(x){ return x.id === cotizacionId; });
  if(!c) return;
  cotizacionOrigenId = cotizacionId;
  abrirFormVenta(null, c);
  mostrarTab('ventas');
}
function descargarRespaldoVentasCSV(lista, nombreArchivo){
  const ventas = lista || todasLasVentas;
  let csv = 'ID,Status,Cliente,Cedula,Celular,Empresa Envio,Direccion Envio,Fecha Venta,Fecha Entrega,Fecha Envio,Productos,Total USD,Total Bs,Abonos,Saldo Pendiente\n';
  ventas.forEach(function(v){
    const saldo = calcularSaldo(v);
    const resumenProd = (v.items||[]).map(function(it){
      return tipoPiezaTexto(it.tipo)+' x'+(it.cantidad||1)+' ($'+Number(it.precio||0).toFixed(2)+'): '+camposConEtiqueta(it);
    }).join(' | ');
    const resumenAbonos = (v.abonos||[]).map(function(a){
      return '$'+Number(a.monto||0).toFixed(2)+' (Bs.'+Number(a.montoBs||0).toFixed(2)+' @ '+(a.tasaBcv||'')+' - '+fmtFecha(a.fecha)+')';
    }).join(' | ');
    const fila = [
      v.id, statusTexto(v.status), v.nombre||'', v.cedula||'', v.celular||'',
      v.empresaEnvio||'', v.direccionEnvio||'',
      fmtFecha(v.fechaVenta), fmtFecha(v.fechaEntrega), fmtFecha(v.fechaEnvio),
      resumenProd, Number(v.total||0).toFixed(2), (v.totalBs!=null?v.totalBs:''),
      resumenAbonos, saldo.toFixed(2)
    ];
    csv += fila.map(function(c){ return '"'+String(c).replace(/"/g,'""')+'"'; }).join(',') + '\n';
  });
  const blob = new Blob([csv], {type:'text/csv;charset=utf-8;'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = nombreArchivo || ('respaldo_ventas_myriedesign_'+hoyISO()+'.csv');
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
function descargarRespaldoCotizacionesCSV(lista){
  let csv = 'ID,Status,Referencia,Celular,Fecha,Productos,Total USD,Total Bs\n';
  lista.forEach(function(c){
    const resumenProd = (c.items||[]).map(function(it){
      return tipoPiezaTexto(it.tipo)+' x'+(it.cantidad||1)+' ($'+Number(it.precio||0).toFixed(2)+'): '+camposConEtiqueta(it);
    }).join(' | ');
    const fila = [
      c.id, c.status||'', c.referencia||'', c.celular||'', fmtFecha(c.fecha),
      resumenProd, Number(c.total||0).toFixed(2), (c.totalBs!=null?c.totalBs:'')
    ];
    csv += fila.map(function(x){ return '"'+String(x).replace(/"/g,'""')+'"'; }).join(',') + '\n';
  });
  const blob = new Blob([csv], {type:'text/csv;charset=utf-8;'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'respaldo_cotizaciones_myriedesign_'+hoyISO()+'.csv';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/* -------------------- RESPALDO COMPLETO (EXPORTAR / IMPORTAR JSON) --------------------
   Exporta ventas (con abonos y fotos), cotizaciones (todas, incluidas convertidas) y config
   preservando IDs y Timestamps de Firestore para poder restaurar sin duplicar registros. */
let respaldoEnProceso = false;
function serializarDocFirestore(val){
  if(val === null || val === undefined) return val;
  if(typeof val.toMillis === 'function') return { __ts__: val.toMillis() };
  if(Array.isArray(val)) return val.map(serializarDocFirestore);
  if(typeof val === 'object'){
    const out = {};
    Object.keys(val).forEach(function(k){ out[k] = serializarDocFirestore(val[k]); });
    return out;
  }
  return val;
}
function deserializarDocFirestore(val){
  if(val === null || val === undefined) return val;
  if(Array.isArray(val)) return val.map(deserializarDocFirestore);
  if(typeof val === 'object'){
    if(typeof val.__ts__ === 'number' && Object.keys(val).length === 1){
      return firebase.firestore.Timestamp.fromMillis(val.__ts__);
    }
    if(typeof val.seconds === 'number' && typeof val.nanoseconds === 'number' && Object.keys(val).length === 2){
      return new firebase.firestore.Timestamp(val.seconds, val.nanoseconds);
    }
    const out = {};
    Object.keys(val).forEach(function(k){ out[k] = deserializarDocFirestore(val[k]); });
    return out;
  }
  return val;
}
function setEstadoRespaldo(texto, ocupado){
  respaldoEnProceso = !!ocupado;
  const est = document.getElementById('respaldo-estado');
  if(est) est.textContent = texto || '';
  const bExp = document.getElementById('respaldo-exportar-btn');
  const bImp = document.getElementById('respaldo-importar-btn');
  if(bExp) bExp.disabled = !!ocupado;
  if(bImp) bImp.disabled = !!ocupado;
}
function exportarRespaldoJSON(){
  if(respaldoEnProceso) return;
  if(!db || !currentUser){ mostrarToast('Iniciá sesión primero.'); return; }
  setEstadoRespaldo('⏳ Preparando respaldo completo...', true);
  Promise.all([
    db.collection('ventas').get(),
    db.collection('cotizaciones').get(),
    db.collection('config').get()
  ]).then(function(snaps){
    function leerColeccion(snap){
      const lista = [];
      snap.forEach(function(doc){
        lista.push(Object.assign({ id: doc.id }, serializarDocFirestore(doc.data())));
      });
      return lista;
    }
    const ventas = leerColeccion(snaps[0]);
    const cotizaciones = leerColeccion(snaps[1]);
    const config = leerColeccion(snaps[2]);
    // Si alguna venta ya tiene las fotos en subcolección, las incluimos en el respaldo JSON.
    const conExternas = ventas.filter(function(v){ return v.fotosExternas && !contarFotosObj(v.fotos); });
    return Promise.all(conExternas.map(function(v){
      return cargarFotosVentaRemoto(v.id).then(function(f){
        if(contarFotosObj(f) > 0) v.fotos = f;
      });
    })).then(function(){
      const respaldo = {
        app: 'Myriedesign - Control de Ventas',
        formato: 1,
        versionApp: 'v1.1',
        exportadoEn: new Date().toISOString(),
        exportadoPor: currentUser.email || '',
        ventas: ventas,
        cotizaciones: cotizaciones,
        config: config
      };
      const json = JSON.stringify(respaldo);
      const blob = new Blob([json], { type: 'application/json;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'respaldo_completo_myriedesign_'+hoyLocalISO()+'.json';
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      URL.revokeObjectURL(url);
      const resumen = ventas.length+' ventas, '+cotizaciones.length+' cotizaciones y '+config.length+' config';
      setEstadoRespaldo('✓ Último respaldo exportado: '+resumen+'.', false);
      mostrarToast('Respaldo completo descargado ✓\n\nIncluye: '+resumen+' (con abonos y fotos).');
    });
  }).catch(function(err){
    setEstadoRespaldo('', false);
    mostrarToast('Error exportando respaldo: '+(err.message || err));
  });
}
function importarRespaldoJSON(inputEl){
  const file = inputEl && inputEl.files && inputEl.files[0];
  if(!file) return;
  const limpiarInput = function(){ if(inputEl) inputEl.value = ''; };
  if(respaldoEnProceso){ limpiarInput(); return; }
  if(!db || !currentUser){ mostrarToast('Iniciá sesión primero.'); limpiarInput(); return; }
  if(!navigator.onLine && !confirm('Estás sin conexión a internet. Se recomienda importar con conexión para evitar problemas de sincronización. ¿Continuar igual?')){
    limpiarInput(); return;
  }
  const reader = new FileReader();
  reader.onerror = function(){ limpiarInput(); mostrarToast('No se pudo leer el archivo seleccionado.'); };
  reader.onload = function(){
    let respaldo;
    try{
      respaldo = JSON.parse(reader.result);
    }catch(e){
      limpiarInput();
      mostrarToast('El archivo no es un JSON válido.');
      return;
    }
    const ventas = Array.isArray(respaldo && respaldo.ventas) ? respaldo.ventas : null;
    const cotizaciones = Array.isArray(respaldo && respaldo.cotizaciones) ? respaldo.cotizaciones : null;
    const config = Array.isArray(respaldo && respaldo.config) ? respaldo.config : [];
    if(!ventas && !cotizaciones){
      limpiarInput();
      mostrarToast('Este archivo no parece un respaldo de Myriedesign (no contiene ventas ni cotizaciones).');
      return;
    }
    const nV = ventas ? ventas.length : 0;
    const nC = cotizaciones ? cotizaciones.length : 0;
    const nCfg = config.length;
    if(nV + nC + nCfg === 0){
      limpiarInput();
      mostrarToast('El archivo de respaldo está vacío.');
      return;
    }
    const fechaExp = respaldo.exportadoEn ? fmtFecha(String(respaldo.exportadoEn).slice(0,10)) : 'fecha desconocida';
    const msgConfirm = 'Este respaldo ('+fechaExp+') contiene:\n' +
      '• '+nV+' ventas\n' +
      '• '+nC+' cotizaciones\n' +
      '• '+nCfg+' configuraciones\n\n' +
      'Se restaurarán usando sus mismos IDs (si un registro ya existe se actualiza con el respaldo; los demás registros actuales NO se borran).\n\n' +
      '¿Querés importar estos datos a Firebase?';
    if(!confirm(msgConfirm)){ limpiarInput(); return; }

    // Armar lista de operaciones y dividir en lotes seguros (máx 100 docs o ~2.5 MB por batch,
    // para respetar el límite de 10 MB por batch de Firestore cuando hay ventas con fotos).
    const ops = [];
    (ventas || []).forEach(function(d){ ops.push({ col:'ventas', doc:d }); });
    (cotizaciones || []).forEach(function(d){ ops.push({ col:'cotizaciones', doc:d }); });
    config.forEach(function(d){ ops.push({ col:'config', doc:d }); });

    const lotes = [];
    let loteActual = [];
    let bytesLote = 0;
    const MAX_DOCS = 100;
    const MAX_BYTES = 2500000;
    ops.forEach(function(op){
      const tam = JSON.stringify(op.doc).length;
      if(loteActual.length > 0 && (loteActual.length >= MAX_DOCS || bytesLote + tam > MAX_BYTES)){
        lotes.push(loteActual);
        loteActual = [];
        bytesLote = 0;
      }
      loteActual.push(op);
      bytesLote += tam;
    });
    if(loteActual.length > 0) lotes.push(loteActual);

    setEstadoRespaldo('⏳ Importando 0/'+lotes.length+' lotes...', true);
    let cadena = Promise.resolve();
    lotes.forEach(function(lote, idx){
      cadena = cadena.then(function(){
        setEstadoRespaldo('⏳ Importando lote '+(idx+1)+' de '+lotes.length+'...', true);
        const batch = db.batch();
        lote.forEach(function(op){
          const copia = Object.assign({}, op.doc);
          const id = copia.id ? String(copia.id) : '';
          delete copia.id;
          const ref = id ? db.collection(op.col).doc(id) : db.collection(op.col).doc();
          if(op.col === 'ventas' && contarFotosObj(copia.fotos) > 0){
            const fotosObj = {
              productoFinal: Array.isArray(copia.fotos.productoFinal) ? copia.fotos.productoFinal : [],
              guiaEnvio: Array.isArray(copia.fotos.guiaEnvio) ? copia.fotos.guiaEnvio : []
            };
            delete copia.fotos;
            copia.fotosExternas = true;
            copia.fotosCount = contarFotosObj(fotosObj);
            copia.fotosProductoCount = fotosObj.productoFinal.length;
            batch.set(ref, deserializarDocFirestore(copia));
            batch.set(ref.collection('fotos').doc('galeria'), fotosObj);
          } else {
            batch.set(ref, deserializarDocFirestore(copia));
          }
        });
        return batch.commit();
      });
    });

    cadena.then(function(){
      borrarCotsCache = null;
      limpiarInput();
      const resumen = nV+' ventas, '+nC+' cotizaciones y '+nCfg+' config';
      setEstadoRespaldo('✓ Respaldo importado: '+resumen+'.', false);
      mostrarToast('¡Importación completada! ✓\n\nSe restauraron: '+resumen+'.');
    }).catch(function(err){
      limpiarInput();
      setEstadoRespaldo('', false);
      mostrarToast('Error importando respaldo: '+(err.message || err));
    });
  };
  reader.readAsText(file);
}

/* Borrar registros viejos por período (en "Más opciones" de Ventas).
   - cotizaciones: TODAS las cotizaciones del período (Negociando y ya Convertidas en venta),
     por su campo "fecha". Se leen aparte porque cotizacionesCache solo tiene las "Cotizado".
   - entregadas: ventas Enviado con saldo $0, por fechaVenta.
   - vendido: ventas que no están entregadas (las del filtro "Vendido"), aunque deban plata;
     la confirmación avisa cuántas deben y cuánto. */
let tipoBorrar = 'cotizaciones';
let borrarCotsCache = null;   // todas las cotizaciones; null = hay que leerlas de Firebase
const BORRAR_TEXTOS = {
  cotizaciones: { nombre:'cotizaciones', explicacion:'Borra todas las cotizaciones del período: las que siguen en Negociando y las que ya se convirtieron en venta (la venta no se toca). Antes se descarga un CSV de respaldo.' },
  entregadas:   { nombre:'ventas entregadas y pagadas', explicacion:'Solo borra las ventas <b>Entregadas y pagadas completas</b> (saldo $0) vendidas en el período. Antes se descarga un CSV de respaldo (no incluye las fotos).' },
  vendido:      { nombre:'ventas sin entregar', explicacion:'Borra las ventas que <b>no se entregaron</b> (Vendido, Fabricación y Listo) del período, <b>aunque deban plata</b>. Usalo para limpiar ventas abandonadas. Antes se descarga un CSV de respaldo con los abonos (no incluye las fotos).' }
};
function elegirTipoBorrar(tipo){
  tipoBorrar = tipo;
  document.querySelectorAll('#borrar-tipos .filtro').forEach(function(b){
    b.classList.toggle('activo', b.dataset.tipo === tipo);
  });
  document.getElementById('borrar-explicacion').innerHTML = BORRAR_TEXTOS[tipo].explicacion;
  if(tipo === 'cotizaciones') borrarCotsCache = null;   // releer por si hubo cambios
  actualizarConteoBorrar();
}
/* "Más viejas de N meses": desde el principio hasta hoy menos N meses. */
function borrarMasViejasDe(meses){
  const d = new Date(hoyISO()+'T00:00:00');
  d.setMonth(d.getMonth()-meses);
  document.getElementById('ventas-borrar-desde').value = '';
  document.getElementById('ventas-borrar-hasta').value = d.toISOString().slice(0,10);
  actualizarConteoBorrar();
}
function enRangoBorrar(fecha, desde, hasta){
  return !!fecha && (!desde || fecha >= desde) && fecha <= hasta;
}
/* Devuelve (en una promesa) la lista de registros a borrar según el tipo y las fechas. */
function registrosABorrar(desde, hasta){
  if(tipoBorrar === 'cotizaciones'){
    const cargar = borrarCotsCache ? Promise.resolve(borrarCotsCache) :
      db.collection('cotizaciones').get().then(function(snap){
        borrarCotsCache = [];
        snap.forEach(function(doc){ borrarCotsCache.push(Object.assign({id:doc.id}, doc.data())); });
        return borrarCotsCache;
      });
    return cargar.then(function(lista){
      return lista.filter(function(c){ return enRangoBorrar(c.fecha, desde, hasta); });
    });
  }
  return Promise.resolve(todasLasVentas.filter(function(v){
    if(!enRangoBorrar(v.fechaVenta, desde, hasta)) return false;
    if(tipoBorrar === 'entregadas') return v.status === 'Enviado' && calcularSaldo(v) <= 0.004;
    return v.status !== 'Enviado';   // vendido
  }));
}
function actualizarConteoBorrar(){
  const desde = document.getElementById('ventas-borrar-desde').value;
  const hasta = document.getElementById('ventas-borrar-hasta').value;
  const conteo = document.getElementById('borrar-conteo');
  const btn = document.getElementById('borrar-btn');
  const nombre = BORRAR_TEXTOS[tipoBorrar].nombre;
  if(!hasta){
    conteo.textContent = 'Elegí un período (o tocá 3 meses / 6 meses / 1 año).';
    btn.textContent = '🗑 Borrar '+nombre;
    return;
  }
  const tipo = tipoBorrar;
  registrosABorrar(desde, hasta).then(function(lista){
    if(tipo !== tipoBorrar) return;   // cambiaron de tipo mientras se leía
    let texto = 'Se van a borrar: '+lista.length+' '+nombre;
    if(tipo === 'vendido'){
      const conDeuda = lista.filter(function(v){ return calcularSaldo(v) > 0.004; });
      if(conDeuda.length){
        const deuda = conDeuda.reduce(function(s,v){ return s + calcularSaldo(v); }, 0);
        texto += ' ('+conDeuda.length+' deben $'+fmtDolar(deuda)+')';
      }
    }
    conteo.textContent = texto;
    btn.textContent = '🗑 Borrar '+lista.length+' '+nombre;
  }).catch(function(err){
    conteo.textContent = 'Error leyendo los registros: '+err.message;
  });
}
function borrarPorPeriodo(){
  const desde = document.getElementById('ventas-borrar-desde').value;
  const hasta = document.getElementById('ventas-borrar-hasta').value;
  if(!hasta){ mostrarToast('Seleccioná al menos la fecha "hasta" (o tocá 3 meses / 6 meses / 1 año).'); return; }
  if(desde && desde > hasta){ mostrarToast('La fecha "desde" no puede ser mayor que "hasta".'); return; }
  const tipo = tipoBorrar;
  const nombre = BORRAR_TEXTOS[tipo].nombre;
  const periodo = desde ? ('del '+fmtFecha(desde)+' al '+fmtFecha(hasta)) : ('hasta el '+fmtFecha(hasta));
  registrosABorrar(desde, hasta).then(function(lista){
    if(lista.length === 0){ mostrarToast('No hay '+nombre+' '+periodo+'.'); return; }
    const cantidad = lista.length;
    let aviso = '';
    if(tipo === 'vendido'){
      const conDeuda = lista.filter(function(v){ return calcularSaldo(v) > 0.004; });
      if(conDeuda.length){
        const deuda = conDeuda.reduce(function(s,v){ return s + calcularSaldo(v); }, 0);
        aviso = '\n\nATENCIÓN: '+conDeuda.length+' de esas ventas tienen saldo pendiente por $'+fmtDolar(deuda)+' en total. Esa deuda se pierde de la app (queda solo en el CSV).';
      }
    }
    if(!confirm('¿Seguro que querés borrar '+cantidad+' '+nombre+' '+periodo+'?'+aviso+'\n\nAntes de borrar se va a descargar un CSV de respaldo. Esta acción no se puede deshacer en Firebase.')) return;
    if(!confirm('Confirmá de nuevo: se van a borrar '+cantidad+' '+nombre+'. ¿Continuar?')) return;
    const coleccion = (tipo === 'cotizaciones') ? 'cotizaciones' : 'ventas';
    if(tipo === 'cotizaciones') descargarRespaldoCotizacionesCSV(lista);
    else descargarRespaldoVentasCSV(lista);
    // Firestore acepta máximo 500 operaciones por batch: se borra por tandas (250 si incluye subcolección de fotos).
    const paso = (coleccion === 'ventas') ? 250 : 500;
    const tandas = [];
    for(let i = 0; i < lista.length; i += paso){
      const batch = db.batch();
      lista.slice(i, i+paso).forEach(function(r){
        const ref = db.collection(coleccion).doc(r.id);
        batch.delete(ref);
        if(coleccion === 'ventas') batch.delete(ref.collection('fotos').doc('galeria'));
      });
      tandas.push(batch.commit());
    }
    return confirmarEscritura(Promise.all(tandas)).then(function(){
      borrarCotsCache = null;
      mostrarToast('Listo. Se descargó un CSV de respaldo (revisá tus descargas) y se borraron '+cantidad+' '+nombre+'.');
      actualizarConteoBorrar();
    });
  }).catch(function(err){
    mostrarToast('Error borrando: '+err.message);
  });
}

/* -------------------- 7) VENTAS: LISTA -------------------- */
let entregasFinDeSemanaRevisadas = false;
function corregirEntregasFinDeSemana(){
  if(entregasFinDeSemanaRevisadas || !currentUser) return;
  const porCorregir = todasLasVentas.filter(function(v){
    if(v.status === 'Enviado' || !v.fechaEntrega) return false;
    return siguienteDiaHabil(v.fechaEntrega) !== v.fechaEntrega;
  });
  if(porCorregir.length === 0){
    entregasFinDeSemanaRevisadas = true;
    return;
  }
  entregasFinDeSemanaRevisadas = true;
  const lote = porCorregir.slice(0, 400);
  const batch = db.batch();
  lote.forEach(function(v){
    batch.update(db.collection('ventas').doc(v.id), {
      fechaEntrega: siguienteDiaHabil(v.fechaEntrega),
      actualizadoPor: currentUser.email,
      actualizadoEn: firebase.firestore.FieldValue.serverTimestamp()
    });
  });
  batch.commit().then(function(){
    mostrarToast('📅 Se ajustaron '+lote.length+' pedido'+(lote.length===1?'':'s')+' con entrega en fin de semana al lunes siguiente.');
  }).catch(function(err){
    entregasFinDeSemanaRevisadas = false;
    console.error('Error ajustando entregas de fin de semana:', err);
  });
}
function cargarVentas(){
  if(unsubVentas){ unsubVentas(); unsubVentas = null; }
  unsubVentas = db.collection('ventas').onSnapshot(function(snap){
    todasLasVentas = [];
    snap.forEach(function(doc){
      const v = Object.assign({id:doc.id}, doc.data());
      todasLasVentas.push(v);
    });
    todasLasVentas.sort(function(a,b){ return (b.fechaVenta||'').localeCompare(a.fechaVenta||''); });
    hoyVentasListas = true;
    renderVentasLista();
    corregirEntregasFinDeSemana();
  }, function(err){
    console.error('No se pudieron cargar las ventas:', err);
    const el = document.getElementById('ventas-list');
    if(el) el.innerHTML = '<div class="empty-state">Error cargando ventas: '+escapeHtml(err.message||String(err))+'</div>';
  });
}
function statusClase(status){ return status === 'Fabricacion' ? 'Fabricacion' : status; }
function statusTexto(status){
  // En la base se siguen guardando "Aprobado" y "Enviado"; solo cambia el texto que se ve.
  const map = { Aprobado:'Vendido', Fabricacion:'Fabricación', Listo:'Listo', Enviado:'Entregado' };
  return map[status] || status;
}
function calcularSaldo(venta){
  const abonado = (venta.abonos||[]).reduce(function(s,a){ return s + Number(a.monto); }, 0);
  return Number(venta.total||0) - abonado;
}
function renderVentasLista(){
  renderHoy();
  renderClientesLista();
}

/* Lista "Clientes" de la pestaña Ventas: junta ventas y cotizaciones pendientes en
   tarjetas cortas con pastillas de color (Vendido / Debe / Negociando / Entregado),
   buscador y filtros que se deslizan de lado. Al tocar una tarjeta abre la ficha. */
let filtroClientes = 'todos';
let clientesFiltrados = [];   // lo que se ve en la lista ahora (para el CSV y la lista de fabricación)
let fechasPorClientes = 'venta';  // Desde/Hasta filtran por 'venta' o por 'entrega'
function elegirFechasPor(por){
  fechasPorClientes = por;
  document.querySelectorAll('#clientes-fechas-por .filtro[data-por]').forEach(function(b){
    b.classList.toggle('activo', b.dataset.por === por);
  });
  renderClientesLista();
}
/* Atajos por fecha de entrega: Atrasadas (hasta ayer), Esta semana (hoy al domingo),
   Próximos 15 días (hoy a hoy+15). */
function atajoEntrega(cual){
  const hoy = hoyLocalISO();
  let desde = '', hasta = '';
  if(cual === 'atrasadas'){ hasta = sumarDias(hoy, -1); }
  else if(cual === 'semana'){
    const dia = new Date(hoy+'T12:00:00').getDay();   // 0 = domingo
    desde = hoy; hasta = sumarDias(hoy, dia === 0 ? 0 : 7 - dia);
  } else { desde = hoy; hasta = sumarDias(hoy, 15); }
  document.getElementById('clientes-desde').value = desde;
  document.getElementById('clientes-hasta').value = hasta;
  elegirFechasPor('entrega');
}
function elegirFiltroClientes(filtro){
  filtroClientes = filtro;
  document.querySelectorAll('#clientes-filtros .filtro').forEach(function(b){
    b.classList.toggle('activo', b.dataset.filtro === filtro);
  });
  renderClientesLista();
}
function limpiarFechasClientes(){
  document.getElementById('clientes-desde').value = '';
  document.getElementById('clientes-hasta').value = '';
  renderClientesLista();
}
function sinAcentos(s){
  return String(s||'').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}
function descripcionPiezas(items){
  return (items||[]).map(function(it){
    const cant = Number(it.cantidad||1);
    const pieza = (cant > 1 ? cant+' ' : '')+(it.cadena || tipoPiezaTexto(it.tipo));
    const resto = camposArray(it).filter(function(c){ return c.indexOf('Pieza: ') !== 0; });
    return pieza + (resto.length ? ' · '+resto.join(' · ') : '');
  }).join(' | ');
}
function fechaCorta(iso){
  const p = (iso||'').split('-');
  return p.length === 3 ? p[2]+'/'+p[1] : '';
}
/* ventaId (opcional): en las tarjetas de venta, WA abre el chat con el resumen de la venta ya escrito. */
function pillWhatsApp(numero, ventaId){
  if(!numero) return '';
  const click = ventaId ? 'event.stopPropagation();event.preventDefault();waResumenVenta(\''+ventaId+'\')' : 'event.stopPropagation()';
  return '<a class="pill wa" href="'+linkWhatsApp(numero, '')+'" target="_blank" onclick="'+click+'">WA</a>';
}
/* Buscador de Ventas.
   - Busca por INICIO de palabra: "ana" encuentra Ana, Anabel, Anais, pero no Ivana ni
     "Cadena italiana". Con varias palabras, todas tienen que aparecer. Los números
     (teléfono) se buscan en cualquier parte del número.
   - Mientras hay algo escrito busca en TODAS las ventas y cotizaciones, sin importar el
     filtro de estado ni las fechas; al borrar la búsqueda vuelve el filtro.
   - Cada tarjeta muestra por qué salió (ej. "🔎 Nombre: Ana") y primero van las que
     coinciden por el nombre grabado de la pieza. */
function camposBusqueda(r){
  const campos = [
    { etiqueta:'Cliente', texto:r.nombre, prioridad:1 },
    { etiqueta:'Teléfono', texto:r.celular, prioridad:3 }
  ];
  (r.items||[]).forEach(function(it){
    campos.push({ etiqueta:'Nombre', texto:it.nombre, prioridad:0 });
    campos.push({ etiqueta:'Nombre adic.', texto:it.nombreAdicional, prioridad:0 });
    campos.push({ etiqueta:'Frente', texto:it.caraFrontal, prioridad:0 });
    campos.push({ etiqueta:'Atrás', texto:it.caraPosterior, prioridad:0 });
    campos.push({ etiqueta:'Pieza', texto:it.cadena, prioridad:2 });
    campos.push({ etiqueta:'Dijes', texto:it.dijes, prioridad:2 });
    campos.push({ etiqueta:'Tipo', texto:it.tipoBisuteria || it.tipoMedalla, prioridad:2 });
  });
  return campos.filter(function(c){ return c.texto; });
}
function terminoEnTexto(termino, texto){
  if(/^\d+$/.test(termino)) return String(texto).replace(/\D/g,'').indexOf(termino) !== -1;
  return sinAcentos(texto).split(/[^a-z0-9ñ]+/).some(function(palabra){ return palabra.indexOf(termino) === 0; });
}
/* Devuelve null si no coincide, o { prioridad, motivo } con el mejor campo que coincidió. */
function coincidenciaBusqueda(r, terminos){
  const campos = camposBusqueda(r);
  const todos = terminos.every(function(t){ return campos.some(function(c){ return terminoEnTexto(t, c.texto); }); });
  if(!todos) return null;
  let mejor = null;
  campos.forEach(function(c){
    if(terminos.some(function(t){ return terminoEnTexto(t, c.texto); }) && (!mejor || c.prioridad < mejor.prioridad)) mejor = c;
  });
  return { prioridad: mejor.prioridad, motivo: mejor.etiqueta+': '+mejor.texto };
}
/* Buscador de Hoy: misma forma de buscar que Ventas, en todas las ventas y cotizaciones.
   Mientras hay algo escrito esconde Escribir hoy / Deben / Entregas y muestra los
   resultados; tocar uno abre la ficha de Hoy. */
function renderBusquedaHoy(){
  const input = document.getElementById('hoy-buscar');
  if(!input) return;
  const texto = input.value.trim();
  const terminos = sinAcentos(texto).split(/[^a-z0-9ñ]+/).filter(Boolean);
  const buscando = terminos.length > 0;
  document.getElementById('hoy-secciones').classList.toggle('hidden', buscando);
  document.getElementById('hoy-resultados-card').classList.toggle('hidden', !buscando);
  if(!buscando) return;
  const lista = [];
  cotizacionesCache.forEach(function(c){ lista.push(registroDeCot(c)); });
  todasLasVentas.forEach(function(v){ lista.push(registroDeVenta(v)); });
  const encontrados = lista.filter(function(r){
    r.coincidencia = coincidenciaBusqueda(r, terminos);
    return !!r.coincidencia;
  });
  encontrados.sort(function(a,b){ return (a.coincidencia.prioridad - b.coincidencia.prioridad) || b.fecha.localeCompare(a.fecha); });
  document.getElementById('hoy-resultados-contador').textContent =
    '🔎 '+encontrados.length+' resultado'+(encontrados.length === 1 ? '' : 's')+' · borrá la búsqueda para volver a Hoy';
  document.getElementById('hoy-resultados').innerHTML = encontrados.length
    ? encontrados.map(function(r){
        return tarjetaCliente(r, '<span class="pill info">🔎 '+escapeHtml(r.coincidencia.motivo)+'</span>');
      }).join('')
    : '<div class="empty-state">No se encontró "'+escapeHtml(texto)+'".</div>';
  precargarFotosBusqueda(encontrados);
}
function renderClientesLista(){
  const el = document.getElementById('ventas-list');
  if(!el) return;
  const textoBusqueda = document.getElementById('clientes-buscar').value.trim();
  const terminos = sinAcentos(textoBusqueda).split(/[^a-z0-9ñ]+/).filter(Boolean);
  const buscando = terminos.length > 0;
  const registros = [];
  if(buscando || filtroClientes === 'todos' || filtroClientes === 'negociando'){
    cotizacionesCache.forEach(function(c){ registros.push(registroDeCot(c)); });
  }
  if(buscando || filtroClientes !== 'negociando'){
    todasLasVentas.forEach(function(v){
      if(!buscando){
        if(filtroClientes === 'deben' && !(calcularSaldo(v) > 0.004)) return;
        if(filtroClientes === 'vendido' && v.status === 'Enviado') return;
        if(filtroClientes === 'entregado' && v.status !== 'Enviado') return;
        if(filtroClientes === 'fabricacion' && v.status !== 'Fabricacion') return;
        if(filtroClientes === 'listo' && v.status !== 'Listo') return;
      }
      registros.push(registroDeVenta(v));
    });
  }
  // Rango de fechas: por fecha de venta (o de cotización en las Negociando), o por fecha
  // de entrega. Por entrega se ordena de la más antigua a la más reciente. Buscando, no aplica.
  const desde = buscando ? '' : document.getElementById('clientes-desde').value;
  const hasta = buscando ? '' : document.getElementById('clientes-hasta').value;
  const porEntrega = fechasPorClientes === 'entrega';
  const fechaDe = function(r){ return porEntrega ? (r.fechaEntrega || '') : r.fecha; };
  const filtrados = registros.filter(function(r){
    if(desde && (!fechaDe(r) || fechaDe(r) < desde)) return false;
    if(hasta && (!fechaDe(r) || fechaDe(r) > hasta)) return false;
    if(!buscando) return true;
    r.coincidencia = coincidenciaBusqueda(r, terminos);
    return !!r.coincidencia;
  });
  if(buscando){
    filtrados.sort(function(a,b){ return (a.coincidencia.prioridad - b.coincidencia.prioridad) || b.fecha.localeCompare(a.fecha); });
  } else if(porEntrega){
    filtrados.sort(function(a,b){ return (a.fechaEntrega||'9999').localeCompare(b.fechaEntrega||'9999'); });
  } else {
    filtrados.sort(function(a,b){ return b.fecha.localeCompare(a.fecha); });
  }
  clientesFiltrados = filtrados;
  document.getElementById('clientes-contador').textContent = buscando
    ? '🔎 '+filtrados.length+' resultado'+(filtrados.length === 1 ? '' : 's')+' en todo · borrá la búsqueda para volver al filtro'
    : filtrados.length+' registro'+(filtrados.length === 1 ? '' : 's');
  document.getElementById('clientes-fabricacion-acciones').classList.toggle('hidden', buscando || filtroClientes !== 'fabricacion');
  if(filtrados.length === 0){
    el.innerHTML = '<div class="empty-state">'+(buscando ? 'No se encontró "'+escapeHtml(textoBusqueda)+'".' : 'No hay registros con ese filtro.')+'</div>';
    return;
  }
  // En Ventas la tarjeta abre el formulario de venta: la cotización ya prellenada
  // para convertirla, o la venta para editarla (la ficha de seguimiento es solo de Hoy).
  el.innerHTML = filtrados.map(function(r){
    // Cotización: tocar la tarjeta la abre para editar en Cotizar; "Crear Venta" la convierte.
    const accion = r.tipo === 'cot' ? 'irAEditarCotizacion(\''+r.id+'\')' : 'abrirFormVenta(\''+r.id+'\')';
    const derecha = r.tipo === 'cot'
      ? '<button type="button" class="pill naranja pill-accion" onclick="event.stopPropagation();convertirEnVenta(\''+r.id+'\')">Crear Venta</button>'
      : '';
    // Por fecha de entrega, cada venta sin entregar muestra su entrega (o el atraso).
    let extra = (!buscando && porEntrega && r.tipo === 'venta' && r.status !== 'Enviado' && r.fechaEntrega)
      ? pillAtraso(r.fechaEntrega, 'Entrega hoy') : '';
    if(buscando) extra += '<span class="pill info">🔎 '+escapeHtml(r.coincidencia.motivo)+'</span>';
    // Listo y debe: aviso de pieza lista con la diferencia, directo desde la tarjeta.
    if(r.tipo === 'venta' && r.status === 'Listo' && r.saldo > 0.004){
      extra += '<span class="pill listo" style="cursor:pointer" onclick="event.stopPropagation();avisarListo(\''+r.id+'\')">💬 Avisar listo</span>';
    }
    return tarjetaCliente(r, extra, accion, derecha);
  }).join('');
  if(buscando) precargarFotosBusqueda(filtrados);
}
/* Número para WhatsApp de una cotización: el campo Celular, o (cotizaciones viejas) la referencia. */
function celularCot(c){
  return String(c.celular||'').trim() || c.referencia || '';
}
function registroDeCot(c){
  return { tipo:'cot', id:c.id, nombre:c.referencia || '(sin referencia)', total:c.total,
    fecha:c.fecha || '', items:c.items, celular:celularCot(c), saldo:0, status:'Cotizado' };
}
function registroDeVenta(v){
  const nFotos = v.fotosExternas ? Number(v.fotosCount || 0) : contarFotosObj(v.fotos);
  return { tipo:'venta', id:v.id, nombre:v.nombre || '(sin nombre)', total:v.total,
    fecha:v.fechaVenta || '', fechaEntrega:v.fechaEntrega || '', items:v.items, celular:v.celular, saldo:calcularSaldo(v), status:v.status, nFotos: nFotos };
}
/* Tarjeta corta de cliente (usada en Ventas y en Hoy). pillsExtra va antes de WA
   (ej. "Atrasado 2 días" en los seguimientos). accion: JS al tocarla (por defecto, la ficha de Hoy).
   derecha: botón que va a la derecha de las pastillas, debajo de la fecha (ej. "Crear Venta"). */
function tarjetaCliente(r, pillsExtra, accion, derecha){
  let pills = '';
  if(r.tipo === 'cot'){
    pills += '<span class="pill negociando">Negociando</span>';
  } else {
    // Una sola pastilla con el status actual: Vendido, Fabricación, Listo o Entregado.
    if(r.status === 'Enviado') pills += '<span class="pill entregado">Entregado</span>';
    else if(r.status === 'Fabricacion') pills += '<span class="pill fabricacion">Fabricación</span>';
    else if(r.status === 'Listo') pills += '<span class="pill listo">Listo</span>';
    else pills += '<span class="pill vendido">Vendido</span>';
    if(r.saldo > 0.004) pills += '<span class="pill debe">Debe $'+r.saldo.toFixed(2)+'</span>';
    if(r.nFotos > 0) pills += '<span class="pill info">📷 '+r.nFotos+'</span>';
  }
  pills += (pillsExtra || '') + pillWhatsApp(numeroWhatsApp(r.celular), r.tipo === 'venta' ? r.id : '');
  return '<div class="cli-card" onclick="'+(accion || 'abrirFichaHoy(\''+r.tipo+'\',\''+r.id+'\')')+'">'+
    '<div class="fila"><span class="nombre">'+escapeHtml(r.nombre)+'</span><span class="monto">$'+Number(r.total||0).toFixed(2)+'</span></div>'+
    '<div class="fila"><span class="desc">'+escapeHtml(descripcionPiezas(r.items))+'</span><span class="fecha">'+fechaCorta(r.fecha)+'</span></div>'+
    '<div class="pills">'+pills+(derecha ? '<span class="pills-derecha">'+derecha+'</span>' : '')+'</div>'+
    '</div>';
}

/* -------------------- 8) VENTAS: FORMULARIO / MODAL -------------------- */
function hoyISO(){ return hoyLocalISO(); }
function sumarDias(fechaISO, dias){
  const d = new Date(fechaISO+'T12:00:00');
  d.setDate(d.getDate()+dias);
  const y = d.getFullYear();
  const m = String(d.getMonth()+1).padStart(2,'0');
  const day = String(d.getDate()).padStart(2,'0');
  return y+'-'+m+'-'+day;
}
function siguienteDiaHabil(fechaISO){
  if(!fechaISO) return '';
  const d = new Date(fechaISO+'T12:00:00');
  if(isNaN(d.getTime())) return fechaISO;
  const dia = d.getDay(); // 0 = domingo, 6 = sábado
  if(dia === 6) return sumarDias(fechaISO, 2);
  if(dia === 0) return sumarDias(fechaISO, 1);
  return fechaISO;
}
function fmtFecha(iso){
  if(!iso) return '-';
  const p = iso.split('-');
  return p.length===3 ? p[2]+'/'+p[1]+'/'+p[0] : iso;
}

function abrirFormVenta(id, cotizacionPrellenada){
  ventaActualId = id;
  ventaItems = [];
  ventaAbonos = [];
  ventaFotos = { productoFinal: [], guiaEnvio: [] };
  cargandoFotosVenta = false;
  document.getElementById('v-btn-eliminar').classList.toggle('hidden', !id);

  if(id){
    const v = todasLasVentas.find(function(x){ return x.id === id; });
    if(!v) return;
    document.getElementById('modal-venta-titulo').textContent = 'Editar venta';
    document.getElementById('v-nombre').value = v.nombre || '';
    document.getElementById('v-id').value = v.cedula || '';
    document.getElementById('v-celular').value = v.celular || '';
    document.getElementById('v-empresa-envio').value = v.empresaEnvio || '';
    document.getElementById('v-direccion-envio').value = v.direccionEnvio || '';
    document.getElementById('v-fecha-venta').value = v.fechaVenta || hoyISO();
    document.getElementById('v-fecha-entrega').value = v.fechaEntrega || '';
    document.getElementById('v-status').value = v.status || 'Aprobado';
    document.getElementById('v-fecha-envio').value = v.fechaEnvio || '';
    document.getElementById('v-total-bs').value = (v.totalBs !== undefined && v.totalBs !== null) ? v.totalBs : '';
    ventaItems = JSON.parse(JSON.stringify(v.items || []));
    ventaAbonos = JSON.parse(JSON.stringify(v.abonos || []));
    if(v.fotosExternas){
      if(fotosCachePorVenta[id]){
        ventaFotos = JSON.parse(JSON.stringify(fotosCachePorVenta[id]));
      } else {
        cargandoFotosVenta = true;
        ventaFotos = { productoFinal: [], guiaEnvio: [] };
        cargarFotosVentaRemoto(id).then(function(f){
          if(ventaActualId === id){
            cargandoFotosVenta = false;
            ventaFotos = JSON.parse(JSON.stringify(f));
            renderFotosVenta();
            if(!document.getElementById('modal-resumen').classList.contains('hidden')) renderGaleriaFotos();
          }
        });
      }
    } else {
      ventaFotos = JSON.parse(JSON.stringify(v.fotos || { productoFinal: [], guiaEnvio: [] }));
    }
    cotizacionOrigenId = null;
  } else {
    document.getElementById('modal-venta-titulo').textContent = 'Nueva venta';
    document.getElementById('v-nombre').value = '';
    document.getElementById('v-id').value = '';
    document.getElementById('v-celular').value = '';
    document.getElementById('v-empresa-envio').value = '';
    document.getElementById('v-direccion-envio').value = '';
    const fv = hoyISO();
    document.getElementById('v-fecha-venta').value = fv;
    const entregaInicial = (cotizacionPrellenada && cotizacionPrellenada.fechaEntrega && cotizacionPrellenada.fechaEntrega >= fv)
      ? siguienteDiaHabil(cotizacionPrellenada.fechaEntrega)
      : siguienteDiaHabil(sumarDias(fv, 15));
    document.getElementById('v-fecha-entrega').value = entregaInicial;
    document.getElementById('v-status').value = 'Aprobado';
    document.getElementById('v-fecha-envio').value = '';
    document.getElementById('v-total-bs').value = '';
    if(cotizacionPrellenada){
      // Todas las piezas de la cotización pasan directo a la lista de la venta.
      ventaItems = JSON.parse(JSON.stringify(cotizacionPrellenada.items || []));
      // El celular de la cotización va a Celular. La referencia va a Nombre, salvo que
      // sea un número (cotizaciones viejas sin celular): entonces va a Celular.
      const ref = cotizacionPrellenada.referencia || '';
      if(cotizacionPrellenada.celular){
        document.getElementById('v-celular').value = cotizacionPrellenada.celular;
        if(!numeroWhatsApp(ref)) document.getElementById('v-nombre').value = ref;
      } else {
        document.getElementById(numeroWhatsApp(ref) ? 'v-celular' : 'v-nombre').value = ref;
      }
      // El cliente paga hoy: el abono y el Total Bs. van con la fecha y la tasa de HOY,
      // aunque la cotización sea de otro día (los dólares no cambian). Sin tasa del día
      // cargada se usa la de la cotización.
      const tasaHoy = tasaBcvDia || cotizacionPrellenada.tasaBcv || 0;
      if(tasaHoy){
        document.getElementById('v-total-bs').value = (Number(cotizacionPrellenada.total||0)*tasaHoy).toFixed(2);
      } else if(cotizacionPrellenada.totalBs !== undefined && cotizacionPrellenada.totalBs !== null){
        document.getElementById('v-total-bs').value = cotizacionPrellenada.totalBs;
      }
      if(cotizacionPrellenada.abonar > 0){
        ventaAbonos.push({
          fecha: fv,
          tasaBcv: tasaHoy,
          monto: cotizacionPrellenada.abonar,
          montoBs: tasaHoy ? cotizacionPrellenada.abonar*tasaHoy : (cotizacionPrellenada.abonarBs || 0)
        });
      }
    }
  }
  // limpiar el formulario de "agregar pieza" y la selección de tipografía
  limpiarCamposPiezaVenta();
  piezaEditando = null;
  // Solo se bloquean los abonos de una venta ya guardada. Al convertir una cotización
  // (venta nueva), el abono que trae se puede quitar y cargar de nuevo con otro monto.
  abonosRegistrados = id ? ventaAbonos.length : 0;
  // Sin piezas, el formulario arranca abierto; con piezas, escondido detrás de "+ Agregar otra pieza".
  mostrarFormPiezaVenta(ventaItems.length === 0);
  document.getElementById('ab-tasa').value = tasaBcvDia || '';
  document.getElementById('ab-monto').value = '';
  document.getElementById('ab-monto-bs').value = '0.00';
  document.getElementById('v-foto-producto-file').value = '';
  document.getElementById('v-foto-guia-file').value = '';
  document.getElementById('ab-fecha').value = '';
  mostrarFormAbono(false);
  // Venta nueva (o convertida): Cliente abierto porque es lo que falta llenar, y Piezas
  // si todavía no tiene. Venta existente: todo cerrado, solo se ve el resumen.
  // El status solo se puede cambiar en una venta ya creada; una nueva arranca en Vendido.
  document.getElementById('v-status-pills').classList.toggle('hidden', !id);
  document.getElementById('v-sec-cliente').open = !id;
  document.getElementById('v-sec-piezas').open = !id && ventaItems.length === 0;
  ['v-sec-pagos','v-sec-envio','v-sec-fotos'].forEach(function(s){ document.getElementById(s).open = false; });
  onStatusChange();
  renderItemsVenta();
  renderAbonosVenta();
  renderFotosVenta();
  actualizarResumenesVenta();
  document.getElementById('modal-venta').classList.remove('hidden');
  document.querySelector('#modal-venta .modal-box').scrollTop = 0;
}
function cerrarModalVenta(){
  document.getElementById('modal-venta').classList.add('hidden');
  cotizacionOrigenId = null;
}
function onFechaVentaChange(){
  // Si el usuario cambia la fecha de venta, recalculamos como fecha venta + 15 días,
  // ajustado al siguiente día hábil si cae en fin de semana.
  const fv = document.getElementById('v-fecha-venta').value;
  if(fv) document.getElementById('v-fecha-entrega').value = siguienteDiaHabil(sumarDias(fv, 15));
}
function onFechaEntregaChange(){
  const input = document.getElementById('v-fecha-entrega');
  const val = input.value;
  if(!val) return;
  const ajustada = siguienteDiaHabil(val);
  if(ajustada !== val){
    input.value = ajustada;
    mostrarToast('La fecha caía en fin de semana; se ajustó al lunes '+fmtFecha(ajustada)+'.');
    actualizarResumenesVenta();
  }
}
const STATUS_COLORES = { Aprobado:'#F9A8D4', Fabricacion:'#C084FC', Listo:'#A855F7', Enviado:'#FFFFFF' };
function onStatusChange(){
  const sel = document.getElementById('v-status');
  const st = sel.value;
  sel.style.color = STATUS_COLORES[st] || '';
  document.getElementById('v-fecha-envio-wrap').classList.toggle('hidden', st !== 'Enviado');
  document.querySelectorAll('#modal-venta .st-pill').forEach(function(b){
    b.classList.toggle('activo', b.dataset.st === st);
  });
  actualizarBloqueoVenta();
  actualizarResumenesVenta();
}
function elegirStatusVenta(st){
  document.getElementById('v-status').value = st;
  onStatusChange();
}
function mostrarFormAbono(abierto){
  document.getElementById('v-abono-form').classList.toggle('hidden', !abierto);
  document.getElementById('v-btn-registrar-pago').classList.toggle('hidden', abierto);
  if(abierto){
    if(!document.getElementById('ab-fecha').value) document.getElementById('ab-fecha').value = hoyISO();
    document.getElementById('ab-monto').focus();
  }
}
/* Resumen de arriba y líneas de cada sección cerrada; se refresca con cada cambio del formulario. */
function actualizarResumenesVenta(){
  const val = function(id){ return document.getElementById(id).value.trim(); };
  const total = totalPiezasVenta();
  const abonado = ventaAbonos.reduce(function(s,a){ return s + Number(a.monto||0); }, 0);
  const saldo = total - abonado;
  const piezas = ventaItems.length + ((piezaEditando !== null && piezaEditandoCopia) ? 1 : 0);
  const fotos = (ventaFotos.productoFinal||[]).length + (ventaFotos.guiaEnvio||[]).length;

  document.getElementById('v-res-nombre').textContent = val('v-nombre') || '(sin nombre)';
  document.getElementById('v-res-contacto').textContent = [val('v-celular'), val('v-id')].filter(Boolean).join(' · ');
  document.getElementById('v-res-total').textContent = '$'+total.toFixed(2);
  document.getElementById('v-res-abonado').textContent = '$'+abonado.toFixed(2);
  const debe = saldo > 0.004;
  document.getElementById('v-res-saldo-wrap').innerHTML = debe
    ? 'Debe <b style="color:var(--danger)">$'+saldo.toFixed(2)+'</b>'
    : '<b style="color:var(--success)">Pagado</b>';

  document.getElementById('v-sum-cliente').textContent = [val('v-nombre'), val('v-id'), val('v-celular')].filter(Boolean).join(' · ') || 'Falta completar';
  document.getElementById('v-sum-piezas').textContent = piezas
    ? piezas+' pieza'+(piezas===1?'':'s')+' · '+descripcionPiezas(ventaItems)
    : 'Sin piezas';
  document.getElementById('v-sum-pagos').textContent = ventaAbonos.length+' abono'+(ventaAbonos.length===1?'':'s')+' · '+(debe ? 'debe $'+saldo.toFixed(2) : 'pagado');
  document.getElementById('v-sum-envio').textContent = [val('v-empresa-envio'), val('v-fecha-entrega') ? 'entrega aprox. '+fmtFecha(val('v-fecha-entrega')) : ''].filter(Boolean).join(' · ') || 'Sin datos de envío';
  document.getElementById('v-sum-fotos').textContent = cargandoFotosVenta
    ? '⏳ Cargando fotos...'
    : fotos+' foto'+(fotos===1?'':'s');
  // Botones para avisar al cliente que su pedido está listo.
  const listo = document.getElementById('v-status').value === 'Listo';
  document.getElementById('v-listo-acciones').classList.toggle('hidden', !listo);
  document.getElementById('v-listo-fotos').classList.toggle('hidden', fotosDataUrl(ventaFotos.productoFinal).length === 0);
}

/* -------------------- AVISO "PEDIDO LISTO" -------------------- */
/* fuente: 'modal' = la venta abierta en el formulario (con lo que haya sin guardar),
   o el id de una venta guardada (ficha de Hoy). */
function datosAvisoListo(fuente){
  if(fuente === 'modal'){
    const abonado = ventaAbonos.reduce(function(s,a){ return s + Number(a.monto||0); }, 0);
    return {
      nombre: document.getElementById('v-nombre').value.trim(),
      celular: document.getElementById('v-celular').value.trim(),
      items: ventaItems,
      saldo: totalPiezasVenta() - abonado,
      fotos: ventaFotos.productoFinal
    };
  }
  const v = todasLasVentas.find(function(x){ return x.id === fuente; });
  if(!v) return null;
  return { nombre: String(v.nombre||'').trim(), celular: v.celular, items: v.items,
    saldo: calcularSaldo(v), fotos: (v.fotos && v.fotos.productoFinal) || [] };
}
// Solo las fotos guardadas dentro de la venta (las viejas que eran links no se pueden adjuntar).
function fotosDataUrl(lista){
  return (lista||[]).filter(function(f){ return f && typeof f === 'object' && f.data; }).map(function(f){ return f.data; });
}
function mensajePedidoListo(d){
  let msg = saludoSegunHora()+(d.nombre ? ', Sr./Sra. '+d.nombre : '')+'. Le escribimos de Myriedesign.\n\n'+
    '¡Su pieza está lista! ✨ Le anexamos una foto; esperamos que sea de su agrado.\n\n'+
    'Pedido: '+productosCortos(d.items)+'\n\n';
  if(d.saldo > 0.004){
    // Bs. con la tasa BCV del momento en que se genera el mensaje (sin tasa cargada, solo $).
    msg += 'Tiene una diferencia pendiente de *$'+d.saldo.toFixed(2)+'*'+
      (tasaBcvDia ? ' (*Bs. '+fmtBs(d.saldo*tasaBcvDia)+'*)' : '')+' para poder enviársela.\n\n';
    msg += PAGO_INFO.metodo+'\n'+PAGO_INFO.banco+'\nC.I. '+PAGO_INFO.ci+'\n'+PAGO_INFO.telefono+'\n\n';
    if(tasaBcvDia) msg += 'Monto en bolívares válido hasta las 5:00 pm del día de hoy.\n\n';
  } else {
    msg += 'Su pedido ya se encuentra pagado en su totalidad.\n\n';
  }
  return msg + '¡Muchas gracias por su compra!';
}
function avisarListo(fuente){
  const d = datosAvisoListo(fuente);
  if(!d) return;
  window.open(linkWhatsApp(numeroWhatsApp(d.celular), mensajePedidoListo(d).normalize('NFC')), '_blank');
}
function archivosFotosListo(d){
  const base = 'pedido_'+(d.nombre || 'cliente').replace(/[^\wáéíóúñÁÉÍÓÚÑ]+/g,'_');
  return Promise.all(fotosDataUrl(d.fotos).map(function(src, i){
    return fetch(src).then(function(r){ return r.blob(); }).then(function(blob){
      const ext = (blob.type.split('/')[1] || 'jpg').replace('jpeg','jpg');
      return new File([blob], base+'_'+(i+1)+'.'+ext, { type: blob.type || 'image/jpeg' });
    });
  }));
}
/* Menú de compartir del celular con las fotos y el mensaje juntos (hay que elegir el contacto). */
function compartirListo(fuente){
  const d = datosAvisoListo(fuente);
  if(!d) return;
  const v = (fuente !== 'modal') ? todasLasVentas.find(function(x){ return x.id === fuente; }) : null;
  const obtenerFotos = (v && v.fotosExternas && (!d.fotos || !d.fotos.length))
    ? cargarFotosVentaRemoto(v.id).then(function(f){ d.fotos = f.productoFinal || []; return d; })
    : Promise.resolve(d);
  obtenerFotos.then(function(datos){ return archivosFotosListo(datos); }).then(function(files){
    if(!files.length){ mostrarToast('Esta venta no tiene fotos de producto terminado.'); return; }
    if(!navigator.canShare || !navigator.canShare({ files: files })){
      mostrarToast('Este navegador no permite compartir fotos. Usá "Avisar que está listo" y adjuntá la foto en el chat.');
      return;
    }
    return navigator.share({ files: files, text: mensajePedidoListo(d).normalize('NFC') });
  }).catch(function(err){
    if(err && err.name === 'AbortError') return;   // cerraron el menú de compartir
    mostrarToast('No se pudo compartir: '+err.message);
  });
}
function copiarNumeroVenta(boton){
  const numero = numeroWhatsApp(document.getElementById('v-celular').value);
  if(!numero){ mostrarToast('Esta venta no tiene un celular válido.'); return; }
  copiarNumeroHoy(numero, boton);
  setTimeout(function(){ boton.textContent = '📋 Copiar número del cliente'; }, 2000);
}
/* Una venta con status "Enviado" queda bloqueada: ya se despachó, no debería modificarse.
   Se deja siempre habilitado el Status (por si fue un error y hay que revertirlo), Guardar
   y Eliminar. Es reactivo: si cambian el status y ya no es "Enviado", se desbloquea al toque. */
function actualizarBloqueoVenta(){
  const bloqueada = (document.getElementById('v-status').value === 'Enviado');
  const modalBox = document.querySelector('#modal-venta .modal-box');
  if(modalBox) modalBox.classList.toggle('venta-bloqueada', bloqueada);
  document.getElementById('v-bloqueo-aviso').classList.toggle('hidden', !bloqueada);
  [
    'v-nombre','v-id','v-celular','v-empresa-envio','v-direccion-envio',
    'v-item-cadena','v-item-tipo-personalizado','v-item-tipo-grabado','v-item-tipo-bisuteria',
    'v-item-nombre','v-item-nombre-adic','v-item-dijes',
    'v-item-tipo-medalla','v-item-cara-frontal','v-item-cara-posterior',
    'v-item-bisuteria-tipo',
    'v-item-cantidad','v-item-precio','v-item-notas','v-btn-agregar-pieza','v-btn-abrir-form-pieza',
    'v-total-bs','v-fecha-venta','v-fecha-entrega','v-fecha-envio',
    'ab-fecha','ab-tasa','ab-monto','v-btn-agregar-abono','v-btn-registrar-pago',
    'v-foto-producto-file','v-btn-agregar-foto-producto',
    'v-foto-guia-file','v-btn-agregar-foto-guia'
  ].forEach(function(id){
    const el = document.getElementById(id);
    if(el) el.disabled = bloqueada;
  });
}

function limpiarCamposPiezaVenta(){
  ['v-item-cadena','v-item-nombre','v-item-nombre-adic','v-item-dijes','v-item-tipo-medalla','v-item-cara-frontal','v-item-cara-posterior','v-item-bisuteria-tipo','v-item-notas'].forEach(function(id){
    document.getElementById(id).value = '';
  });
  document.getElementById('v-item-cantidad').value = 1;
  document.getElementById('v-item-precio').value = '';
  ['vNombre','vAdic','vFrontal','vPosterior'].forEach(function(k){ fuentesSel[k] = ''; });
  ['v-item-font-grid-nombre','v-item-font-grid-adic','v-item-font-grid-frontal','v-item-font-grid-posterior'].forEach(limpiarSeleccionFuente);
  actualizarMuestraGrid('v-item-nombre','v-item-font-grid-nombre');
  actualizarMuestraGrid('v-item-nombre-adic','v-item-font-grid-adic');
  actualizarMuestraGrid('v-item-cara-frontal','v-item-font-grid-frontal');
  actualizarMuestraGrid('v-item-cara-posterior','v-item-font-grid-posterior');
}
function agregarItemVenta(){
  const tipo = tipoPiezaActual['v-item'];
  const item = {
    tipo: tipo,
    cadena: document.getElementById('v-item-cadena').value.trim(),
    nombre:'', nombreAdicional:'', dijes:'', tipografiaNombre:'', tipografiaAdicional:'',
    tipoMedalla:'', caraFrontal:'', caraPosterior:'', tipografiaFrontal:'', tipografiaPosterior:'',
    tipoBisuteria:'',
    notas: document.getElementById('v-item-notas').value.trim(),
    cantidad: parseInt(document.getElementById('v-item-cantidad').value) || 1,
    precio: parseFloat(document.getElementById('v-item-precio').value) || 0
  };
  if(tipo === 'personalizado'){
    item.nombre = document.getElementById('v-item-nombre').value.trim();
    if(!item.nombre){ mostrarToast('El nombre a grabar es obligatorio.'); return; }
    item.nombreAdicional = document.getElementById('v-item-nombre-adic').value.trim();
    item.dijes = document.getElementById('v-item-dijes').value.trim();
    item.tipografiaNombre = fuentesSel.vNombre || '';
    item.tipografiaAdicional = item.nombreAdicional ? (fuentesSel.vAdic || '') : '';
  } else if(tipo === 'bisuteria'){
    item.tipoBisuteria = document.getElementById('v-item-bisuteria-tipo').value.trim();
  } else {
    item.tipoMedalla = document.getElementById('v-item-tipo-medalla').value.trim();
    item.caraFrontal = document.getElementById('v-item-cara-frontal').value.trim();
    item.caraPosterior = document.getElementById('v-item-cara-posterior').value.trim();
    item.tipografiaFrontal = fuentesSel.vFrontal || '';
    item.tipografiaPosterior = fuentesSel.vPosterior || '';
  }
  if(piezaEditando !== null){
    ventaItems.splice(piezaEditando, 0, item);   // vuelve a su lugar, ya editada
  } else {
    ventaItems.push(item);
  }
  piezaEditando = null;
  piezaEditandoCopia = null;
  limpiarCamposPiezaVenta();
  mostrarFormPiezaVenta(false);
  renderItemsVenta();
}
function quitarItemVenta(idx){ ventaItems.splice(idx,1); renderItemsVenta(); if(!ventaItems.length) mostrarFormPiezaVenta(true); }

/* Formulario de pieza de la venta: se muestra solo al agregar o editar una pieza. */
let piezaEditando = null;      // índice original de la pieza en edición (null = pieza nueva)
let piezaEditandoCopia = null; // copia para restaurarla si se cancela la edición
function mostrarFormPiezaVenta(abierto){
  document.getElementById('v-pieza-form').classList.toggle('hidden', !abierto);
  document.getElementById('v-btn-abrir-form-pieza').classList.toggle('hidden', abierto);
  document.getElementById('v-pieza-form-titulo').textContent = piezaEditando !== null ? 'Editando pieza '+(piezaEditando+1) : 'Nueva pieza';
  document.getElementById('v-btn-agregar-pieza').textContent = piezaEditando !== null ? '✓ Guardar cambios de la pieza' : '+ Agregar pieza';
  // Sin piezas en la venta no hay nada que cancelar: el formulario queda abierto.
  document.getElementById('v-btn-cancelar-pieza').classList.toggle('hidden', ventaItems.length === 0 && piezaEditando === null);
}
function abrirFormPiezaVenta(){
  if(piezaEditando !== null) cancelarFormPiezaVenta();
  limpiarCamposPiezaVenta();
  elegirTipoPieza('v-item', 'personalizado');
  mostrarFormPiezaVenta(true);
}
function cancelarFormPiezaVenta(){
  if(piezaEditando !== null && piezaEditandoCopia){
    ventaItems.splice(piezaEditando, 0, piezaEditandoCopia);
  }
  piezaEditando = null;
  piezaEditandoCopia = null;
  limpiarCamposPiezaVenta();
  renderItemsVenta();
  mostrarFormPiezaVenta(ventaItems.length === 0);
}
/* "Editar" carga la pieza en el formulario y la saca de la lista mientras se edita;
   "Guardar cambios" la devuelve a su lugar y "Cancelar" la restaura sin cambios. */
function editarItemVenta(idx){
  if(document.getElementById('v-status').value === 'Enviado') return;
  if(piezaEditando !== null) cancelarFormPiezaVenta();
  const it = ventaItems[idx];
  if(!it) return;
  limpiarCamposPiezaVenta();
  precargarPiezaVenta(it);
  piezaEditando = idx;
  piezaEditandoCopia = it;
  ventaItems.splice(idx,1);
  renderItemsVenta();
  mostrarFormPiezaVenta(true);
  document.getElementById('v-pieza-form').scrollIntoView({ behavior:'smooth', block:'start' });
}
function renderItemsVenta(){
  const el = document.getElementById('v-items-list');
  el.innerHTML = ventaItems.length ? ventaItems.map(function(it, idx){
    const subtotal = it.precio*it.cantidad;
    const campos = resumenPiezaLineas(it);
    return '<div class="item-row item-row-pieza" style="flex-direction:column;align-items:stretch">'+
      '<div style="display:flex;justify-content:space-between;font-weight:700">'+
        '<span style="color:'+tipoPiezaColor(it.tipo)+'">Pieza '+(idx+1)+' · '+tipoPiezaTexto(it.tipo)+'</span>'+
        '<span>$'+subtotal.toFixed(2)+'</span></div>'+
      '<div style="line-height:1.5;margin-top:4px">'+(campos?campos+'<br>':'')+'Cantidad: '+it.cantidad+(it.cantidad>1?' × $'+Number(it.precio).toFixed(2):'')+'</div>'+
      '<div class="row" style="margin-top:8px">'+
        '<button type="button" class="btn secondary small x" style="color:var(--text);padding:6px 10px" onclick="editarItemVenta('+idx+')">✏️ Editar</button>'+
        '<button type="button" class="btn secondary small x" style="padding:6px 10px" onclick="quitarItemVenta('+idx+')">✕ Quitar</button>'+
      '</div></div>';
  }).join('') : '<div class="empty-state" style="padding:12px">Todavía no hay piezas. Agregá la primera abajo.</div>';
  const total = totalPiezasVenta();
  document.getElementById('v-total').textContent = '$'+total.toFixed(2);
  const tasaHoy = parseFloat(document.getElementById('tasa-bcv-global').value) || 0;
  if(tasaHoy > 0){ document.getElementById('v-total-bs').value = (total*tasaHoy).toFixed(2); }
  recalcularSaldoModal();
}
function previsualizarAbonoBs(){
  const tasa = parseFloat(document.getElementById('ab-tasa').value) || 0;
  const monto = parseFloat(document.getElementById('ab-monto').value) || 0;
  document.getElementById('ab-monto-bs').value = (tasa*monto).toFixed(2);
}
function agregarAbono(){
  const fecha = document.getElementById('ab-fecha').value || hoyISO();
  const tasa = parseFloat(document.getElementById('ab-tasa').value) || 0;
  const monto = parseFloat(document.getElementById('ab-monto').value);
  if(isNaN(monto) || monto <= 0){ mostrarToast('Ingresá un monto válido.'); return; }
  const totalVenta = totalPiezasVenta();
  const abonadoPrevio = ventaAbonos.reduce(function(s,a){ return s + Number(a.monto); }, 0);
  const saldoDisponible = totalVenta - abonadoPrevio;
  if(monto > saldoDisponible + 0.004){
    mostrarToast('Ese monto supera el saldo pendiente de la venta. Máximo a abonar: $'+saldoDisponible.toFixed(2));
    return;
  }
  const montoBs = tasa*monto;
  ventaAbonos.push({ fecha: fecha, tasaBcv: tasa, monto: monto, montoBs: montoBs });
  document.getElementById('ab-monto').value = '';
  document.getElementById('ab-monto-bs').value = '0.00';
  mostrarFormAbono(false);
  renderAbonosVenta();
}
function quitarAbono(idx){ ventaAbonos.splice(idx,1); renderAbonosVenta(); }
function renderAbonosVenta(){
  const el = document.getElementById('v-abonos-list');
  el.innerHTML = ventaAbonos.map(function(a, idx){
    const lineas = [
      'Fecha: '+fmtFecha(a.fecha),
      'Monto: $'+Number(a.monto).toFixed(2)
    ];
    if(a.tasaBcv){
      lineas.push('Bs.: '+Number(a.montoBs||0).toFixed(2));
      lineas.push('Tasa BCV: '+Number(a.tasaBcv).toFixed(2));
    }
    // Los abonos de una venta ya guardada no se pueden quitar; solo los agregados
    // ahora mismo, por si se cargó mal el monto.
    const quitar = idx < abonosRegistrados
      ? '<span style="color:var(--success);font-size:.75rem;font-weight:700">🔒 Registrado</span>'
      : '<span class="x" onclick="quitarAbono('+idx+')">✕</span>';
    return '<div class="abono-row"><span>'+lineas.map(escapeHtml).join('<br>')+'</span>'+quitar+'</div>';
  }).join('');
  recalcularSaldoModal();
}
/* Total de la venta en el modal. Incluye la pieza que se está editando (sale de la lista
   mientras se edita), para que el total y el saldo no cambien solo por tocar "Editar". */
function totalPiezasVenta(){
  const total = ventaItems.reduce(function(s,it){ return s + it.precio*it.cantidad; }, 0);
  const enEdicion = (piezaEditando !== null && piezaEditandoCopia)
    ? piezaEditandoCopia.precio*piezaEditandoCopia.cantidad : 0;
  return total + enEdicion;
}
function recalcularSaldoModal(){
  const total = totalPiezasVenta();
  const abonado = ventaAbonos.reduce(function(s,a){ return s + Number(a.monto); }, 0);
  document.getElementById('v-abonado').textContent = '$'+abonado.toFixed(2);
  document.getElementById('v-saldo').textContent = '$'+(total-abonado).toFixed(2);
  actualizarResumenesVenta();
}

/* -------------------- 9) FOTOS (subcolección ventas/{id}/fotos/galeria)
   Se comprimen en el navegador y se guardan en una subcolección aparte para que el listado
   de ventas no descargue todas las imágenes al abrir la app. Retrocompatible con ventas
   viejas que todavía tienen "fotos" dentro del documento principal. -------------------- */
function contarFotosObj(f){
  return ((f && f.productoFinal) ? f.productoFinal.length : 0) + ((f && f.guiaEnvio) ? f.guiaEnvio.length : 0);
}
function normalizarFotosDoc(doc){
  const d = (doc && doc.exists) ? (doc.data() || {}) : {};
  return {
    productoFinal: Array.isArray(d.productoFinal) ? d.productoFinal : [],
    guiaEnvio: Array.isArray(d.guiaEnvio) ? d.guiaEnvio : []
  };
}
function cargarFotosVentaRemoto(ventaId){
  if(fotosCachePorVenta[ventaId]) return Promise.resolve(fotosCachePorVenta[ventaId]);
  if(!db) return Promise.resolve({ productoFinal: [], guiaEnvio: [] });
  if(fotosPromesaPorVenta[ventaId]) return fotosPromesaPorVenta[ventaId];

  const ref = db.collection('ventas').doc(ventaId).collection('fotos').doc('galeria');
  // Primero intentamos leer desde el caché local de Firestore (instantáneo si ya se abrió antes),
  // y en segundo plano refrescamos del servidor por si el otro celular actualizó fotos.
  const promesa = ref.get({ source: 'cache' }).then(function(doc){
    if(doc && doc.exists){
      const resCache = normalizarFotosDoc(doc);
      fotosCachePorVenta[ventaId] = resCache;
      ref.get({ source: 'server' }).then(function(serverDoc){
        if(!serverDoc || !serverDoc.exists) return;
        const resServer = normalizarFotosDoc(serverDoc);
        if(JSON.stringify(resServer) !== JSON.stringify(fotosCachePorVenta[ventaId])){
          fotosCachePorVenta[ventaId] = resServer;
        }
      }).catch(function(){});
      return resCache;
    }
    return ref.get().then(function(serverDoc){
      const res = normalizarFotosDoc(serverDoc);
      fotosCachePorVenta[ventaId] = res;
      return res;
    });
  }).catch(function(){
    return ref.get().then(function(serverDoc){
      const res = normalizarFotosDoc(serverDoc);
      fotosCachePorVenta[ventaId] = res;
      return res;
    });
  }).catch(function(err){
    console.error('No se pudieron cargar fotos de venta '+ventaId+':', err);
    return { productoFinal: [], guiaEnvio: [] };
  }).then(function(res){
    delete fotosPromesaPorVenta[ventaId];
    return res;
  });

  fotosPromesaPorVenta[ventaId] = promesa;
  return promesa;
}
/* Precarga en segundo plano las fotos de las primeras ventas encontradas al buscar,
   para que al tocar una tarjeta las miniaturas ya estén listas al instante. */
function precargarFotosBusqueda(registros){
  if(precargaFotosTimer) clearTimeout(precargaFotosTimer);
  if(!db || !Array.isArray(registros) || !registros.length) return;
  precargaFotosTimer = setTimeout(function(){
    let lanzadas = 0;
    for(let i = 0; i < registros.length && lanzadas < 4; i++){
      const r = registros[i];
      if(!r || r.tipo !== 'venta' || !(r.nFotos > 0)) continue;
      if(fotosCachePorVenta[r.id] || fotosPromesaPorVenta[r.id]) continue;
      const v = todasLasVentas.find(function(x){ return x.id === r.id; });
      if(v && v.fotosExternas){
        cargarFotosVentaRemoto(r.id);
        lanzadas++;
      }
    }
  }, 250);
}
function ventasConFotosIncrustadas(){
  return todasLasVentas.filter(function(v){ return contarFotosObj(v.fotos) > 0; });
}
function actualizarConteoFotosViejas(){
  const info = document.getElementById('fotos-migrar-info');
  const btn = document.getElementById('fotos-migrar-btn');
  if(!info || !btn) return;
  const lista = ventasConFotosIncrustadas();
  const pendientes = lista.length;
  if(pendientes === 0){
    info.textContent = '✓ Todas las ventas con fotos ya están optimizadas.';
    btn.disabled = true;
    btn.textContent = '✓ Fotos optimizadas';
  } else {
    const nombres = lista.slice(0, 6).map(function(v){ return v.nombre || '(sin nombre)'; }).join(', ');
    info.textContent = 'Hay '+pendientes+' venta'+(pendientes===1?'':'s')+' con fotos sin optimizar (ej: '+nombres+(pendientes > 6 ? '...' : '')+').';
    btn.disabled = false;
    btn.textContent = '⚡ Optimizar '+pendientes+' venta'+(pendientes===1?'':'s');
  }
}
let migrandoFotos = false;
function migrarFotosViejas(){
  if(migrandoFotos) return;
  const lista = ventasConFotosIncrustadas();
  if(lista.length === 0){ mostrarToast('No hay fotos viejas pendientes por optimizar.'); return; }
  if(!confirm('Se moverán las fotos de '+lista.length+' ventas a su subcolección para acelerar la app.\n\nRecomendación: si aún no descargaste un Respaldo JSON hoy, hazlo primero.\n\n¿Continuar con la optimización?')) return;
  migrandoFotos = true;
  const btn = document.getElementById('fotos-migrar-btn');
  const info = document.getElementById('fotos-migrar-info');
  if(btn) btn.disabled = true;
  let migradas = 0;
  let cadena = Promise.resolve();
  lista.forEach(function(v, idx){
    cadena = cadena.then(function(){
      if(info) info.textContent = '⏳ Optimizando '+(idx+1)+' de '+lista.length+'...';
      const fotosObj = {
        productoFinal: Array.isArray(v.fotos && v.fotos.productoFinal) ? v.fotos.productoFinal : [],
        guiaEnvio: Array.isArray(v.fotos && v.fotos.guiaEnvio) ? v.fotos.guiaEnvio : []
      };
      const nProd = fotosObj.productoFinal.length;
      const nTotal = nProd + fotosObj.guiaEnvio.length;
      const ref = db.collection('ventas').doc(v.id);
      const batch = db.batch();
      batch.set(ref.collection('fotos').doc('galeria'), {
        productoFinal: fotosObj.productoFinal,
        guiaEnvio: fotosObj.guiaEnvio,
        actualizadoEn: firebase.firestore.FieldValue.serverTimestamp()
      });
      batch.update(ref, {
        fotosExternas: true,
        fotosCount: nTotal,
        fotosProductoCount: nProd,
        fotos: firebase.firestore.FieldValue.delete()
      });
      return batch.commit().then(function(){
        fotosCachePorVenta[v.id] = fotosObj;
        migradas++;
      });
    });
  });
  cadena.then(function(){
    migrandoFotos = false;
    actualizarConteoFotosViejas();
    mostrarToast('✓ '+migradas+' ventas optimizadas. La app cargará más ligero.');
  }).catch(function(err){
    migrandoFotos = false;
    actualizarConteoFotosViejas();
    if(err && err.code === 'permission-denied'){
      mostrarToast('Firebase bloqueó la subcolección de fotos (reglas de seguridad). Hay que permitir /ventas/{id}/fotos/{doc} en Firestore Rules.', 'error');
    } else {
      mostrarToast('Error optimizando fotos ('+migradas+' completadas): '+(err.message || err), 'error');
    }
  });
}
function comprimirImagen(file, maxDim, calidad){
  return new Promise(function(resolve, reject){
    const reader = new FileReader();
    reader.onerror = function(){ reject(new Error('no se pudo leer el archivo')); };
    reader.onload = function(){
      const img = new Image();
      img.onerror = function(){ reject(new Error('no se pudo leer la imagen')); };
      img.onload = function(){
        let w = img.width, h = img.height;
        if(w >= h && w > maxDim){ h = Math.round(h*maxDim/w); w = maxDim; }
        else if(h > maxDim){ w = Math.round(w*maxDim/h); h = maxDim; }
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', calidad));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}
function agregarFotoArchivo(categoria){
  const inputId = categoria === 'productoFinal' ? 'v-foto-producto-file' : 'v-foto-guia-file';
  const inputEl = document.getElementById(inputId);
  const file = inputEl.files && inputEl.files[0];
  if(!file){ mostrarToast('Elegí una foto antes de agregar.'); return; }
  comprimirImagen(file, 900, 0.6).then(function(dataUrl){
    // Si la foto tiene mucho detalle y quedó pesada igual, comprimimos un poco más.
    if(dataUrl.length > 700000) return comprimirImagen(file, 650, 0.45);
    return dataUrl;
  }).then(function(dataUrl){
    ventaFotos[categoria].push({ data: dataUrl });
    inputEl.value = '';
    renderFotosVenta();
  }).catch(function(err){
    mostrarToast('No se pudo procesar esa foto ('+err.message+'). Probá con otra.');
  });
}
function quitarFotoArchivo(categoria, idx){
  ventaFotos[categoria].splice(idx,1);
  renderFotosVenta();
}
function abrirVisorFoto(categoria, idx){
  const lista = (ventaFotos && ventaFotos[categoria]) || [];
  const f = lista[idx];
  if(!f) return;
  const src = (typeof f === 'string') ? f : f.data;
  if(!src) return;
  let visor = document.getElementById('visor-foto');
  if(!visor){
    visor = document.createElement('div');
    visor.id = 'visor-foto';
    visor.className = 'hidden';
    visor.innerHTML =
      '<img id="visor-foto-img" alt="Foto ampliada">' +
      '<div class="visor-bar">' +
        '<a id="visor-foto-descargar" class="btn secondary small" download="foto_myriedesign.jpg" style="text-decoration:none">⬇ Descargar</a>' +
        '<button type="button" class="btn small" onclick="cerrarVisorFoto()">✕ Cerrar</button>' +
      '</div>';
    visor.addEventListener('click', function(e){ if(e.target === visor) cerrarVisorFoto(); });
    document.body.appendChild(visor);
  }
  document.getElementById('visor-foto-img').src = src;
  const dl = document.getElementById('visor-foto-descargar');
  dl.href = src;
  dl.download = (categoria === 'guiaEnvio' ? 'guia_' : 'pieza_') + hoyLocalISO() + '.jpg';
  visor.classList.remove('hidden');
}
function cerrarVisorFoto(){
  const visor = document.getElementById('visor-foto');
  if(visor) visor.classList.add('hidden');
}
document.addEventListener('keydown', function(e){ if(e.key === 'Escape') cerrarVisorFoto(); });
function renderFotoItem(f, categoria, idx){
  const esLinkViejo = (typeof f === 'string');
  const src = esLinkViejo ? f : f.data;
  const contenido = esLinkViejo
    ? '<a href="'+escapeHtml(src)+'" target="_blank" rel="noopener" style="color:var(--gold);text-decoration:underline;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:80%">📷 '+escapeHtml(src)+'</a>'
    : '<img src="'+src+'" onclick="abrirVisorFoto(\''+categoria+'\','+idx+')" title="Tocar para ampliar" style="max-width:64px;max-height:64px;border-radius:6px;vertical-align:middle;object-fit:cover;cursor:zoom-in">';
  return '<div class="item-row">'+contenido+
    '<span class="x" onclick="quitarFotoArchivo(\''+categoria+'\','+idx+')">✕</span></div>';
}
function renderFotosVenta(){
  if(cargandoFotosVenta){
    document.getElementById('v-fotos-producto').innerHTML = '<div class="hint" style="padding:6px 0">⏳ Cargando fotos...</div>';
    document.getElementById('v-fotos-guia').innerHTML = '';
    actualizarResumenesVenta();
    return;
  }
  document.getElementById('v-fotos-producto').innerHTML = ventaFotos.productoFinal.map(function(f, idx){
    return renderFotoItem(f, 'productoFinal', idx);
  }).join('');
  document.getElementById('v-fotos-guia').innerHTML = ventaFotos.guiaEnvio.map(function(f, idx){
    return renderFotoItem(f, 'guiaEnvio', idx);
  }).join('');
  actualizarResumenesVenta();
}
// El resumen de arriba se actualiza mientras se escribe (nombre, celular, envío...).
document.getElementById('modal-venta').addEventListener('input', actualizarResumenesVenta);
document.getElementById('modal-venta').addEventListener('change', actualizarResumenesVenta);

/* -------------------- 10) GUARDAR / ELIMINAR VENTA -------------------- */
let guardandoVenta = false;
function guardarVenta(){
  if(guardandoVenta) return;
  if(cargandoFotosVenta){ mostrarToast('Esperá un segundo a que terminen de cargar las fotos antes de guardar.'); return; }
  const nombre = document.getElementById('v-nombre').value.trim();
  if(!nombre){ mostrarToast('El nombre del cliente es obligatorio.'); return; }
  if(piezaEditando !== null){ mostrarToast('Estás editando una pieza: tocá "Guardar cambios de la pieza" o "Cancelar" antes de guardar la venta.'); return; }
  if(ventaItems.length === 0){ mostrarToast('Agregá al menos un producto.'); return; }

  const nProd = (ventaFotos.productoFinal||[]).length;
  const nGuia = (ventaFotos.guiaEnvio||[]).length;
  const nFotos = nProd + nGuia;

  const rawFechaEntrega = document.getElementById('v-fecha-entrega').value;
  const statusVenta = document.getElementById('v-status').value;
  const fechaEntregaFinal = (statusVenta !== 'Enviado' && rawFechaEntrega) ? siguienteDiaHabil(rawFechaEntrega) : rawFechaEntrega;
  if(fechaEntregaFinal !== rawFechaEntrega){
    document.getElementById('v-fecha-entrega').value = fechaEntregaFinal;
  }

  const total = ventaItems.reduce(function(s,it){ return s + it.precio*it.cantidad; }, 0);
  const data = {
    nombre: nombre,
    cedula: document.getElementById('v-id').value.trim(),
    celular: document.getElementById('v-celular').value.trim(),
    empresaEnvio: document.getElementById('v-empresa-envio').value.trim(),
    direccionEnvio: document.getElementById('v-direccion-envio').value.trim(),
    items: ventaItems,
    total: total,
    fechaVenta: document.getElementById('v-fecha-venta').value,
    fechaEntrega: fechaEntregaFinal,
    status: statusVenta,
    fechaEnvio: document.getElementById('v-fecha-envio').value || null,
    totalBs: (function(){ const v = parseFloat(document.getElementById('v-total-bs').value); return isNaN(v) ? null : v; })(),
    abonos: ventaAbonos,
    fotosExternas: nFotos > 0,
    fotosCount: nFotos,
    fotosProductoCount: nProd,
    actualizadoPor: currentUser.email,
    actualizadoEn: firebase.firestore.FieldValue.serverTimestamp()
  };

  // Firestore no deja guardar un documento de más de ~1MB. Si se agregaron muchas
  // fotos, avisamos antes de intentar guardar (en vez de un error raro de Firestore).
  if(JSON.stringify(ventaFotos).length > 900000){
    mostrarToast('Hay demasiadas fotos (o muy pesadas) para esta venta. Quitá alguna antes de guardar — con 2 o 3 por sección alcanza.');
    return;
  }

  const btn = document.getElementById('v-guardar-btn');
  guardandoVenta = true;
  bloquearBotonGuardando(btn, true);
  const listoGuardar = function(){
    guardandoVenta = false;
    bloquearBotonGuardando(btn, false, '✓ Guardar venta');
  };

  const ventaRef = ventaActualId ? db.collection('ventas').doc(ventaActualId) : db.collection('ventas').doc();
  const fotosRef = ventaRef.collection('fotos').doc('galeria');
  const batch = db.batch();
  if(ventaActualId){
    data.fotos = firebase.firestore.FieldValue.delete();
    batch.update(ventaRef, data);
  } else {
    data.creadoPor = currentUser.email;
    data.creadoEn = firebase.firestore.FieldValue.serverTimestamp();
    batch.set(ventaRef, data);
    if(cotizacionOrigenId){
      batch.update(db.collection('cotizaciones').doc(cotizacionOrigenId), { status: 'Convertida' });
    }
  }
  if(nFotos > 0){
    batch.set(fotosRef, {
      productoFinal: ventaFotos.productoFinal,
      guiaEnvio: ventaFotos.guiaEnvio,
      actualizadoEn: firebase.firestore.FieldValue.serverTimestamp()
    });
  } else if(ventaActualId){
    batch.delete(fotosRef);
  }

  confirmarEscritura(batch.commit()).then(function(r){
    fotosCachePorVenta[ventaRef.id] = JSON.parse(JSON.stringify(ventaFotos));
    listoGuardar();
    if(r.aviso) mostrarToast('Venta guardada.'+r.aviso);
    cotizacionOrigenId = null;
    cerrarModalVenta();
  }).catch(function(err){
    // Respaldo automático si las reglas de Firestore aún no permiten la subcolección /fotos:
    if(err && err.code === 'permission-denied' && nFotos > 0){
      const dataFallback = Object.assign({}, data, { fotos: ventaFotos, fotosExternas: false });
      const b2 = db.batch();
      if(ventaActualId){ b2.update(ventaRef, dataFallback); }
      else {
        b2.set(ventaRef, dataFallback);
        if(cotizacionOrigenId) b2.update(db.collection('cotizaciones').doc(cotizacionOrigenId), { status: 'Convertida' });
      }
      return confirmarEscritura(b2.commit()).then(function(r2){
        listoGuardar();
        cotizacionOrigenId = null;
        cerrarModalVenta();
        mostrarToast('Venta guardada (fotos en modo clásico; faltan permisos de subcolección en Firestore).'+(r2.aviso||''));
      }).catch(function(err2){ listoGuardar(); mostrarToast('Error guardando venta: '+err2.message); });
    }
    listoGuardar();
    mostrarToast('Error guardando venta: '+err.message);
  });
}
function eliminarVenta(){
  if(!ventaActualId) return;
  if(!confirm('¿Eliminar esta venta? Esta acción no se puede deshacer.')) return;
  const id = ventaActualId;
  const ref = db.collection('ventas').doc(id);
  const batch = db.batch();
  batch.delete(ref);
  batch.delete(ref.collection('fotos').doc('galeria'));
  confirmarEscritura(batch.commit()).then(function(){
    delete fotosCachePorVenta[id];
    cerrarModalVenta();
  }).catch(function(err){ mostrarToast('Error eliminando la venta: '+err.message); });
}

/* -------------------- 11) RESUMEN DE VENTA -------------------- */
function renderGaleriaFotos(){
  if(cargandoFotosVenta){
    document.getElementById('resumen-fotos').innerHTML = '<div class="hint">⏳ Cargando fotos...</div>';
    return;
  }
  function grupo(titulo, categoria, lista){
    if(!lista || lista.length === 0) return '';
    const miniaturas = lista.map(function(f, idx){
      const src = (typeof f === 'string') ? f : f.data;
      return '<img src="'+src+'" onclick="abrirVisorFoto(\''+categoria+'\','+idx+')" title="Tocar para ampliar" style="width:72px;height:72px;object-fit:cover;border-radius:8px;border:1px solid var(--border);margin:0 6px 6px 0;cursor:zoom-in">';
    }).join('');
    return '<div style="margin-bottom:8px"><div class="hint" style="margin-bottom:4px">'+titulo+'</div><div>'+miniaturas+'</div></div>';
  }
  const html = grupo('📷 Producto terminado', 'productoFinal', ventaFotos.productoFinal) + grupo('📦 Guía de envío', 'guiaEnvio', ventaFotos.guiaEnvio);
  document.getElementById('resumen-fotos').innerHTML = html;
}
/* Texto del resumen de una venta. d: { nombre, cedula, celular, empresaEnvio, direccionEnvio,
   fechaVenta, fechaEntrega, status, items, abonos }. Lo usan el botón "📋 Resumen" (venta abierta)
   y la pastilla WA de las tarjetas (venta guardada), que lo deja escrito en WhatsApp. */
function textoResumenVenta(d){
  const nombre = d.nombre || '(sin nombre)';
  const cedula = d.cedula || '-';
  const celular = d.celular || '-';
  const empresaEnvio = d.empresaEnvio || '';
  const direccionEnvio = d.direccionEnvio || '';
  const fechaVenta = d.fechaVenta;
  const fechaEntrega = d.fechaEntrega;
  const status = statusTexto(d.status);
  const ventaItems = d.items || [];
  const ventaAbonos = d.abonos || [];
  const total = ventaItems.reduce(function(s,it){ return s + it.precio*it.cantidad; }, 0);
  const abonado = ventaAbonos.reduce(function(s,a){ return s + Number(a.monto); }, 0);
  const saldo = total - abonado;

  let txt = 'Cliente: '+nombre+'\n';
  txt += 'Cédula/ID: '+cedula+'\n';
  txt += 'Celular: '+celular+'\n';
  txt += 'Fecha de venta: '+fmtFecha(fechaVenta)+'\n\n';
  // Formato pedido por Myried (03/11/2026): una pieza tras otra, sin sangría, y al final
  // total, abonado, saldo, entrega aproximada y los datos de envío.
  ventaItems.forEach(function(it, idx){
    txt += 'Pieza '+(idx+1)+':\n';
    txt += tipoPiezaTexto(it.tipo)+'\n';
    if(it.cadena) txt += 'Pieza: '+it.cadena+'\n';
    if(it.tipo === 'grabado'){
      if(it.tipoMedalla) txt += 'Tipo: '+it.tipoMedalla+'\n';
      txt += 'Cara Frontal: '+(it.caraFrontal || 'Imagen')+'\n';
      if(it.tipografiaFrontal) txt += 'Tipografía: '+it.tipografiaFrontal+'\n';
      if(it.caraPosterior) txt += 'Cara Posterior: '+it.caraPosterior+'\n';
      if(it.tipografiaPosterior) txt += 'Tipografía: '+it.tipografiaPosterior+'\n';
    } else if(it.tipo === 'bisuteria'){
      if(it.tipoBisuteria) txt += 'Tipo: '+it.tipoBisuteria+'\n';
    } else {
      txt += 'Nombre:\n✅'+it.nombre+'\n';
      if(it.tipografiaNombre) txt += 'Tipografía: '+it.tipografiaNombre+'\n';
      if(it.nombreAdicional){
        txt += 'Nombre adicional:\n✅'+it.nombreAdicional+'\n';
        if(it.tipografiaAdicional) txt += 'Tipografía: '+it.tipografiaAdicional+'\n';
      }
      // "✅Dije corona..." (sin repetir "Dije" si ya viene escrito así).
      if(it.dijes) txt += '✅'+(/^dije/i.test(it.dijes.trim()) ? '' : 'Dije ')+it.dijes.trim()+'\n';
    }
    if(it.notas) txt += 'Notas: '+it.notas+'\n';
    if((it.cantidad||1) > 1) txt += 'Cantidad: '+it.cantidad+'\n';
    txt += 'Precio $'+fmtDolar(it.precio)+' c/u\n\n';
  });
  // Montos exactos (ej. $14.50), sin redondear.
  txt += 'Total: $'+fmtDolar(total)+'\n';
  txt += 'Abonos: $'+fmtDolar(abonado)+'\n';
  txt += 'Saldo pendiente: $'+fmtDolar(saldo)+'\n\n';
  txt += 'Fecha aproximada de entrega: '+fmtFecha(fechaEntrega)+'\n';
  if(empresaEnvio || direccionEnvio) txt += '\n';
  if(empresaEnvio) txt += empresaEnvio+'\n';
  if(direccionEnvio) txt += direccionEnvio+'\n';
  return txt;
}
function datosResumenModal(){
  const val = function(id){ return document.getElementById(id).value.trim(); };
  return { nombre: val('v-nombre'), cedula: val('v-id'), celular: val('v-celular'),
    empresaEnvio: val('v-empresa-envio'), direccionEnvio: val('v-direccion-envio'),
    fechaVenta: val('v-fecha-venta'), fechaEntrega: val('v-fecha-entrega'),
    status: document.getElementById('v-status').value, items: ventaItems, abonos: ventaAbonos };
}
function verResumenVenta(){
  document.getElementById('resumen-texto').value = textoResumenVenta(datosResumenModal());
  renderGaleriaFotos();
  document.getElementById('modal-resumen').classList.remove('hidden');
}
/* Abre WhatsApp con el resumen ya escrito: en el chat del cliente si hay celular. */
function enviarResumenWhatsApp(celular, texto){
  window.open(linkWhatsApp(numeroWhatsApp(celular), texto.normalize('NFC')), '_blank');
}
function enviarResumenModalWhatsApp(){
  enviarResumenWhatsApp(document.getElementById('v-celular').value, document.getElementById('resumen-texto').value);
}
// Pastilla WA de una tarjeta de venta (lista de Ventas y Hoy).
function waResumenVenta(id){
  const v = todasLasVentas.find(function(x){ return x.id === id; });
  if(!v) return;
  enviarResumenWhatsApp(v.celular, textoResumenVenta({ nombre: v.nombre, cedula: v.cedula, celular: v.celular,
    empresaEnvio: v.empresaEnvio, direccionEnvio: v.direccionEnvio, fechaVenta: v.fechaVenta,
    fechaEntrega: v.fechaEntrega, status: v.status, items: v.items, abonos: v.abonos }));
}
function copiarResumen(){ copiarTexto(document.getElementById('resumen-texto')); }

/* -------------------- 12) PDF Y LISTA DE FABRICACIÓN (desde la lista de Ventas) --------------------
   Usan lo que esté filtrado en la lista (filtro, fechas y buscador). */
function ventasFiltradasLista(){
  const mapa = {};
  todasLasVentas.forEach(function(v){ mapa[v.id] = v; });
  return clientesFiltrados
    .filter(function(r){ return r.tipo === 'venta' && mapa[r.id]; })
    .map(function(r){ return mapa[r.id]; });
}
function exportarPDFVentas(){
  const ventas = ventasFiltradasLista();
  if(ventas.length === 0){ mostrarToast('No hay ventas en la lista para generar el PDF.'); return; }
  if(filtroClientes === 'fabricacion'){
    ventas.sort(function(a,b){
      const fa = a.fechaEntrega || '9999', fb = b.fechaEntrega || '9999';
      return fa !== fb ? fa.localeCompare(fb) : String(a.nombre||'').localeCompare(String(b.nombre||''));
    });
  }

  const filtroNombres = {
    todos:'Todas las ventas', deben:'Con saldo pendiente', negociando:'Negociando',
    vendido:'Vendido', fabricacion:'En fabricación', listo:'Listo', entregado:'Entregado'
  };
  const textoBusq = (document.getElementById('clientes-buscar').value || '').trim();
  const desde = document.getElementById('clientes-desde').value;
  const hasta = document.getElementById('clientes-hasta').value;
  const etiquetas = [];
  if(textoBusq){
    etiquetas.push('Búsqueda: "'+textoBusq+'"');
  } else {
    etiquetas.push('Filtro: '+(filtroNombres[filtroClientes] || filtroClientes));
    if(desde || hasta){
      const tipoF = fechasPorClientes === 'entrega' ? 'Entrega' : 'Venta';
      etiquetas.push(tipoF+': '+(desde ? fmtFecha(desde) : 'inicio')+' al '+(hasta ? fmtFecha(hasta) : 'hoy'));
    }
  }
  if(filtroClientes === 'fabricacion'){
    etiquetas.push('Ordenado por: Fecha de entrega');
  }

  const esFab = filtroClientes === 'fabricacion';
  const conteoGrupo = {};
  if(esFab){
    ventas.forEach(function(v){
      const k = v.fechaEntrega || '';
      if(!conteoGrupo[k]) conteoGrupo[k] = { pedidos: 0, piezas: 0 };
      conteoGrupo[k].pedidos += 1;
      conteoGrupo[k].piezas += (v.items || []).reduce(function(s,it){ return s + (Number(it.cantidad)||1); }, 0);
    });
  }
  const diasSemanaPdf = ['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'];
  function tituloGrupoEntrega(iso){
    if(!iso) return 'Sin fecha de entrega';
    const d = new Date(iso+'T12:00:00');
    const dia = isNaN(d.getTime()) ? '' : diasSemanaPdf[d.getDay()]+' ';
    return 'Entrega '+dia+fmtFecha(iso);
  }

  let totalVendido = 0, totalAbonado = 0, totalSaldo = 0;
  let ultimoGrupo = null;
  const filasHtml = ventas.map(function(v, idx){
    let grupoRow = '';
    if(esFab){
      const claveGrupo = v.fechaEntrega || '';
      if(claveGrupo !== ultimoGrupo){
        ultimoGrupo = claveGrupo;
        const c = conteoGrupo[claveGrupo];
        const resumenGrupo = c.pedidos+' pedido'+(c.pedidos===1?'':'s')+' · '+c.piezas+' pieza'+(c.piezas===1?'':'s');
        grupoRow = '<tr class="grupo-entrega"><td colspan="8"><span class="grupo-tit">'+escapeHtml(tituloGrupoEntrega(claveGrupo))+'</span><span class="grupo-cnt">'+resumenGrupo+'</span></td></tr>';
      }
    }
    const total = Number(v.total || 0);
    const abonado = (v.abonos || []).reduce(function(s,a){ return s + Number(a.monto || 0); }, 0);
    const saldo = total - abonado;
    totalVendido += total;
    totalAbonado += abonado;
    totalSaldo += Math.max(0, saldo);

    const contacto = [
      v.celular ? 'Tel: '+escapeHtml(v.celular) : '',
      v.cedula ? 'ID: '+escapeHtml(v.cedula) : '',
      v.empresaEnvio ? 'Envío: '+escapeHtml(v.empresaEnvio) : ''
    ].filter(Boolean).join('<br>');

    const fechas = [
      v.fechaVenta ? '<b>Venta:</b> '+fmtFecha(v.fechaVenta) : '',
      v.fechaEntrega ? (esFab
        ? '<span class="entrega-dest"><b>Entrega:</b> '+fmtFecha(v.fechaEntrega)+'</span>'
        : '<b>Entrega:</b> '+fmtFecha(v.fechaEntrega)) : '',
      v.fechaEnvio ? '<b>Enviado:</b> '+fmtFecha(v.fechaEnvio) : ''
    ].filter(Boolean).join('<br>');

    const piezas = (v.items || []).map(function(it, i){
      const cant = Number(it.cantidad || 1);
      const det = camposArray(it).map(escapeHtml).join(' · ');
      const notas = it.notas ? ' <i>('+escapeHtml(it.notas)+')</i>' : '';
      return '<div class="pieza">' +
        '<b>'+(i+1)+'. '+escapeHtml(tipoPiezaTexto(it.tipo))+'</b>' +
        (cant > 1 ? ' <span class="cant">x'+cant+'</span>' : '') +
        (det ? ' — '+det : '') + notas +
        '</div>';
    }).join('') || '<span class="muted">Sin piezas</span>';

    const stClass = 'st-'+(v.status || 'Aprobado');
    const saldoHtml = saldo > 0.004
      ? '<span class="debe">$'+saldo.toFixed(2)+'</span>'
      : '<span class="pagado">Pagado</span>';

    return grupoRow + '<tr>' +
      '<td class="num">'+(idx+1)+'</td>' +
      '<td><div class="cli-nom">'+escapeHtml(v.nombre || '(sin nombre)')+'</div>'+(contacto ? '<div class="sub">'+contacto+'</div>' : '')+'</td>' +
      '<td class="sub">'+fechas+'</td>' +
      '<td><span class="badge '+stClass+'">'+escapeHtml(statusTexto(v.status))+'</span></td>' +
      '<td>'+piezas+'</td>' +
      '<td class="num">$'+total.toFixed(2)+'</td>' +
      '<td class="num">$'+abonado.toFixed(2)+'</td>' +
      '<td class="num">'+saldoHtml+'</td>' +
      '</tr>';
  }).join('');

  const tituloArchivo = 'Reporte_Ventas_Myriedesign_'+hoyLocalISO();
  const docHtml = '<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">' +
    '<title>'+escapeHtml(tituloArchivo)+'</title>' +
    '<style>' +
      '*{box-sizing:border-box;margin:0;padding:0}' +
      'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:#1F172A;background:#fff;padding:18px;font-size:12px;line-height:1.4}' +
      '.topbar{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #7E22CE;padding-bottom:10px;margin-bottom:14px;gap:12px}' +
      '.brand{font-size:18px;font-weight:800;color:#581C87;letter-spacing:.3px}' +
      '.meta{font-size:11px;color:#4B5563;margin-top:3px}' +
      '.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:14px}' +
      '.kpi{border:1px solid #E5E7EB;border-radius:8px;padding:8px 10px;background:#FAF5FF}' +
      '.kpi small{display:block;font-size:10px;color:#6B7280;text-transform:uppercase;letter-spacing:.4px}' +
      '.kpi b{display:block;font-size:15px;margin-top:2px;color:#111827}' +
      '.kpi.debe-box b{color:#BE123C}' +
      '.kpi.ok-box b{color:#15803D}' +
      'table{width:100%;border-collapse:collapse;font-size:11px}' +
      'th{background:#581C87;color:#fff;text-align:left;padding:7px 6px;font-weight:700;font-size:10.5px;text-transform:uppercase;letter-spacing:.3px}' +
      'td{border-bottom:1px solid #E5E7EB;padding:7px 6px;vertical-align:top}' +
      'tr:nth-child(even) td{background:#F9FAFB}' +
      'tr{page-break-inside:avoid}' +
      '.num{text-align:right;white-space:nowrap}' +
      '.cli-nom{font-weight:700;font-size:11.5px;color:#111827}' +
      '.sub{font-size:10.5px;color:#4B5563;margin-top:2px}' +
      '.pieza{margin-bottom:3px}.pieza:last-child{margin-bottom:0}' +
      '.cant{background:#EDE9FE;color:#5B21B6;padding:0 4px;border-radius:4px;font-weight:700;font-size:10px}' +
      '.badge{display:inline-block;padding:2px 7px;border-radius:999px;font-size:10px;font-weight:700;white-space:nowrap}' +
      '.st-Aprobado{background:#FCE7F3;color:#9D174D}' +
      '.st-Fabricacion{background:#F3E8FF;color:#6B21A8}' +
      '.st-Listo{background:#E0E7FF;color:#3730A3}' +
      '.st-Enviado{background:#DCFCE7;color:#166534}' +
      '.debe{color:#BE123C;font-weight:700}' +
      '.pagado{color:#15803D;font-weight:700}' +
      '.entrega-dest{display:inline-block;margin-top:3px;padding:2px 6px;border-radius:5px;background:#F3E8FF;border:1px solid #C084FC;color:#581C87;font-weight:700;font-size:11px;white-space:nowrap}' +
      '.entrega-dest b{color:#7E22CE}' +
      'tr.grupo-entrega{page-break-after:avoid;break-after:avoid}' +
      'tr.grupo-entrega td{background:#EDE9FE!important;border-top:2px solid #7E22CE;border-bottom:1px solid #C084FC;border-left:4px solid #7E22CE;padding:6px 10px;color:#3B0764}' +
      '.grupo-tit{font-weight:800;font-size:11.5px;text-transform:uppercase;letter-spacing:.3px;color:#581C87}' +
      '.grupo-cnt{float:right;font-weight:700;font-size:10.5px;color:#6B21A8}' +
      '.muted{color:#9CA3AF}' +
      '.acciones{display:flex;gap:8px;margin-bottom:12px}' +
      '.btn-p{background:#7E22CE;color:#fff;border:none;border-radius:8px;padding:8px 14px;font-weight:700;font-size:12px;cursor:pointer}' +
      '.btn-c{background:#F3F4F6;color:#111827;border:1px solid #D1D5DB;border-radius:8px;padding:8px 14px;font-weight:600;font-size:12px;cursor:pointer}' +
      '@media print{body{padding:0}.no-print{display:none!important}th{-webkit-print-color-adjust:exact;print-color-adjust:exact}.badge,.kpi,.entrega-dest,tr.grupo-entrega td,tr:nth-child(even) td{-webkit-print-color-adjust:exact;print-color-adjust:exact}@page{size:landscape;margin:10mm}}' +
    '</style></head><body>' +
    '<div class="acciones no-print">' +
      '<button class="btn-p" onclick="window.print()">🖨 Imprimir / Guardar como PDF</button>' +
      '<button class="btn-c" onclick="window.close()">✕ Cerrar</button>' +
    '</div>' +
    '<div class="topbar">' +
      '<div><div class="brand">✦ MYRIEDESIGN — Reporte de Ventas</div>' +
      '<div class="meta">'+escapeHtml(etiquetas.join(' · '))+'</div></div>' +
      '<div class="meta" style="text-align:right"><b>Emitido:</b> '+fmtFecha(hoyLocalISO())+'<br><b>Registros:</b> '+ventas.length+'</div>' +
    '</div>' +
    '<div class="kpis">' +
      '<div class="kpi"><small>Ventas</small><b>'+ventas.length+'</b></div>' +
      '<div class="kpi"><small>Total vendido</small><b>$'+totalVendido.toFixed(2)+'</b></div>' +
      '<div class="kpi ok-box"><small>Total abonado</small><b>$'+totalAbonado.toFixed(2)+'</b></div>' +
      '<div class="kpi '+(totalSaldo>0.004?'debe-box':'ok-box')+'"><small>Saldo pendiente</small><b>$'+totalSaldo.toFixed(2)+'</b></div>' +
    '</div>' +
    '<table><thead><tr>' +
      '<th class="num">#</th><th>Cliente</th><th>Fechas</th><th>Estado</th><th>Detalle de piezas</th>' +
      '<th class="num">Total</th><th class="num">Abonado</th><th class="num">Saldo</th>' +
    '</tr></thead><tbody>'+filasHtml+'</tbody></table>' +
    '<script>window.onload=function(){setTimeout(function(){window.print();},250);};<\/script>' +
    '</body></html>';

  const w = window.open('', '_blank');
  if(!w){
    mostrarToast('El navegador bloqueó la ventana emergente del PDF. Permití ventanas emergentes para esta página e intentá de nuevo.');
    return;
  }
  w.document.open();
  w.document.write(docHtml);
  w.document.close();
}

/* -------------------- 12a) CIERRE MENSUAL (RESUMEN Y PDF) -------------------- */
const MESES_NOMBRE = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
function nombreMesISO(mesISO){
  const p = String(mesISO || '').split('-');
  if(p.length !== 2) return mesISO || '';
  const m = parseInt(p[1], 10) - 1;
  return (MESES_NOMBRE[m] || p[1]) + ' ' + p[0];
}
function abrirResumenMensual(){
  const inp = document.getElementById('mes-selector');
  if(inp && !inp.value) inp.value = hoyLocalISO().slice(0,7);
  renderResumenMensual();
  document.getElementById('modal-resumen-mes').classList.remove('hidden');
}
function cerrarResumenMensual(){
  document.getElementById('modal-resumen-mes').classList.add('hidden');
}
function cambiarMesResumen(delta){
  const inp = document.getElementById('mes-selector');
  const cur = (inp && inp.value) ? inp.value : hoyLocalISO().slice(0,7);
  const p = cur.split('-');
  const d = new Date(parseInt(p[0],10), parseInt(p[1],10) - 1 + delta, 1);
  inp.value = d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0');
  renderResumenMensual();
}
function calcularDatosMes(mesISO){
  const ventasMes = todasLasVentas.filter(function(v){ return (v.fechaVenta || '').indexOf(mesISO) === 0; });
  ventasMes.sort(function(a,b){ return (a.fechaVenta||'').localeCompare(b.fechaVenta||''); });

  let totalVendido = 0, saldoPendienteMes = 0;
  let totalPiezas = 0;
  const porTipo = {
    personalizado: { cant: 0, monto: 0 },
    grabado:       { cant: 0, monto: 0 },
    bisuteria:     { cant: 0, monto: 0 }
  };
  const porStatus = { Aprobado: 0, Fabricacion: 0, Listo: 0, Enviado: 0 };

  ventasMes.forEach(function(v){
    totalVendido += Number(v.total || 0);
    const saldo = calcularSaldo(v);
    if(saldo > 0.004) saldoPendienteMes += saldo;
    const st = v.status || 'Aprobado';
    porStatus[st] = (porStatus[st] || 0) + 1;
    (v.items || []).forEach(function(it){
      const cant = Number(it.cantidad || 1);
      const sub = Number(it.precio || 0) * cant;
      const tipo = (it.tipo === 'grabado' || it.tipo === 'bisuteria') ? it.tipo : 'personalizado';
      totalPiezas += cant;
      porTipo[tipo].cant += cant;
      porTipo[tipo].monto += sub;
    });
  });

  // Dinero cobrado real en ese mes: suma todos los abonos con fecha en mesISO (aunque la venta sea de otro mes).
  let cobradoUsd = 0, cobradoBs = 0, nAbonos = 0;
  todasLasVentas.forEach(function(v){
    (v.abonos || []).forEach(function(a){
      if((a.fecha || '').indexOf(mesISO) === 0){
        cobradoUsd += Number(a.monto || 0);
        cobradoBs += Number(a.montoBs || 0);
        nAbonos++;
      }
    });
  });

  const ticketPromedio = ventasMes.length ? (totalVendido / ventasMes.length) : 0;
  return {
    mesISO: mesISO,
    mesNombre: nombreMesISO(mesISO),
    ventas: ventasMes,
    totalVendido: totalVendido,
    cobradoUsd: cobradoUsd,
    cobradoBs: cobradoBs,
    nAbonos: nAbonos,
    saldoPendienteMes: saldoPendienteMes,
    ticketPromedio: ticketPromedio,
    totalPiezas: totalPiezas,
    porTipo: porTipo,
    porStatus: porStatus
  };
}
function renderResumenMensual(){
  const inp = document.getElementById('mes-selector');
  const mesISO = (inp && inp.value) ? inp.value : hoyLocalISO().slice(0,7);
  const d = calcularDatosMes(mesISO);
  const cont = document.getElementById('mes-resumen-cuerpo');
  if(!cont) return;

  cont.innerHTML =
    '<div class="hoy-stats" style="margin:0 0 10px 0;padding:0">' +
      '<div class="hoy-stat"><small>Vendido ('+d.ventas.length+' ventas)</small><b>$'+d.totalVendido.toFixed(2)+'</b></div>' +
      '<div class="hoy-stat"><small>Cobrado ('+d.nAbonos+' abonos)</small><b style="color:var(--success)">$'+d.cobradoUsd.toFixed(2)+'</b>' +
        (d.cobradoBs > 0 ? '<div style="font-size:.7rem;color:var(--muted)">Bs. '+fmtBs(d.cobradoBs)+'</div>' : '') + '</div>' +
      '<div class="hoy-stat"><small>Por cobrar (del mes)</small><b style="color:'+(d.saldoPendienteMes>0.004?'var(--danger)':'var(--success)')+'">$'+d.saldoPendienteMes.toFixed(2)+'</b></div>' +
      '<div class="hoy-stat"><small>Promedio por venta</small><b>$'+d.ticketPromedio.toFixed(2)+'</b></div>' +
    '</div>' +
    '<div class="section-title" style="margin-top:8px">Piezas vendidas ('+d.totalPiezas+')</div>' +
    '<div class="hoy-detalle">' +
      lineaFicha('Personalizado', '<b>'+d.porTipo.personalizado.cant+'</b> · $'+d.porTipo.personalizado.monto.toFixed(2)) +
      lineaFicha('Grabado', '<b>'+d.porTipo.grabado.cant+'</b> · $'+d.porTipo.grabado.monto.toFixed(2)) +
      lineaFicha('Bisutería', '<b>'+d.porTipo.bisuteria.cant+'</b> · $'+d.porTipo.bisuteria.monto.toFixed(2)) +
    '</div>' +
    '<div class="section-title" style="margin-top:10px">Estado de entregas del mes</div>' +
    '<div class="pills" style="margin-top:6px">' +
      '<span class="pill vendido">Vendido: '+d.porStatus.Aprobado+'</span>' +
      '<span class="pill fabricacion">Fabricación: '+d.porStatus.Fabricacion+'</span>' +
      '<span class="pill listo">Listo: '+d.porStatus.Listo+'</span>' +
      '<span class="pill entregado">Entregado: '+d.porStatus.Enviado+'</span>' +
    '</div>' +
    (d.ventas.length === 0 && d.nAbonos === 0
      ? '<div class="empty-state" style="padding:12px 0">No hay ventas ni abonos registrados en '+escapeHtml(d.mesNombre)+'.</div>'
      : '');
}
function exportarPDFMensual(){
  const inp = document.getElementById('mes-selector');
  const mesISO = (inp && inp.value) ? inp.value : hoyLocalISO().slice(0,7);
  const d = calcularDatosMes(mesISO);
  if(d.ventas.length === 0 && d.nAbonos === 0){
    mostrarToast('No hay datos registrados en '+d.mesNombre+' para generar el PDF.');
    return;
  }
  const filasHtml = d.ventas.map(function(v, idx){
    const total = Number(v.total || 0);
    const abonado = (v.abonos || []).reduce(function(s,a){ return s + Number(a.monto || 0); }, 0);
    const saldo = total - abonado;
    const piezas = (v.items || []).map(function(it){
      const cant = Number(it.cantidad || 1);
      return escapeHtml(tipoPiezaTexto(it.tipo))+(cant>1?' x'+cant:'')+(it.cadena?' ('+escapeHtml(it.cadena)+')':'');
    }).join(', ');
    return '<tr>' +
      '<td class="num">'+(idx+1)+'</td>' +
      '<td>'+fmtFecha(v.fechaVenta)+'</td>' +
      '<td><b>'+escapeHtml(v.nombre || '(sin nombre)')+'</b>'+(v.celular?'<div class="sub">'+escapeHtml(v.celular)+'</div>':'')+'</td>' +
      '<td>'+escapeHtml(statusTexto(v.status))+'</td>' +
      '<td>'+piezas+'</td>' +
      '<td class="num">$'+total.toFixed(2)+'</td>' +
      '<td class="num">$'+abonado.toFixed(2)+'</td>' +
      '<td class="num">'+(saldo>0.004?'<span class="debe">$'+saldo.toFixed(2)+'</span>':'<span class="pagado">Pagado</span>')+'</td>' +
      '</tr>';
  }).join('');

  const docHtml = '<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">' +
    '<title>Cierre_'+escapeHtml(d.mesISO)+'_Myriedesign</title>' +
    '<style>' +
      '*{box-sizing:border-box;margin:0;padding:0}' +
      'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:#1F172A;background:#fff;padding:18px;font-size:12px;line-height:1.4}' +
      '.topbar{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #7E22CE;padding-bottom:10px;margin-bottom:14px}' +
      '.brand{font-size:18px;font-weight:800;color:#581C87}.meta{font-size:11px;color:#4B5563;margin-top:3px}' +
      '.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:14px}' +
      '.kpi{border:1px solid #E5E7EB;border-radius:8px;padding:8px 10px;background:#FAF5FF}' +
      '.kpi small{display:block;font-size:10px;color:#6B7280;text-transform:uppercase}' +
      '.kpi b{display:block;font-size:15px;margin-top:2px;color:#111827}' +
      '.grid2{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px}' +
      '.box{border:1px solid #E5E7EB;border-radius:8px;padding:10px}' +
      '.box h3{font-size:11px;text-transform:uppercase;color:#581C87;margin-bottom:6px}' +
      '.linea{display:flex;justify-content:space-between;padding:3px 0;border-bottom:1px solid #F3F4F6;font-size:11.5px}' +
      'table{width:100%;border-collapse:collapse;font-size:11px;margin-top:6px}' +
      'th{background:#581C87;color:#fff;text-align:left;padding:6px;font-size:10px;text-transform:uppercase}' +
      'td{border-bottom:1px solid #E5E7EB;padding:6px;vertical-align:top}tr:nth-child(even) td{background:#F9FAFB}tr{page-break-inside:avoid}' +
      '.num{text-align:right;white-space:nowrap}.sub{font-size:10px;color:#6B7280}' +
      '.debe{color:#BE123C;font-weight:700}.pagado{color:#15803D;font-weight:700}' +
      '.acciones{display:flex;gap:8px;margin-bottom:12px}' +
      '.btn-p{background:#7E22CE;color:#fff;border:none;border-radius:8px;padding:8px 14px;font-weight:700;font-size:12px;cursor:pointer}' +
      '.btn-c{background:#F3F4F6;color:#111827;border:1px solid #D1D5DB;border-radius:8px;padding:8px 14px;font-weight:600;font-size:12px;cursor:pointer}' +
      '@media print{body{padding:0}.no-print{display:none!important}th,.kpi,tr:nth-child(even) td{-webkit-print-color-adjust:exact;print-color-adjust:exact}@page{size:portrait;margin:10mm}}' +
    '</style></head><body>' +
    '<div class="acciones no-print"><button class="btn-p" onclick="window.print()">🖨 Imprimir / Guardar como PDF</button><button class="btn-c" onclick="window.close()">✕ Cerrar</button></div>' +
    '<div class="topbar"><div><div class="brand">✦ MYRIEDESIGN — Cierre de '+escapeHtml(d.mesNombre)+'</div><div class="meta">Resumen mensual de ventas, cobros y producción</div></div><div class="meta" style="text-align:right"><b>Emitido:</b> '+fmtFecha(hoyLocalISO())+'</div></div>' +
    '<div class="kpis">' +
      '<div class="kpi"><small>Ventas ('+d.ventas.length+')</small><b>$'+d.totalVendido.toFixed(2)+'</b></div>' +
      '<div class="kpi"><small>Cobrado en el mes ('+d.nAbonos+')</small><b style="color:#15803D">$'+d.cobradoUsd.toFixed(2)+'</b>'+(d.cobradoBs>0?'<div class="sub">Bs. '+fmtBs(d.cobradoBs)+'</div>':'')+'</div>' +
      '<div class="kpi"><small>Por cobrar (del mes)</small><b style="color:'+(d.saldoPendienteMes>0.004?'#BE123C':'#15803D')+'">$'+d.saldoPendienteMes.toFixed(2)+'</b></div>' +
      '<div class="kpi"><small>Promedio por venta</small><b>$'+d.ticketPromedio.toFixed(2)+'</b></div>' +
    '</div>' +
    '<div class="grid2">' +
      '<div class="box"><h3>Piezas vendidas ('+d.totalPiezas+')</h3>' +
        '<div class="linea"><span>Personalizado</span><b>'+d.porTipo.personalizado.cant+' ($'+d.porTipo.personalizado.monto.toFixed(2)+')</b></div>' +
        '<div class="linea"><span>Grabado</span><b>'+d.porTipo.grabado.cant+' ($'+d.porTipo.grabado.monto.toFixed(2)+')</b></div>' +
        '<div class="linea"><span>Bisutería</span><b>'+d.porTipo.bisuteria.cant+' ($'+d.porTipo.bisuteria.monto.toFixed(2)+')</b></div>' +
      '</div>' +
      '<div class="box"><h3>Estado de ventas del mes</h3>' +
        '<div class="linea"><span>Vendido</span><b>'+d.porStatus.Aprobado+'</b></div>' +
        '<div class="linea"><span>En fabricación</span><b>'+d.porStatus.Fabricacion+'</b></div>' +
        '<div class="linea"><span>Listo</span><b>'+d.porStatus.Listo+'</b></div>' +
        '<div class="linea"><span>Entregado</span><b>'+d.porStatus.Enviado+'</b></div>' +
      '</div>' +
    '</div>' +
    (d.ventas.length ? '<table><thead><tr><th class="num">#</th><th>Fecha</th><th>Cliente</th><th>Estado</th><th>Piezas</th><th class="num">Total</th><th class="num">Abonado</th><th class="num">Saldo</th></tr></thead><tbody>'+filasHtml+'</tbody></table>' : '') +
    '<script>window.onload=function(){setTimeout(function(){window.print();},250);};<\/script>' +
    '</body></html>';

  const w = window.open('', '_blank');
  if(!w){ mostrarToast('El navegador bloqueó la ventana emergente del PDF.'); return; }
  w.document.open();
  w.document.write(docHtml);
  w.document.close();
}
/* Lista de piezas en fabricación para montar en las cadenas: Myried se la manda a su propio
   WhatsApp. Usa lo filtrado en Ventas (filtro Fabricación, fechas y buscador). Ordenada de la
   entrega más antigua a la más reciente, agrupada por cliente, sin montos ni teléfonos. */
function textoListaFabricacion(){
  const ventas = ventasFiltradasLista().filter(function(v){ return v.status === 'Fabricacion'; });
  if(ventas.length === 0) return '';
  ventas.sort(function(a,b){
    const fa = a.fechaEntrega || '9999', fb = b.fechaEntrega || '9999';
    return fa !== fb ? fa.localeCompare(fb) : String(a.nombre||'').localeCompare(String(b.nombre||''));
  });
  const hoy = hoyLocalISO();
  const piezas = ventas.reduce(function(s,v){
    return s + (v.items||[]).reduce(function(x,it){ return x + (Number(it.cantidad)||1); }, 0);
  }, 0);
  const clientes = {};
  ventas.forEach(function(v){ clientes[String(v.nombre||'').trim().toLowerCase()] = true; });
  const fechas = ventas.map(function(v){ return v.fechaEntrega; }).filter(Boolean);
  const desde = document.getElementById('clientes-desde').value;
  const hasta = document.getElementById('clientes-hasta').value;
  const ini = (fechasPorClientes === 'entrega' && desde) ? desde : fechas[0];
  const fin = (fechasPorClientes === 'entrega' && hasta) ? hasta : fechas[fechas.length-1];

  let msg = '*MYRIEDESIGN — Piezas en fabricación*\n';
  if(ini || fin) msg += 'Entrega del '+(ini ? fmtFecha(ini) : '...')+' al '+(fin ? fmtFecha(fin) : '...')+'\n';
  msg += piezas+' pieza'+(piezas===1?'':'s')+' · '+Object.keys(clientes).length+' cliente'+(Object.keys(clientes).length===1?'':'s')+'\n';

  ventas.forEach(function(v){
    const f = v.fechaEntrega;
    const cuando = !f ? 'Sin fecha de entrega' : (f < hoy ? '⚠ '+fechaCorta(f)+' (atrasada)' : fechaCorta(f));
    msg += '\n━━━━━━━━━━━━\n*'+cuando+' — '+(v.nombre || '(sin nombre)')+'*\n';
    (v.items||[]).forEach(function(it, i){
      if(i > 0) msg += '\n';
      const cant = Number(it.cantidad)||1;
      msg += '☐ '+[it.cadena, tipoPiezaTexto(it.tipo)].filter(Boolean).join(' · ')+(cant > 1 ? ' (x'+cant+')' : '')+'\n';
      if(it.tipo === 'grabado'){
        if(it.tipoMedalla) msg += 'Tipo: '+it.tipoMedalla+'\n';
        msg += 'Frente: '+(it.caraFrontal ? '*'+it.caraFrontal+'*'+(it.tipografiaFrontal ? ' — '+it.tipografiaFrontal : '') : 'Imagen')+'\n';
        if(it.caraPosterior) msg += 'Atrás: *'+it.caraPosterior+'*'+(it.tipografiaPosterior ? ' — '+it.tipografiaPosterior : '')+'\n';
      } else if(it.tipo === 'bisuteria'){
        if(it.tipoBisuteria) msg += 'Tipo: '+it.tipoBisuteria+'\n';
      } else {
        if(it.nombre) msg += 'Nombre: *'+it.nombre+'*'+(it.tipografiaNombre ? ' — '+it.tipografiaNombre : '')+'\n';
        if(it.nombreAdicional) msg += 'Nombre adicional: *'+it.nombreAdicional+'*'+(it.tipografiaAdicional ? ' — '+it.tipografiaAdicional : '')+'\n';
        if(it.dijes) msg += 'Dijes: '+it.dijes+'\n';
      }
      if(it.notas) msg += 'Notas: '+it.notas+'\n';
    });
  });
  return msg;
}
function enviarListaFabricacion(){
  const msg = textoListaFabricacion();
  if(!msg){ mostrarToast('No hay piezas en fabricación con ese filtro.'); return; }
  window.open(linkWhatsApp(WHATSAPP_MYRIED, msg.normalize('NFC')), '_blank');
}
function copiarListaFabricacion(){
  const msg = textoListaFabricacion();
  if(!msg){ mostrarToast('No hay piezas en fabricación con ese filtro.'); return; }
  const listo = function(){ mostrarToast('Lista copiada ✓. Pegala en tu chat de WhatsApp.'); };
  if(navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(msg).then(listo).catch(function(){ copiarConTextarea(msg); listo(); });
  } else { copiarConTextarea(msg); listo(); }
}
function copiarConTextarea(texto){
  const t = document.createElement('textarea');
  t.value = texto; document.body.appendChild(t); t.select();
  try{ document.execCommand('copy'); }catch(e){}
  document.body.removeChild(t);
}
/* -------------------- 12b) PESTAÑA HOY --------------------
   Primera pantalla al abrir la app: a quién escribir, quién debe y qué hay que
   entregar. Solo lee los datos que ya cargan Cotizar y Ventas; lo único que
   escribe es el campo "seguimiento" de una cotización. */

// Fecha local (no UTC): después de las 8pm en Venezuela, toISOString ya da mañana.
function hoyLocalISO(){
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0,10);
}
function diasEntre(desdeISO, hastaISO){
  return Math.round((new Date(hastaISO+'T12:00:00') - new Date(desdeISO+'T12:00:00')) / 86400000);
}
// Las cotizaciones viejas no tienen "seguimiento": se asume 2 días después de su fecha.
function seguimientoCot(c){
  return c.seguimiento || sumarDias(c.fecha || hoyLocalISO(), 2);
}
// Cotizaciones sin seguimiento explícito con más de estos días ya no se persiguen en "Hoy"
// (siguen en Cotizar). Evita que la lista se llene de cotizaciones viejas.
const DIAS_MAX_SIN_SEGUIMIENTO = 14;
function cotEnSeguimiento(c){
  if(c.seguimientoDescartado) return false;
  if(c.seguimiento) return true;
  return diasEntre(c.fecha || hoyLocalISO(), hoyLocalISO()) <= DIAS_MAX_SIN_SEGUIMIENTO;
}
// Saca un número de WhatsApp de un texto libre ("IG @ana / 0414-555.12.34") en formato 58XXXXXXXXXX.
function numeroWhatsApp(texto){
  const m = String(texto||'').match(/\+?\d[\d\s.\-()]{8,}\d/);
  if(!m) return '';
  let n = m[0].replace(/\D/g,'');
  if(n.indexOf('58') === 0 && n.length === 12) return n;
  if(n.charAt(0) === '0' && n.length === 11) return '58'+n.slice(1);
  if(n.length === 10 && n.charAt(0) === '4') return '58'+n;
  return n.length >= 10 ? n : '';
}
function pillAtraso(fechaISO, textoHoy){
  const d = diasEntre(fechaISO, hoyLocalISO());
  if(d > 0) return '<span class="pill tarde">Atrasado '+d+' día'+(d===1?'':'s')+'</span>';
  if(d === 0) return '<span class="pill hoy">'+textoHoy+'</span>';
  return '<span class="pill info">'+fmtFecha(fechaISO)+'</span>';
}
function productosCortos(items){
  return (items||[]).map(function(it){ return (it.cadena || tipoPiezaTexto(it.tipo)) + (it.cantidad > 1 ? ' x'+it.cantidad : ''); }).join(', ');
}

let hoyCotizacionesListas = false;
let hoyVentasListas = false;

function renderHoy(){
  if(!document.getElementById('tab-hoy')) return;
  const hoy = hoyLocalISO();
  const en7 = sumarDias(hoy, 7);
  const mes = hoy.slice(0,7);

  const seguir = cotizacionesCache
    .filter(function(c){ return cotEnSeguimiento(c) && seguimientoCot(c) <= hoy; })
    .sort(function(a,b){ return seguimientoCot(a).localeCompare(seguimientoCot(b)); });
  const deben = todasLasVentas
    .filter(function(v){ return calcularSaldo(v) > 0.004; })
    .sort(function(a,b){ return (a.fechaVenta||'').localeCompare(b.fechaVenta||''); });
  const entregas = todasLasVentas
    .filter(function(v){ return v.status !== 'Enviado' && v.fechaEntrega && v.fechaEntrega <= en7; })
    .sort(function(a,b){ return a.fechaEntrega.localeCompare(b.fechaEntrega); });
  const porCobrar = deben.reduce(function(s,v){ return s + calcularSaldo(v); }, 0);
  const cobradoMes = todasLasVentas.reduce(function(s,v){
    return s + (v.abonos||[]).filter(function(a){ return (a.fecha||'').indexOf(mes) === 0; })
      .reduce(function(x,a){ return x + Number(a.monto||0); }, 0);
  }, 0);

  document.getElementById('hoy-n-seguimientos').textContent = hoyCotizacionesListas ? seguir.length : '…';
  document.getElementById('hoy-n-cobrar').textContent = '$'+porCobrar.toFixed(2);
  document.getElementById('hoy-n-conversacion').textContent = hoyCotizacionesListas ? cotizacionesCache.length : '…';
  document.getElementById('hoy-n-cobrado').textContent = '$'+cobradoMes.toFixed(2);

  const vacio = function(listo, texto){
    return '<div class="empty-state">'+(listo ? texto : 'Cargando...')+'</div>';
  };
  document.getElementById('hoy-seguimientos').innerHTML = seguir.length ? seguir.map(function(c){
    return tarjetaCliente(registroDeCot(c), pillAtraso(seguimientoCot(c), 'Toca hoy'));
  }).join('') : vacio(hoyCotizacionesListas, 'No hay seguimientos pendientes para hoy.');

  document.getElementById('hoy-deben').innerHTML = deben.length ? deben.map(function(v){
    return tarjetaCliente(registroDeVenta(v), '');
  }).join('') : vacio(hoyVentasListas, 'Nadie debe nada por ahora.');

  document.getElementById('hoy-entregas').innerHTML = entregas.length ? entregas.map(function(v){
    return tarjetaCliente(registroDeVenta(v), pillAtraso(v.fechaEntrega, 'Entrega hoy'));
  }).join('') : vacio(hoyVentasListas, 'No hay entregas en los próximos 7 días.');

  // Si la ficha está abierta, se refresca con los datos nuevos.
  if(fichaHoyActual && !document.getElementById('modal-hoy').classList.contains('hidden')){
    abrirFichaHoy(fichaHoyActual.tipo, fichaHoyActual.id);
  }
  renderBusquedaHoy();
}

/* Mensajes que quedan escritos en WhatsApp desde la ficha de Hoy. */
/* Saludo según la hora del dispositivo: días de 5:00 a 11:59, tardes de 12:00 a 18:59, noches el resto. */
function saludoSegunHora(){
  const h = new Date().getHours();
  if(h >= 5 && h < 12) return 'Buenos días';
  if(h >= 12 && h < 19) return 'Buenas tardes';
  return 'Buenas noches';
}
function mensajeRecordatorioPago(v, saldo){
  const nombre = String(v.nombre||'').trim();
  return saludoSegunHora()+(nombre ? ', Sr./Sra. '+nombre : '')+'. Le escribimos de Myriedesign.\n\n'+
    'Le recordamos que tiene un saldo pendiente de *$'+saldo.toFixed(2)+'* por su pedido ('+productosCortos(v.items)+').\n\n'+
    'Quedamos atentos a su pago. ¡Muchas gracias!';
}
function mensajeSeguimientoCot(c){
  return saludoSegunHora()+'. Le escribimos de Myriedesign.\n\n'+
    'Queríamos saber si pudo revisar la cotización que le enviamos ('+
    productosCortos(c.items)+', total *$'+Number(c.total||0).toFixed(2)+'*).\n\n'+
    'Si tiene alguna duda o desea hacer algún cambio, con gusto le ayudamos. ¡Quedamos atentos!\n\n'+
    'Puede contactarnos: wa.me/'+WHATSAPP_MYRIED+'\n\n'+
    'Le dejamos el catálogo actualizado:\n'+
    '*PERSONALIZADAS CATÁLOGO*\n'+
    CATALOGO_URL;
}

let fichaHoyActual = null;
function lineaFicha(etiqueta, valorHtml){
  return '<div class="linea"><span>'+etiqueta+'</span><span>'+valorHtml+'</span></div>';
}
/* mensaje (opcional): texto que queda escrito en el chat de WhatsApp para revisarlo antes de enviarlo. */
function botonesContacto(numero, mensaje){
  // Sin número (ej. referencia "Liseth" o "IG @ana") igual se ofrece el mensaje: WhatsApp
  // se abre con el texto escrito y el contacto se elige a mano.
  if(!numero){
    if(!mensaje) return '';
    return '<a class="btn small full" style="display:block;text-align:center;margin-top:10px;background:#7E22CE;color:#fff;text-decoration:none" href="'+linkWhatsApp('', mensaje)+'" target="_blank">💬 WhatsApp (elegir contacto)</a>'+
      '<small class="hint">No hay número guardado: WhatsApp se abre con el mensaje y elegís el contacto.</small>';
  }
  const href = linkWhatsApp(numero, mensaje);
  return '<div class="row" style="margin-top:10px">'+
    '<a class="btn small" style="background:#7E22CE;color:#fff;text-decoration:none" href="'+href+'" target="_blank">💬 WhatsApp</a>'+
    '<button class="btn secondary small" onclick="copiarNumeroHoy(\''+numero+'\', this)">📋 Copiar número</button>'+
    '</div>';
}
function abrirFichaHoy(tipo, id){
  const titulo = document.getElementById('modal-hoy-titulo');
  const cuerpo = document.getElementById('modal-hoy-cuerpo');
  let html = '';
  if(tipo === 'cot'){
    const c = cotizacionesCache.find(function(x){ return x.id === id; });
    if(!c){ cerrarFichaHoy(); return; }
    const seg = seguimientoCot(c);
    titulo.textContent = c.referencia || '(sin referencia)';
    html += '<div class="hoy-detalle">'+
      lineaFicha('Cotizada', fmtFecha(c.fecha))+
      (c.celular ? lineaFicha('Celular', escapeHtml(c.celular)) : '')+
      lineaFicha('Total', '$'+Number(c.total||0).toFixed(2))+
      lineaFicha('Seguimiento', fmtFecha(seg)+(c.seguimiento ? '' : ' <small>(automático)</small>'))+
      '<div style="margin-top:8px;color:var(--muted)">'+(c.items||[]).map(resumenPiezaLineas).join('<br><br>')+'</div>'+
      '</div>'+
      botonesContacto(numeroWhatsApp(celularCot(c)), mensajeSeguimientoCot(c))+
      '<div class="section-title">¿Ya le escribiste?</div>'+
      '<button class="btn full" style="margin-top:8px" onclick="posponerSeguimiento(\''+c.id+'\',2)">✓ Sí · recordar en 2 días</button>'+
      '<button class="btn secondary full" style="margin-top:6px" onclick="posponerSeguimiento(\''+c.id+'\',7)">✓ Sí · recordar en 1 semana</button>'+
      '<div class="row" style="margin-top:6px;align-items:flex-end">'+
        '<div><label>Otra fecha</label><input type="date" id="hoy-fecha-seg" value="'+seg+'"></div>'+
        '<button class="btn secondary small" style="flex:0 0 auto;margin-bottom:2px" onclick="guardarFechaSeguimiento(\''+c.id+'\')">Guardar</button>'+
      '</div>'+
      '<button class="btn secondary full" style="margin-top:6px;color:var(--muted)" onclick="descartarSeguimiento(\''+c.id+'\')">✕ Descartar · no hacerle más seguimiento</button>'+
      '<small class="hint">No borra la cotización: sigue en Ventas como Negociando, solo deja de aparecer en Hoy.</small>'+
      '<button class="btn secondary full" style="margin-top:14px" onclick="irAEditarCotizacion(\''+c.id+'\')">✏️ Editar cotización</button>';
  } else {
    const v = todasLasVentas.find(function(x){ return x.id === id; });
    if(!v){ cerrarFichaHoy(); return; }
    const abonado = (v.abonos||[]).reduce(function(s,a){ return s + Number(a.monto||0); }, 0);
    const saldo = calcularSaldo(v);
    titulo.textContent = v.nombre || '(sin nombre)';
    html += '<div class="hoy-detalle">'+
      lineaFicha('Status', '<span class="badge '+statusClase(v.status)+'">'+statusTexto(v.status)+'</span>')+
      lineaFicha('Celular', escapeHtml(v.celular || '-'))+
      lineaFicha('Venta', fmtFecha(v.fechaVenta))+
      lineaFicha('Entrega aprox.', fmtFecha(v.fechaEntrega))+
      lineaFicha('Total', '$'+Number(v.total||0).toFixed(2))+
      lineaFicha('Abonado', '<span class="saldo-zero">$'+abonado.toFixed(2)+'</span>')+
      lineaFicha('Saldo', '<span class="'+(saldo>0.004?'saldo-pos':'saldo-zero')+'">$'+saldo.toFixed(2)+'</span>')+
      '<div style="margin-top:8px;color:var(--muted)">'+(v.items||[]).map(resumenPiezaLineas).join('<br><br>')+'</div>'+
      '</div>'+
      (v.status === 'Listo'
        ? botonesContacto(numeroWhatsApp(v.celular), mensajePedidoListo(datosAvisoListo(v.id)))+
          ((fotosDataUrl(v.fotos && v.fotos.productoFinal).length || (v.fotosExternas && (v.fotosProductoCount > 0 || v.fotosCount > 0)))
            ? '<button class="btn secondary small full" style="margin-top:6px" onclick="compartirListo(\''+v.id+'\')">📤 Compartir foto + mensaje</button>'
            : '')
        : botonesContacto(numeroWhatsApp(v.celular), saldo > 0.004 ? mensajeRecordatorioPago(v, saldo) : ''));
  }
  cuerpo.innerHTML = html;
  fichaHoyActual = { tipo: tipo, id: id };
  document.getElementById('modal-hoy').classList.remove('hidden');
}
function cerrarFichaHoy(){
  fichaHoyActual = null;
  document.getElementById('modal-hoy').classList.add('hidden');
}
function descartarSeguimiento(id){
  confirmarEscritura(db.collection('cotizaciones').doc(id).update({ seguimientoDescartado: true }))
    .then(cerrarFichaHoy)
    .catch(function(err){ mostrarToast('No se pudo descartar: '+err.message); });
}
function actualizarSeguimiento(id, fecha){
  // Poner una fecha nueva reactiva el seguimiento aunque se hubiera descartado antes.
  confirmarEscritura(db.collection('cotizaciones').doc(id).update({ seguimiento: fecha, seguimientoDescartado: false }))
    .then(cerrarFichaHoy)
    .catch(function(err){ mostrarToast('No se pudo guardar el seguimiento: '+err.message); });
}
function posponerSeguimiento(id, dias){ actualizarSeguimiento(id, sumarDias(hoyLocalISO(), dias)); }
function guardarFechaSeguimiento(id){
  const fecha = document.getElementById('hoy-fecha-seg').value;
  if(!fecha){ mostrarToast('Elegí una fecha.'); return; }
  actualizarSeguimiento(id, fecha);
}
function irAEditarCotizacion(id){
  cerrarFichaHoy();
  editarCotizacionPendiente(id);
}
function copiarNumeroHoy(numero, boton){
  const listo = function(){ boton.textContent = '✓ Copiado'; };
  if(navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(numero).then(listo).catch(function(){ boton.textContent = numero; });
  } else {
    boton.textContent = numero;
  }
}

/* -------------------- 13) UTILIDADES -------------------- */
function mostrarToast(msg, tipo){
  const texto = String(msg == null ? '' : msg);
  let cont = document.getElementById('toast-container');
  if(!cont){
    cont = document.createElement('div');
    cont.id = 'toast-container';
    cont.setAttribute('aria-live', 'polite');
    document.body.appendChild(cont);
  }
  const esError = tipo === 'error' || (!tipo && /^(error|no se pudo|no hay|el nombre|el archivo|este archivo|este navegador|esta cotización|esta venta|completá|agregá|ingresá|elegí|seleccioná|la fecha|ese monto|estás|hay demasiadas|iniciá)/i.test(texto));
  const el = document.createElement('div');
  el.className = 'toast' + (esError ? ' error' : '');
  el.textContent = texto;
  const cerrar = function(){
    el.classList.remove('visible');
    setTimeout(function(){ if(el.parentNode) el.parentNode.removeChild(el); }, 220);
  };
  el.addEventListener('click', cerrar);
  cont.appendChild(el);
  requestAnimationFrame(function(){ el.classList.add('visible'); });
  const duracion = texto.indexOf('\n') !== -1 || texto.length > 75 ? 4500 : 3000;
  setTimeout(cerrar, duracion);
}
function escapeHtml(str){
  return String(str==null?'':str).replace(/[&<>"']/g, function(c){
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
  });
}
function copiarTexto(textareaEl){
  textareaEl.select();
  textareaEl.setSelectionRange(0, 999999);
  if(navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(textareaEl.value).then(function(){
      mostrarToast('Copiado al portapapeles ✓');
    }).catch(function(){ document.execCommand('copy'); mostrarToast('Copiado ✓'); });
  } else {
    document.execCommand('copy');
    mostrarToast('Copiado ✓');
  }
}

/* -------------------- 14) ARRANQUE -------------------- */
[
  ['cot-font-grid-nombre','cotNombre','cot-nombre'],
  ['cot-font-grid-adic','cotAdic','cot-nombre-adic'],
  ['cot-font-grid-frontal','cotFrontal','cot-cara-frontal'],
  ['cot-font-grid-posterior','cotPosterior','cot-cara-posterior'],
  ['v-item-font-grid-nombre','vNombre','v-item-nombre'],
  ['v-item-font-grid-adic','vAdic','v-item-nombre-adic'],
  ['v-item-font-grid-frontal','vFrontal','v-item-cara-frontal'],
  ['v-item-font-grid-posterior','vPosterior','v-item-cara-posterior']
].forEach(function(pair){
  construirGridFuentes(pair[0]);
  initFontGridClicks(pair[0], pair[1], pair[2]);
});
elegirTipoPieza('cot', 'personalizado');
elegirTipoPieza('v-item', 'personalizado');
const hoyInicio = hoyISO();
document.getElementById('cot-fecha').value = hoyInicio;
document.getElementById('cot-fecha-entrega').value = siguienteDiaHabil(sumarDias(hoyInicio, 15));
initFirebase();
